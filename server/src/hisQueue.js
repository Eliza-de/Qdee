// Issue queue tickets automatically when a patient is registered in the hospital system (HIS).
//
//   - Every few seconds the server READS today's visits (BITHIS.OcmInf with the HscInf events NRS / REG, SeqNum 1, as Smart-Que does) and, for each
//     new one, takes a ticket in the MediQ department that the registration's station (OcmNrsStn) is mapped to.
//   - It only reads: nothing is ever written to the HIS database. The database login needs SELECT on those tables/views only.
//   - Each registration (OcmNum) is issued once; the list of those already issued is kept in data/his-queue.json so a restart
//     does not issue them again. The very first run only marks what is already registered today (no flood of old tickets)
//     unless HIS_QUEUE_BACKFILL=true.
//
// Turned on by HIS_QUEUE_ENABLED=true. Mapping: HIS_QUEUE_MAP="STN1:GEN,STN2:PED,LAB:LAB" (OcmNrsStn -> MediQ department id).
import fs from 'node:fs'
import path from 'node:path'
import sql from 'mssql'
import { backgroundFile } from './backgroundFile.js'

const env = (k, d = '') => (process.env[k] ?? d)
const list = (v) => String(v || '').split(',').map(x => x.trim()).filter(Boolean)
// The visit's own status (OcmComStt) is not looked at: a queue is issued as soon as the registration is recorded, whatever the status says (a new
// registration starts as WN / WR and used to wait until it changed). HIS_QUEUE_SKIP_STATUS="WC,WT" brings back a filter for the codes listed.
const skipStatusSql = () => { const s = list(env('HIS_QUEUE_SKIP_STATUS')).filter(x => /^[A-Za-z0-9]{1,4}$/.test(x)); return s.length ? ` AND Ocm.OcmComStt NOT IN (${s.map(x => `'${x}'`).join(', ')})` : '' }
const map = () => Object.fromEntries(list(env('HIS_QUEUE_MAP')).map(p => p.split(':').map(x => x.trim())).filter(p => p.length === 2 && p[0] && p[1]).map(([k, v]) => [k.toUpperCase(), v]))

export const hisQueueEnabled = () => env('HIS_QUEUE_ENABLED') === 'true'

const config = () => ({
  server: env('HIS_QUEUE_SERVER') || env('HIS_LOGIN_SERVER'),
  database: env('HIS_QUEUE_DATABASE') || 'BITHIS', // the HIS itself; nothing of Smart-Que's own database is used here
  user: env('HIS_QUEUE_USER') || env('HIS_LOGIN_USER'),
  password: env('HIS_QUEUE_PASSWORD') || env('HIS_LOGIN_PASSWORD'),
  intervalMs: Math.max(2, Number(env('HIS_QUEUE_INTERVAL')) || 3) * 1000
})

// Names of the HIS objects (a database admin can point these elsewhere without code changes). Letters, digits, _ . [ ] only.
const ident = (name, fallback) => {
  const v = env(name, fallback)
  if (!/^[A-Za-z0-9_.[\]]+$/.test(v)) throw new Error(`${name} has characters that are not allowed`)
  return v
}

// Station -> department chosen by an admin on the "จับคู่หน่วยงาน HIS" page: { "02": "", "11": "GEN" } ("" = never issue). Wins over HIS_QUEUE_MAP.
const STATION_FILE = process.env.HIS_STATION_FILE || path.resolve('data/his-stations.json')
let stationMap = null
export function getStationMap () {
  const p = pendingStationMap()
  if (p && Date.now() >= p.at) { dropPending(); saveStationMap(p.map); lastFullAt = 0 } // due: the next pass reads the whole day with the new choices
  if (!stationMap) { try { stationMap = JSON.parse(fs.readFileSync(STATION_FILE, 'utf8')) } catch { stationMap = {} } }
  return stationMap
}
// A saved mapping waits HIS_STATION_DELAY_SEC (60) before it is used: a wrong choice can be put right before any queue is touched. Saving again starts the
// wait over; saving what is in use now cancels the change. Kept in a file, so a restart does not lose it.
const PENDING_FILE = process.env.HIS_STATION_PENDING_FILE || path.resolve('data/his-stations-pending.json')
let pending // undefined = the file not read yet, null = nothing waiting
export function pendingStationMap () {
  if (pending === undefined) { try { const f = JSON.parse(fs.readFileSync(PENDING_FILE, 'utf8')); pending = f?.map && Number(f.at) ? f : null } catch { pending = null } }
  return pending
}
function dropPending () { pending = null; try { fs.rmSync(PENDING_FILE, { force: true }) } catch { /* read again at the next start */ } }
const cleanStationMap = (next) => {
  const clean = {}
  for (const [k, v] of Object.entries(next || {})) { const code = String(k).trim().toUpperCase(); if (code) clean[code] = String(v || '').trim() }
  return clean
}
const sameMap = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())
export const stationDelayMs = () => { const s = Number(env('HIS_STATION_DELAY_SEC', '60')); return Number.isFinite(s) && s >= 0 ? s * 1000 : 60_000 }
// -> { map, at }: at = when it takes effect (null = in use already)
export function scheduleStationMap (next, delayMs = stationDelayMs()) {
  const clean = cleanStationMap(next)
  if (sameMap(clean, getStationMap())) { dropPending(); return { map: clean, at: null } }
  if (delayMs <= 0) { dropPending(); saveStationMap(clean); lastFullAt = 0; return { map: clean, at: null } }
  const p = { at: Date.now() + delayMs, map: clean }
  fs.mkdirSync(path.dirname(PENDING_FILE), { recursive: true })
  fs.writeFileSync(PENDING_FILE, JSON.stringify(p, null, 1))
  pending = p
  return { map: clean, at: p.at }
}
// Station -> printer (the printer point that prints the queues of a station), chosen on the same page: { "02": "queue-a" }. Used for queues issued by NRS.
const STATION_PRINTER_FILE = process.env.HIS_STATION_PRINTER_FILE || path.resolve('data/his-station-printers.json')
let stationPrinters = null
export function getStationPrinters () {
  if (!stationPrinters) { try { stationPrinters = JSON.parse(fs.readFileSync(STATION_PRINTER_FILE, 'utf8')) } catch { stationPrinters = {} } }
  return stationPrinters
}
export const stationQueueId = (code) => { const v = getStationPrinters()[String(code || '').toUpperCase()]; return (typeof v === 'object' && v ? v.queue : v) || undefined }
export const stationGuideId = (code) => { const v = getStationPrinters()[String(code || '').toUpperCase()]; return (typeof v === 'object' && v ? v.guide : '') || '' }
export function saveStationPrinters (next) {
  const clean = {}
  // a station's printer: one id (queue slip and guide slip together) or { queue, guide } when the guide slip comes out of another printer
  for (const [k, v] of Object.entries(next || {})) {
    const code = String(k).trim().toUpperCase()
    const queue = String(typeof v === 'object' && v ? v.queue : v || '').trim()
    const guide = String(typeof v === 'object' && v ? v.guide : '').trim()
    if (code && queue) clean[code] = guide && guide !== queue ? { queue, guide } : queue
  }
  fs.mkdirSync(path.dirname(STATION_PRINTER_FILE), { recursive: true })
  fs.writeFileSync(STATION_PRINTER_FILE, JSON.stringify(clean, null, 1))
  stationPrinters = clean
  return clean
}
// HIS user (HscUidCod) -> printer: a registration kiosk signs in to the HIS with its own user name, so that user says which printer prints. Used for queues issued by REG.
const USER_PRINTER_FILE = process.env.HIS_USER_PRINTER_FILE || path.resolve('data/his-user-printers.json')
let userPrinters = null
export function getUserPrinters () {
  if (!userPrinters) { try { userPrinters = JSON.parse(fs.readFileSync(USER_PRINTER_FILE, 'utf8')) } catch { userPrinters = {} } }
  return userPrinters
}
export function saveUserPrinters (next) {
  const clean = {}
  for (const [k, v] of Object.entries(next || {})) { const uid = String(k).trim().toUpperCase(); const id = String(v || '').trim(); if (uid && id) clean[uid] = id }
  fs.mkdirSync(path.dirname(USER_PRINTER_FILE), { recursive: true })
  fs.writeFileSync(USER_PRINTER_FILE, JSON.stringify(clean, null, 1))
  userPrinters = clean
  return clean
}
// the HIS users that opened a visit (REG) or made an OPD record (NRS) today, with how many: the page lists them so a printer can be picked for each
export async function listUsers () {
  const hsc = ident('HIS_QUEUE_HSC_TABLE', '[BITHIS].[dbo].[HscInf]')
  const c = config()
  if (!c.server || !c.user) throw Object.assign(new Error('ยังไม่ได้ตั้งค่าการเชื่อมต่อฐานข้อมูล HIS'), { status: 503 })
  const res = await (await connect()).request().input('today', sql.VarChar(8), bkkDate().replace(/-/g, '')).query(
    `SELECT LTRIM(RTRIM(H.HscUidCod)) AS uid, H.HscDepCod AS dep, COUNT(*) AS n FROM ${hsc} H WITH (NOLOCK)
     WHERE H.HscSeqNum = '1' AND H.HscDepCod IN ('REG', 'NRS') AND H.HscWrkDts LIKE @today + '%' GROUP BY LTRIM(RTRIM(H.HscUidCod)), H.HscDepCod ORDER BY COUNT(*) DESC`)
  const by = {}
  for (const r of res.recordset) { const k = String(r.uid || '').toUpperCase(); if (!k) continue; by[k] = by[k] || { uid: k, reg: 0, nrs: 0 }; by[k][String(r.dep).trim() === 'REG' ? 'reg' : 'nrs'] += r.n }
  return Object.values(by)
}
export function saveStationMap (next) {
  const clean = cleanStationMap(next)
  fs.mkdirSync(path.dirname(STATION_FILE), { recursive: true })
  fs.writeFileSync(STATION_FILE, JSON.stringify(clean, null, 1))
  stationMap = clean
  return clean
}
// Queue letter and / or ZONE by the patient's right (OcmInsCod, names in InsMst): [{ station: '' | '02', ins: '10', letter: 'S', zone: 'B' }]. A rule with a station wins over
// one for any station ('' = any); a visit that matches none keeps the letter and zone of its station. THE STATION'S ZONE COMES FIRST: a station mapped to a zone
// keeps its queue in that zone, and a rule with a zone is then a rule OF that zone (it is used only for stations of the same zone, to give the right its own letter there:
// zone B, right 10 -> letter L). Only for a station that has no zone of its own a rule with a zone sends the queue to that zone's exam department
// (its rooms call it, its letter numbers it unless the rule has a letter of its own), so rights can replace a long station-by-station mapping. Takes effect at the next poll.
const INS_FILE = process.env.HIS_INS_LETTER_FILE || path.resolve('data/his-ins-letters.json')
let insRules = null
// How a rule's letter numbers the queue (one switch for every rule, set by the management):
//   letter  = a count of its own with the rule's letter (S001, S002...): the way it always worked, the default
//   reserve = no letter of its own: the zone's numbers, where every N-th number (the rule's "every") is kept for that right; the ordinary queues skip them
//   off     = the rule's letter is not used: the zone's numbers as for everyone (a rule's zone still sends a station without a zone to that zone)
const INS_MODES = ['letter', 'reserve', 'off']
let insMode = 'letter'
export function getInsRules () {
  if (!insRules) { try { const f = JSON.parse(fs.readFileSync(INS_FILE, 'utf8')); insRules = f.rules || []; insMode = INS_MODES.includes(f.mode) ? f.mode : 'letter' } catch { insRules = [] } }
  return insRules
}
export const getInsMode = () => { getInsRules(); return insMode }
// the numbers kept in a zone: the "every" of each rule with a letter that can be used there (a rule of that zone, or one for any zone)
export function reserveEveries (zoneId) {
  if (getInsMode() !== 'reserve') return []
  return [...new Set(getInsRules().filter(r => r.letter && (!r.zone || r.zone === zoneId)).map(r => r.every || 5))]
}
export function saveInsRules (next, mode) {
  const rules = []
  for (const r of Array.isArray(next) ? next : []) {
    const ins = String(r?.ins ?? '').trim().toUpperCase()
    const letter = String(r?.letter ?? '').trim().toUpperCase()
    const station = String(r?.station ?? '').trim().toUpperCase()
    const zone = String(r?.zone ?? '').trim()
    if (!ins && !letter && !zone) continue
    if (!ins) throw Object.assign(new Error('ใส่รหัสสิทธิ์ให้ครบทุกแถว'), { status: 400 })
    if (!zone && !/^[A-Z]$/.test(letter)) throw Object.assign(new Error(`สิทธิ์ ${ins}: เลือกโซน หรือใส่ตัวอักษร A-Z หนึ่งตัว`), { status: 400 })
    if (letter && !/^[A-Z]$/.test(letter)) throw Object.assign(new Error(`ตัวอักษรของสิทธิ์ ${ins} ต้องเป็น A-Z หนึ่งตัว`), { status: 400 })
    if (rules.some(x => x.station === station && x.ins === ins && (x.zone || '') === zone)) throw Object.assign(new Error(`สิทธิ์ ${ins}${station ? ` (สถานี ${station})` : ''} ซ้ำกัน`), { status: 400 })
    const every = r?.every === undefined || r?.every === '' || r?.every === null ? 5 : Number(r.every)
    if (letter && (!Number.isInteger(every) || every < 2 || every > 50)) throw Object.assign(new Error(`สิทธิ์ ${ins}: เว้นทุกกี่เลข ต้องเป็น 2-50`), { status: 400 })
    rules.push({ station, ins, letter, ...(zone ? { zone } : {}), ...(letter ? { every } : {}) })
  }
  getInsRules()
  const m = mode === undefined ? insMode : String(mode)
  if (!INS_MODES.includes(m)) throw Object.assign(new Error('รูปแบบการออกคิวตามสิทธิ์ไม่ถูกต้อง'), { status: 400 })
  fs.mkdirSync(path.dirname(INS_FILE), { recursive: true })
  fs.writeFileSync(INS_FILE, JSON.stringify({ mode: m, rules }, null, 1))
  insRules = rules
  insMode = m
  return rules
}
// stationZone: the zone the station is mapped to ('' = none). A rule of another zone is not for this station; of those left: the station's own rule, then the
// rule of its zone, then the rule without a zone.
const insRuleFor = (station, ins, stationZone = '') => {
  const i = String(ins || '').trim().toUpperCase()
  if (!i) return null
  const rules = getInsRules().filter(r => r.ins === i && (!stationZone || !r.zone || r.zone === stationZone))
  const pick = (list) => list.find(r => stationZone && r.zone === stationZone) || list.find(r => !r.zone) || list[0]
  return pick(rules.filter(r => r.station === station)) || pick(rules.filter(r => !r.station)) || null
}
// every right in InsMst with how many of today's registrations have it, for the settings table
export async function listInsurances () {
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const ins = ident('HIS_QUEUE_INS_TABLE', '[BITHIS].[dbo].[InsMst]')
  const c = config()
  if (!c.server || !c.user) throw Object.assign(new Error('ยังไม่ได้ตั้งค่าการเชื่อมต่อฐานข้อมูล HIS'), { status: 503 })
  const pool = await connect()
  const names = (await pool.request().query(`SELECT LTRIM(RTRIM(InsCod)) AS code, LTRIM(RTRIM(InsCodNam)) AS name FROM ${ins} WITH (NOLOCK) ORDER BY InsCod`)).recordset
  const used = (await pool.request().input('today', sql.VarChar(8), bkkDate().replace(/-/g, '')).query(`SELECT LTRIM(RTRIM(OcmInsCod)) AS code, COUNT(*) AS n FROM ${ocm} WITH (NOLOCK) WHERE OcmAcpDtm LIKE @today + '%' AND OcmVstNum <> '' GROUP BY OcmInsCod`)).recordset
  const count = Object.fromEntries(used.map(u => [String(u.code).toUpperCase(), u.n]))
  return names.map(n => ({ code: n.code, name: n.name, today: count[String(n.code).toUpperCase()] || 0 }))
}
// { skip: true } = deliberately not issued; { departmentId } = issue there; {} = not mapped (yet)
// the map value is "GEN" or "GEN@A": department, and optionally the zone the station belongs to (its tickets get that zone's numbers)
// "GEN", "GEN@A", "GEN@A@CSH" or "GEN@@CSH": department, zone and patient group of the station
const splitTarget = (v) => { const [departmentId, zone, group] = String(v).split('@'); return { departmentId, ...(zone ? { zone } : {}), ...(group ? { group } : {}) } }
export const stationZones = () => [...new Set(Object.values(getStationMap()).map(v => String(v).split('@')[1]).filter(Boolean))]
// "!guide" = the station issues no queue, only a guide slip (ใบนำทาง), printed by the printer bound to the IP of the computer that registered the visit
export const GUIDE_ONLY = '!guide'
function resolveStation (station) {
  const fromPage = getStationMap()
  if (Object.hasOwn(fromPage, station)) return fromPage[station] === GUIDE_ONLY ? { skip: true, guide: true } : fromPage[station] ? splitTarget(fromPage[station]) : { skip: true }
  const fromEnv = map()[station]
  if (fromEnv) return { departmentId: fromEnv }
  return env('HIS_QUEUE_DEFAULT_DEPT') ? { departmentId: env('HIS_QUEUE_DEFAULT_DEPT') } : {}
}

// The patient is at a station after the exam rooms (cashier, pharmacy), or at one that issues no queue / is not mapped: the queue still waiting at the exam
// rooms is no longer counted ahead of the others (store.setTicketAway). A lab / X-ray station is not leaving: the patient comes back to the doctor.
function leftExamAt (station, deps) {
  const r = resolveStation(station)
  return !!(r.skip || (!r.departmentId && !r.zone) || (r.departmentId && deps.isFinalDepartment?.(r.departmentId)))
}

const SEEN_FILE = process.env.HIS_QUEUE_FILE || path.resolve('data/his-queue.json')
const bkkDate = (ms = Date.now()) => new Date(ms + 7 * 3600_000).toISOString().slice(0, 10)

// refs: visit number (VN) / 'o'+OcmNum / 'h'+HN -> ticket code, today only. visits: ticket code -> [{ ocm, vn, stn }] the visits of that queue, the one it was
// issued for first (more than one with "one queue per HN": the visits opened later for the same patient). Only the FIRST visit moves the queue.
let state = { date: '', seen: new Set(), refs: {}, stn: {}, visits: {}, tgt: {}, changes: [], baselined: false }
const hnKeyOf = (hn) => { const h = String(hn || '').trim().replace(/\s+/g, ' '); return h ? `h${h}` : '' }
const status = { enabled: false, lastPollAt: null, lastOkAt: null, lastError: null, routeIpError: null, issuedToday: 0, skippedToday: 0, unmapped: {} }
let pool = null
let timer = null

function load () {
  try {
    const d = JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8'))
    state = { date: d.date || '', seen: new Set(d.seen || []), refs: d.refs || {}, stn: d.stn || {}, visits: d.visits || {}, tgt: d.tgt || {}, changes: d.changes || [], baselined: true }
  } catch { state = { date: '', seen: new Set(), refs: {}, stn: {}, visits: {}, tgt: {}, changes: [], baselined: false } }
}
const seenFile = backgroundFile(SEEN_FILE, { failed: (e) => { status.lastError = `เขียนไฟล์ ${SEEN_FILE} ไม่ได้: ${e.message}` } })
export const hisQueueSaved = () => seenFile.done() // everything issued so far is written down (before the server ends: a restart must not issue it again)
let refsVer = 0 // bumped at every save: the VN index below is built again only then
function save () {
  refsVer++
  seenFile.save(JSON.stringify({ date: state.date, seen: [...state.seen], refs: state.refs, stn: state.stn, visits: state.visits, tgt: state.tgt, changes: state.changes }))
}

async function connect () {
  if (pool) return pool
  const c = config()
  const p = new sql.ConnectionPool({
    server: c.server, database: c.database, user: c.user, password: c.password,
    // HIS_QUEUE_TIMEOUT_MS: a HIS with big tables and no helpful index can need longer than 8 s for the daily read (default 8000)
    requestTimeout: Number(env('HIS_QUEUE_TIMEOUT_MS')) || 8000, connectionTimeout: 8000, pool: { max: 2, min: 0, idleTimeoutMillis: 30_000 },
    options: { encrypt: env('HIS_QUEUE_ENCRYPT') === 'true', trustServerCertificate: true }
  })
  p.on('error', () => { pool = null })
  await p.connect()
  pool = p
  return pool
}

// today's visits, one row each. A queue is issued when the HIS records one of its two events (the same two Smart-Que's printing follows):
//   NRS, SeqNum 1 = the OPD record is made          REG, SeqNum 1 = the visit is opened
// (HIS_QUEUE_TRIGGERS, default "NRS,REG"). Whichever comes first issues it; the other does not issue a second one (see pollOnce). The person who
// made the event (HscUidCod) and its time (HscWrkDts) are kept: they tell which computer registered the visit (see addIps).
// Chosen on the "จับคู่หน่วยงาน HIS" page (data/his-triggers.json) and takes effect at the next poll; until then HIS_QUEUE_TRIGGERS decides.
const TRIGGER_FILE = process.env.HIS_TRIGGER_FILE || path.resolve('data/his-triggers.json')
const ALL_TRIGGERS = ['NRS', 'REG', 'SMR'] // SMR = the Smartregister program (SMARTHOSP.dbo.wx_lregister, see fetchSmartRegister)
let chosenTriggers = null
// How many queues one patient gets in a day (chosen on the same page, kept in the same file):
//   visit = one queue per visit (VN): a patient with two visits opened gets two queues (the default, as before)
//   hn    = one queue per HN for the day: a second visit of the same patient gets the queue already issued (its VN is added to that queue)
// Until it is chosen on the page HIS_QUEUE_TICKET_PER decides (visit / hn / department = the older way, a queue per department).
const TICKET_PER = ['visit', 'hn']
let chosenPer = null
const readTriggerFile = () => { try { return JSON.parse(fs.readFileSync(TRIGGER_FILE, 'utf8')) } catch { return {} } }
export function getTicketPer () {
  if (chosenPer === null) chosenPer = TICKET_PER.includes(readTriggerFile().per) ? readTriggerFile().per : ''
  if (chosenPer) return chosenPer
  const e = env('HIS_QUEUE_TICKET_PER', 'visit')
  return ['visit', 'hn', 'department'].includes(e) ? e : 'visit'
}
export function saveTicketPer (per) {
  if (!TICKET_PER.includes(per)) throw Object.assign(new Error('เลือก ออกคิวตาม Visit หรือ ตาม HN'), { status: 400 })
  fs.mkdirSync(path.dirname(TRIGGER_FILE), { recursive: true })
  fs.writeFileSync(TRIGGER_FILE, JSON.stringify({ ...readTriggerFile(), per }, null, 1))
  chosenPer = per
  return per
}
export function getTriggers () {
  if (!chosenTriggers) { try { chosenTriggers = JSON.parse(fs.readFileSync(TRIGGER_FILE, 'utf8')).triggers || [] } catch { chosenTriggers = [] } }
  if (chosenTriggers?.length) return chosenTriggers
  const t = list(env('HIS_QUEUE_TRIGGERS', 'NRS,REG')).map(x => x.toUpperCase()).filter(x => ALL_TRIGGERS.includes(x))
  return t.length ? t : ['NRS', 'REG']
}
export function saveTriggers (next) {
  const t = ALL_TRIGGERS.filter(x => (next || []).map(y => String(y).toUpperCase()).includes(x))
  if (!t.length) throw Object.assign(new Error('ต้องเลือกอย่างน้อย 1 จุด (เปิด Visit, ออก OPD record หรือ Smartregister)'), { status: 400 })
  fs.mkdirSync(path.dirname(TRIGGER_FILE), { recursive: true })
  fs.writeFileSync(TRIGGER_FILE, JSON.stringify({ ...readTriggerFile(), triggers: t }, null, 1))
  chosenTriggers = t
  return t
}
const triggers = getTriggers
async function fetchRows (today, since = '') { // since 'yyyymmddhhmmss' = only events from then on (a quick poll); '' = the whole day (a full poll)
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const hsc = ident('HIS_QUEUE_HSC_TABLE', '[BITHIS].[dbo].[HscInf]')
  const pbs = ident('HIS_QUEUE_PBS_VIEW', '[BITHIS].[dbo].[PbsInf]')
  const dtl = ident('HIS_QUEUE_DTL_VIEW', '[BITHIS].[dbo].[DtlMst]')
  const all = triggers()
  const trig = all.filter(t => t !== 'SMR')
  // a Smartregister that cannot be read must not stop the HIS events (REG / NRS): its reason shows in the status
  let smr = []
  if (all.includes('SMR')) {
    try {
      smr = await fetchSmartRegister(today, since)
      if (status.smrError) console.log('[his-queue] อ่าน Smartregister ได้แล้ว')
      status.smrError = null
    } catch (e) {
      smrPool = null
      const msg = String(e?.message || e).slice(0, 200)
      if (msg !== status.smrError) console.warn(`[his-queue] อ่าน Smartregister (SMARTHOSP) ไม่ได้: ${msg} — REG/NRS ยังทำงานตามปกติ`)
      status.smrError = msg
      if (!trig.length) throw e
    }
  }
  if (!trig.length) return smr
  const req = (await connect()).request().input('today', sql.VarChar(8), today.replace(/-/g, ''))
  trig.forEach((t, i) => req.input(`t${i}`, sql.VarChar(8), t))
  if (since) req.input('since', sql.VarChar(14), since)
  const res = await req.query(`
    SELECT Ocm.OcmNum AS ocmNum, Ocm.OcmChtNum AS hn, Ocm.OcmNrsStn AS station, Ocm.OcmDtrCod AS doctorCode, Ocm.OcmVstNum AS visitNum, Ocm.OcmInsCod AS insCod,
           Ocm.OcmAcpDtm AS acceptedAt, Hs.HscUidCod AS uid, Hs.HscWrkDts AS workedAt, Hs.HscDepCod AS trig,
           LTRIM(RTRIM(ISNULL((SELECT TOP 1 DtlCodNam FROM ${dtl} WHERE DtlTblCod = 'TITCOD' AND DtlCod = P.PbsTitCod), '') + ' ' + ISNULL(P.PbsPatNam, '') + ' ' + ISNULL(P.PbsSurNam, ''))) AS patientName
    FROM (SELECT H.HscOcmNum, H.HscUidCod, H.HscWrkDts, H.HscDepCod, ROW_NUMBER() OVER (PARTITION BY H.HscOcmNum ORDER BY H.HscWrkDts) AS rn
          FROM ${hsc} H WITH (NOLOCK)
          WHERE H.HscSeqNum = '1' AND H.HscDepCod IN (${trig.map((_, i) => `@t${i}`).join(',')})
            AND H.HscWrkDts LIKE @today + '%'${since ? ' AND H.HscWrkDts >= @since' : ''}) Hs
    JOIN ${ocm} Ocm WITH (NOLOCK) ON Ocm.OcmNum = Hs.HscOcmNum
    LEFT JOIN ${pbs} P ON P.PbsChtNum = Ocm.OcmChtNum
    WHERE Hs.rn = 1${skipStatusSql()}
    ORDER BY Hs.HscWrkDts, Ocm.OcmNum`)
  // Starts from today's events in HscInf (indexed on HscWrkDts) and then reads OcmInf by its key. The earlier form (every OcmInf row with an
  // APPLY into HscInf) took 20+ s on a HIS with a big OcmInf; this one answers in milliseconds. Same rows: the first event of each registration.
  const rows = res.recordset.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])))
  if (!smr.length) return rows
  // a registration seen by both: the earlier event issues it (the key per visit stops a second ticket)
  const byOcm = new Map(rows.map(r => [String(r.ocmNum), r]))
  for (const r of smr) {
    const o = byOcm.get(String(r.ocmNum))
    if (!o) rows.push(r)
    else if (String(r.workedAt) < String(o.workedAt).slice(0, 12)) rows[rows.indexOf(o)] = r
    else if (r.directIp) o.directIp = r.directIp
  }
  return rows.sort((a, b) => String(a.workedAt).localeCompare(String(b.workedAt)))
}

// Smartregister (the registration program) writes each registration to SMARTHOSP.dbo.wx_lregister: ocmnum (= OcmNum), hn, vn, ipaddr (the computer),
// regdte, regusr (the HIS user). HIS itself writes rows there too, with no IP (or ::1 / 127.0.0.1 when it runs on the same computer).
// Same row shape as fetchRows, so the rest of the poll is unchanged. A real IP is used as it is; otherwise the IP is found from WskInf by regusr (addIps).
const isLoopback = (ip) => !ip || /^(::1|127\.|0\.0\.0\.0|localhost)/i.test(String(ip).trim())

// Smartregister's database is not always on the HIS server (at some hospitals it sits on another SQL Server, e.g. the queue server's own). HIS_QUEUE_SMR_SERVER
// names that server (HIS_QUEUE_SMR_DATABASE, default SMARTHOSP; HIS_QUEUE_SMR_USER / _PASSWORD, default the HIS login). The registrations are read there, then each
// OcmNum is looked up in the HIS (OcmInf) with the HIS connection: two servers cannot be joined in one query. Unset = the one-query read below, same server.
let smrPool = null
async function connectSmr () {
  if (smrPool) return smrPool
  const c = config()
  const p = new sql.ConnectionPool({
    server: env('HIS_QUEUE_SMR_SERVER'), database: env('HIS_QUEUE_SMR_DATABASE') || 'SMARTHOSP', user: env('HIS_QUEUE_SMR_USER') || c.user, password: env('HIS_QUEUE_SMR_PASSWORD') || c.password,
    requestTimeout: Number(env('HIS_QUEUE_TIMEOUT_MS')) || 8000, connectionTimeout: 8000, pool: { max: 2, min: 0, idleTimeoutMillis: 30_000 },
    options: { encrypt: env('HIS_QUEUE_ENCRYPT') === 'true', trustServerCertificate: true }
  })
  p.on('error', () => { smrPool = null })
  await p.connect()
  smrPool = p
  return p
}
const hisStamp = (d) => (d instanceof Date ? d.toISOString() : String(d || '')).replace(/\D/g, '').slice(0, 12) // yyyymmddhhmm (the driver gives the database's own clock reading as UTC)
async function fetchSmartRegisterSplit (today, since = '') {
  const reg = ident('HIS_QUEUE_SMR_TABLE', '[SMARTHOSP].[dbo].[wx_lregister]')
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const pbs = ident('HIS_QUEUE_PBS_VIEW', '[BITHIS].[dbo].[PbsInf]')
  const dtl = ident('HIS_QUEUE_DTL_VIEW', '[BITHIS].[dbo].[DtlMst]')
  const r0 = (await connectSmr()).request().input('d0', sql.VarChar(8), today.replace(/-/g, ''))
  if (since) r0.input('s0', sql.VarChar(20), `${since.slice(0, 8)} ${since.slice(8, 10)}:${since.slice(10, 12)}:${since.slice(12, 14) || '00'}`)
  const regs = (await r0.query(`
    SELECT LTRIM(RTRIM(ocmnum)) AS ocmNum, LTRIM(RTRIM(regusr)) AS uid, regdte, LTRIM(RTRIM(ipaddr)) AS directIp
    FROM (SELECT ocmnum, regusr, regdte, ipaddr, ROW_NUMBER() OVER (PARTITION BY LTRIM(RTRIM(ocmnum)) ORDER BY regdte) AS rn
          FROM ${reg} WITH (NOLOCK) WHERE regdte >= ${since ? '@s0' : '@d0'} AND regdte < DATEADD(day, 1, @d0)) R
    WHERE R.rn = 1 ORDER BY regdte`)).recordset
  if (!regs.length) return []
  const byOcm = new Map(regs.map(g => [String(g.ocmNum), g]))
  const out = []
  for (let i = 0; i < regs.length; i += 200) {
    const chunk = regs.slice(i, i + 200)
    const req = (await connect()).request()
    chunk.forEach((g, k) => req.input(`o${k}`, sql.VarChar(20), String(g.ocmNum)))
    const res = await req.query(`
      SELECT Ocm.OcmNum AS ocmNum, Ocm.OcmChtNum AS hn, Ocm.OcmNrsStn AS station, Ocm.OcmDtrCod AS doctorCode, Ocm.OcmVstNum AS visitNum, Ocm.OcmInsCod AS insCod,
             Ocm.OcmAcpDtm AS acceptedAt,
             LTRIM(RTRIM(ISNULL((SELECT TOP 1 DtlCodNam FROM ${dtl} WHERE DtlTblCod = 'TITCOD' AND DtlCod = P.PbsTitCod), '') + ' ' + ISNULL(P.PbsPatNam, '') + ' ' + ISNULL(P.PbsSurNam, ''))) AS patientName
      FROM ${ocm} Ocm WITH (NOLOCK)
      LEFT JOIN ${pbs} P ON P.PbsChtNum = Ocm.OcmChtNum
      WHERE Ocm.OcmNum IN (${chunk.map((_, k) => `@o${k}`).join(',')})${skipStatusSql()}`)
    for (const r of res.recordset) {
      const o = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]))
      const g = byOcm.get(String(o.ocmNum))
      if (!g) continue
      o.uid = g.uid; o.workedAt = hisStamp(g.regdte); o.directIp = g.directIp; o.trig = 'SMR'
      if (isLoopback(o.directIp)) delete o.directIp
      out.push(o)
    }
  }
  return out.sort((a, b) => String(a.workedAt).localeCompare(String(b.workedAt)))
}
async function fetchSmartRegister (today, since = '') {
  if (env('HIS_QUEUE_SMR_SERVER')) return fetchSmartRegisterSplit(today, since)
  const reg = ident('HIS_QUEUE_SMR_TABLE', '[SMARTHOSP].[dbo].[wx_lregister]')
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const pbs = ident('HIS_QUEUE_PBS_VIEW', '[BITHIS].[dbo].[PbsInf]')
  const dtl = ident('HIS_QUEUE_DTL_VIEW', '[BITHIS].[dbo].[DtlMst]')
  const req = (await connect()).request().input('d0', sql.VarChar(8), today.replace(/-/g, '')) // yyyymmdd reads the same in any SQL language setting
  if (since) req.input('s0', sql.VarChar(20), `${since.slice(0, 8)} ${since.slice(8, 10)}:${since.slice(10, 12)}:${since.slice(12, 14) || '00'}`)
  const res = await req.query(`
    SELECT Ocm.OcmNum AS ocmNum, Ocm.OcmChtNum AS hn, Ocm.OcmNrsStn AS station, Ocm.OcmDtrCod AS doctorCode, Ocm.OcmVstNum AS visitNum, Ocm.OcmInsCod AS insCod,
           Ocm.OcmAcpDtm AS acceptedAt, LTRIM(RTRIM(R.regusr)) AS uid,
           CONVERT(varchar(8), R.regdte, 112) + REPLACE(CONVERT(varchar(5), R.regdte, 108), ':', '') AS workedAt, LTRIM(RTRIM(R.ipaddr)) AS directIp,
           LTRIM(RTRIM(ISNULL((SELECT TOP 1 DtlCodNam FROM ${dtl} WHERE DtlTblCod = 'TITCOD' AND DtlCod = P.PbsTitCod), '') + ' ' + ISNULL(P.PbsPatNam, '') + ' ' + ISNULL(P.PbsSurNam, ''))) AS patientName
    FROM (SELECT ocmnum, regusr, regdte, ipaddr, ROW_NUMBER() OVER (PARTITION BY LTRIM(RTRIM(ocmnum)) ORDER BY regdte) AS rn
          FROM ${reg} WITH (NOLOCK) WHERE regdte >= ${since ? '@s0' : '@d0'} AND regdte < DATEADD(day, 1, @d0)) R
    JOIN ${ocm} Ocm WITH (NOLOCK) ON Ocm.OcmNum = LTRIM(RTRIM(R.ocmnum))
    LEFT JOIN ${pbs} P ON P.PbsChtNum = Ocm.OcmChtNum
    WHERE R.rn = 1${skipStatusSql()}
    ORDER BY R.regdte`)
  return res.recordset.map(r => {
    const o = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]))
    o.trig = 'SMR'
    if (isLoopback(o.directIp)) delete o.directIp
    return o
  })
}

// The IP of the computer a visit was registered on, so its slip prints at the printer set for that IP (the same IP -> printer table the kiosks use).
// How Smart-Que finds it: the person who made the event (HscUidCod) -> that person's latest HIS sign-in (WskInf) at or before the time of the event
// (HscWrkDts, the first 12 digits) -> its WskIpAddr. Read-only. If the login cannot read WskInf, tickets are still issued (they print on the zone's /
// main printer) and the reason shows in the status as routeIpError.
const ipCache = new Map() // ocmNum -> { ip, first, at }: an IP does not change once found; "not found yet" is retried for a minute
const IP_RETRY_MS = 60_000
// WskInf has one row per (computer, HIS program opened): WskChkStt = the program, WskAcpDtm = when that user opened it there. A user signed in on several
// computers is told apart by the program the queue came from: a visit opened (REG) -> the computer that opened PMPA last, an OPD record (NRS) -> NurseReg.
// HIS_QUEUE_WSK_PROGRAMS="REG:PMPA,NRS:NurseReg" changes the names. No such row -> the user's latest row of any program, as before.
const wskProgram = (trig) => Object.fromEntries(list(env('HIS_QUEUE_WSK_PROGRAMS', 'REG:PMPA,NRS:NurseReg')).map(p => p.split(':').map(x => x.trim())).filter(p => p.length === 2 && p[0] && p[1]).map(([k, v]) => [k.toUpperCase(), v]))[String(trig || '').toUpperCase()] || ''
async function fetchIps (items) { // items: [{ ocmNum, uid, workedAt, trig }]
  const wsk = ident('HIS_QUEUE_WSK_TABLE', '[BITHIS].[dbo].[WskInf]')
  const out = {}
  for (let i = 0; i < items.length; i += 200) {
    const chunk = items.slice(i, i + 200)
    const req = (await connect()).request()
    chunk.forEach((it, k) => { req.input(`o${k}`, sql.VarChar(20), String(it.ocmNum)); req.input(`u${k}`, sql.VarChar(20), String(it.uid)); req.input(`t${k}`, sql.VarChar(12), String(it.workedAt || '').slice(0, 12)); req.input(`p${k}`, sql.VarChar(40), wskProgram(it.trig)) })
    const res = await req.query(chunk.map((_, k) => `SELECT @o${k} AS ocmNum, COALESCE(
        (SELECT TOP 1 LTRIM(RTRIM(W.WskIpAddr)) FROM ${wsk} W WITH (NOLOCK)
          WHERE @p${k} <> '' AND W.WskUidCod = @u${k} AND LTRIM(RTRIM(W.WskChkStt)) = @p${k} AND W.WskAcpDtm <= @t${k} ORDER BY W.WskAcpDtm DESC),
        (SELECT TOP 1 LTRIM(RTRIM(W.WskIpAddr)) FROM ${wsk} W WITH (NOLOCK)
          WHERE W.WskUidCod = @u${k} AND W.WskAcpDtm <= @t${k} ORDER BY W.WskAcpDtm DESC)) AS ip`).join('\nUNION ALL\n'))
    for (const r of res.recordset) out[String(r.ocmNum).trim()] = r.ip || null
  }
  return out
}
async function addIps (rows) {
  if (env('HIS_QUEUE_ROUTE_BY_IP') === 'false') return
  const now = Date.now()
  const need = rows.filter(r => { const c = ipCache.get(r.ocmNum); return r.ocmNum && r.uid && !r.directIp && (!c || (!c.ip && now - c.first < IP_RETRY_MS && now - c.at >= 5_000)) })
  if (need.length) {
    try {
      const seenNum = new Set()
      const found = await fetchIps(need.filter(r => !seenNum.has(r.ocmNum) && seenNum.add(r.ocmNum)).map(r => ({ ocmNum: r.ocmNum, uid: r.uid, workedAt: r.workedAt, trig: r.trig })))
      for (const r of need) { const c = ipCache.get(r.ocmNum); ipCache.set(r.ocmNum, { ip: found[String(r.ocmNum).trim()] || null, first: c?.first || now, at: now }) }
      status.routeIpError = null
    } catch (e) { status.routeIpError = String(e?.message || e).slice(0, 200) }
  }
  for (const r of rows) r.registeringIp = r.directIp || ipCache.get(r.ocmNum)?.ip || ''
}

// What a guide slip may show beyond the queue: the name of the patient's right (InsMst), the name of the station (NRSSTN) and the patient's age (PbsInf.PbsBirDte,
// yyyymmdd). Looked up only for a ticket about to be issued, apart from the query that finds the registrations, so a HIS without one of these columns still
// issues its tickets: whatever cannot be read is simply left off the slip. The two name lists are read again every 30 minutes.
let hisNames = { at: 0, ins: new Map(), stn: new Map() }
async function namesFromHis () {
  if (Date.now() - hisNames.at < 30 * 60 * 1000) return hisNames
  hisNames.at = Date.now() // a failure is not retried at every ticket
  try {
    const pool = await connect()
    const ins = ident('HIS_QUEUE_INS_TABLE', '[BITHIS].[dbo].[InsMst]')
    const dtl = ident('HIS_QUEUE_DTL_VIEW', '[BITHIS].[dbo].[DtlMst]')
    const a = (await pool.request().query(`SELECT LTRIM(RTRIM(InsCod)) AS code, LTRIM(RTRIM(InsCodNam)) AS name FROM ${ins} WITH (NOLOCK)`)).recordset
    const b = (await pool.request().query(`SELECT LTRIM(RTRIM(DtlCod)) AS code, LTRIM(RTRIM(DtlCodNam)) AS name FROM ${dtl} WITH (NOLOCK) WHERE DtlTblCod = 'NRSSTN'`)).recordset
    hisNames = { at: Date.now(), ins: new Map(a.map(x => [String(x.code).trim().toUpperCase(), String(x.name || '').trim()])), stn: new Map(b.map(x => [String(x.code).trim().toUpperCase(), String(x.name || '').trim()])) }
  } catch (e) { status.slipInfoError = `อ่านชื่อสิทธิ์/สถานีจาก HIS ไม่ได้: ${String(e?.message || e).slice(0, 160)}`; console.warn('[his] ' + status.slipInfoError) }
  return hisNames
}
// age in whole years from yyyymmdd (a Buddhist-era year is taken back to AD), '' when it cannot be read
function ageFrom (birth) {
  const s = String(birth || '').replace(/\D/g, '')
  if (s.length < 8) return ''
  let y = Number(s.slice(0, 4)); const m = Number(s.slice(4, 6)); const d = Number(s.slice(6, 8))
  if (y > 2400) y -= 543
  if (!(y > 1880) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return ''
  const [ty, tm, td] = bkkDate().split('-').map(Number)
  const age = ty - y - (tm < m || (tm === m && td < d) ? 1 : 0)
  return age >= 0 && age < 130 ? String(age) : ''
}
// the birth date as the slip prints it: dd/mm/yyyy in the Buddhist era ('' when it cannot be read)
function birthText (birth) {
  const s = String(birth || '').replace(/\D/g, '')
  if (s.length < 8) return ''
  let y = Number(s.slice(0, 4)); const m = s.slice(4, 6); const d = s.slice(6, 8)
  if (!(y > 1880) || !(Number(m) >= 1 && Number(m) <= 12) || !(Number(d) >= 1 && Number(d) <= 31)) return ''
  if (y < 2400) y += 543
  return `${d}/${m}/${y}`
}
// the name of the HIS user (doctor) of an order: UidMst.UidNam for the registration's OcmDtrCod. Asked once per code (kept 6 hours); '' when it cannot be read
const doctorNames = new Map()
async function doctorNameOf (code) {
  const raw = String(code ?? '')
  const key = raw.trim().toUpperCase()
  if (!key) return ''
  const hit = doctorNames.get(key)
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.name
  let name = ''
  try {
    const uid = ident('HIS_QUEUE_UID_TABLE', '[BITHIS].[dbo].[UidMst]')
    const rows = (await (await connect()).request().input('c', sql.VarChar(30), raw).query(`SELECT TOP 1 LTRIM(RTRIM(UidNam)) AS n FROM ${uid} WITH (NOLOCK) WHERE UidCod = @c`)).recordset
    name = String(rows[0]?.n || '').trim()
  } catch (e) { status.slipInfoError = `อ่านชื่อแพทย์จาก HIS ไม่ได้: ${String(e?.message || e).slice(0, 160)}`; console.warn('[his] ' + status.slipInfoError) }
  doctorNames.set(key, { at: Date.now() - (name ? 0 : 5.5 * 3600_000), name }) // a miss is asked again in 30 minutes
  return name
}
async function slipInfo (r, station) {
  const out = { vn: String(r.visitNum || '').trim() }
  if (r.doctorCode) out.doctor = await doctorNameOf(r.doctorCode)
  try {
    const n = await namesFromHis()
    out.ins = n.ins.get(String(r.insCod ?? '').trim().toUpperCase()) || ''
    out.clinic = n.stn.get(String(station || '').toUpperCase()) || ''
  } catch { /* left off the slip */ }
  if (r.hn && !status.noBirth) {
    try {
      const pbs = ident('HIS_QUEUE_PBS_VIEW', '[BITHIS].[dbo].[PbsInf]')
      const rows = (await (await connect()).request().input('hn', sql.VarChar(30), String(r.hn)).query(`SELECT TOP 1 PbsBirDte AS b FROM ${pbs} WITH (NOLOCK) WHERE PbsChtNum = @hn`)).recordset
      out.age = ageFrom(rows[0]?.b)
      out.birth = birthText(rows[0]?.b)
    } catch (e) {
      if (/invalid column/i.test(String(e?.message))) status.noBirth = true // this HIS has no PbsBirDte: not asked again until a restart
      status.slipInfoError = `อ่านวันเกิดจาก HIS ไม่ได้: ${String(e?.message || e).slice(0, 160)}`
    }
  }
  return out
}

// Everything a guide slip prints about the patient, read from the HIS when the slip is printed (not only when the queue was issued: a queue issued before an
// update or a restart has it too). hn = the HN as the HIS keeps it ("64  2162"). Today's latest visit of that HN gives the right, the VN, the station, the
// department (the "counter" of the form, DepMst) and the doctor (v_DoctorName); PbsInf gives the birth date and the ID card number. Each part is read on its
// own, so a HIS without one of these tables still fills the rest. Kept 10 minutes per HN (a printer asks for its pending slips every few seconds).
const guideCache = new Map()
// The ID card number is printed with only its first 2 and last 4 characters (1234567890123 -> 12XXXXXXX0123); the full number never leaves the server.
function maskId (id) {
  const s = String(id || '').replace(/\s+/g, '')
  if (!s) return ''
  if (s.length <= 6) return 'X'.repeat(s.length)
  return s.slice(0, 2) + 'X'.repeat(s.length - 6) + s.slice(-4)
}
export async function guideInfo (hn, vn = '') {
  const key = String(hn || '').trim()
  if (!key) return {}
  const visitNo = String(vn || '').trim()
  const cacheKey = `${key}|${visitNo}`
  const hit = guideCache.get(cacheKey)
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.info
  const c = config()
  if (!c.server || !c.user) return {}
  const out = {}
  const pool = await connect()
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const pbs = ident('HIS_QUEUE_PBS_VIEW', '[BITHIS].[dbo].[PbsInf]')
  const dep = ident('HIS_QUEUE_DEP_TABLE', '[BITHIS].[dbo].[DepMst]')
  const doc = ident('HIS_QUEUE_DOCTOR_VIEW', '[BITHIS].[dbo].[v_DoctorName]')
  const q = async (text, fn) => { try { const r = pool.request().input('hn', sql.VarChar(30), key).input('vn', sql.VarChar(30), visitNo).input('today', sql.VarChar(8), bkkDate().replace(/-/g, '')); return fn((await r.query(text)).recordset[0] || {}) } catch (e) { status.slipInfoError = String(e?.message || e).slice(0, 160) } }
  let visit = {}
  await q(`SELECT TOP 1 OcmAcpDtm AS acp, LTRIM(RTRIM(OcmVstNum)) AS vn, OcmInsCod AS ins, LTRIM(RTRIM(OcmNrsStn)) AS stn, LTRIM(RTRIM(OcmDepCod)) AS dep, LTRIM(RTRIM(OcmDtrCod)) AS dtr
           FROM ${ocm} WITH (NOLOCK) WHERE OcmChtNum = @hn AND OcmAcpDtm LIKE @today + '%' ORDER BY CASE WHEN LTRIM(RTRIM(OcmVstNum)) = @vn THEN 0 ELSE 1 END, OcmAcpDtm DESC`, (r) => { visit = r })
  if (visit.vn) out.vn = visit.vn
  const n = await namesFromHis()
  if (visit.ins !== undefined && visit.ins !== null) out.ins = n.ins.get(String(visit.ins).trim().toUpperCase()) || ''
  if (visit.stn) out.clinic = n.stn.get(String(visit.stn).toUpperCase()) || ''
  await q(`SELECT TOP 1 PbsBirDte AS b, LTRIM(RTRIM(PbsResNum)) AS id FROM ${pbs} WITH (NOLOCK) WHERE PbsChtNum = @hn`, (r) => { out.birth = birthText(r.b); out.age = ageFrom(r.b); out.idNo = maskId(r.id) })
  if (visit.dep) await q(`SELECT TOP 1 LTRIM(RTRIM(DepKorNam)) AS name FROM ${dep} WITH (NOLOCK) WHERE DepCod = '${String(visit.dep).replace(/'/g, '')}'`, (r) => { out.dept = r.name || '' })
  if (visit.dtr) {
    await q(`SELECT TOP 1 LTRIM(RTRIM(DocNam)) AS name FROM ${doc} WITH (NOLOCK) WHERE DocCod = '${String(visit.dtr).replace(/'/g, '')}'`, (r) => { out.doctor = r.name || '' })
    // a HIS without the v_DoctorName view: the doctor master itself
    if (!out.doctor) await q(`SELECT TOP 1 LTRIM(RTRIM(DocFulNam)) AS name FROM ${ident('HIS_QUEUE_DOCMST_TABLE', '[BITHIS].[dbo].[DocMst]')} WITH (NOLOCK) WHERE DocCod = '${String(visit.dtr).replace(/'/g, '')}'`, (r) => { out.doctor = r.name || '' })
  }
  // The hospital's own checks (scalar functions of the HIS, each given the HN as the HIS keeps it): annual check-up of the insured (GPCS_CKU), chronic disease
  // (GPCS_CRN), flu vaccine (GPCS_VAC, also given the visit's time and the age). Each answers 'CHECK' when it applies to the patient; the slip prints the
  // line of each one that does, with a tick, and leaves out the others. A HIS without one of them: that line is left out.
  const flags = {}
  const hn8 = key.padEnd(8).slice(0, 8)
  const fn = (name) => ident(`HIS_QUEUE_${name}_FUNC`, `[BITHIS].[dbo].[${name}]`)
  const ask = async (k, expr, extra = (r) => r) => { try { const r = extra(pool.request().input('h8', sql.Char(8), hn8)); flags[k] = String((await r.query(`SELECT ${expr} AS v`)).recordset[0]?.v ?? '').trim().toUpperCase() } catch (e) { status.slipInfoError = String(e?.message || e).slice(0, 160) } }
  await ask('cku', `${fn('GPCS_CKU')}(@h8)`)
  await ask('crn', `${fn('GPCS_CRN')}(@h8)`)
  await ask('vac', `${fn('GPCS_VAC')}(@h8, @acp, @age)`, (r) => r.input('acp', sql.VarChar(12), String(visit.acp || '').trim()).input('age', sql.Int, Number(out.age) || 0))
  out.flags = flags
  // At registration the visit often has no department / doctor yet (they are set when the nurse sends the patient on). The paper form printed the
  // department there: so the counter falls back to the station's name, and the doctor to the counter, until the HIS has them.
  const complete = !!(out.dept && out.doctor)
  if (!out.dept) out.dept = out.clinic || ''
  if (!out.doctor) out.doctor = out.dept || ''
  status.guideLast = { at: Date.now(), visit: !!visit.vn, depCode: !!visit.dep, dtrCode: !!visit.dtr, dept: !!out.dept, doctor: !!out.doctor } // what the last guide slip found (no patient data)
  for (const k of Object.keys(out)) if (!out[k] && k !== 'flags') delete out[k]
  guideCache.set(cacheKey, { at: complete ? Date.now() : Date.now() - 10 * 60 * 1000 + 20 * 1000, info: out }) // incomplete: asked again after 20 s (a reprint later gets the doctor)
  if (guideCache.size > 2000) guideCache.delete(guideCache.keys().next().value)
  return out
}

// For the mapping page: every station code HIS knows (NRSSTN list) with how many registrations today and where it goes now
export async function listStations () {
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const dtl = ident('HIS_QUEUE_DTL_VIEW', '[BITHIS].[dbo].[DtlMst]')
  const c = config()
  if (!c.server || !c.user) throw Object.assign(new Error('ยังไม่ได้ตั้งค่าการเชื่อมต่อฐานข้อมูล HIS (HIS_QUEUE_* หรือ HIS_LOGIN_* ใน server/.env)'), { status: 503 })
  const req = (await connect()).request().input('today', sql.VarChar(8), bkkDate().replace(/-/g, ''))
  const names = (await req.query(`SELECT LTRIM(RTRIM(DtlCod)) AS code, LTRIM(RTRIM(DtlCodNam)) AS name FROM ${dtl} WHERE DtlTblCod = 'NRSSTN' ORDER BY DtlCod`)).recordset
  const used = (await (await connect()).request().input('today', sql.VarChar(8), bkkDate().replace(/-/g, '')).query(`SELECT LTRIM(RTRIM(OcmNrsStn)) AS code, COUNT(*) AS n FROM ${ocm} WITH (NOLOCK) WHERE OcmAcpDtm LIKE @today + '%' AND OcmVstNum <> '' GROUP BY OcmNrsStn`)).recordset
  const count = Object.fromEntries(used.map(u => [String(u.code).toUpperCase(), u.n]))
  const rows = names.map(n => ({ code: n.code, name: n.name, today: count[String(n.code).toUpperCase()] || 0 }))
  used.forEach(u => { if (!rows.some(r => r.code.toUpperCase() === String(u.code).toUpperCase())) rows.push({ code: u.code, name: '', today: u.n }) })
  getStationMap() // applies a change that is due
  const saved = pendingStationMap()?.map || getStationMap() // the page shows what was saved last, also while it waits
  return rows.map(r => {
    const k = r.code.toUpperCase()
    const via = Object.hasOwn(saved, k) ? 'page' : map()[k] ? 'env' : null
    const target = Object.hasOwn(saved, k) ? saved[k] : (map()[k] || null)
    if (target === GUIDE_ONLY) return { ...r, skip: false, guide: true, departmentId: null, zone: '', group: '', via }
    const [dep, zon, grp] = target === null ? [null] : String(target).split('@')
    return { ...r, skip: target === '', departmentId: dep || null, zone: zon || '', group: grp || '', via }
  })
}

const heldLogged = new Set() // "ocmNum|station" already reported as held, so the log says it once
// "10:58:29 (ผ่านมา 412 วินาที)" for an HIS time 'yyyymmddhhmm[ss]': tells how long a registration waited before its queue was issued
const lagText = (w) => {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?/.exec(String(w || ''))
  if (!m) return String(w || '?')
  const at = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0))
  // the HIS time is on HIS's clock: moved by the measured difference between the two computers' clocks, so it shows the real wait
  return `${m[4]}:${m[5]}:${m[6] || '00'} (ผ่านมา ${Math.max(0, Math.round((Date.now() + (status.clockSkewSec || 0) * 1000 + 7 * 3600_000 - at) / 1000))} วินาทีตามนาฬิกา HIS)`
}
// How far the HIS server's clock is from this computer's (sampled now and then, one tiny query). Timestamps HIS writes cannot be compared with this
// computer's time without it: a clock a few minutes apart looks like a queue that is a few minutes late.
let lastClockAt = 0
async function checkClock () {
  lastClockAt = Date.now()
  try {
    const t0 = Date.now()
    const r = await (await connect()).request().query("SELECT CONVERT(varchar(23), SYSUTCDATETIME(), 126) AS u")
    const t1 = Date.now()
    const skew = Math.round((Date.parse(r.recordset[0].u + 'Z') - (t0 + t1) / 2) / 1000)
    const changed = status.clockSkewSec === undefined || Math.abs(skew - status.clockSkewSec) >= 5
    status.clockSkewSec = skew
    if (changed) console.log(`[his-queue] นาฬิกาเครื่อง HIS ${skew < 0 ? 'ช้ากว่า' : 'เร็วกว่า'}เครื่องนี้ ${Math.abs(skew)} วินาที${Math.abs(skew) >= 5 ? ' (เวลาที่ HIS ประทับจึงไม่ตรงกับเวลาเครื่องนี้ ควรตั้งเวลาเครื่องให้ตรงกัน)' : ''}`)
  } catch { /* the next sample tries again */ }
}
const QUICK_WINDOW_MS = 20 * 60_000
const FULL_POLL_MS = 30_000
let lastFullAt = 0
let stationsRestoredOn = ''
// One pass. `deps.fetch` can be replaced (tests); `deps.create(data)` issues a ticket and tells the screens.
// The queue was issued from the OPD record (NRS) before the visit was opened: no VN then. When the VN comes, it is the queue's VN (search, slip).
function noteVn (r) {
  const vn = String(r.visitNum || '').trim()
  const code = state.refs[`o${String(r.ocmNum).trim()}`]
  if (!vn || !code) return
  if (!state.refs[vn]) state.refs[vn] = code
  const v = (state.visits[code] || []).find(x => String(x.ocm) === String(r.ocmNum).trim())
  if (v && !v.vn) v.vn = vn
}
// is this registration the visit the queue was issued for? (a queue without a list of visits: issued before it was kept, the old way: yes)
const isFirstVisit = (code, ocm) => { const l = state.visits[code]; return !l?.length || String(l[0].ocm) === String(ocm).trim() }
// the visits of a queue as the staff see them: [{ vn, station, name }] (name = the station's name in the HIS), first the visit it was issued for
async function visitView (code) {
  const n = await namesFromHis()
  return (state.visits[code] || []).map(v => ({ vn: v.vn, station: v.stn, name: n.stn?.get(String(v.stn).toUpperCase()) || v.stn }))
}
async function pushVisits (deps, code) {
  if (!deps.setVisits) return
  try { deps.setVisits(code, await visitView(code)) } catch { /* the ticket is gone */ }
}
// A visit at a guide-only station: one guide slip per registration + visit + station, at the printer bound to the registering computer's IP
// (table "IP → เครื่องพิมพ์" at the printers page). No printer for that IP: not marked as done, so it is tried again once the IP is bound.
const isGuideKey = (k) => String(k).split('|')[2]?.startsWith('guide:')
// today's visits at a guide-only station (OcmNum -> what a reprint needs): memory only; a full poll after a restart fills it again
const guideVisits = new Map()
const guideKey = (v) => [v.ocmNum, v.visitNum || '', `guide:${v.station}`].join('|')
// the page another program opens (/staff/call?com=) asks: is this registration a guide-only one, and is its slip out?
export function guideVisitOf (ocm) {
  const v = guideVisits.get(String(ocm || '').trim())
  if (!v || state.date !== bkkDate()) return null
  const printed = state.seen.has(guideKey(v))
  return { ...v, printed, held: printed ? '' : v.held || '' } // held: why THIS visit's slip is not out yet
}
// printed by hand from the call page: counts as printed, so the automatic one does not print a second slip once the IP gets a printer
export function markGuidePrinted (ocm) {
  const v = guideVisits.get(String(ocm || '').trim())
  if (!v) return
  state.seen.add(guideKey(v)); v.held = ''
  save()
}
// right / station name / age of the slip, read from the HIS now
export const guideSlipFor = (v) => slipInfo({ visitNum: v.visitNum, insCod: v.insCod, hn: v.hn }, v.station)
async function guideOnly (r, station, deps, firstEver) {
  const ocm = String(r.ocmNum).trim()
  guideVisits.set(ocm, { ocmNum: ocm, visitNum: String(r.visitNum || '').trim(), hn: r.hn || '', patientName: r.patientName || '', insCod: r.insCod ?? '', station, ip: r.registeringIp || guideVisits.get(ocm)?.ip || '', held: guideVisits.get(ocm)?.held || '' })
  const key = [r.ocmNum, r.visitNum || '', `guide:${station}`].join('|')
  if (state.seen.has(key) || !deps.printGuide) return false
  if (firstEver && env('HIS_QUEUE_BACKFILL') !== 'true') { state.seen.add(key); return true } // the day's visits before the start: not printed again
  const held = `${station}→ใบนำทาง`
  const slip = await slipInfo(r, station)
  const job = deps.printGuide({ ip: r.registeringIp || '', station, uid: String(r.uid || '').toUpperCase(), hn: r.hn || '', patientName: r.patientName || '', slip })
  if (!job) { status.unmapped[held] = guideVisits.get(ocm).held = `ไม่มีเครื่องพิมพ์ของ IP ${r.registeringIp || '(ยังไม่ทราบ IP ของเครื่องที่ลงทะเบียน)'} — ผูก IP กับเครื่องพิมพ์ที่หน้า "เครื่องพิมพ์บัตรคิว" (เครื่องพิมพ์ต้องเป็นโหมดอัตโนมัติ)`; return false }
  delete status.unmapped[held]
  guideVisits.get(ocm).held = ''
  state.seen.add(key)
  status.guidesToday = (status.guidesToday || 0) + 1
  console.log(`[his-queue] พิมพ์ใบนำทาง (ไม่ออกคิว) สถานี ${station} ที่เครื่องพิมพ์ของ IP ${r.registeringIp || '-'}`)
  return true
}

let pollChain = Promise.resolve() // one poll at a time: a poll run by hand (issuing a queue) never overlaps the timer's
export const pollOnce = (deps) => (pollChain = pollChain.then(() => pollOnceRaw(deps), () => pollOnceRaw(deps)).then((r) => { try { deps.saveRefs?.(state.date, ocmRefsToday()) } catch { /* the SQL copy of the registration numbers is a convenience: never stops the poll */ } return r }))
// today's registrations (OcmNum) and the ticket code of the queue each one belongs to (two registrations can share one queue): for the SQL copy, see sql/023
export function ocmRefsToday () {
  if (state.date !== bkkDate()) return []
  const out = []
  for (const [k, code] of Object.entries(state.refs || {})) if (/^o\S/.test(k) && code) out.push({ ocm: k.slice(1).trim().slice(0, 20), code: String(code) })
  return out
}
async function pollOnceRaw (deps) {
  status.lastPollAt = Date.now()
  const today = bkkDate()
  if (state.date !== today) { guideVisits.clear(); hisVns.clear(); state = { ...state, date: today, seen: new Set(), refs: {}, stn: {}, visits: {}, tgt: {}, changes: [] }; status.issuedToday = 0; status.skippedToday = 0; status.unmapped = {}; ipCache.clear(); lastFullAt = 0 }
  try {
    // A quick poll reads only the last QUICK_WINDOW_MS of events (a few rows, so it can run every few seconds without loading HIS); a full poll reads the whole
    // day: the first one, then every FULL_POLL_MS, to pick up what a quick poll cannot see (a station mapped later, a patient moved to another station).
    const startedAt = Date.now()
    if (!deps.fetch && startedAt - lastClockAt > 600_000) await checkClock()
    const full =!state.baselined || !lastFullAt || startedAt - lastFullAt >= FULL_POLL_MS
    const since = full ? '' : new Date(startedAt - QUICK_WINDOW_MS + 7 * 3600_000).toISOString().replace(/\D/g, '').slice(0, 14)
    const rows = await (deps.fetch || fetchRows)(today, since >= today.replace(/-/g, '') + '000000' ? since : '')
    { // the queues issued by hand today (unless HIS gave the same registration itself)
      const have = new Set(rows.map(r => String(r.ocmNum).trim()))
      for (const m of manualToday()) if (!have.has(String(m.ocmNum).trim())) rows.push(m)
    }
    if (full || since < today.replace(/-/g, '') + '000000') lastFullAt = startedAt
    for (const r of rows) { const vn = String(r.visitNum || '').trim(); if (vn && r.ocmNum) hisVns.set(vn, { ocm: String(r.ocmNum).trim(), station: String(r.station || '').toUpperCase() }) }
    const firstEver = !state.baselined
    // sets registeringIp; never stops tickets being issued. Only for the rows that can still issue a ticket (mapped station, not issued yet): looking up
    // every row of the day (hundreds, after each restart) in WskInf kept the poll busy for minutes while new registrations waited
    if (!deps.fetch && (!firstEver || env('HIS_QUEUE_BACKFILL') === 'true')) {
      const issued = new Set([...state.seen].filter(k => !isGuideKey(k)).map(k => k.split('|')[0]))
      const guided = new Set([...state.seen].filter(isGuideKey).map(k => k.split('|').slice(0, 2).join('|')))
      const mapped = (r) => { const m = resolveStation(String(r.station || '').toUpperCase()); return m.guide ? !guided.has([r.ocmNum, r.visitNum || ''].join('|')) : !m.skip && !!(m.departmentId || m.zone) }
      const t0 = Date.now()
      await addIps(rows.filter(r => !issued.has(String(r.ocmNum)) && mapped(r)))
      status.lastIpMs = Date.now() - t0
    }
    let changed = false
    // after a restart the tickets come back from the database without their station: put it back from the state file (once per day / start)
    if (deps.setStation && stationsRestoredOn !== today) {
      stationsRestoredOn = today
      for (const [ref, code] of Object.entries(state.refs)) {
        const ocm = ref.startsWith('o') ? ref.slice(1) : ''
        if (ocm && state.stn[ocm] && isFirstVisit(code, ocm)) {
          // a "do not issue" station is remembered only to see the patient leave and come back: it never becomes the queue's station
          if (!resolveStation(state.stn[ocm]).skip) { try { deps.setStation(code, state.stn[ocm]) } catch { /* the ticket is gone: nothing to restore */ } }
          if (deps.setAway && leftExamAt(state.stn[ocm], deps)) { try { deps.setAway(code, state.stn[ocm]) } catch { /* the ticket is gone */ } }
        }
      }
      for (const code of Object.keys(state.visits)) if (state.visits[code].length > 1) await pushVisits(deps, code)
      for (const c of state.changes) { try { deps.setChange?.(c) } catch { /* the ticket is gone */ } } // the stamps of the replaced queues
    }
    const per = getTicketPer()
    const perVisit = per !== 'department'
    // "<OcmNum>|<visit>" of every ticket already issued today (the keys are "<OcmNum>|<visit>|<department>"; tickets issued before this setting count too)
    let seenVisits = null
    const visitSeen = () => seenVisits || (seenVisits = new Set([...state.seen].filter(k => !isGuideKey(k)).map(k => k.split('|').slice(0, 2).join('|'))))
    for (const r of rows) {
      // OcmNum is reused by HIS (UPDATE), and OcmNrsStn is the patient's CURRENT station. One ticket per registration + visit + DEPARTMENT:
      // a patient who moves on to a station of another mapped department (lab, cashier, pharmacy...) gets a ticket there too, but moving
      // between two stations of the same department does not issue a second one.
      if (!r.ocmNum) continue
      const station = String(r.station || '').toUpperCase()
      const resolved = resolveStation(station)
      const { skip, group } = resolved
      let zone = resolved.zone
      let departmentId = resolved.departmentId
      // sent on in the HIS (leftExamAt) while the queue here was never called: no longer counted ahead of the others; back at an exam station: counted again
      if (deps.setAway && state.stn[r.ocmNum] !== undefined && state.stn[r.ocmNum] !== station) {
        const awayCode = state.refs[`o${String(r.ocmNum).trim()}`]
        const left = leftExamAt(station, deps)
        if (awayCode && isFirstVisit(awayCode, r.ocmNum)) { try { deps.setAway(awayCode, left ? station : '') } catch (e) { status.lastError = String(e?.message || e).slice(0, 200) } }
        if (skip) { state.stn[r.ocmNum] = station; changed = true } // the rest of this pass skips the row: remember the station here, so a later move back is seen
      }
      if (skip) { if (resolved.guide && await guideOnly(r, station, deps, firstEver)) changed = true; continue } // "do not issue" (or a guide slip only)
      // the patient's right sends the queue to a zone: only for a station that goes to an exam department (or to a zone) - a cashier / pharmacy / lab station is left alone
      // The station's zone comes first: a station with a zone of its own keeps its queue there (the rule, if it is one of that zone, only gives the letter).
      // Only a station without a zone is sent to the rule's zone.
      const insRule = insRuleFor(station, r.insCod, zone || '')
      if (insRule?.zone && !zone && deps.departmentForZone && departmentId && deps.isEntryDepartment?.(departmentId)) {
        const d = deps.departmentForZone(insRule.zone)
        if (!d) { status.unmapped[`${station}→สิทธิ์ ${insRule.ins}→โซน ${insRule.zone}`] = 'ยังไม่มีห้องตรวจในโซนนี้ (ตั้งโซนของห้องที่หน้า ตั้งค่าแผนกและห้อง)'; continue }
        delete status.unmapped[`${station}→สิทธิ์ ${insRule.ins}→โซน ${insRule.zone}`]
        departmentId = d; zone = insRule.zone
      }
      // a station tied only to a zone: the zone's exam department (looked up now, so rooms added later are picked up)
      if (zone && !departmentId && deps.departmentForZone) {
        departmentId = deps.departmentForZone(zone)
        if (!departmentId) {
          status.unmapped[`${station}→โซน ${zone}`] = 'ยังไม่มีห้องตรวจในโซนนี้ (ตั้งโซนของห้องที่หน้า ตั้งค่าแผนกและห้อง)'
          if (!heldLogged.has(`${station}→${zone}`)) { heldLogged.add(`${station}→${zone}`); console.log(`[his-queue] พักไว้ สถานี ${station} → โซน ${zone}: ยังไม่มีห้องตรวจในโซนนี้ (ตั้งโซนของห้องที่หน้า ตั้งค่าแผนกและห้อง)`) }
          continue // retried once a room is there
        }
        delete status.unmapped[`${station}→โซน ${zone}`]
      }
      // the nurse moved the patient to another station: rooms limited to stations follow the queue
      const prevStn = state.stn[r.ocmNum]
      if (prevStn === undefined) { state.stn[r.ocmNum] = station; changed = true } else if (prevStn !== station) {
        state.stn[r.ocmNum] = station; changed = true
        const code = state.refs[`o${String(r.ocmNum).trim()}`]
        const v = code && (state.visits[code] || []).find(x => String(x.ocm) === String(r.ocmNum).trim())
        if (v) v.stn = station
        // a visit added to the queue later ("one queue per HN"): its new station is shown on the queue, the queue itself stays where the first visit is
        if (code && !isFirstVisit(code, r.ocmNum)) { await pushVisits(deps, code); continue }
        if (code && state.visits[code]?.length > 1) await pushVisits(deps, code)
        if (code && deps.setStation) { try { deps.setStation(code, station) } catch (e) { status.lastError = String(e?.message || e).slice(0, 200) } }
      }
      // how the patient's right numbers the queue now. The switch for the rules' letters: a count of its own (letter), a kept number of the zone (reserve), or
      // the zone's number as for everyone (off)
      const mode = getInsMode()
      const letter = mode === 'letter' ? insRule?.letter || '' : '' // '' = the zone's own letter
      const reserve = mode === 'reserve' && insRule?.letter ? insRule.every || 5 : 0
      const ins = String(r.insCod ?? '').trim().toUpperCase()
      const kind = `${group || ''}|${letter}|${reserve}`
      // the data of a queue of this registration (a new one, or the one that replaces it)
      const ticketData = async () => {
        const slip = await slipInfo(r, station) // right / station names and age, for a guide slip that prints them
        return { departmentId, zone, group, slip, printZone: resolved.zone || zone || '', ...(letter ? { letter } : {}), ...(reserve ? { reserve } : {}), patientName: r.patientName || '', hn: r.hn || '', doctorCode: r.doctorCode || '', registeringIp: r.registeringIp || '', trigger: String(r.trig || '').toUpperCase(), station, uid: String(r.uid || '').toUpperCase(), source: 'his' }
      }
      // A queue still waiting is cancelled and a new number issued, both stamped, when
      //   - the ZONE the registration points at changed (moved to a station of another zone, the station put in another zone, or the right sends it elsewhere)
      //   - in the same zone, the patient's RIGHT changed (or the station moved) and that gives another kind of number (e.g. social security -> cash)
      // A queue already called / done is left alone. Only a change in the HIS or the station mapping counts: editing the rules of the rights page does not
      // renumber who is waiting, and a zone corrected by hand on the queue is not undone.
      const ocmKey = String(r.ocmNum).trim()
      const oldCode = state.refs[`o${ocmKey}`]
      if (oldCode && zone && departmentId && deps.replaceable && deps.isEntryDepartment?.(departmentId) && isFirstVisit(oldCode, r.ocmNum)) {
        const raw = state.tgt[ocmKey]
        const before = typeof raw === 'string' ? { zone: raw } : raw // (a text = the zone only, as it was first kept)
        const seenNow = { zone, ins, stn: station, kind }
        if (JSON.stringify(raw) !== JSON.stringify(seenNow)) {
          const was = before?.stn ?? prevStn
          const stationMoved = was !== undefined && was !== station
          const rightChanged = before?.ins !== undefined && before.ins !== ins
          const zoneChanged = before ? before.zone !== zone : stationMoved // a queue issued before this was kept: only a station change counts
          const kindChanged = before?.kind !== undefined && before.kind !== kind && (rightChanged || stationMoved)
          const old = zoneChanged || kindChanged ? deps.replaceable(oldCode) : null
          if (old && (kindChanged || (old.zone || '') !== zone)) {
            const reason = rightChanged && !stationMoved ? 'ins' : 'station'
            try {
              const t = deps.create({ ...(await ticketData()), priority: old.priority, hisRef: [r.ocmNum, r.visitNum || '', departmentId].join('|'), replaces: { code: oldCode, station: was || station, reason } })
              for (const [ref, code] of Object.entries(state.refs)) if (code === oldCode) state.refs[ref] = t.code
              state.visits[t.code] = state.visits[oldCode] || [{ ocm: ocmKey, vn: String(r.visitNum || '').trim(), stn: station }]
              delete state.visits[oldCode]
              if (t.stationChange) state.changes.push(t.stationChange)
              await pushVisits(deps, t.code)
              state.tgt[ocmKey] = seenNow
              state.seen.add([r.ocmNum, r.visitNum || '', departmentId].join('|')); visitSeen().add([r.ocmNum, r.visitNum || ''].join('|')); changed = true
              status.movedToday = (status.movedToday || 0) + 1
              delete status.unmapped[`${station}→ไม่มีเครื่องพิมพ์`]
              console.log(`[his-queue] ${reason === 'ins' ? 'เปลี่ยนสิทธิ์' : 'เปลี่ยนสถานี'}: ยกเลิกคิว ${oldCode} ออกคิวใหม่ ${t.code} สถานี ${station} โซน ${zone}`)
            } catch (e) {
              if (e.noPrinter) status.unmapped[`${station}→ไม่มีเครื่องพิมพ์`] = e.message // the old queue stays; tried again at the next poll
              else status.lastError = String(e?.message || e).slice(0, 200)
            }
            continue
          }
          state.tgt[ocmKey] = seenNow; changed = true
        }
      }
      const key = [r.ocmNum, r.visitNum || '', departmentId || `stn:${station}`].join('|')
      if (state.seen.has(key)) continue
      // The VN of this registration changed while its queue is still waiting (an appointment: the VN is reserved earlier and replaced when the visit is opened):
      // the same visit, so the queue stays and takes the new VN. (A queue already called / done is a visit that was finished: a new VN there is a new visit.)
      {
        const prevCode = state.refs[`o${String(r.ocmNum).trim()}`]
        const newVn = String(r.visitNum || '').trim()
        const v = newVn && prevCode && (state.visits[prevCode] || []).find(x => String(x.ocm) === String(r.ocmNum).trim())
        if (v && v.vn && v.vn !== newVn && deps.replaceable?.(prevCode) && isFirstVisit(prevCode, r.ocmNum)) {
          v.vn = newVn
          if (!state.refs[newVn]) state.refs[newVn] = prevCode
          state.seen.add(key); visitSeen().add([r.ocmNum, newVn].join('|')); changed = true
          await pushVisits(deps, prevCode)
          if (!firstEver) console.log(`[his-queue] VN ของใบลงทะเบียน ${r.ocmNum} เปลี่ยนเป็น ${newVn} (คิว ${prevCode} ยังรออยู่): ใช้คิวเดิม ไม่ออกคิวซ้ำ`)
          continue
        }
      }
      // HIS_QUEUE_TICKET_PER=visit (default): the queue already issued stays THE queue of the visit, whichever station the patient is moved to later
      // (it is called from any room, see /staff/call); =department: a station of another mapped department gets a ticket of its own too (the older way)
      if (perVisit && (visitSeen().has([r.ocmNum, r.visitNum || ''].join('|')) || (r.visitNum && visitSeen().has(`${r.ocmNum}|`)))) { noteVn(r); state.seen.add(key); changed = true; continue }
      // one queue per HN: this patient already has today's queue (another visit opened for them): the new visit belongs to it, no second queue
      const hnRef = hnKeyOf(r.hn)
      if (per === 'hn' && hnRef && state.refs[hnRef]) {
        const code = state.refs[hnRef]
        state.refs[`o${String(r.ocmNum).trim()}`] = code
        if (r.visitNum && !state.refs[String(r.visitNum).trim()]) state.refs[String(r.visitNum).trim()] = code
        const list = state.visits[code] || (state.visits[code] = [])
        if (!list.some(x => String(x.ocm) === String(r.ocmNum).trim())) list.push({ ocm: String(r.ocmNum).trim(), vn: String(r.visitNum || '').trim(), stn: station })
        await pushVisits(deps, code)
        state.seen.add(key); visitSeen().add([r.ocmNum, r.visitNum || ''].join('|')); changed = true
        if (!firstEver) console.log(`[his-queue] ไม่ออกคิวซ้ำ HN ${String(r.hn).trim()} (VN ${r.visitNum || '-'}): ใช้คิวเดิม ${code}`)
        continue
      }
      // the OPD record (NRS) can come before the visit is opened (REG): when the visit number appears, the ticket already issued for this registration is that visit's
      const noVisitKey = [r.ocmNum, '', departmentId || `stn:${station}`].join('|')
      if (r.visitNum && state.seen.has(noVisitKey)) { noteVn(r); state.seen.add(key); changed = true; continue }
      if (firstEver && env('HIS_QUEUE_BACKFILL') !== 'true') { state.seen.add(key); status.skippedToday++; changed = true; continue }
      if (!departmentId) { status.unmapped[station || '(ว่าง)'] = (status.unmapped[station || '(ว่าง)'] || 0) + 1; if (!heldLogged.has(`${r.ocmNum}|${station}`) && heldLogged.size < 500) { heldLogged.add(`${r.ocmNum}|${station}`); console.log(`[his-queue] พักไว้ ใบลงทะเบียน ${r.ocmNum} สถานี ${station || '(ว่าง)'} ยังไม่ได้จับคู่ (ลงทะเบียน ${lagText(r.workedAt)})`) } continue } // retried after the map is fixed
      try {
        const t = deps.create({ ...(await ticketData()), hisRef: key })
        if (t?.code) state.tgt[String(r.ocmNum).trim()] = { zone: t.zone || '', ins, stn: station, kind }
        if (t?.code) state.refs[`o${String(r.ocmNum).trim()}`] = t.code // OcmNum -> latest ticket of that registration (the page another program opens with ?com=)
        if (t?.code && r.visitNum) state.refs[String(r.visitNum)] = t.code
        if (t?.code && hnRef && !state.refs[hnRef]) state.refs[hnRef] = t.code // the patient's first queue of the day (for "one queue per HN")
        if (t?.code && !state.visits[t.code]) state.visits[t.code] = [{ ocm: String(r.ocmNum).trim(), vn: String(r.visitNum || '').trim(), stn: station }]
        state.seen.add(key); visitSeen().add([r.ocmNum, r.visitNum || ''].join('|')); status.issuedToday++; changed = true
        if (!firstEver) console.log(`[his-queue] ออกคิว ${t?.code || ''} สถานี ${station} ลงทะเบียน ${lagText(r.workedAt)}`)
        delete status.unmapped[station || '(ว่าง)']
        delete status.unmapped[`${station}→ไม่มีเครื่องพิมพ์`]
      } catch (e) {
        if (e.noPrinter) { status.unmapped[`${station}→ไม่มีเครื่องพิมพ์`] = e.message; continue } // not marked as seen: tried again at the next poll
        if (e.status === 400) { status.unmapped[`${station}→${departmentId}`] = e.message; state.seen.add(key); changed = true } // unknown department id: do not retry forever
        else throw e
      }
    }
    state.baselined = true
    if (changed || firstEver) save()
    if (status.lastError) console.log(`[his-queue] กลับมาอ่านได้ปกติ (ล้มเหลวอยู่ ${Math.round((Date.now() - (status.failingSince || Date.now())) / 1000)} วินาที)`)
    status.lastOkAt = Date.now(); status.lastError = null
    status.lastPollMs = status.lastOkAt - status.lastPollAt
    if (status.lastPollMs > 10_000) console.warn(`[his-queue] รอบนี้ใช้ ${Math.round(status.lastPollMs / 1000)} วินาที (ค้นหา IP ${Math.round((status.lastIpMs || 0) / 1000)} วินาที, ${rows.length} แถว) — ฐาน HIS ตอบช้า`)
  } catch (e) {
    pool = null
    lastFullAt = 0 // the next poll reads the whole day again
    const msg = String(e?.message || e).slice(0, 300)
    // a failing poll used to be silent (only the status page knew): said once per message, and again when it recovers, so a gap in the tickets can be explained
    if (msg !== status.lastError) { console.warn(`[his-queue] รอบอ่านล้มเหลว: ${msg}`); status.failingSince = Date.now() }
    status.lastError = msg
  }
}

export function startHisQueue (deps) {
  status.enabled = hisQueueEnabled()
  if (!status.enabled) return
  const c = config()
  if (!c.server || !c.user) { status.lastError = 'ยังไม่ได้ตั้ง HIS_QUEUE_SERVER / HIS_QUEUE_USER (หรือ HIS_LOGIN_*)'; console.warn('[his-queue]', status.lastError); return }
  load()
  console.log(`🏥 HIS queue: อ่านการลงทะเบียนจาก ${c.server} ทุก ${c.intervalMs / 1000} วินาที (ผูก ${Object.keys(map()).length + Object.values(getStationMap()).filter(Boolean).length} หน่วยงาน)`)
  const tick = async () => { try { await pollOnce(deps) } finally { timer = setTimeout(tick, c.intervalMs) } }
  tick()
}
export const stopHisQueue = () => clearTimeout(timer)

// ticket code of today's HIS registration with this visit number (VN), if MediQ issued it
export const ticketCodeForOcm = (ocm) => (state.date === bkkDate() ? state.refs[`o${String(ocm).trim()}`] : undefined) || null
// the visits (VN) a queue was issued for, first one first: two when "one queue per HN" put a second visit on it
// (looked up for every queue of a list, for the VN search: the queue's own list of visits, else an index of refs made once per change, not a scan per queue)
let vnIndex = { ver: -1, date: '', map: new Map() }
export function vnsOfTicket (code) {
  if (!code || state.date !== bkkDate()) return []
  const own = state.visits?.[code]
  if (own?.length) return own.map(v => String(v.vn || '').trim()).filter(Boolean)
  if (vnIndex.ver !== refsVer || vnIndex.date !== state.date) {
    const map = new Map()
    for (const [k, v] of Object.entries(state.refs)) { if (/^[oh]/.test(k) || !k.trim()) continue; if (!map.has(v)) map.set(v, []); map.get(v).push(k.trim()) }
    vnIndex = { ver: refsVer, date: state.date, map }
  }
  return vnIndex.map.get(code) || []
}
// The VN the HIS holds NOW for each of today's registrations (seen at every poll): the VN of an appointment is reserved earlier and can change when the visit is
// opened, so a queue issued under the first number would not be found by the new one. The reprint search asks here and goes on by the registration (OcmNum), which
// does not change. A registration without a queue says why (the station's mapping, or waiting for the next poll).
const hisVns = new Map() // VN -> { ocm, station }
export function hisVnLookup (digits) {
  const q = String(digits || '').replace(/\s+/g, '')
  if (!/^\d{3,}$/.test(q) || state.date !== bkkDate()) return []
  const out = []
  for (const [vn, v] of hisVns) {
    if (!vn.replace(/\s+/g, '').endsWith(q)) continue
    const code = ticketCodeForOcm(v.ocm)
    let why = ''
    if (!code) {
      const m = resolveStation(v.station)
      why = m.skip ? (m.guide ? 'สถานีนี้พิมพ์ใบนำทางอย่างเดียว ไม่ออกคิว' : 'สถานีนี้ตั้งเป็น "ไม่ออกคิว"')
        : !m.departmentId && !m.zone ? 'สถานีนี้ยังไม่ได้จับคู่หน่วยงาน (หน้า "จับคู่หน่วยงาน HIS")'
        : 'ยังไม่ได้ออกคิว (ระบบจะลองใหม่ในรอบอ่านถัดไป ถ้ายังไม่ออกให้ดูข้อความในหน้าสถานะ HIS)'
    }
    out.push({ vn, ocm: v.ocm, station: v.station, code, why })
  }
  return out
}
export const ticketCodeForVn =(vn) => (state.date === bkkDate() ? state.refs[String(vn).trim()] : undefined) || null

export const hisQueueStatus = () => ({ ...status, mapped: Object.keys(map()).length + Object.values(getStationMap()).filter(Boolean).length, defaultDepartment: env('HIS_QUEUE_DEFAULT_DEPT') || null })

// for tests only
// The queues of one doctor today, the way HIS knows them: the registrations whose OcmDtrCod is this doctor's code (OcmNum), turned into the
// ticket codes issued for them. Used for a doctor who signs in to see only their own patients. Cached a few seconds per doctor.
const docCache = new Map()
export async function doctorTicketCodes (doctorCode) {
  const d = String(doctorCode || '').trim().toUpperCase()
  if (!d || !status.enabled) return new Set()
  const hit = docCache.get(d)
  if (hit && Date.now() - hit.at < 10_000) return hit.codes
  // read a moment ago: answer with it and read again in the background (the staff page asks at every change; it must not wait on the HIS each time)
  if (hit && Date.now() - hit.at < 5 * 60_000) { if (!hit.loading) { hit.loading = true; readDoctorCodes(d).catch(() => { hit.loading = false }) } return hit.codes }
  return readDoctorCodes(d)
}
async function readDoctorCodes (d) {
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '')
  const res = await (await connect()).request().input('d', sql.VarChar(20), d).input('today', sql.VarChar(8), today)
    .query(`SELECT LTRIM(RTRIM(OcmNum)) AS ocmNum FROM ${ocm} WITH (NOLOCK) WHERE UPPER(LTRIM(RTRIM(OcmDtrCod))) = @d AND OcmAcpDtm LIKE @today + '%'`)
  const codes = new Set(res.recordset.map(r => state.refs[`o${String(r.ocmNum).trim()}`]).filter(Boolean))
  docCache.set(d, { at: Date.now(), codes })
  return codes
}
export const _reset = () => { state = { date: '', seen: new Set(), refs: {}, stn: {}, visits: {}, tgt: {}, changes: [], baselined: false }; Object.assign(status, { issuedToday: 0, skippedToday: 0, unmapped: {}, lastError: null }) }

// ---- finding a queue without the slip (HN or ID card number, see lookupKey.js) ----
// Per HN of today: the ID card number (and the birth date, unused for now), read from PbsInf in batches for the HNs that do not have them yet. Kept in memory only (never
// written to a file, never sent anywhere): the online site gets keyed hashes of them, nothing else.
const patientInfo = new Map() // HN as the HIS keeps it (trimmed) -> { id, birth, at } ; { missing: true } when the HIS has no row
let infoDate = ''
let infoBusy = false
let infoListener = () => {}
export const onPatientInfo = (fn) => { infoListener = typeof fn === 'function' ? fn : () => {} }
export async function fillPatientInfo (hns) {
  const c = config()
  if (infoBusy || !c.server || !c.user) return 0
  if (infoDate !== bkkDate()) { patientInfo.clear(); infoDate = bkkDate() } // only today's patients are kept
  const want = [...new Set((hns || []).map(h => String(h || '').trim()).filter(h => h && !patientInfo.has(h)))].slice(0, 100)
  if (!want.length) return 0
  infoBusy = true
  try {
    const pbs = ident('HIS_QUEUE_PBS_VIEW', '[BITHIS].[dbo].[PbsInf]')
    const req = (await connect()).request()
    want.forEach((h, i) => req.input(`h${i}`, sql.VarChar(30), h))
    const res = await req.query(`SELECT LTRIM(RTRIM(PbsChtNum)) AS hn, PbsBirDte AS b, LTRIM(RTRIM(PbsResNum)) AS id FROM ${pbs} WITH (NOLOCK) WHERE PbsChtNum IN (${want.map((_, i) => `@h${i}`).join(', ')})`)
    const rows = new Map(res.recordset.map(r => [String(r.hn || '').trim(), r]))
    for (const h of want) {
      // HNs are kept padded ("69  6097"); the row comes back trimmed: match on the HN without its spaces
      const r = rows.get(h) || [...rows.values()].find(x => String(x.hn).replace(/\s+/g, '') === h.replace(/\s+/g, ''))
      patientInfo.set(h, r ? { id: String(r.id || '').replace(/\s+/g, ''), birth: String(r.b ?? '').trim(), at: Date.now() } : { missing: true, at: Date.now() })
    }
    infoListener()
    return want.length
  } catch (e) {
    status.lookupError = String(e?.message || e).slice(0, 160)
    return 0
  } finally { infoBusy = false }
}
export const patientInfoOf = (hn) => { const p = patientInfo.get(String(hn || '').trim()); return p && !p.missing ? p : null }
// the HNs of today whose ID card number is the one typed (an HN typed is matched on the queues themselves, see index.js)
export function hnsWithId (typedId) {
  const out = []
  for (const [hn, p] of patientInfo) if (!p.missing && p.id && p.id === typedId) out.push(hn)
  return out
}

// ---------- issuing a queue by hand (an appointment visit has an OPD record but no REG event: nothing issues it) ----------
// The staff look the patient up (HN / VN, today's registrations in HIS) and issue the queue: the row goes through the same poll as any registration
// (station mapping, zone, right, one queue per visit / HN, printing), so nothing is done differently by hand. Kept for the day.
const manualRows = new Map() // OcmNum -> row
const manualToday = () => { if (state.date && state.date !== bkkDate()) manualRows.clear(); return [...manualRows.values()] }

// today's OPD records of a patient: by HN (6097/69, 69 6097, 696097 or the end of it) or by VN
export async function findHisToday (q) {
  const text = String(q || '').trim()
  if (text.replace(/\W/g, '').length < 3) return []
  const parts = text.split(/[\s/\-]+/).filter(Boolean)
  const cands = [...new Set([parts.join(''), parts.length === 2 ? parts[1] + parts[0] : ''].filter(x => x.length >= 3))]
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const pbs = ident('HIS_QUEUE_PBS_VIEW', '[BITHIS].[dbo].[PbsInf]')
  const dtl = ident('HIS_QUEUE_DTL_VIEW', '[BITHIS].[dbo].[DtlMst]')
  const req = (await connect()).request().input('today', sql.VarChar(8), bkkDate().replace(/-/g, ''))
  cands.forEach((c, i) => req.input(`q${i}`, sql.VarChar(30), c))
  const hnLike = (i) => `REPLACE(REPLACE(REPLACE(Ocm.OcmChtNum, ' ', ''), '-', ''), '/', '') LIKE '%' + @q${i}`
  if (!cands.length) return []
  const vn = 'LTRIM(RTRIM(CONVERT(VARCHAR(30), Ocm.OcmVstNum)))' // as text, whatever the column type is
  const where = cands.map((_, i) => `${hnLike(i)} OR ${vn} = @q${i} OR ${vn} LIKE '%' + @q${i}`).join(' OR ')
  const res = await req.query(`
    SELECT TOP 20 Ocm.OcmNum AS ocmNum, Ocm.OcmChtNum AS hn, Ocm.OcmNrsStn AS station, Ocm.OcmDtrCod AS doctorCode, Ocm.OcmVstNum AS visitNum, Ocm.OcmInsCod AS insCod, Ocm.OcmAcpDtm AS acceptedAt,
           LTRIM(RTRIM(ISNULL((SELECT TOP 1 DtlCodNam FROM ${dtl} WHERE DtlTblCod = 'TITCOD' AND DtlCod = P.PbsTitCod), '') + ' ' + ISNULL(P.PbsPatNam, '') + ' ' + ISNULL(P.PbsSurNam, ''))) AS patientName
    FROM ${ocm} Ocm WITH (NOLOCK) LEFT JOIN ${pbs} P ON P.PbsChtNum = Ocm.OcmChtNum
    WHERE Ocm.OcmAcpDtm LIKE @today + '%' AND (${where})
    ORDER BY Ocm.OcmAcpDtm DESC`)
  return res.recordset.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]))).map(r => {
    const station = String(r.station || '').toUpperCase()
    const target = resolveStation(station)
    const code = ticketCodeForOcm(r.ocmNum) || (r.visitNum && ticketCodeForVn(r.visitNum)) || null
    const why = code ? '' : target.guide ? 'สถานีนี้ออกเฉพาะใบนำทาง ไม่ออกคิว' : target.skip ? 'สถานีนี้ตั้งไว้ว่าไม่ออกคิว' : !target.departmentId ? `สถานี ${station || '(ว่าง)'} ยังไม่ได้จับคู่หน่วยงาน (หน้า จับคู่หน่วยงาน HIS)` : ''
    return { ocmNum: String(r.ocmNum), hn: r.hn, patientName: r.patientName, visitNum: String(r.visitNum ?? ''), station, acceptedAt: r.acceptedAt, code, issuable: !code && !why, why }
  })
}

// issue the queue of one of today's OPD records: the next poll (run at once by the caller) takes it like a registration
export async function issueManual (ocmNum, uid = '') {
  const found = (await findHisToday(await hnOfOcm(ocmNum))).find(r => r.ocmNum === String(ocmNum).trim())
  if (!found) throw Object.assign(new Error('ไม่พบใบลงทะเบียนนี้ของวันนี้ใน HIS'), { status: 404 })
  if (found.code) throw Object.assign(new Error(`ผู้ป่วยรายนี้มีคิว ${found.code} แล้ว`), { status: 409 })
  if (found.why) throw Object.assign(new Error(found.why), { status: 409 })
  const raw = await ocmRow(ocmNum)
  manualRows.set(String(ocmNum).trim(), { ...raw, uid: String(uid || '').toUpperCase(), workedAt: new Date(Date.now() + 7 * 3600_000).toISOString().replace(/\D/g, '').slice(0, 14), trig: 'NRS', manual: true })
  return found
}
async function ocmRow (ocmNum) {
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const pbs = ident('HIS_QUEUE_PBS_VIEW', '[BITHIS].[dbo].[PbsInf]')
  const dtl = ident('HIS_QUEUE_DTL_VIEW', '[BITHIS].[dbo].[DtlMst]')
  const res = await (await connect()).request().input('o', sql.VarChar(20), String(ocmNum).trim()).query(`
    SELECT TOP 1 Ocm.OcmNum AS ocmNum, Ocm.OcmChtNum AS hn, Ocm.OcmNrsStn AS station, Ocm.OcmDtrCod AS doctorCode, Ocm.OcmVstNum AS visitNum, Ocm.OcmInsCod AS insCod, Ocm.OcmAcpDtm AS acceptedAt,
           LTRIM(RTRIM(ISNULL((SELECT TOP 1 DtlCodNam FROM ${dtl} WHERE DtlTblCod = 'TITCOD' AND DtlCod = P.PbsTitCod), '') + ' ' + ISNULL(P.PbsPatNam, '') + ' ' + ISNULL(P.PbsSurNam, ''))) AS patientName
    FROM ${ocm} Ocm WITH (NOLOCK) LEFT JOIN ${pbs} P ON P.PbsChtNum = Ocm.OcmChtNum WHERE Ocm.OcmNum = @o`)
  const r = res.recordset[0]
  return r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]))
}
async function hnOfOcm (ocmNum) { const r = await ocmRow(ocmNum); return r ? String(r.hn || '').trim() : '' }

// ---- lab / X-ray orders (BITHIS.OdrInf) ----
// A registration that has an order for the department (OdrTrnDep = HIS_ORDER_LAB_DEP / HIS_ORDER_XRAY_DEP, default LAB / XRAY) that is shown (OdrVibFlg='Y'),
// not deleted (OdrDelFlg='N') and not cancelled (OdrCanYon='N'). Read only, and only for today's registrations (OdrOcmNum = OcmNum).
export async function fetchOrderOcms (kind, ocms) {
  const dep = kind === 'xray' ? env('HIS_ORDER_XRAY_DEP', 'XRAY') : kind === 'pha' ? env('HIS_ORDER_PHA_DEP', 'PHA') : env('HIS_ORDER_LAB_DEP', 'LAB')
  const tbl = ident('HIS_ORDER_TABLE', '[BITHIS].[dbo].[OdrInf]')
  const found = new Map() // OcmNum -> the order codes (OdrCod) of this department
  // OdrOcmNum is kept right-aligned in 10 characters ('      3203'): asked as it is stored, so the index is used
  for (let i = 0; i < ocms.length; i += 250) {
    const part = ocms.slice(i, i + 250)
    const req = (await connect()).request().input('dep', sql.VarChar(10), dep)
    part.forEach((o, j) => { req.input(`o${j}`, sql.VarChar(20), o); req.input(`p${j}`, sql.VarChar(20), String(o).padStart(10, ' ')) })
    const res = await req.query(`SELECT DISTINCT OdrOcmNum AS ocm, OdrCod AS cod FROM ${tbl} WITH (NOLOCK) WHERE OdrTrnDep = @dep AND OdrVibFlg = 'Y' AND OdrDelFlg = 'N' AND OdrCanYon = 'N' AND OdrOcmNum IN (${part.map((_, j) => `@o${j}, @p${j}`).join(',')})`)
    for (const r of res.recordset) { const o = String(r.ocm).trim(); const c = String(r.cod ?? '').trim(); if (!found.has(o)) found.set(o, []); if (c && !found.get(o).includes(c)) found.get(o).push(c) }
  }
  return found
}
// does the queue have drug orders in the HIS (OdrTrnDep = HIS_ORDER_PHA_DEP, default PHA, same filters)? { has, codes }, or null when it cannot be told (HIS off / no registration number / error)
export async function drugOrdersOf (code, hn = '') {
  if (!hisQueueEnabled()) return null
  let ocms = Object.entries(state.refs || {}).filter(([k, v]) => k.startsWith('o') && v === code).map(([k]) => k.slice(1))
  try {
    // a queue that did not come from a HIS registration (hand-issued, SMR): today's OPD records of the same HN
    if (!ocms.length && String(hn || '').replace(/\W/g, '').length >= 3) {
      const key = String(hn).replace(/[\s/-]/g, '')
      ocms = (await findHisToday(hn)).filter(r => String(r.hn || '').replace(/[\s/-]/g, '') === key).map(r => r.ocmNum)
    }
    if (!ocms.length) return null
    const found = await fetchOrderOcms('pha', ocms)
    return { has: found.size > 0, codes: [...new Set([...found.values()].flat())] }
  } catch (e) { pool = null; console.warn('[his-drug] ตรวจรายการยาใน HIS ไม่ได้:', String(e?.message || e).slice(0, 200)); return null }
}
// Lab results of a visit (read only), the way the HIS's own Select_LastLabAbnormal_3 reads them: ResInf rows of final reports (ResRepTyp = 'F') for the visit's LAB
// orders (OdrInf + OspInf not deleted / cancelled), each with its reference range (LrfMst: high / low by lab code, volume flag and specimen).
// A result is out when every ordered test has a final row; it is abnormal when a number is above the high or below the low of its range.
// rows: [{ cod, val, hi, lo }]; ordered = how many tests were ordered. -> 'bad' | 'ok' | null (not all out yet and nothing abnormal so far)
export function classifyLab (rows, ordered = 0) {
  const num = (v) => { const t = String(v ?? '').trim(); if (!t) return NaN; const n = Number(t); return Number.isFinite(n) ? n : NaN }
  const out = new Set()
  // LrfMst keeps several ranges of one test: 'R' = the reference (normal) range, 'P' = the panic range (much wider), each valid for a period (the caller keeps only the ones valid today).
  // A result is judged by the reference range; the panic range only when there is no reference range. With several ranges of the same kind it is abnormal only when outside all of them.
  const byResult = new Map() // 'code|value' -> { v, R: [[lo, hi]], other: [[lo, hi]] }
  for (const r of rows || []) {
    const cod = String(r.cod ?? '').trim()
    out.add(cod)
    const v = num(r.val)
    if (!Number.isFinite(v)) continue
    let hi = num(r.hi); let lo = num(r.lo)
    if (Number.isFinite(hi) && Number.isFinite(lo) && hi !== 0 && lo !== 0 && lo > hi) [lo, hi] = [hi, lo] // a range typed the wrong way round
    const key = cod + '|' + v
    if (!byResult.has(key)) byResult.set(key, { v, R: [], other: [] })
    const hasHi = Number.isFinite(hi) && hi !== 0
    const hasLo = Number.isFinite(lo) && lo !== 0
    if (hasHi || hasLo) byResult.get(key)[String(r.pcs ?? '').trim().toUpperCase() === 'R' ? 'R' : 'other'].push([hasLo ? lo : -Infinity, hasHi ? hi : Infinity])
  }
  let bad = false
  for (const { v, R, other } of byResult.values()) {
    const ranges = R.length ? R : other
    if (ranges.length && ranges.every(([lo, hi]) => v < lo || v > hi)) bad = true
  }
  if (bad) return 'bad'
  return out.size > 0 && out.size >= Math.max(1, ordered) ? 'ok' : null
}
export async function fetchLabResults (ocms) {
  const res = ident('HIS_RESULT_TABLE', '[BITHIS].[dbo].[ResInf]')
  const osp = ident('HIS_OSP_TABLE', '[BITHIS].[dbo].[OspInf]')
  const lrf = ident('HIS_LRF_TABLE', '[BITHIS].[dbo].[LrfMst]')
  const odr = ident('HIS_ORDER_TABLE', '[BITHIS].[dbo].[OdrInf]')
  const dep = env('HIS_ORDER_LAB_DEP', 'LAB')
  const out = new Map() // OcmNum -> [{ cod, val, hi, lo }]
  for (let i = 0; i < ocms.length; i += 100) {
    const part = ocms.slice(i, i + 100)
    const req = (await connect()).request().input('dep', sql.VarChar(10), dep).input('today', sql.VarChar(8), bkkDate().replace(/-/g, ''))
    part.forEach((o, j) => { req.input(`o${j}`, sql.VarChar(20), o); req.input(`p${j}`, sql.VarChar(20), String(o).padStart(10, ' ')) })
    const q = await req.query(`SELECT DISTINCT RTRIM(LTRIM(r.ResOcmNum)) AS ocm, RTRIM(r.ResLabCod) AS cod, RTRIM(r.ResRltVal) AS val, RTRIM(CONVERT(varchar(40), l.LrfHigVal)) AS hi, RTRIM(CONVERT(varchar(40), l.LrfLowVal)) AS lo, RTRIM(l.LrfPcsCod) AS pcs
      FROM ${res} r WITH (NOLOCK)
      JOIN ${odr} o WITH (NOLOCK) ON o.OdrOcmNum = r.ResOcmNum AND o.OdrSeq = r.ResOdrSeq AND o.OdrCod = r.ResLabCod AND o.OdrTrnDep = @dep
      JOIN ${osp} p WITH (NOLOCK) ON p.OspOcmNum = o.OdrOcmNum AND p.OspOdrSeq = o.OdrSeq AND p.OspDelFlg = 'N' AND p.OspCanYon = 'N'
      LEFT JOIN ${lrf} l WITH (NOLOCK) ON l.LrfLabCod = r.ResLabCod AND l.LrfVolFlg = r.ResVolFlg AND l.LrfSpmCod = o.OdrSpmPos AND l.LrfAdpDte <= @today AND l.LrfExpDte >= @today
      WHERE r.ResRepTyp = 'F' AND r.ResOcmNum IN (${part.map((_, j) => `@o${j}, @p${j}`).join(', ')})`)
    for (const r of q.recordset) { const o = String(r.ocm).trim(); if (!out.has(o)) out.set(o, []); out.get(o).push({ cod: r.cod, val: r.val, hi: r.hi, lo: r.lo, pcs: r.pcs }) }
  }
  return out
}
// The right (OcmInsCod -> InsMst name) and the doctor (OcmDtrCod -> UidMst name) of registrations, for tickets that came without them (issued before these were kept,
// by hand, or while the HIS could not be read). Returns Map OcmNum -> { ins, doctor }.
export async function fetchOcmInfo (ocms) {
  const ocm = ident('HIS_QUEUE_OCM_TABLE', '[BITHIS].[dbo].[OcmInf]')
  const out = new Map()
  const names = await namesFromHis()
  for (let i = 0; i < ocms.length; i += 100) {
    const part = ocms.slice(i, i + 100)
    const req = (await connect()).request()
    part.forEach((o, j) => { req.input(`o${j}`, sql.VarChar(20), o); req.input(`p${j}`, sql.VarChar(20), String(o).padStart(10, ' ')) })
    const rows = (await req.query(`SELECT LTRIM(RTRIM(OcmNum)) AS ocm, LTRIM(RTRIM(OcmInsCod)) AS ins, OcmDtrCod AS dtr FROM ${ocm} WITH (NOLOCK) WHERE OcmNum IN (${part.map((_, j) => `@o${j}, @p${j}`).join(', ')})`)).recordset
    for (const r of rows) out.set(String(r.ocm).trim(), { ins: names.ins.get(String(r.ins ?? '').trim().toUpperCase()) || '', doctor: r.dtr ? await doctorNameOf(r.dtr) : '' })
  }
  return out
}
const infoAsked = new Map() // 'date|code' -> when asked last
const resultAsked = new Map() // 'date|ocm' -> when asked last; a final answer (ok / bad) is never asked again
const hnOcm = new Map() // HN look-up of queues without a registration number: 'h<code>' -> last asked, 'x<ocm>' -> code
const orderNoted = new Map() // 'date|kind|ocm' -> when it was last asked (an order added later is picked up within a minute)
export const orderStatus = { lastAt: 0, lastError: null, lab: 0, xray: 0 }
export async function pollOrders (deps) {
  // 'pha' only feeds the 💊 badge on the staff lists (orderBadge): it never makes a queue
  const kinds = [['lab', 'hisOrderLab'], ['xray', 'hisOrderXray'], ['pha', 'orderBadge']].filter(([k, f]) => deps.featureOn(f) && (k !== 'pha' || deps.noteDrug))
  if (!kinds.length || !hisQueueEnabled() || state.date !== bkkDate()) {
    // say once why nothing is read: this is the first thing to check when no badge shows
    const why = !hisQueueEnabled() ? 'HIS_QUEUE_ENABLED ไม่ได้เปิดใน .env (หรือต่อ HIS ไม่ได้)' : !kinds.length ? 'สวิตช์ hisOrderLab / hisOrderXray / orderBadge ในหน้าตั้งค่ายังปิดอยู่ (หรือยังไม่ได้กดบันทึก)' : ''
    if (why && why !== orderStatus.idleWhy) { orderStatus.idleWhy = why; console.log('[his-orders] ยังไม่ได้อ่านรายการสั่ง: ' + why) }
    return
  }
  orderStatus.idleWhy = null
  const ocms = Object.keys(state.refs).filter(k => k.startsWith('o')).map(k => k.slice(1))
  const codeOf = (o) => state.refs[`o${o}`] || hnOcm.get(`x${o}`) || null
  try {
    // queues with no HIS registration number (hand-issued, SMR): found by HN among today's OPD records (asked again every 2 minutes, at most 30 a round)
    if (deps.headsWithHn) {
      const have = new Set(Object.entries(state.refs).filter(([k]) => k.startsWith('o')).map(([, v]) => v))
      let asked = 0
      for (const h of deps.headsWithHn()) {
        if (have.has(h.code) || asked >= 30) continue
        const last = hnOcm.get(`h${h.code}`) || 0
        if (Date.now() - last < 120_000) continue
        asked++; hnOcm.set(`h${h.code}`, Date.now())
        const key = String(h.hn).replace(/[\s/-]/g, '')
        for (const r of await findHisToday(h.hn)) if (String(r.hn || '').replace(/[\s/-]/g, '') === key && (!r.code || r.code === h.code)) { hnOcm.set(`x${r.ocmNum}`, h.code); if (!ocms.includes(r.ocmNum)) ocms.push(r.ocmNum) }
      }
      for (const k of hnOcm.keys()) if (k[0] === 'x' && !ocms.includes(k.slice(1))) ocms.push(k.slice(1))
    }
    for (const [kind] of kinds) {
      const now = Date.now()
      const todo = ocms.filter(o => now - (orderNoted.get(`${state.date}|${kind}|${o}`) || 0) > (orderNoted.has(`${state.date}|${kind}|${o}`) ? 60_000 : 0))
      if (!todo.length) continue
      const found = await (deps.fetchOrders || fetchOrderOcms)(kind, todo)
      orderStatus.seen = { ...(orderStatus.seen || {}), [kind]: found.size }
      for (const [o, codes] of found) {
        orderNoted.set(`${state.date}|${kind}|${o}`, Date.now())
        const code = codeOf(o)
        if (kind === 'pha') { if (code) deps.noteDrug(code, codes); continue }
        if (code && deps.noteOrder(code, kind, codes)) { orderStatus[kind]++; console.log(`[his-orders] คิว ${code} มีรายการสั่ง ${kind === 'xray' ? 'X-ray' : 'Lab'} ใน HIS: เพิ่มขั้นตอนให้แล้ว`) }
      }
    }
    // right + doctor names for the tickets that have none (asked again every 5 minutes, at most 40 a round)
    if (deps.noteInfo && deps.lacksInfo && deps.featureOn('orderBadge')) {
      const now = Date.now()
      const need = []
      for (const o of ocms) {
        const code = state.refs[`o${o}`]
        if (!code || !deps.lacksInfo(code) || now - (infoAsked.get(`${state.date}|${code}`) || 0) < 5 * 60_000) continue
        infoAsked.set(`${state.date}|${code}`, now); need.push(o)
        if (need.length >= 40) break
      }
      if (need.length) {
        const got = await fetchOcmInfo(need)
        for (const [o, v] of got) deps.noteInfo(state.refs[`o${o}`], v)
      }
    }
    // Lab results (orderBadge): green when every ordered test has a final result, red when one is outside its range; asked again every 30 s until then
    if (deps.noteResult && deps.featureOn('orderBadge')) {
      const now = Date.now()
      const wait = []
      for (const o of ocms) {
        const code = codeOf(o)
        const k = `${state.date}|${o}`
        if (!code || resultAsked.get(k) === 'final' || now - (resultAsked.get(k) || 0) < 30_000) continue
        const ordered = deps.labCodes ? deps.labCodes(code) : null
        if (!ordered) continue // no lab order known for this queue
        wait.push([o, code, ordered.length])
      }
      if (wait.length) {
        const rows = await (deps.fetchResults || fetchLabResults)(wait.map(w => w[0]))
        for (const [o, code, n] of wait) {
          const verdict = classifyLab(rows.get(o) || [], n)
          if (verdict) { resultAsked.set(`${state.date}|${o}`, 'final'); deps.noteResult(code, 'lab', verdict === 'bad' ? 'bad' : 'ok') } else resultAsked.set(`${state.date}|${o}`, now)
        }
      }
    }
    orderStatus.lastAt = Date.now(); orderStatus.lastError = null
    if (Date.now() - (orderStatus.sumAt || 0) > 60_000) { orderStatus.sumAt = Date.now(); console.log(`[his-orders] ทุก 1 นาที: ถามหา ${ocms.length} ใบลงทะเบียน (${kinds.map(([k]) => k).join('/')}) · เจอ ${JSON.stringify(orderStatus.seen || {})}`) }
  } catch (e) {
    pool = null
    const msg = String(e?.message || e).slice(0, 200)
    if (msg !== orderStatus.lastError) console.warn(`[his-orders] อ่านรายการสั่ง Lab/X-ray ไม่ได้: ${msg}`)
    orderStatus.lastError = msg
  }
}
