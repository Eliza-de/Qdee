import './env.js' // before anything reads process.env
import zlib from 'node:zlib'
import { APP_VERSION } from './version.js'
const STARTED_AT = Date.now()
import * as activityLog from './activityLog.js'
import * as chimes from './chimes.js'
import express from 'express'
import cors from 'cors'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { Server } from 'socket.io'
import * as store from './store.js'
import { trackTheme, saveTrackTheme, TRACK_THEME_IDS, trackVoiceRate, saveTrackVoiceRate, VOICE_RATES, trackStyle, saveTrackStyle, TRACK_STYLES, trackShow, saveTrackShow, trackOrder, trackItems, saveTrackLayout } from './trackTheme.js'
import * as displays from './displays.js'
import * as media from './media.js'
import * as printing from './printing.js'
import { publicTicket } from './publicTicket.js'
import { GUIDE_ONLY, guideVisitOf, guideSlipFor, markGuidePrinted, startHisQueue, hisQueueSaved, pollOnce, hisQueueEnabled, findHisToday, issueManual, hisQueueStatus, getStationMap, pendingStationMap, scheduleStationMap, ticketCodeForVn, ticketCodeForOcm,listStations, stationZones, getTriggers, saveTriggers, getStationPrinters, stationQueueId, stationGuideId, saveStationPrinters, getUserPrinters, saveUserPrinters, listUsers, doctorTicketCodes, getInsRules, saveInsRules, listInsurances, guideInfo, getInsMode, reserveEveries, getTicketPer, saveTicketPer, vnsOfTicket, hisVnLookup, fillPatientInfo, onPatientInfo, hnsWithId, pollOrders, drugOrdersOf } from './hisQueue.js'
import * as onlineSync from './onlineSync.js'
import * as lookupNorm from './lookupKey.js'
import * as voice from './voice.js'
import * as auth from './auth.js'
import { lookupHisUser, checkHisLogin, isHisDoctor, hisLoginEnabled } from './hisLogin.js'
import * as locations from './locations.js'
import * as routing from './routing.js'
import * as desktopApp from './desktopApp.js'
import { features, featureOn, saveFeatures, SCREEN_DEPT } from './features.js'

const PORT = process.env.PORT || 3000

const storageKind = await store.init() // 'sql' (database MediQ) or 'file' (JSON files)
console.log(`💾 เก็บข้อมูลคิวใน: ${storageKind === 'sql' ? 'SQL Server (' + process.env.MEDIQ_SQL_SERVER + '/' + (process.env.MEDIQ_SQL_DATABASE || 'MediQ') + ')' : 'ไฟล์ JSON ในโฟลเดอร์ data'}`)
await displays.initDisplays()
await routing.initRouting(store.getStorage())
await media.initMedia()
await printing.initPrinting()
await auth.initAuth()
store.getStorage().touch() // anything just taken over from the old JSON files is written to the database now
await onlineSync.initOnlineSync() // reports what patients may see to the online tracking site (only when ONLINE_SYNC_URL is set)
// first start only: the old STAFF_KEY (if set) becomes the first admin's password, and must be changed at first login
if (auth.ensureAdmin(process.env.STAFF_KEY || 'admin1234')) {
  console.log(`🔑 สร้างผู้ใช้แรกแล้ว: admin / ${process.env.STAFF_KEY ? '(ค่า STAFF_KEY)' : 'admin1234'} — ระบบจะบังคับเปลี่ยนรหัสผ่านเมื่อเข้าสู่ระบบครั้งแรก`)
}

const app = express()
// behind nginx on the same machine: TRUST_PROXY=1 makes req.ip the real address of the kiosk / PC (printers and HIS stations are matched by IP)
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1)
app.use(cors())
app.use(express.json())

const server = http.createServer(app)
const io = new Server(server, { cors: { origin: '*' } })

// ---------- helpers ----------
// a failed HIS lookup is logged and says why (a bare "error" told nobody anything)
function hisFindFailed (e) {
  console.warn('[his-find]', e?.message || e)
  throw store.httpError(500, 'ค้นหาใน HIS ไม่สำเร็จ: ' + String(e?.message || e || 'ไม่ทราบสาเหตุ').slice(0, 200))
}
// a part that this branch switched off (page ตั้งค่าห้อง → ฟีเจอร์เสริม) answers 409
const needFeature = (k, msg) => (req, res, next) => (featureOn(k) ? next() : res.status(409).json({ error: msg }))
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)

const printerOnline = (id) => (io.sockets.adapter.rooms.get(`printer:${id}`)?.size || 0) > 0

// Queue a print job for a printer and wake its agent
function queuePrint (ticket, printerId, reason, only = '') {
  const make = (o) => {
    const job = printing.createJob({ number: ticket.number, code: ticket.code, printerId, reason, reg: ticket.departmentId === store.REG_ID, only: o })
    io.to(`printer:${printerId}`).emit('print:job', { id: job.id })
    return job
  }
  // a printer with a second Windows printer for the guide slip (guideOwn): the queue slip and the guide slip are two jobs, each taken by its own browser of the
  // printer program. A guide slip is only for a queue that has a patient (HN); one that is not asked for stays a plain queue slip.
  const p = printing.getPrinter(printerId)
  if (!only && p?.guideOwn && ticket.hn && ['guide', 'both'].includes(p.slipMode)) {
    const first = p.slipMode === 'both' ? make('queue') : null
    const g = make('guide')
    return first || g
  }
  return make(only || (p?.guideOwn ? 'queue' : '')) // with its own guide printer the queue browser prints the queue slip only
}

// the doctor of a visit for the staff lists: the Qdee doctor named on it, else the one HIS_QUEUE_DOCTOR_MAP ties to the HIS doctor code, else the HIS code itself
function doctorLabelOf (f) {
  if (f.doctorName) return f.doctorName
  if (f.hisDoctorName) return f.hisDoctorName
  const code = String(f.hisDoctor || '').trim().toUpperCase()
  if (!code) return ''
  const pair = String(process.env.HIS_QUEUE_DOCTOR_MAP || '').split(',').map(p => p.split(':').map(y => y.trim())).find(p => p[0] && p[0].toUpperCase() === code)
  return (pair?.[1] && store.getDoctor(pair[1])?.name) || code
}
function staffTicket (t) {
  // regAt: when the visit was registered = the first step of the visit (this ticket may be a later step: cashier, pharmacy)
  return t && { ...publicTicket(t, { lean: true }), regAt: store.stepsOf(t.code).reduce((m, x) => Math.min(m, x.createdAt || m), t.createdAt), patientName: t.patientName, hn: t.hn, phone: t.phone, insName: (store.stepsOf(t.code).find(y => (y.stepIndex ?? 0) === 0) || t).insName || '', doctorLabel: doctorLabelOf(store.stepsOf(t.code).find(y => (y.stepIndex ?? 0) === 0) || t), recalls: t.recalls, group: t.group || null, groupName: routing.groupName(t.group), zone: t.zone || null, zoneName: routing.zoneName(t.zone), visits: t.visits || null, vns: vnsOfTicket(t.code), away: t.status === 'waiting' ? t.away || null : null, docAt: t.docAt || null, docBy: t.docBy || '', prepAt: t.prepAt || null, prepBy: t.prepBy || '', prepState: store.prepStateOf(t), prepDoneAt: t.prepDoneAt || null, hardDoneAt: t.hardDoneAt || null, readyAt: t.readyAt || null, scrAt: t.scrAt || null, scrDoneAt: t.scrDoneAt || null, scrCounter: t.scrCounter || '', scrLabel: t.scrCounter ? routing.labelOf(SCREEN_DEPT, t.scrCounter) : '', scrCalls: t.scrCalls || 0,
    drugWaitAt: t.drugWaitAt || null, drugKnown: t.drugKnown || null,
    hisDrug: featureOn('orderBadge') ? (t.hisDrug || store.hisDrugOf(t.code)) : null,
    orderResult: featureOn('orderBadge') ? store.orderResultOf(t.code) : null,
    orders: featureOn('orderBadge') ? store.orderStates(t.code) : null, // { lab, xray }: 'wait' | 'done'
    sibs: featureOn('mergeVisits') ? store.siblingsOf(t).map(x => ({ ...x, deptName: store.getDept(x.departmentId)?.name || x.departmentId })) : null, // the patient's other queues today
    mergedCount: t.mergedCount || 0, mergedWith: t.mergedWith || '',
    held: !!(t.hold && !t.holdRelAt && t.status === 'done'), phaPrep: !!t.phaPrep, phaDispense: featureOn('drugCheck') && t.departmentId === 'PHA' && !t.phaPrep && (t.journey || []).indexOf('PHA') < (t.stepIndex ?? 0), orderFrom: t.orderFrom || null, orderCodes: featureOn('orderBadge') ? store.orderCodesOf(t) : null }
}

// Sign-in + permission check for staff endpoints.
//   permission: one name, or an array (any of them);  deptOf(req): department id the request touches, for per-department users
function guard (permission, deptOf) {
  const anyOf = permission ? [].concat(permission) : []
  return (req, res, next) => {
    const user = auth.userFromRequest(req)
    if (!user) return res.status(401).json({ error: 'ต้องเข้าสู่ระบบเจ้าหน้าที่' })
    if (user.mustChangePassword) return res.status(403).json({ error: 'ต้องเปลี่ยนรหัสผ่านก่อนใช้งาน', code: 'must_change_password' })
    if (anyOf.length && !anyOf.some(p => auth.can(user, p))) return res.status(403).json({ error: 'ไม่มีสิทธิ์ทำรายการนี้' })
    const dept = deptOf?.(req)
    if (dept && !auth.canDept(user, dept)) return res.status(403).json({ error: 'ไม่มีสิทธิ์ในแผนกนี้' })
    req.user = user
    if (req.method !== 'GET') {
      const path = req.originalUrl.split('?')[0]
      // the ticket as it was before the action (a step closed by "done" is the one that was open), and what the answer says: for the "by whom" report
      const t0 = req.params?.id ? store.findTicket(req.params.id) : null
      const before = t0 && { number: t0.number, code: t0.code, d: t0.departmentId, s: t0.stepIndex ?? 0, k: t0.counter || '' }
      let out
      const sendJson = res.json.bind(res)
      res.json = (body) => { out = body; return sendJson(body) }
      res.on('finish', () => {
        auth.audit(user.id, 'request', { method: req.method, path, status: res.statusCode })
        if (res.statusCode < 400) { try { const e = activityLog.fromRequest(user, req, path, before, out); if (e) activityLog.record(e) } catch { /* never stop the queue for the log */ } }
      })
    }
    next()
  }
}
const deptOfTicket = (req) => store.findTicket(req.params.id)?.departmentId

// A doctor who signed in with the HIS list (user type DTR) only sees and calls their own patients: the queues whose HIS order names the same
// doctor code as their user code (OcmDtrCod), or that asked for the Qdee doctor set on their account.
// Also read from HIS each time (the order's OcmDtrCod = the user code), so queues issued before this update and accounts made earlier count too.
async function doctorScope (u) {
  if (!u || u.role !== 'staff') return null
  let doctor = !!u.isDoctor
  if (!doctor && hisLoginEnabled()) { try { doctor = await isHisDoctor(u.id) } catch { /* HIS not reachable: the flag the account has */ } }
  if (!doctor) return null
  let codes = new Set()
  try { codes = await doctorTicketCodes(u.id) } catch (e) { console.warn('[doctor-view] cannot read the doctor\'s registrations from HIS:', String(e?.message || e).slice(0, 200)) }
  const code = String(u.id).toUpperCase()
  return { has: (t) => !!t && (codes.has(t.code) || (!!t.hisDoctor && t.hisDoctor === code) || (!!t.doctorId && t.doctorId === u.doctorId)) }
}
// a doctor's call / status change on someone else's ticket is refused
const ownTicketOnly = wrap(async (req, res, next) => {
  const scope = await doctorScope(auth.userFromRequest(req))
  if (scope && !scope.has(store.findTicket(req.params.id))) return res.status(403).json({ error: 'แพทย์เรียกได้เฉพาะคนไข้ของตัวเอง' })
  next()
})


function snapshot () {
  return {
    serving: store.nowServing().map(t => publicTicket(t, { lean: true })), // lean: the screens need no place in line / waiting time / room board
    recent: store.recentCalls(40).map(t => publicTicket(t, { lean: true })), // long enough that a filtered display still has a list
    waiting: Object.fromEntries(store.DEPARTMENTS.map(d => [d.id, store.waitingList(d.id).length])),
    waitingTickets: store.waitingList().map(t => ({ d: t.departmentId, g: t.group || null, z: t.zone || null })), // for screens that show one group / zone only
    preparing: featureOn('pharmacyPrep') ? store.preparingList().map(t => ({ number: t.number, d: t.departmentId, g: t.group || null, z: t.zone || null, at: t.prepAt, hard: store.prepStateOf(t) === 'hard' })) : [], // visits whose drugs are being prepared (queue numbers only)
    screening: featureOn('screening') ? store.screeningList().map(t => ({ number: t.number, d: t.departmentId, g: t.group || null, z: t.zone || null, room: routing.labelOf(SCREEN_DEPT, t.scrCounter), floor: routing.floorOf(SCREEN_DEPT, t.scrCounter) || '', at: t.scrAt })) : [], // visits called to history taking / blood pressure
    updatedAt: Date.now()
  }
}

// Push fresh state to everyone + targeted updates to each tracked ticket room
// lang = the language(s) the staff chose for the call-out: 'th', 'en' or 'both' (Thai, then English)
const callLang = (v) => (['th', 'en', 'both'].includes(v) ? v : 'th')
function broadcast (event, ticket, lang = 'th', spoken = false) {
  io.emit('queue:update', snapshot())
  if ((event === 'called' || spoken) && ticket) io.emit('queue:called', { ...publicTicket(ticket), lang })
  // every waiting ticket's position may have changed -> notify its room
  // (only the tickets somebody is watching: building every waiting ticket for every event grew with the square of the queue)
  const watched = io.sockets.adapter.rooms
  store.waitingList().forEach(t => { if (watched.has(`ticket:${t.code}`)) io.to(`ticket:${t.code}`).emit('ticket:update', publicTicket(t)) })
  // the visit may have moved on to its next step -> send the latest one, not the step just finished
  if (ticket) io.to(`ticket:${ticket.code}`).emit('ticket:update', publicTicket(store.findTicket(ticket.code) || ticket))
  io.to('staff').emit('staff:update')
}

// ---------- public API ----------
app.get('/api/version', (req, res) => res.json({ version: APP_VERSION, startedAt: STARTED_AT }))
app.get('/api/health', (req, res) => res.json({ ok: true, time: Date.now(), storage: store.storageStatus(), onlineSync: onlineSync.onlineSyncStatus() }))

app.get('/api/departments', (req, res) => {
  // waitingByZone: the waiting count of each zone (medical-records kiosks show their own floor's queue)
  res.json(store.DEPARTMENTS.map(d => ({ ...d, waiting: store.waitingList(d.id).length, waitingByZone: store.waitingList(d.id).reduce((m, t) => { if (t.zone) m[t.zone] = (m[t.zone] || 0) + 1; return m }, {}), spoken: d.counters.map(c => routing.labelOf(d.id, c)) }))) // spoken: the room names as they are read out
})

app.get('/api/priorities', (req, res) => res.json(store.PRIORITIES))

// Kiosk / online booking: take a ticket
// The kiosk may only issue a number when its slip can be printed: the printer point on its PC must be running. (No printer for this kiosk at all, or one
// on "by hand", = no slip to wait for: the number is issued and the patient follows it on the phone.) Returns the problem as text, or '' when it is ready.
function kioskProblem (req, body = {}) {
  const p = printing.printerForKiosk({ ip: printing.clientIp(req), zone: body.zone, group: body.group, registration: (body.departmentId || store.REG_ID) === store.REG_ID })
  if (!p) return ''
  if (!printerOnline(p.id)) return `เครื่องพิมพ์ ${p.name} ยังไม่พร้อม (โปรแกรมจุดพิมพ์ยังไม่เปิดที่เครื่องนี้) จึงยังออกบัตรคิวไม่ได้ กรุณาแจ้งเจ้าหน้าที่`
  if (printing.busy(p.id)) return 'กำลังพิมพ์บัตรคิวใบก่อนหน้า กรุณารอสักครู่'
  return ''
}
// the kiosk page asks this to show "printer not ready" before anybody taps
app.get('/api/kiosk/ready', (req, res) => { const problem = kioskProblem(req, { zone: String(req.query.zone || '') || undefined }); res.json({ ready: !problem, reason: problem }) })
app.post('/api/tickets', wrap((req, res) => {
  // from a kiosk: no number while the printer is not ready, and a second tap waits until the slip of the first one is printed
  if (req.body?.source === 'kiosk') {
    const problem = kioskProblem(req, req.body)
    if (problem) throw store.httpError(503, problem)
  }
  const { reserve, ...body } = req.body || {} // kept numbers are only for the queues the HIS issues by the patient's right
  const t = store.createTicket(body)
  broadcast('created', t)
  // only the kiosk prints (an online booking from a phone must not print a slip at the hospital)
  let print = null
  if (req.body?.source === 'kiosk') {
    const printer = printing.printerForKiosk({ ip: printing.clientIp(req), zone: t.zone, group: t.group, registration: t.departmentId === store.REG_ID })
    if (printer) {
      const job = queuePrint(t, printer.id, 'new')
      print = { printerName: printer.name, online: printerOnline(printer.id), jobId: job.id }
    }
  }
  res.status(201).json({ ...publicTicket(t), print })
}))

// Online tracking by code, ticket number or id
app.get('/api/tickets/:key', (req, res) => {
  const t = store.findTicket(req.params.key)
  if (!t) return res.status(404).json({ error: 'ไม่พบคิว' })
  res.json(publicTicket(t))
})

// Finding one's queue without the slip: HN or ID card number of today's registration. Answers only the queue numbers and their tracking codes; a few
// tries per address per minute, so numbers cannot be run through.
const lookupTries = new Map()
setInterval(() => { const now = Date.now(); for (const [k, v] of lookupTries) if (v.reset < now) lookupTries.delete(k) }, 60_000).unref()
app.post('/api/lookup', (req, res) => {
  const ip = req.ip || ''
  const h = lookupTries.get(ip)
  if (h && h.reset > Date.now() && ++h.count > 10) return res.status(429).json({ error: 'ค้นหาถี่เกินไป กรุณารอสักครู่' })
  if (!h || h.reset <= Date.now()) lookupTries.set(ip, { count: 1, reset: Date.now() + 60_000 })
  const typed = String(req.body?.id || '').slice(0, 30)
  const id = lookupNorm.normId(typed)
  const hn = id ? null : lookupNorm.normHn(typed)
  if (!id && !hn) return res.status(400).json({ error: 'กรุณากรอกรหัสบนบัตรคิว HN (เช่น 6097/69) หรือเลขบัตรประชาชน 13 หลัก' })
  const byId = id ? new Set(hnsWithId(id)) : null
  const { heads } = store.visitHeads()
  const found = heads.filter(t => t.hn && (byId ? byId.has(String(t.hn).trim()) : lookupNorm.normHn(t.hn) === hn)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 5)
  if (!found.length) return res.status(404).json({ error: 'ไม่พบคิวของวันนี้ กรุณาตรวจสอบรหัสบนบัตรคิว HN หรือเลขบัตรประชาชน' })
  res.json({ tickets: found.map(t => ({ code: t.code, number: t.number, departmentName: store.getDept(t.departmentId)?.name || t.departmentId, status: t.status })) })
})

// TV display board
app.get('/api/display', (req, res) => res.json(snapshot()))

// ----- offline call-out voice: clips + how to put them together (no personal data in any of it) -----
// the code of this hospital / branch (ONLINE_SYNC_SITE): the tracking link on a slip carries it, so the online site knows which hospital the queue is from
app.get('/api/hospital', (req, res) => res.json({ code: onlineSync.siteCode() }))
app.get('/api/voice/status', (req, res) => res.json(voice.status()))
app.get('/api/voice/settings', (req, res) => res.json({ ...voice.getSettings(), customChimes: chimes.customList() }))
app.put('/api/staff/voice/settings', guard('master.manage'), wrap((req, res) => {
  const body = { ...(req.body || {}) }
  const id = Math.round(Number(body.chime))
  if (id > 10 && !chimes.hasChime(id)) body.chime = 1 // that sound of the hospital's own is gone
  const s = voice.saveSettings(body)
  io.emit('voice:update')
  res.json({ ...s, customChimes: chimes.customList() })
}))
// the sound before a call: 1-10 are built into the pages; the hospital uploads its own (.wav .mp3 .ogg .m4a, up to 1 MB each), numbered from 11
app.use('/api/voice/chimes', express.static(chimes.CHIME_DIR, { index: false, maxAge: 0, setHeaders: (res) => { res.setHeader('X-Content-Type-Options', 'nosniff') } }))
app.put('/api/staff/voice/chime-file', guard('master.manage'), express.raw({ type: () => true, limit: chimes.MAX_BYTES }), wrap((req, res) => {
  const added = chimes.saveCustom(req.body, req.query.ext, req.query.name)
  io.emit('voice:update')
  res.json({ added, customChimes: chimes.customList() })
}))
app.delete('/api/staff/voice/chime-file', guard('master.manage'), wrap((req, res) => {
  const id = Math.round(Number(req.query.id))
  chimes.removeCustom(id)
  if (voice.getSettings().chime === id) voice.saveSettings({ ...voice.getSettings(), chime: 1 })
  io.emit('voice:update')
  res.json({ customChimes: chimes.customList(), chime: voice.getSettings().chime })
}))
app.get('/api/voice/words', (req, res) => res.json(voice.ROOM_WORDS.map(([th, en]) => ({ th, en })))) // the words a room name may use (each has a recorded clip)
app.get('/api/voice/place', (req, res) => { // the room of a call, for the patient's tracking page
  const counter = String(req.query.counter || '').slice(0, 40)
  res.json(voice.placePlan({ counter, departmentId: String(req.query.dept || '').slice(0, 10) }))
})
app.get('/api/voice/plan', (req, res) => {
  const { number, counter, dept } = req.query
  if (!/^[A-Za-z0-9]{1,10}$/.test(String(number)) || !counter || String(counter).length > 40) return res.status(400).json({ error: 'invalid request' })
  const lang = req.query.lang === 'en' ? 'en' : 'th'
  // the stored room name may start with its floor / patient group ("เงินสด ห้องตรวจ 1"): the call-out says the plain name ("ห้องตรวจ 1"), which is what the recorded clips have
  const spoken = routing.labelOf(String(dept), String(counter))
  res.json(voice.plan({ number, counter: spoken, departmentId: dept, lang, deptNameEn: store.getDept(String(dept))?.nameEn || '' }) || { available: false })
})
// the kiosk asks whether the slip it just asked for has come out (status only)
app.get('/api/printing/jobs/:id', (req, res) => { const s = printing.jobStatus(req.params.id); if (!s) return res.status(404).json({ error: 'ไม่พบงานพิมพ์' }); res.json(s) })
app.use('/api/voice/files', express.static(voice.CLIP_DIR, { index: false, maxAge: '1d' }))

// ----- printing -----
app.get('/api/whoami', (req, res) => res.json({ ip: printing.clientIp(req) }))
// The printer station on each PC keeps its own script up to date from here: it asks for the hash and downloads the file only when it is not the one it has.
// The file is agent\printer-tray.ps1 next to the server folder (kiosk\printer-tray.ps1 in the source tree).
const trayFile = () => [path.resolve('../agent/printer-tray.ps1'), path.resolve('../kiosk/printer-tray.ps1')].find(f => fs.existsSync(f))
app.get('/api/agent/printer-tray/version', (req, res) => {
  const f = trayFile()
  if (!f) return res.status(404).json({ error: 'ไม่มีไฟล์โปรแกรมพิมพ์บนเซิร์ฟเวอร์' })
  res.json({ hash: crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').toUpperCase() })
})
// the same for the printer program that needs no PowerShell (Qdee-Printer.exe, in agent\ next to the server folder): it takes a new build of itself when its hash differs
const trayExe = () => [path.resolve('../agent/Qdee-Printer.exe'), path.resolve('../kiosk/release/Qdee-Printer.exe')].find(f => fs.existsSync(f))
app.get('/api/agent/printer-exe/version', (req, res) => {
  const f = trayExe()
  if (!f) return res.status(404).json({ error: 'ไม่มีไฟล์โปรแกรมพิมพ์บนเซิร์ฟเวอร์' })
  const x = trayExeInfo()
  res.json({ hash: x.hash, version: x.version })
})
// the printer program the server hands out: its hash and its version (written in the file as "QDEE-PRINTER-VERSION:<n>"; '' = a build from before versions)
let trayExeCache = { key: '', hash: '', version: '' }
function trayExeInfo () {
  const f = trayExe()
  if (!f) return { hash: '', version: '' }
  const st = fs.statSync(f)
  const key = `${f}|${st.size}|${st.mtimeMs}`
  if (trayExeCache.key !== key) {
    const buf = fs.readFileSync(f)
    // the text is UTF-16 in the file and may start at an odd byte: both alignments are read
    const re = /QDEE-PRINTER-VERSION:([0-9.]{3,20})/
    const m = buf.toString('utf16le').match(re) || buf.subarray(1).toString('utf16le').match(re) || buf.toString('latin1').match(re)
    trayExeCache = { key, hash: crypto.createHash('sha256').update(buf).digest('hex').toUpperCase(), version: m ? m[1] : '' }
  }
  return trayExeCache
}
// what each printer station last said it runs (the station page passes on what the printer program told it): printer id -> { version, hash, at }
const stationAgents = new Map()
const guideAgents = new Map() // printer id -> when its guide browser last asked for work
const guideAgentOn = (id) => Date.now() - (guideAgents.get(id) || 0) < 30000
// the printers page: each printer's program version, and whether it is the file this server hands out
const withAgents = (view) => {
  const latest = trayExeInfo()
  return {
    ...view,
    agentLatest: latest.version || '',
    printers: view.printers.map(p => {
      const a = stationAgents.get(p.id)
      const guideOn = p.guideOwn ? { guideOnline: guideAgentOn(p.id) } : {}
      if (!a) return { ...p, ...guideOn }
      return { ...p, ...guideOn, agent: { version: a.version, current: !!(a.hash && latest.hash && latest.hash.startsWith(a.hash)), at: a.at } }
    })
  }
}
app.get('/api/agent/printer-exe', (req, res) => {
  const f = trayExe()
  if (!f) return res.sendStatus(404)
  res.type('application/octet-stream').send(fs.readFileSync(f))
})
app.get('/api/agent/printer-tray.ps1', (req, res) => {
  const f = trayFile()
  if (!f) return res.sendStatus(404)
  res.type('text/plain').send(fs.readFileSync(f))
})

// printer agent (the PC beside the printer): list pending, claim, report result. These payloads are not behind a sign-in, so the only
// patient data in them is what is printed on the slip: the HN and a masked name (PDPA) - never the full name.
const maskPart = (s) => { const c = Array.from(String(s)); return c.length <= 2 ? c.join('') + 'xxx' : c.slice(0, 2).join('') + 'xxx' }
const TITLE = /^(?:.*\.|mr|mrs|miss|ms|นาย|นาง|นางสาว|เด็กชาย|เด็กหญิง|ด\.ช\.|ด\.ญ\.)$/i
function maskedName (full) {
  const words = String(full || '').trim().split(/\s+/).filter(Boolean)
  const title = words.length > 1 && TITLE.test(words[0]) ? words.shift() : ''
  return [title, ...words.map(maskPart)].filter(Boolean).join(' ')
}
// all the visits of a queue that has more than one ("one queue per HN"): "2 Visit: อายุรกรรม (VN 6900001), ตา (VN 6900002)"; '' for one visit
const visitsText = (t) => (t?.visits?.length > 1 ? `${t.visits.length} Visit: ${t.visits.map(v => `${v.name || v.station}${v.vn ? ` (VN ${v.vn})` : ''}`).join(', ')}` : '')
const slipLabel = (code) => { const t = store.findTicket(code); return t ? { hn: String(t.hn || '').replace(/\s+/g, ' ').trim(), name: maskedName(t.patientName), visits: visitsText(t), changed: t.stationChange?.toCode === t.code ? `${t.stationChange.reason === 'ins' ? 'เปลี่ยนสิทธิ์' : 'เปลี่ยนสถานี'} (เดิม ${t.stationChange.fromNumber})` : '' } : null }
// A guide slip (a layout with data fields of its own, see frontend slipLayout.js) prints the full name, the right, the age, the station and the VN, as the
// hospital's own paper slip did. Given only to a printer whose layout has such fields, and only with its pending jobs. Right / age / station come from the HIS
// when the queue is issued and are kept in memory (lost at a restart: a reprint after it has the rest of the slip without them).
const slipInfoOf = new Map()
const hasFields = (l) => !!l?.blocks?.some(b => b.show !== false && /^f(?:[1-9]|[1-3]\d|40)$/.test(String(b.k)))
// a printer set to print the guide slip: its own layout, or (never saved) the hospital's form, which prints the patient's data too
const wantsGuide = (p) => !!((p?.slip?.on && hasFields(p.slip)) || ['guide', 'both'].includes(p?.slipMode))
const guideLabel = (code) => { const t = store.findTicket(code); return t ? { fullName: String(t.patientName || '').replace(/\s+/g, ' ').trim(), hnRaw: String(t.hn || '').trim(), ...(slipInfoOf.get(code) || {}) } : {} }
// The printer station's own window (no sign-in, like the rest of what the station calls): the patient group it prints by itself, automatic or by hand, and
// today's queues to print by hand. A manual print goes to this printer only and only for a queue of today.
// Does what was typed name this HN? The HIS keeps an HN as groups of digits (year and running number, e.g. "66    55"); staff type it as HN/year ("55/66"),
// the other way round, with any separator, or only the running number. The groups are compared as numbers (leading zeros dropped), in any order.
const digitGroups = (s) => (String(s || '').match(/\d+/g) || []).map(x => x.replace(/^0+(?=\d)/, ''))
function hnMatches (typed, hn) {
  const a = digitGroups(typed); const b = digitGroups(hn)
  if (!a.length || !b.length || /[a-zก-๙]/i.test(String(typed))) return false // letters = a queue number (A12), not an HN
  if (a.length === 1) return b.includes(a[0]) || b.join('') === a[0] || [...b].reverse().join('') === a[0]
  if (a.length === b.length) return [...a].sort().join('/') === [...b].sort().join('/')
  return b.length === 1 && (a.join('') === b[0] || [...a].reverse().join('') === b[0])
}
const stationView = (p) => ({ id: p.id, name: p.name, enabled: p.enabled, group: p.group || '', zone: p.zone || '', auto: p.auto !== false, locked: !!p.locked, kind: p.kind || '' })
app.get('/api/printers/:id/station', (req, res) => {
  const p = printing.getPrinter(req.params.id)
  if (!p) return res.status(404).json({ error: 'ไม่พบเครื่องพิมพ์' })
  const cfg = routing.routingConfig()
  const reg = p.kind === 'reg'
  const visits = store.todayVisits().filter(t => (t.departmentId === store.REG_ID) === reg && (!p.group || !t.group || t.group === p.group) && (!p.zone || t.zone === p.zone || printZoneOf.get(t.code) === p.zone)).slice(0, 60) // also the queues registered in this zone that a right rule sent to another one
  const printed = printing.printedCodes(p.id)
  const failed = printing.failedCodes(p.id)
  // ?q= : find a queue of today to print again, by its number, its VN or by the HN (typed as HN/year, e.g. 55/66, or just the HN's number). Every queue of today of this
  // kind is searched, whatever the group / zone of this printer. What comes back is what the slip shows: the HN and a masked name.
  const q = String(req.query.q || '').trim().slice(0, 30)
  const row = (t) => ({ number: t.number, code: t.code, vn: vnsOfTicket(t.code).join(', '), zone: t.zone || '', zoneName: routing.zoneName(t.zone) || '', group: t.group || '', createdAt: t.createdAt, status: t.status, printedAt: failed.has(t.code) ? null : (printed.get(t.code) || null), failed: failed.get(t.code) || null, ...slipLabel(t.code) })
  if (q) {
    const ql = q.toLowerCase()
    // a VN: typed whole or its last digits (at least 3), without spaces
    const qv = q.replace(/\s+/g, '')
    const vnHit = (t) => /^\d{3,}$/.test(qv) && vnsOfTicket(t.code).some(v => v.replace(/\s+/g, '').endsWith(qv))
    // digits that are the end of a VN of today: those queues only (the same digits also end a queue number or are some HN, which is not what was meant)
    const ofKind = store.todayVisits().filter(t => (t.departmentId === store.REG_ID) === reg)
    // + the registrations the HIS holds under that VN now (see hisVnLookup): the queue issued under an earlier (reserved) VN of an appointment is found too
    const hv = hisVnLookup(qv)
    const hvCodes = new Set(hv.map(h => h.code).filter(Boolean))
    const byVn = [...new Set([...ofKind.filter(vnHit), ...ofKind.filter(t => hvCodes.has(t.code))])]
    const found = (byVn.length ? byVn : ofKind.filter(t => String(t.number).toLowerCase().includes(ql) || hnMatches(q, t.hn))).slice(0, 30)
    // a VN registered in the HIS that has no queue (of this kind): say why, instead of "not found"
    const notes = hv.filter(h => !h.code).map(h => `VN ${h.vn} ลงทะเบียนใน HIS แล้ว (สถานี ${h.station || '-'}) แต่ยังไม่มีคิว: ${h.why}`)
    return res.json({ q, found: found.map(row), notes })
  }
  res.json({
    printer: stationView(p),
    groups: cfg.groups.filter(g => g.id).map(g => ({ id: g.id, name: g.name })),
    zones: cfg.zones.filter(z => z.id && (z.kind === 'reg') === reg).map(z => ({ id: z.id, name: z.name, groups: z.groups || [] })), // the exam zones; the window lists those of the chosen group
    queues: visits.map(row)
  })
})
app.put('/api/printers/:id/station', wrap((req, res) => {
  const { group, zone, auto, locked, kind } = req.body || {}
  const cfg = routing.routingConfig()
  const reg = (kind !== undefined ? kind : printing.getPrinter(req.params.id)?.kind) === 'reg'
  if (group && !cfg.groups.some(g => g.id === group)) throw store.httpError(400, 'ไม่พบกลุ่มผู้ป่วยนี้')
  if (zone && !cfg.zones.some(z => z.id === zone && (z.kind === 'reg') === reg)) throw store.httpError(400, reg ? 'ไม่พบชั้นนี้' : 'ไม่พบโซนนี้')
  res.json(stationView(printing.setStation(req.params.id, { group, zone, auto, locked, kind })))
}))
// the print point issues a queue by hand: look the visit up in HIS (HN / VN of today), then issue it and print the slip on THIS printer. Names are masked, as on the slip.
app.get('/api/printers/:id/his-find', needFeature('manualIssue', 'สาขานี้ปิดปุ่มออกคิวเองไว้'), wrap(async (req, res) => {
  if (!printing.getPrinter(req.params.id)) throw store.httpError(404, 'ไม่พบเครื่องพิมพ์')
  if (!hisQueueEnabled()) throw store.httpError(503, 'ยังไม่ได้เปิดการเชื่อมต่อ HIS')
  const rows = await findHisToday(String(req.query.q || '').slice(0, 30)).catch(hisFindFailed)
  res.json({ rows: rows.map(r => ({ ...r, patientName: maskedName(r.patientName) })) })
}))
app.post('/api/printers/:id/his-issue', needFeature('manualIssue', 'สาขานี้ปิดปุ่มออกคิวเองไว้'), wrap(async (req, res) => {
  const p = printing.getPrinter(req.params.id)
  if (!p) throw store.httpError(404, 'ไม่พบเครื่องพิมพ์')
  if (!p.enabled) throw store.httpError(409, 'เครื่องพิมพ์นี้ถูกปิดใช้งาน')
  if (!hisQueueEnabled()) throw store.httpError(503, 'ยังไม่ได้เปิดการเชื่อมต่อ HIS')
  const row = await issueManual(String(req.body?.ocmNum || ''), 'printer:' + p.id)
  await pollHisNow()
  const code = ticketCodeForOcm(row.ocmNum)
  const t = code && store.findTicket(code)
  if (!t) throw store.httpError(409, 'รับเรื่องแล้ว แต่ยังออกคิวไม่ได้ (ตรวจการจับคู่สถานี) ระบบจะลองใหม่ทุกรอบ')
  const printed = !printing.hasNewJob(p.id, t.code)
  if (printed) queuePrint(t, p.id, 'new')
  auth.audit('printer:' + p.id, 'queue.manual-issue', { number: t.number, code: t.code, hn: row.hn, vn: row.visitNum, printer: p.id, ip: printing.clientIp(req) })
  io.to('staff').emit('printing:update')
  res.json({ ok: true, number: t.number, code: t.code, printed: true, hn: row.hn })
}))
app.post('/api/printers/:id/print', wrap((req, res) => {
  const p = printing.getPrinter(req.params.id)
  if (!p) throw store.httpError(404, 'ไม่พบเครื่องพิมพ์')
  if (!p.enabled) throw store.httpError(409, 'เครื่องพิมพ์นี้ถูกปิดใช้งาน')
  const t = store.findTicket(String(req.body?.number || ''))
  if (!t) throw store.httpError(404, 'ไม่พบหมายเลขคิวนี้ (ดูย้อนหลังได้เฉพาะวันนี้)')
  const job = queuePrint(t, p.id, 'reprint')
  io.to('staff').emit('printing:update')
  res.status(201).json({ id: job.id, number: t.number })
}))

// the list the printer Setup program offers to pick from (names and places only)
app.get('/api/printers', (req, res) => res.json(printing.adminView(printerOnline).printers.filter(p => p.enabled).map(({ id, name, location, online, kind }) => ({ id, name, location, online, kind: kind || '' }))))
app.get('/api/printers/:id/pending', async (req, res) => {
  if (!printing.getPrinter(req.params.id)) return res.status(404).json({ error: 'ไม่พบเครื่องพิมพ์' })
  const p = printing.getPrinter(req.params.id)
  // the printer program on that PC: its version and the start of its file's hash (sent only by the station window it started)
  const tv = String(req.query.tv || '').slice(0, 20); const th = String(req.query.th || '').toUpperCase().slice(0, 64)
  if (/^[0-9.]{1,20}$/.test(tv) || /^[0-9A-F]{8,64}$/.test(th)) stationAgents.set(p.id, { version: /^[0-9.]{1,20}$/.test(tv) ? tv : '', hash: /^[0-9A-F]{8,64}$/.test(th) ? th : '', at: Date.now() })
  else if (req.query.agent === '1' && !stationAgents.has(p.id)) stationAgents.set(p.id, { version: '', hash: '', at: Date.now() }) // a station of an older printer program
  const printerGuide = wantsGuide(p)
  // the second browser of the printer program (?role=guide) takes the guide slips only, the first one everything else (when the printer has its own guide printer)
  const guideRole = req.query.role === 'guide'
  if (guideRole) guideAgents.set(p.id, Date.now())
  const jobs = []
  for (const j of printing.pendingFor(req.params.id)) {
    const isGuide = j.only === 'guide' || !!j.guideOnly
    if (guideRole ? !(p.guideOwn && isGuide) : (p.guideOwn && isGuide)) continue
    const guide = j.only === 'guide' ? true : j.only === 'queue' ? false : printerGuide // a job made for a zone's own guide / queue printer says which slip it is
    // a guide slip with no queue: its data is in memory only (gone after a restart: such a job is left to expire rather than print an empty slip)
    if (j.guideOnly) {
      const kept = guideOnlyData.get(j.id)
      if (!kept) continue
      const label = { ...kept }
      if (label.hnRaw) { try { Object.assign(label, await guideInfo(label.hnRaw, label.vn || '')) } catch { /* the HIS is not reachable: what is kept is printed */ } }
      jobs.push({ ...j, label })
      continue
    }
    const label = { ...slipLabel(j.code), ...(guide ? guideLabel(j.code) : {}) }
    // a guide slip: the patient's data read from the HIS now (birth date, ID, counter, doctor, right...); what was kept when the queue was issued if the HIS cannot answer
    // the queue's own visit (a patient with two visits opened today has two VNs: each slip prints its own one, or both on the one queue of "one queue per HN")
    const vns = vnsOfTicket(j.code)
    if (guide && label.hnRaw) { try { Object.assign(label, await guideInfo(label.hnRaw, vns[0] || label.vn || '')) } catch { /* the HIS is not reachable: what is kept is printed */ } }
    if (guide && vns.length) label.vn = vns.join(', ')
    jobs.push({ ...j, label })
  }
  res.json({ printer: p, jobs })
})
app.post('/api/printers/:id/jobs/:jobId/claim', wrap((req, res) => res.json(printing.claim(req.params.id, req.params.jobId))))
app.post('/api/printers/:id/jobs/:jobId/complete', wrap((req, res) => {
  const job = printing.complete(req.params.id, req.params.jobId, req.body)
  io.to('staff').emit('printing:update')
  res.json(job)
}))

app.get('/api/staff/printing', guard(['queue.call', 'master.manage']), (req, res) => res.json(withAgents(printing.adminView(printerOnline))))
app.get('/api/staff/his-routing', guard(['queue.call', 'master.manage']), (req, res) => res.json({ routed: hisRouted, routeIpError: hisQueueStatus().routeIpError }))
app.put('/api/staff/printers/:id', guard('master.manage'), wrap((req, res) => {
  printing.savePrinter(req.params.id, req.body)
  res.json(printing.adminView(printerOnline))
}))
app.delete('/api/staff/printers/:id', guard('master.manage'), wrap((req, res) => {
  printing.removePrinter(req.params.id)
  res.json(printing.adminView(printerOnline))
}))
// "where would this queue print?": the same choice the server makes for a queue of the HIS, with the saved rules (nothing is printed)
app.post('/api/staff/printing/test', guard('master.manage'), wrap((req, res) => {
  const { trigger = 'NRS', station = '', uid = '', ip = '', zone = '', group = '', locationId = '' } = req.body || {}
  const { printer, via } = printing.printerForHisVia({ ip, zone, group, forcedId: process.env.HIS_QUEUE_PRINTER, trigger, stationPrinterId: stationQueueId(station), userPrinterId: getUserPrinters()[String(uid).toUpperCase()], locationPrinterId: locationId ? locations.getLocation(String(locationId))?.printerId : locations.printerIdForUid(uid) })
  res.json({ printerId: printer?.id || null, printerName: printer?.name || null, online: printer ? printerOnline(printer.id) : false, via })
}))
app.put('/api/staff/printing/routing', guard('master.manage'), wrap((req, res) => {
  printing.saveRouting(req.body)
  res.json(printing.adminView(printerOnline))
}))
app.post('/api/staff/printing/reprint', guard('queue.call'), wrap((req, res) => {
  const t = store.findTicket(String(req.body?.number || ''))
  if (!t) throw store.httpError(404, 'ไม่พบหมายเลขคิวนี้ (ดูย้อนหลังได้เฉพาะวันนี้)')
  const printer = printing.getPrinter(req.body?.printerId)
  if (!printer) throw store.httpError(400, 'กรุณาเลือกเครื่องพิมพ์')
  queuePrint(t, printer.id, 'reprint')
  io.to('staff').emit('printing:update')
  res.json(printing.adminView(printerOnline))
}))

// Doctors (master data) and today's room assignments (read: public, write: staff)
app.get('/api/doctors', (req, res) => res.json(store.DOCTORS))
app.get('/api/assignments', (req, res) => res.json(store.assignments()))
app.put('/api/staff/doctors/:id', guard('master.manage'), wrap((req, res) => {
  const d = store.saveDoctor(req.params.id, req.body)
  io.emit('doctors:update')
  res.json(d)
}))
app.delete('/api/staff/doctors/:id', guard('master.manage'), wrap((req, res) => {
  store.removeDoctor(req.params.id)
  io.emit('doctors:update')
  io.emit('assignments:update')
  res.json({ ok: true })
}))
app.put('/api/staff/assignments', guard('doctor.assign', req => req.body?.departmentId), wrap((req, res) => {
  const { departmentId, counter, doctorId } = req.body || {}
  const a = store.assignDoctor(departmentId, counter, doctorId || null)
  io.emit('assignments:update')
  io.to('staff').emit('staff:update')
  res.json(a)
}))

// Master data: departments and their rooms (read: GET /api/departments, write: staff)
app.put('/api/staff/departments/:id', guard('master.manage'), wrap((req, res) => {
  const d = store.saveDepartment(req.params.id, req.body)
  io.emit('departments:update')
  res.json(d)
}))
// Patient groups, zones and which counter serves which (read: public, write: staff)
// rev = a stamp of the setup (zones, groups, destinations, rooms). A page sends back the rev it loaded: when somebody else saved in between, the save is refused
// (409, code 'stale') instead of writing the page's old copy over the newer one. A caller that sends no rev is not checked. Opening / closing a room does not change it.
// The order of the keys does not count: it is another one after a restart, and a page that stayed open must not be told that somebody changed something.
const inOrder = (x) => (Array.isArray(x) ? x.map(inOrder) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, inOrder(x[k])])) : x)
const setupRev = () => crypto.createHash('sha1').update(JSON.stringify(inOrder([routing.setupOf(), store.DEPARTMENTS.map(d => [d.id, d.counters])]))).digest('hex').slice(0, 16)
const routingView = () => ({ ...routing.routingConfig(), rev: setupRev() })
function checkRev (rev) {
  if (rev !== undefined && rev !== setupRev()) throw Object.assign(store.httpError(409, 'มีคนบันทึกการตั้งค่านี้จากอีกเครื่องหลังจากที่คุณเปิดหน้านี้ จึงยังไม่บันทึก เพื่อไม่ให้ทับของใหม่'), { code: 'stale' })
}
app.get('/api/routing', (req, res) => res.json(routingView()))
app.put('/api/staff/routing', guard('master.manage'), wrap((req, res) => {
  const { rev, regCounters, ...input } = req.body || {}
  checkRev(rev)
  // the desks of medical records are edited on the same page as its floors: one request, so a refused setup leaves both as they were
  const reg = Array.isArray(regCounters) ? store.getDept(store.REG_ID) : null
  const before = reg && [...reg.counters]
  if (reg) store.saveDepartment(reg.id, { counters: regCounters })
  try { routing.saveRouting(input, store.getDept, store.DEPARTMENTS, stationZones()) } catch (e) { if (reg) store.saveDepartment(reg.id, { counters: before }); throw e }
  io.emit('departments:update')
  io.to('staff').emit('staff:update')
  res.json(routingView())
}))
// The room master: every room of every department in one place, which zones use it (one room may serve several zones), and which rooms are open today.
//   body: { rooms: { GEN: ['ห้องตรวจ 1', ...] }, renames: [{ d, from, to }], zones: { GEN: { 'ห้องตรวจ 1': ['A', 'B'] } },
//           patientGroups: { GEN: { 'ห้องตรวจ 1': 'CSH' } }, stations: { GEN: { 'ห้องตรวจ 1': ['01'] } }, rev }  (a department that is not named is left as it is)
app.put('/api/staff/rooms', guard('master.manage'), wrap((req, res) => {
  const { rooms = {}, renames = [], zones = {}, patientGroups = {}, stations = {} } = req.body || {}
  checkRev(req.body?.rev)
  const clean = (v) => String(v ?? '').trim().slice(0, 40)
  for (const r of renames) {
    const d = store.getDept(String(r?.d || '').toUpperCase())
    if (!d) throw store.httpError(404, `ไม่พบแผนก ${r?.d}`)
    if (!d.counters.includes(clean(r.from)) || !clean(r.to)) continue
    routing.renameRoom(d.id, clean(r.from), clean(r.to))
    store.renameRoomState(d.id, clean(r.from), clean(r.to))
  }
  for (const [deptId, list] of Object.entries(rooms)) {
    const d = store.getDept(deptId)
    if (!d) throw store.httpError(404, `ไม่พบแผนก ${deptId}`)
    const names = [...new Set((Array.isArray(list) ? list : []).map(clean).filter(Boolean))]
    store.saveDepartment(d.id, { counters: names })
    routing.pruneRooms(d.id, names)
  }
  const cfg = JSON.parse(JSON.stringify(routing.routingConfig()))
  for (const [deptId, map] of Object.entries(zones)) {
    const d = store.getDept(deptId)
    if (!d) throw store.httpError(404, `ไม่พบแผนก ${deptId}`)
    delete cfg.counterZone[deptId]
    delete cfg.counterZones[deptId]
    for (const [room, ids] of Object.entries(map || {})) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean))]
      if (!list.length || !d.counters.includes(room)) continue
      ;(cfg.counterZone[deptId] ||= {})[room] = list[0]
      if (list.length > 1) (cfg.counterZones[deptId] ||= {})[room] = list
    }
  }
  // the patient group of a room ('' = every group): it only calls tickets of that group
  for (const [deptId, map] of Object.entries(patientGroups)) {
    const d = store.getDept(deptId)
    if (!d) throw store.httpError(404, `ไม่พบแผนก ${deptId}`)
    const mine = Object.fromEntries(Object.entries(map || {}).filter(([room, id]) => id && d.counters.includes(room)))
    if (Object.keys(mine).length) cfg.counterGroup[deptId] = mine; else delete cfg.counterGroup[deptId]
  }
  // the HIS stations a room takes queues from (none = the stations no other room of the department has)
  cfg.counterStation ||= {}
  for (const [deptId, map] of Object.entries(stations)) {
    const d = store.getDept(deptId)
    if (!d) throw store.httpError(404, `ไม่พบแผนก ${deptId}`)
    const mine = Object.fromEntries(Object.entries(map || {}).filter(([room, l]) => Array.isArray(l) && l.length && d.counters.includes(room)))
    if (Object.keys(mine).length) cfg.counterStation[deptId] = mine; else delete cfg.counterStation[deptId]
  }
  // service groups (the floor / group of cashier desks, pharmacy rooms, lab, x-ray): areas = { PHA: [{ id, name, floor, rooms: [...] }] }, replaces the department's groups
  for (const [deptId, list] of Object.entries(req.body?.areas || {})) {
    const d = store.getDept(deptId)
    if (!d) throw store.httpError(404, `ไม่พบแผนก ${deptId}`)
    if (d.id === store.REG_ID) continue // medical records is split into floors by its own zones
    const mine = (Array.isArray(list) ? list : []).map(a => ({ id: String(a.id || '').toUpperCase(), name: String(a.name || '').trim(), floor: String(a.floor || '').trim(), counters: [...new Set((a.rooms || []).filter(c => d.counters.includes(c)))] }))
    if (mine.length) cfg.areas[d.id] = mine; else delete cfg.areas[d.id]
    const keep = new Set(mine.map(a => a.id))
    cfg.map = (cfg.map || []).map(m => { if (m.areas?.[d.id] && !keep.has(m.areas[d.id])) delete m.areas[d.id]; return m }).filter(m => Object.keys(m.areas || {}).length)
  }
  // registration floors: a desk of medical records stands in one floor (zone of kind 'reg')
  const saved = routing.saveRouting(cfg, store.getDept, store.DEPARTMENTS, stationZones())
  io.emit('departments:update')
  io.to('staff').emit('staff:update')
  auth.audit(req.user.id, 'rooms.saved', { departments: Object.keys(rooms), ip: printing.clientIp(req) })
  res.json({ departments: store.DEPARTMENTS, routing: { ...saved, rev: setupRev() } })
}))
// open / close a room for today (and the days after, until it is changed): a closed room takes no calls and is not counted as a place to wait for
app.put('/api/staff/rooms/open', guard('doctor.assign', req => req.body?.departmentId), wrap((req, res) => {
  const d = store.getDept(String(req.body?.departmentId || ''))
  const counter = String(req.body?.counter || '')
  if (!d || !d.counters.includes(counter)) throw store.httpError(404, 'ไม่พบห้อง')
  const zone = String(req.body?.zone || '')
  if (zone && (zone.startsWith('@') ? !routing.routingConfig().areas?.[d.id]?.some(a => a.id === zone.slice(1)) : !routing.zoneById(zone))) throw store.httpError(404, 'ไม่พบโซน')
  routing.setRoomOpen(d.id, counter, req.body?.open !== false, zone)
  auth.audit(req.user.id, req.body?.open === false ? 'room.closed' : 'room.opened', { departmentId: d.id, counter, zone: zone || undefined, ip: printing.clientIp(req) })
  io.emit('departments:update')
  io.to('staff').emit('staff:update')
  res.json({ closed: routing.routingConfig().closed, closedZone: routing.routingConfig().closedZone || {} })
}))
app.delete('/api/staff/departments/:id', guard('master.manage'), wrap((req, res) => {
  store.removeDepartment(req.params.id)
  io.emit('departments:update')
  res.json({ ok: true })
}))

// Self-update of the station program (MediQ.exe): the list of its files, and each file (public read-only, it is only the program's own code)
app.get('/api/desktop/manifest', (req, res) => res.json(desktopApp.manifest()))
app.get('/api/desktop/files/:name', (req, res) => {
  const file = desktopApp.filePath(req.params.name)
  if (!file) return res.status(404).end()
  res.sendFile(file, { headers: { 'Cache-Control': 'no-store' } })
})

// Display content: name, logo, ticker, promo videos (read: public, write: staff)
app.get('/api/media', (req, res) => res.json(media.publicMedia()))
app.use('/api/media/files', express.static(media.FILES_DIR, { maxAge: '1h' })) // range requests handled -> video seeking works
app.get('/api/staff/media', guard('master.manage'), (req, res) => res.json(media.staffMedia()))
app.put('/api/staff/media', guard('master.manage'), (req, res) => {
  media.saveSettings(req.body)
  io.emit('media:update')
  res.json(media.staffMedia())
})
// body = the raw file; ?kind=video|logo&name=...
app.post('/api/staff/media/upload', guard('master.manage'), wrap(async (req, res) => {
  await media.saveUpload(req, { kind: req.query.kind, name: req.query.name })
  io.emit('media:update')
  res.status(201).json(media.staffMedia())
}))
app.put('/api/staff/media-order', guard('master.manage'), wrap((req, res) => {
  media.reorderVideos(req.body?.ids)
  io.emit('media:update')
  res.json(media.staffMedia())
}))
app.patch('/api/staff/media/:id', guard('master.manage'), wrap((req, res) => {
  media.setVideoActive(req.params.id, req.body?.active)
  io.emit('media:update')
  res.json(media.staffMedia())
}))
app.delete('/api/staff/media/:id', guard('master.manage'), wrap(async (req, res) => {
  await media.removeMedia(req.params.id)
  io.emit('media:update')
  res.json(media.staffMedia())
}))

// Saved TV screens (read: public, write: staff)
app.get('/api/displays', (req, res) => res.json(displays.listDisplays()))
app.get('/api/displays/:id', (req, res) => res.json(displays.getDisplay(req.params.id)))
app.put('/api/staff/displays/:id', guard('master.manage'), wrap((req, res) => {
  const d = displays.saveDisplay(req.params.id, req.body)
  io.emit('displays:update', d.id) // TVs on this id re-read their setup live
  res.json(d)
}))
app.delete('/api/staff/displays/:id', guard('master.manage'), (req, res) => {
  displays.deleteDisplay(req.params.id)
  io.emit('displays:update', req.params.id)
  res.json({ ok: true })
})

// signed in with a department limit (HIS login by UidDepCod) -> the dashboard shows only that department; otherwise the whole hospital
app.get('/api/stats', (req, res) => {
  const user = auth.userFromRequest(req)
  res.json(store.stats(user && user.role !== 'admin' ? user.deptIds || [] : [], { groupId: req.query.group || undefined, zoneId: req.query.zone || undefined }))
})

app.get('/api/stats/range', wrap(async (req, res) => {
  const user = auth.userFromRequest(req)
  const q = req.query
  res.json(await store.statsRange({ from: q.from, to: q.to, fromTime: q.fromTime, toTime: q.toTime, groupId: q.group || undefined, zoneId: q.zone || undefined }, user && user.role !== 'admin' ? user.deptIds || [] : []))
}))

// ---------- staff API ----------
// ----- accounts -----
app.post('/api/auth/login', wrap(async (req, res) => {
  const { token, user } = await auth.login(req.body?.username, req.body?.password, printing.clientIp(req))
  res.json({ token, user: auth.publicUser(user), permissions: auth.permissionsOf(user) })
}))

app.post('/api/auth/logout', (req, res) => {
  const token = auth.tokenFromRequest(req)
  if (token) auth.logout(token)
  res.json({ ok: true })
})

app.get('/api/auth/me', (req, res) => {
  const user = auth.userFromRequest(req)
  if (!user) return res.status(401).json({ error: 'ยังไม่ได้เข้าสู่ระบบ' })
  res.json({ user: auth.publicUser(user), permissions: auth.permissionsOf(user) })
})

app.post('/api/auth/change-password', wrap((req, res) => {
  const user = auth.userFromRequest(req)
  if (!user) return res.status(401).json({ error: 'ยังไม่ได้เข้าสู่ระบบ' })
  auth.changePassword(user, auth.tokenFromRequest(req), req.body?.oldPassword, req.body?.newPassword)
  res.json({ user: auth.publicUser(user), permissions: auth.permissionsOf(user) })
}))

// user management (admin)
app.get('/api/staff/users', guard('users.manage'), (req, res) => {
  res.json({
    users: auth.listUsers(),
    roles: Object.entries(auth.ROLES).map(([id, r]) => ({ id, label: r.label, permissions: r.permissions })),
    permissions: auth.PERMISSIONS
  })
})
app.put('/api/staff/users/:id', guard('users.manage'), wrap((req, res) => res.json(auth.saveUser(req.user, req.params.id, req.body))))
app.delete('/api/staff/users/:id', guard('users.manage'), wrap((req, res) => {
  auth.removeUser(req.user, req.params.id)
  res.json({ ok: true })
}))
app.get('/api/staff/audit', guard('users.manage'), wrap(async (req, res) => res.json(await auth.readAudit(Math.min(Number(req.query.limit) || 100, 500)))))

const staffQueueCache = new Map() // url -> { v: change version, at, body, gz }
// the list is big (every waiting ticket): sent compressed (about a tenth of the size), the compressed copy made once and shared by every page that asks
function sendQueueBody (req, res, entry) {
  res.type('json')
  if (/gzip/.test(String(req.headers['accept-encoding'] || ''))) {
    entry.gz ||= zlib.gzipSync(entry.body, { level: 3 })
    res.set({ 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' })
    return res.send(entry.gz)
  }
  res.send(entry.body)
}
app.get('/api/staff/queue/:departmentId', guard('queue.call', req => req.params.departmentId), wrap(async (req, res) => {
  const dept = store.getDept(req.params.departmentId)
  if (!dept) return res.status(404).json({ error: 'ไม่พบแผนก' })
  const zoneQ = dept.entry && /^[A-Za-z0-9]{1,8}$/.test(String(req.query.zone || '')) ? String(req.query.zone) : '' // the zone the page shows: the exam and procedure rooms of it share one queue
  const scope = await doctorScope(req.user) // a signed-in doctor: only their own patients
  const mine = (t) => !scope || scope.has(t)
  // 50 pages ask for the same list after every change: the answer is built once per change (and at most for a second), not once per page. A doctor's list is their own: never shared.
  const cacheKey = scope ? null : req.originalUrl
  if (cacheKey) {
    const hit = staffQueueCache.get(cacheKey)
    if (hit && hit.v === store.changeVersion && Date.now() - hit.at < 1000) return sendQueueBody(req, res, hit)
  }
  const out = {
    department: dept,
    onlyMine: !!scope,
    held: dept.entry ? store.heldList(dept.id, String(req.query.counter || ''), zoneQ).filter(mine).map(staffTicket) : [], // still at history taking: hidden from the list, the exam room may skip it
    waiting: store.waitingForRoom(dept.id, String(req.query.counter || ''), zoneQ).filter(mine).map(t => ({ ...staffTicket(t), eligible: store.canCallTicket(t, req.query.counter, dept.id) })), // + the patients of the zone's other department (exam <-> procedure rooms)
    // + whatever this room is serving, whatever its zone (a visit with no zone / another zone would leave the room's own panel — finish / recall / skip — empty)
    serving: (() => { const c = String(req.query.counter || ''); const a = store.servingInZone(dept.id, zoneQ); if (c) for (const t of store.nowServing()) if (t.departmentId === dept.id && t.counter === c && !a.includes(t)) a.push(t); return a })().filter(mine).map(staffTicket),
    recent: req.query.counter ? store.finishedAt(dept.id, String(req.query.counter), 10).filter(mine).map(staffTicket) : [],
    finished: store.finishedInZone(dept.id, zoneQ).filter(mine).map(t =>({ id: t.id, number: t.number, status: t.status, counter: t.counter, doneAt: t.doneAt, calledAt: t.calledAt, patientName: t.patientName, departmentId: t.departmentId, zone: t.zone || '', group: t.group || '' })),
    cancelled: store.cancelledInZone(dept.id, zoneQ).filter(mine).map(t => ({ id: t.id, number: t.number, status: t.status, counter: t.counter, doneAt: t.doneAt, patientName: t.patientName, departmentId: t.departmentId, zone: t.zone || '', group: t.group || '', replacedBy: t.stationChange?.fromCode === t.code ? t.stationChange.toNumber : '' }))
  }
  const body = JSON.stringify(out)
  const entry = { v: store.changeVersion, at: Date.now(), body, gz: null }
  if (cacheKey) { staffQueueCache.set(cacheKey, entry); if (staffQueueCache.size > 200) staffQueueCache.delete(staffQueueCache.keys().next().value) }
  sendQueueBody(req, res, entry)
}))

// a called ticket turns into "being served" by itself after this many seconds (the call-out has been sent by then); 0 = never
const AUTO_SERVE_MS = Math.max(0, Number(process.env.AUTO_SERVE_SECONDS ?? 3)) * 1000
function autoServeSoon (t) {
  if (!t || !AUTO_SERVE_MS) return
  const { id, calledAt } = t
  setTimeout(() => { const s = store.autoServe(id, calledAt); if (s) broadcast('serve', s) }, AUTO_SERVE_MS)
}

app.post('/api/staff/call-next', guard('queue.call', req => req.body?.departmentId), wrap(async (req, res) => {
  const { departmentId, counter } = req.body || {}
  let ticketId = req.body?.ticketId
  const scope = await doctorScope(req.user)
  if (scope) { // a doctor calls only their own patient: the one chosen, or the first of theirs that this room may call
    if (ticketId) { if (!scope.has(store.findTicket(ticketId))) throw store.httpError(403, 'แพทย์เรียกได้เฉพาะคนไข้ของตัวเอง') }
    else {
      const first = store.waitingForRoom(departmentId, String(counter || ''), '').find(t => scope.has(t) && store.canCallTicket(t, counter, departmentId))
      if (!first) throw store.httpError(404, 'ไม่มีคิวของแพทย์ท่านนี้ที่รออยู่')
      ticketId = first.id
    }
  }
  const t = store.callNext(departmentId, counter, ticketId, false, req.body?.merge === true)
  broadcast('called', t, callLang(req.body?.lang))
  autoServeSoon(t)
  res.json(staffTicket(t))
}))

// ---------- page another program opens: /staff/call?com=<OcmNum>&uid=<HIS user> ----------
// No sign-in: the HIS user code (uid) must exist in the hospital's user list and not be expired, the computer may be limited with
// EMBED_ALLOWED_IPS (comma list, start of an address is enough: "192.168.1."), and the only thing this can do is call the ONE ticket of that OcmNum.
async function embedUserBy (uidRaw, ip) {
  const allow = String(process.env.EMBED_ALLOWED_IPS || '').split(',').map(x => x.trim()).filter(Boolean)
  if (ip !== 'sql' && allow.length && !allow.some(a => String(ip).startsWith(a))) throw store.httpError(403, 'เครื่องนี้ไม่ได้รับอนุญาตให้เรียกคิวจากโปรแกรมอื่น')
  const uid = String(uidRaw ?? '').trim().toUpperCase()
  if (!/^[A-Z0-9._-]{1,30}$/.test(uid)) throw store.httpError(400, 'ไม่พบรหัสผู้ใช้ (uid) ในลิงก์')
  let u
  try { u = await lookupHisUser(uid) } catch (e) { throw store.httpError(503, 'เชื่อมต่อฐานข้อมูลผู้ใช้ของโรงพยาบาลไม่ได้ กรุณาลองใหม่') }
  if (!u) throw store.httpError(403, `ไม่พบรหัสผู้ใช้ ${uid} ในระบบโรงพยาบาล`)
  if (u.expired) throw store.httpError(403, 'รหัสผู้ใช้นี้หมดอายุการใช้งานแล้ว')
  return u
}
const embedUser = (req) => embedUserBy(req.query.uid ?? req.body?.uid, printing.clientIp(req))
function embedTicket (com) {
  const ocm = String(com || '').trim()
  if (!/^[A-Za-z0-9._-]{1,30}$/.test(ocm)) throw store.httpError(400, 'ไม่พบเลขทะเบียน (com) ในลิงก์')
  const code = ticketCodeForOcm(ocm)
  return (code && store.findTicket(code)) || null
}
const embedView = (t) => t && { id: t.id, number: t.number, status: t.status, counter: t.counter || '', patientName: t.patientName || '', hn: t.hn || '', departmentId: t.departmentId, departmentName: store.getDept(t.departmentId)?.name || '', entry: !!store.getDept(t.departmentId)?.entry, stepIndex: t.stepIndex ?? 0, zone: t.zone || '', zoneName: routing.zoneName(t.zone) || '', group: t.group || '' }
// what the exam room can do once the patient is being seen: finish, or send on to the extra steps (blood draw / X-ray / dental) before cashier + pharmacy
function embedFinish (t) {
  if (!t || !['called', 'serving'].includes(t.status)) return null
  const done = (t.journey || []).slice(0, (t.stepIndex ?? 0) + 1)
  const needs = routing.routeNeeds()
  const cfg = routing.routingConfig()
  return {
    addons: store.DEPARTMENTS.filter(d => d.addon && !done.includes(d.id)).sort((a, b) => (a.addonOrder ?? 50) - (b.addonOrder ?? 50)).map(d => ({ id: d.id, name: d.name, icon: d.icon })),
    needZone: needs.zone && !t.zone, needGroup: needs.group && !t.group,
    zones: cfg.zones.filter(z => z.kind !== 'reg').map(z => ({ id: z.id, name: z.name })), groups: cfg.groups.map(g => ({ id: g.id, name: g.name }))
  }
}

app.get('/api/embed/visit', wrap(async (req, res) => {
  const u = await embedUser(req)
  const t = embedTicket(req.query.com)
  // no queue: a registration at a guide-only station has only its guide slip (printed or waiting for a printer)
  const g = t ? null : guideVisitOf(req.query.com)
  res.json({ user: { code: u.code, name: u.name }, ticket: embedView(t), finish: embedFinish(t), guide: g && { station: g.station, printed: g.printed, held: g.held, patientName: g.patientName || '', hn: String(g.hn || '').replace(/\s+/g, ' ').trim() } })
}))

// print the guide slip of a guide-only registration again: at the printer bound to THIS computer's IP, else at the one of the computer that registered it
app.post('/api/embed/guide-print', wrap(async (req, res) => {
  const u = await embedUser(req)
  const ocm = String(req.body?.com || '').trim()
  if (!/^[A-Za-z0-9._-]{1,30}$/.test(ocm)) throw store.httpError(400, 'ไม่พบเลขทะเบียน (com) ในลิงก์')
  const v = guideVisitOf(ocm)
  if (!v) throw store.httpError(404, 'ไม่พบการลงทะเบียนนี้ที่หน่วยงานแบบใบนำทางอย่างเดียววันนี้')
  const here = printing.clientIp(req)
  const p = printing.routePrinter(here) || printing.routePrinter(v.ip)
  if (!p) throw store.httpError(409, `ไม่มีเครื่องพิมพ์ที่ผูกกับ IP ของเครื่องนี้ (${here}) ผูกได้ที่หน้า "เครื่องพิมพ์บัตรคิว"`)
  let slip = {}
  try { slip = await guideSlipFor(v) } catch { /* the HIS is not reachable: printed without these */ }
  printGuideJob(p, { ip: here, station: v.station, uid: u.code, hn: v.hn, patientName: v.patientName, slip }, v.printed ? 'reprint' : 'guide')
  markGuidePrinted(ocm)
  auth.audit(u.code.toLowerCase(), 'guide.reprint', { station: v.station, printer: p.id })
  res.json({ printerName: p.name })
}))

// the doctor ends the visit in the room (or sends the patient on to blood draw / X-ray / dental first). Same rules as the staff page's finish button.
// the doctor ends the visit in the room (or sends the patient on to blood draw / X-ray / dental first). Same rules as the staff page's finish button.
async function embedDoComplete (u, body, ip) {
  const t = embedTicket(body?.com)
  if (!t) throw store.httpError(404, 'ยังไม่พบคิวของผู้ป่วยรายนี้ในวันนี้')
  const departmentId = String(body?.departmentId || '')
  const counter = String(body?.counter || '')
  const acct = auth.listUsers().find(x => x.id === u.code.toLowerCase())
  if (acct && acct.role !== 'admin' && acct.deptIds?.length && !acct.deptIds.includes(departmentId)) throw store.httpError(403, 'ไม่มีสิทธิ์ในแผนกนี้')
  if (!['called', 'serving'].includes(t.status)) throw store.httpError(409, 'คิวนี้ยังไม่ได้ถูกเรียก')
  if (t.counter !== counter || t.departmentId !== departmentId) throw store.httpError(409, `คิว ${t.number} ถูกเรียกที่ห้อง ${t.counter || '-'} ไม่ใช่ห้องนี้`)
  const addons = Array.isArray(body?.addons) ? body.addons.map(String) : []
  const route = body?.group || body?.zone ? { group: body.group, zone: body.zone } : null
  const done = store.completeStep(t.id, addons, route)
  auth.audit(u.code.toLowerCase(), 'embed.complete', { number: done.number, departmentId, counter, addons, ip })
  broadcast('done', done)
  return { ticket: embedView(embedTicket(body?.com)), finish: null }
}
app.post('/api/embed/complete', wrap(async (req, res) => {
  const u = await embedUser(req)
  res.json(await embedDoComplete(u, req.body, printing.clientIp(req)))
}))

// the pharmacy's other commands from another program (SQL usp_Qdee_Pha_*): marks (prep / hard / ready / none), "no show" and "dispensed". Same store calls and the same audit as the pharmacy page.
function embedPhaTicket (u, body) {
  const t = embedTicket(body?.com)
  if (!t) throw store.httpError(404, 'ยังไม่พบคิวของผู้ป่วยรายนี้ในวันนี้')
  const acct = auth.listUsers().find(x => x.id === u.code.toLowerCase())
  if (acct && acct.role !== 'admin' && acct.deptIds?.length && !acct.deptIds.includes('PHA')) throw store.httpError(403, 'ไม่มีสิทธิ์ในแผนกนี้')
  return t
}
async function embedPhaState (u, body, ip) {
  if (!featureOn('pharmacyPrep')) throw store.httpError(409, 'สาขานี้ปิดการแจ้งสถานะจัดเตรียมยาไว้')
  const st = String(body?.prepState || '')
  if (!['prep', 'hard', 'ready', 'none'].includes(st)) throw store.httpError(400, 'สถานะต้องเป็น prep / hard / ready / none')
  const t0 = embedPhaTicket(u, body)
  const t = store.setPrepExternal(t0.id, st, u.code)
  auth.audit(u.code.toLowerCase(), 'pharmacy.' + st, { number: t.number, code: t.code, ip, by: 'sql' })
  broadcast('prepare', t)
  return { ticket: embedView(t) }
}
async function embedPhaSkipDone (u, body, ip, action) {
  const t = embedPhaTicket(u, body)
  if (t.departmentId !== 'PHA') throw store.httpError(409, `คิว ${t.number} ยังไม่ได้อยู่ที่ห้องยา`)
  if (!['called', 'serving'].includes(t.status)) throw store.httpError(409, `คิว ${t.number} ยังไม่ได้ถูกเรียก`)
  const counter = String(body?.counter || '')
  if (counter && t.counter !== counter) throw store.httpError(409, `คิว ${t.number} ถูกเรียกที่ช่อง ${t.counter || '-'} ไม่ใช่ช่อง ${counter}`)
  if (action === 'done' && t.status === 'called') store.updateStatus(t.id, 'serve') // like the page: it is served, then finished
  const out = store.updateStatus(t.id, action)
  auth.audit(u.code.toLowerCase(), action === 'done' ? 'queue.done' : 'queue.skip', { number: out.number, code: out.code, departmentId: 'PHA', ip, by: 'sql' })
  broadcast(action, out)
  return { ticket: embedView(out) }
}
async function embedDoCall (u, body, ip) {
  const t = embedTicket(body?.com)
  if (!t) throw store.httpError(404, 'ยังไม่พบคิวของผู้ป่วยรายนี้ในวันนี้')
  const departmentId = String(body?.departmentId || '')
  const counter = String(body?.counter || '')
  if (!store.getDept(departmentId)?.counters.includes(counter)) throw store.httpError(400, 'ไม่พบห้องที่ล็อกไว้ กรุณาตั้งค่าห้องใหม่')
  const acct = auth.listUsers().find(x => x.id === u.code.toLowerCase()) // a limit set on this person in Qdee still holds
  if (acct && acct.role !== 'admin' && acct.deptIds?.length && !acct.deptIds.includes(departmentId)) throw store.httpError(403, 'ไม่มีสิทธิ์ในแผนกนี้')
  const lang = callLang(body?.lang)
  const was = t.status
  let called
  if (departmentId === 'PHA') {
    // the pharmacy calls a visit only after the cashier has finished with it (its step is the pharmacy's); group / zone / floor given are checked against the visit and the counter
    if (t.departmentId !== 'PHA') throw store.httpError(409, `คิว ${t.number} ยังไม่ผ่านการเงิน (อยู่ที่ ${store.getDept(t.departmentId)?.name || t.departmentId}) เรียกที่ห้องยาไม่ได้`)
    const area = (routing.routingConfig().areas?.PHA || []).find(a => a.counters.includes(counter))
    if (body?.floor && String(area?.floor || '') !== String(body.floor)) throw store.httpError(409, `ช่อง ${counter} อยู่ชั้น ${area?.floor || '-'} ไม่ใช่ชั้น ${body.floor}`)
    if (body?.group && t.group && t.group !== String(body.group)) throw store.httpError(409, `คิว ${t.number} อยู่กลุ่ม ${t.group} ไม่ใช่กลุ่ม ${body.group}`)
    if (body?.zone && t.zone && t.zone !== String(body.zone)) throw store.httpError(409, `คิว ${t.number} อยู่โซน ${t.zone} ไม่ใช่โซน ${body.zone}`)
  }
  // the pharmacy counter chosen in the other program is held to the same rules as the pharmacy room of Qdee: the patient's group, zone and floor must fit it
  if (was === 'waiting' && departmentId === 'PHA' && t.departmentId === 'PHA' && !store.canCallTicket(t, counter, 'PHA')) throw store.httpError(409, `คิว ${t.number} เรียกที่ช่อง ${counter} ไม่ได้ (คนละกลุ่ม/โซน/ชั้น หรือห้องยายังจัดยาอยู่)`)
  if (was === 'waiting') called = store.callNext(departmentId, counter, t.id, true) // the doctor chose this patient: any exam room may call it, whatever zone it was issued in
  else if (['called', 'serving'].includes(t.status)) {
    if (t.counter !== counter || t.departmentId !== departmentId) throw store.httpError(409, `คิว ${t.number} ถูกเรียกไปที่ห้องอื่นแล้ว`)
    called = store.updateStatus(t.id, 'recall')
  } else if (['done', 'skipped'].includes(t.status)) called = store.reopenTicket(t.id, counter, departmentId)
  else throw store.httpError(409, 'คิวนี้ถูกยกเลิกแล้ว')
  auth.audit(u.code.toLowerCase(), 'embed.call', { number: called.number, departmentId, counter, lang, ip: ip })
  broadcast('called', called, lang)
  if (was === 'waiting' || ['done', 'skipped'].includes(was)) autoServeSoon(called)
  return { ticket: embedView(called), finish: embedFinish(called) }
}
app.post('/api/embed/call', wrap(async (req, res) => {
  const u = await embedUser(req)
  res.json(await embedDoCall(u, req.body, printing.clientIp(req)))
}))

// go back and call a finished ticket again from this counter
app.post('/api/staff/tickets/:id/reopen', guard('queue.call', deptOfTicket), wrap((req, res) => {
  const as = req.body?.departmentId ? String(req.body.departmentId) : null
  if (as && !auth.canDept(req.user, as)) throw store.httpError(403, 'ไม่มีสิทธิ์ในแผนกนี้')
  const t = store.reopenTicket(req.params.id, String(req.body?.counter || ''), as)
  broadcast('called', t, callLang(req.body?.lang))
  autoServeSoon(t)
  res.json(staffTicket(t))
}))

// must be registered before the generic /:action route
app.post('/api/staff/tickets/:id/transfer', guard('queue.call', deptOfTicket), wrap((req, res) => {
  const nt = store.transfer(req.params.id, req.body?.toDepartmentId)
  broadcast('transfer', nt)
  res.json(staffTicket(nt))
}))

// set / correct the patient group and zone of a visit (e.g. one that reached the cashier without them)
app.put('/api/staff/tickets/:id/route', guard('queue.call', deptOfTicket), wrap((req, res) => {
  const t = store.findTicket(req.params.id)
  if (!t) return res.status(404).json({ error: 'ไม่พบคิว' })
  store.setRoute(t, routing.checkRoute({ group: req.body?.group, zone: req.body?.zone || t.zone }))
  broadcast('route', t)
  res.json(staffTicket(t))
}))

// exam room finishes and picks the extra steps (LAB / DEN / XRY) before cashier + pharmacy
app.post('/api/staff/tickets/:id/complete', guard('queue.call', deptOfTicket), ownTicketOnly, wrap((req, res) => {
  const t = store.completeStep(req.params.id, Array.isArray(req.body?.addons) ? req.body.addons : [], req.body?.group || req.body?.zone ? { group: req.body.group, zone: req.body.zone } : null)
  broadcast('done', t)
  res.json(staffTicket(t))
}))

// nurse: the visits the doctor has finished (waiting to be sent on) and the patients now in the department's rooms
app.get('/api/staff/hold/:departmentId', guard('queue.call', req => req.params.departmentId), needFeature('nurseHold', 'สาขานี้ปิดการให้พยาบาลส่งต่อไว้'), (req, res) => {
  const id = req.params.departmentId
  const view = (t) => {
    const j = t.journey || []
    const after = j.slice((t.stepIndex ?? 0) + 1)
    const pendingDepts = Object.entries(store.ORDER_DEPT).filter(([k]) => store.stepsOf(t.code).find(x => x.orders?.[k])?.orders[k] === 'pending').map(([, d]) => d)
    return { ...staffTicket(t), doneAt: t.doneAt || null, nextAddons: [...new Set([...after.filter(d => store.getDept(d)?.addon), ...pendingDepts])], pendingOrders: pendingDepts, openOrders: Object.entries(store.orderStates(t.code) || {}).filter(([, v]) => v !== 'done').map(([k]) => k), nextPath: after.map(d => store.getDept(d)?.name || d), roomName: t.counter || '' }
  }
  res.json({ hold: store.heldForNurse(id).map(view), inRoom: store.inRoomList(id).map(staffTicket), drug: store.heldForDrug(id).map(staffTicket) })
})
app.post('/api/staff/tickets/:id/release', guard('queue.call', deptOfTicket), needFeature('nurseHold', 'สาขานี้ปิดการให้พยาบาลส่งต่อไว้'), wrap(async (req, res) => {
  const addons = Array.isArray(req.body?.addons) ? req.body.addons.map(String) : undefined
  // drug orders in the HIS decide the way (none: cashier; some: the pharmacy path); not known = wait for the second program / the nurse as before
  let drugLook = null
  if (featureOn('drugCheck') && featureOn('drugAuto')) { const t0 = store.findTicket(req.params.id); drugLook = t0 ? await drugOrdersOf(t0.code, t0.hn) : null }
  const next = store.releaseHold(req.params.id, addons, req.body?.group || req.body?.zone ? { group: req.body.group, zone: req.body.zone } : null, drugLook ? { drug: drugLook.has ? 'has' : 'none', drugCodes: drugLook.codes } : {})
  auth.audit(req.user.id, 'queue.release', { number: next.number, code: next.code, to: next.departmentId, ip: printing.clientIp(req) })
  broadcast(next.drugWaitAt ? 'route' : 'created', next)
  for (const m of next.sentOrders || []) broadcast('created', m)
  delete next.sentOrders
  res.json(staffTicket(next))
}))
// the pharmacy's "จัดยา" step: the visits whose drugs it has to prepare (not called), and "prepared": the visit goes on to the cashier
app.get('/api/staff/drug-prep', guard('queue.call', () => 'PHA'), needFeature('drugCheck', 'สาขานี้ปิดการตรวจรับยาไว้'), (req, res) => res.json({ prep: store.prepList().map(staffTicket) }))
app.post('/api/staff/tickets/:id/prep-done', guard('queue.call', deptOfTicket), needFeature('drugCheck', 'สาขานี้ปิดการตรวจรับยาไว้'), wrap((req, res) => {
  const next = store.prepDone(req.params.id)
  auth.audit(req.user.id, 'pharmacy.prepDone', { number: next.number, code: next.code, ip: printing.clientIp(req) })
  broadcast('created', next)
  res.json(staffTicket(next))
}))
// the drugs of a visit are in (by hand, when the other program is slow or not used): the visit goes on to its next step
app.post('/api/staff/tickets/:id/drug-received', guard('queue.call', deptOfTicket), needFeature('drugCheck', 'สาขานี้ปิดการตรวจรับยาไว้'), wrap((req, res) => {
  const out = store.drugReceived({ id: req.params.id, hasDrug: req.body?.hasDrug !== false })
  if (!out.length) throw store.httpError(404, 'ไม่พบคิวที่รอตรวจรับยา')
  auth.audit(req.user.id, 'queue.drugReceived', { number: out[0].number, code: out[0].code, by: 'staff', ip: printing.clientIp(req) })
  out.forEach(t => broadcast('created', t))
  res.json(staffTicket(out[0]))
}))

// put back a queue cancelled by mistake (must be registered before the generic /:action route)
app.post('/api/staff/tickets/:id/restore', guard('queue.call', deptOfTicket), ownTicketOnly, wrap((req, res) => {
  const t = store.restoreTicket(req.params.id)
  auth.audit(req.user.id, 'queue.restore', { number: t.number, code: t.code, departmentId: t.departmentId, ip: printing.clientIp(req) })
  broadcast('restore', t)
  res.json(staffTicket(t))
}))

// a part that this branch switched off (page ตั้งค่าห้อง → ฟีเจอร์เสริม) answers 409
// issue a queue by hand: look up today's OPD records in HIS by HN / VN, then issue (an appointment visit has no REG event)
app.get('/api/staff/his-find', guard('queue.call'), needFeature('manualIssue', 'สาขานี้ปิดปุ่มออกคิวเองไว้'), wrap(async (req, res) => {
  if (!hisQueueEnabled()) return res.status(503).json({ error: 'ยังไม่ได้เปิดการเชื่อมต่อ HIS' })
  res.json({ rows: await findHisToday(String(req.query.q || '')).catch(hisFindFailed) })
}))
app.post('/api/staff/his-issue', guard('queue.call'), needFeature('manualIssue', 'สาขานี้ปิดปุ่มออกคิวเองไว้'), wrap(async (req, res) => {
  if (!hisQueueEnabled()) return res.status(503).json({ error: 'ยังไม่ได้เปิดการเชื่อมต่อ HIS' })
  const row = await issueManual(String(req.body?.ocmNum || ''), req.user.id)
  await pollHisNow()
  const code = ticketCodeForOcm(row.ocmNum)
  const t = code && store.findTicket(code)
  if (!t) return res.status(409).json({ error: 'รับเรื่องแล้ว แต่ยังออกคิวไม่ได้ (ตรวจเครื่องพิมพ์ / การจับคู่สถานี) ระบบจะลองใหม่ทุกรอบ' })
  auth.audit(req.user.id, 'queue.manual-issue', { number: t.number, code: t.code, hn: row.hn, vn: row.visitNum, ip: printing.clientIp(req) })
  res.json({ ok: true, number: t.number, code: t.code, hn: row.hn, patientName: row.patientName })
}))

// pharmacy: the paper order was brought in (scan its QR / HN: the time is kept), and the visits whose drugs are being prepared (shown on the screens)
const pharmacyGuard = guard('queue.call', () => 'PHA')
// the visits the pharmacy is preparing (not finished yet), split into "waiting to be prepared" and "hard to prepare": shown on the cashier's and the pharmacy's call pages
app.get('/api/staff/preparing', guard('queue.call', (req) => (req.query.dept === 'PHA' ? 'PHA' : 'FIN')), (req, res) => {
  const rows = featureOn('pharmacyPrep') ? store.preparingList().map(t => ({ id: t.id, number: t.number, hn: t.hn || '', patientName: t.patientName || '', where: t.departmentId, at: t.prepAt, hard: store.prepStateOf(t) === 'hard' })) : []
  res.json({ prep: rows.filter(r => !r.hard), hard: rows.filter(r => r.hard) })
})
app.post('/api/staff/pharmacy/receive', pharmacyGuard, needFeature('pharmacyReceive', 'สาขานี้ปิดการบันทึกเวลารับเอกสารของห้องยาไว้'), wrap((req, res) => {
  const r =store.receiveDocument(req.body?.text, req.user.name || req.user.id)
  if (!r.already) auth.audit(req.user.id, 'pharmacy.receive', { number: r.ticket.number, code: r.ticket.code, ip: printing.clientIp(req) })
  if (featureOn('pharmacyPrep') && !r.ticket.prepAt) r.ticket = store.setPrepState(r.ticket.id, 'prep', req.user.name || req.user.id) // received = waiting for the drugs to be prepared (shown on the screens)
  broadcast('doc', r.ticket)
  res.json({ ticket: staffTicket(r.ticket), already: r.already, at: r.at })
}))
app.get('/api/staff/pharmacy/received', pharmacyGuard, needFeature('pharmacyReceive', 'สาขานี้ปิดการบันทึกเวลารับเอกสารของห้องยาไว้'), (req, res) => res.json({ rows: store.receivedList().map(t => ({ ...staffTicket(t), where: t.departmentId, whereName: store.getDept(t.departmentId)?.name || t.departmentId })) }))
app.post('/api/staff/pharmacy/:id/task', pharmacyGuard, needFeature('pharmacyPrep', 'สาขานี้ปิดการแจ้งสถานะจัดเตรียมยาไว้'), wrap((req, res) => {
  const task = req.body?.task === 'hard' ? 'hard' : 'normal'
  const done = req.body?.done !== false
  const t = store.setPrepTask(req.params.id, task, done, req.user.name || req.user.id)
  auth.audit(req.user.id, 'pharmacy.' + (task === 'hard' ? 'hard' : 'prep') + (done ? '-done' : '-undo'), { number: t.number, code: t.code, ip: printing.clientIp(req) })
  broadcast('prepare', t)
  res.json(staffTicket(t))
}))
app.post('/api/staff/pharmacy/:id/prepare', pharmacyGuard, needFeature('pharmacyPrep', 'สาขานี้ปิดการแจ้งสถานะจัดเตรียมยาไว้'), wrap((req, res) => {
  const st = ['prep', 'hard', 'ready', 'none'].includes(req.body?.state) ? req.body.state : req.body?.on === false ? 'none' : 'prep'
  const t = store.setPrepState(req.params.id, st, req.user.name || req.user.id)
  auth.audit(req.user.id, 'pharmacy.' + st, { number: t.number, code: t.code, ip: printing.clientIp(req) })
  broadcast('prepare', t)
  res.json(staffTicket(t))
}))

// the cashier finishes a visit: has the patient drugs to collect? no = the visit ends here (no pharmacy step)
app.post('/api/staff/tickets/:id/finish', guard('queue.call', deptOfTicket), wrap((req, res) => {
  const t = req.body?.drugs === false ? store.finishHere(req.params.id) : store.updateStatus(req.params.id, 'done')
  auth.audit(req.user.id, req.body?.drugs === false ? 'queue.finish-no-drugs' : 'queue.done', { number: t.number, code: t.code, departmentId: t.departmentId, ip: printing.clientIp(req) })
  broadcast('done', t)
  res.json(staffTicket(t))
}))

// the cashier pressed "no drugs" by mistake: the visit goes on to the pharmacy
app.post('/api/staff/tickets/:id/add-drugs', guard('queue.call', deptOfTicket), wrap((req, res) => {
  const nt = store.addPharmacyStep(req.params.id)
  auth.audit(req.user.id, 'queue.add-drugs', { number: nt.number, code: nt.code, ip: printing.clientIp(req) })
  broadcast('created', nt)
  res.json(staffTicket(nt))
}))

// switches for the optional parts (read by every screen, changed by the admin)
const DEMO_SEED = process.env.QDEE_DEMO_SEED === 'true' // only on a test machine that is not tied to the real HIS
app.get('/api/features', (req, res) => res.json({ ...features(), ...(DEMO_SEED ? { demoSeed: true } : {}) }))
// test machine only: 6 queues for trying lab / X-ray orders, the nurse hold and one patient with two queues (no HIS needed)
app.post('/api/staff/demo-seed', guard('master.manage'), wrap((req, res) => {
  if (!DEMO_SEED) throw store.httpError(404, 'ไม่พบ')
  saveFeatures({ hisOrderLab: true, hisOrderXray: true, nurseHold: true, mergeVisits: true, orderBadge: true })
  const dept = store.DEPARTMENTS.find(d => d.entry && !d.addon)
  const sfx = String(Date.now()).slice(-4)
  const rows = [['A', 'ทดสอบ เอ', 'T' + sfx + 'A', ['lab', 'xray']], ['B', 'ทดสอบ บี', 'T' + sfx + 'B', ['lab', 'xray']], ['C', 'ทดสอบ ซี', 'T' + sfx + 'C', []], ['D', 'ทดสอบ ดี', 'T' + sfx + 'D', []], ['E1', 'ทดสอบ อี', 'T' + sfx + 'E', []], ['E2', 'ทดสอบ อี', 'T' + sfx + 'E', []]]
  const made = rows.map(([tag, patientName, hn, orders]) => {
    const t = store.createTicket({ departmentId: dept.id, patientName, hn })
    broadcast('created', t)
    for (const k of orders) { const o = store.noteOrder(t.code, k); if (o) broadcast('created', o) }
    return { tag, number: t.number, name: patientName }
  })
  io.emit('features:update'); io.emit('departments:update'); broadcast('features')
  auth.audit(req.user.id, 'demo.seed', { made: made.length })
  res.json({ made, department: dept.name })
}))
app.put('/api/staff/features', guard('master.manage'), express.json({ limit: '2kb' }), wrap((req, res) => {
  const f = saveFeatures(req.body)
  if (f.screening) store.ensureScreenDept()
  auth.audit(req.user.id, 'features.saved', { features: f, ip: printing.clientIp(req) })
  io.emit('features:update')
  io.emit('departments:update')
  broadcast('features')
  res.json(f)
}))

// history taking / blood pressure before the exam room: a point calls a visit that still waits for the exam room (its exam queue keeps its place)
const screenGuard = guard('queue.call', () => SCREEN_DEPT)
const needScreening = needFeature('screening', 'สาขานี้ยังไม่ได้เปิดการเรียกซักประวัติ (ตั้งค่าห้อง → ฟีเจอร์เสริม)')
app.get('/api/staff/screening', screenGuard, needScreening, wrap((req, res) => {
  const counter = String(req.query.counter || '')
  const rows = store.screenCandidates().filter(t => !counter || routing.counterAccepts(SCREEN_DEPT, counter, t))
  res.json({ rows: rows.map(staffTicket), calling: store.screeningList().map(staffTicket), hidden: store.screenHidden(t => !counter || routing.counterAccepts(SCREEN_DEPT, counter, t)) })
}))
app.post('/api/staff/screening/:id/call', screenGuard, needScreening, wrap((req, res) => {
  const t = store.screenCall(req.params.id, String(req.body?.counter || ''), req.user.name || req.user.id)
  auth.audit(req.user.id, 'screening.call', { number: t.number, code: t.code, counter: t.scrCounter, ip: printing.clientIp(req) })
  // said out loud on the screens like any call: the number and the point (department SCR)
  broadcast('screen', { ...t, departmentId: SCREEN_DEPT, counter: t.scrCounter, status: 'called', calledAt: t.scrAt }, callLang(req.body?.lang), true)
  res.json(staffTicket(t))
}))
// the exam room skips history taking for a visit (the patient then shows in its list)
app.post('/api/staff/screening/:id/skip', guard('queue.call', deptOfTicket), needScreening, wrap((req, res) => {
  const t = store.screenSkip(req.params.id, req.user.name || req.user.id)
  auth.audit(req.user.id, 'screening.skip', { number: t.number, code: t.code, ip: printing.clientIp(req) })
  broadcast('screen', t)
  res.json(staffTicket(t))
}))
app.post('/api/staff/screening/:id/done', screenGuard, needScreening, wrap((req, res) => {
  const done = req.body?.done !== false
  const t = store.screenFinish(req.params.id, done, req.user.name || req.user.id)
  auth.audit(req.user.id, done ? 'screening.done' : 'screening.cancel', { number: t.number, code: t.code, ip: printing.clientIp(req) })
  broadcast('screen', t)
  res.json(staffTicket(t))
}))

app.post('/api/staff/tickets/:id/:action', guard('queue.call', deptOfTicket), ownTicketOnly, wrap((req, res) => {
  const t = store.updateStatus(req.params.id, req.params.action)
  if (req.params.action === 'cancel') auth.audit(req.user.id, 'queue.cancel', { number: t.number, code: t.code, departmentId: t.departmentId, ip: printing.clientIp(req) })
  broadcast(req.params.action === 'recall' ? 'called' : req.params.action, t, callLang(req.body?.lang))
  res.json(staffTicket(t))
}))

// Report over a date range (staff only: rows carry patient name / HN)
// A user limited to some departments (not admin) only ever gets those departments' tickets.
app.get('/api/staff/report', guard('report.view'), wrap(async (req, res) => {
  const u = req.user
  const own = u.role !== 'admin' && u.deptIds?.length ? u.deptIds : null
  const dept = req.query.dept || undefined
  if (own && dept && !own.includes(dept)) throw store.httpError(403, 'ไม่มีสิทธิ์ดูรายงานของแผนกนี้')
  res.json(await store.report({ from: req.query.from, to: req.query.to, fromTime: req.query.fromTime, toTime: req.query.toTime, departmentId: dept, departmentIds: own || undefined, zoneId: req.query.zone || undefined, groupId: req.query.group || undefined }))
}))

// The pharmacy's own report: the time the paper order was received, prepared, hard drugs prepared, drugs ready, and the gaps between them
app.get('/api/staff/report/pharmacy', guard('report.view'), wrap(async (req, res) => {
  const u = req.user
  if (u.role !== 'admin' && u.deptIds?.length && !u.deptIds.includes('PHA')) throw store.httpError(403, 'ไม่มีสิทธิ์ดูรายงานของห้องยา')
  res.json(await store.pharmacyReport({ from: req.query.from, to: req.query.to }))
}))

app.post('/api/staff/reset', guard('queue.reset'), (req, res) => {
  store.resetDay()
  broadcast('reset')
  res.json({ ok: true })
})

// Reprint a slip from another program (HIS): POST { vn, ip } with header X-Reprint-Key. `ip` = a machine whose printer is set at the
// printers page (the printer that machine prints on). Off unless REPRINT_API_KEY is set. Finds today's ticket by visit number
// (tickets issued from HIS registrations) or, failing that, by HN ("hn" in the body).
app.post('/api/reprint', wrap((req, res) => {
  const key = process.env.REPRINT_API_KEY
  if (!key) throw store.httpError(503, 'ยังไม่ได้เปิดใช้การพิมพ์ซ้ำจากโปรแกรมภายนอก (REPRINT_API_KEY)')
  const given = String(req.get('x-reprint-key') || '')
  if (given.length !== key.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key))) throw store.httpError(401, 'คีย์ไม่ถูกต้อง')
  const vn = String(req.body?.vn || '').trim()
  const hn = String(req.body?.hn || '').trim()
  const ip = String(req.body?.ip || '').trim()
  if (!vn && !hn) throw store.httpError(400, 'กรุณาระบุ vn (หรือ hn)')
  if (!ip) throw store.httpError(400, 'กรุณาระบุ ip ของเครื่องที่จะพิมพ์')
  const code = vn ? ticketCodeForVn(vn) : null
  const ticket = (code && store.findTicket(code)) || (hn ? store.latestTicketOfHn(hn) : null)
  if (!ticket) throw store.httpError(404, `ไม่พบคิวของ ${vn ? 'VN ' + vn : 'HN ' + hn} ในวันนี้`)
  const printer = printing.printerFor(ip)
  if (!printer) throw store.httpError(404, 'ไม่พบเครื่องพิมพ์ของ IP นี้ (ตั้งที่หน้า 🖨 เครื่องพิมพ์)')
  const job = queuePrint(ticket, printer.id, 'reprint')
  res.status(201).json({ id: job.id, number: ticket.number, printer: printer.name, online: printerOnline(printer.id) })
}))
app.get('/api/staff/his-queue', guard('master.manage'), (req, res) => res.json(hisQueueStatus()))
// the "which HIS station goes to which MediQ department (queue group)" page
app.get('/api/staff/his-stations', guard('master.manage'), wrap(async (req, res) => {
  res.json({ stations: await listStations(), departments: store.DEPARTMENTS.filter(d => d.id !== store.REG_ID).map(d => ({ id: d.id, name: d.name, entry: !!d.entry, rooms: d.counters.length })), zones: routing.routingConfig().zones.filter(z => z.kind !== 'reg').map(z => ({ id: z.id, name: z.name, example: routing.formatNumber(z, 1) })), groups: routing.routingConfig().groups.map(g => ({ id: g.id, name: g.name })), enabled: process.env.HIS_QUEUE_ENABLED === 'true', triggers: getTriggers(), ticketPer: getTicketPer(), printers: printing.adminView(printerOnline).printers.filter(p => p.enabled).map(p => ({ id: p.id, name: p.name, kind: p.kind || '' })), stationPrinters: getStationPrinters(), userPrinters: getUserPrinters(), pendingAt: pendingStationMap()?.at || null, now: Date.now() })
}))
// where a queue is issued from: the visit being opened (REG) and / or the OPD record being made (NRS)
app.put('/api/staff/his-triggers', guard('master.manage'), wrap((req, res) => res.json({ triggers: saveTriggers(req.body?.triggers) })))
// one queue per visit (VN) or per HN for the day
app.put('/api/staff/his-ticket-per', guard('master.manage'), wrap((req, res) => {
  const before = getTicketPer()
  const per = saveTicketPer(String(req.body?.per || ''))
  auth.audit(req.user.id, 'his-ticket-per.saved', { per, before })
  res.json({ per })
}))
// queue letter by the patient's right (OcmInsCod): the rules and the rights HIS knows
app.get('/api/staff/his-ins', guard('master.manage'), wrap(async (req, res) => {
  let insurances = []; let error = ''
  try { insurances = await listInsurances() } catch (e) { error = e.message }
  res.json({ rules: getInsRules(), mode: getInsMode(), insurances, error, zoneLetters: routing.routingConfig().zones.map(z => z.prefix) })
}))
app.put('/api/staff/his-ins', guard('master.manage'), wrap((req, res) => {
  const before = getInsMode()
  const rules = saveInsRules(req.body?.rules, req.body?.mode)
  auth.audit(req.user.id, 'his-ins.saved', { rules: rules.length, mode: getInsMode(), ...(before !== getInsMode() ? { modeBefore: before } : {}) })
  res.json({ rules, mode: getInsMode() })
}))
// ---- Locations: a printer with the PCs (agents) around it; the agent says which HIS user sits at its PC ----
const agentAuth = (req, res, next) => {
  const loc = locations.locationForKey(req.get('x-agent-key'))
  if (!loc) return res.status(401).json({ error: 'รหัสของ Location ไม่ถูกต้อง' })
  req.location = loc
  next()
}
app.post('/api/agent/identify', agentAuth, wrap(async (req, res) => {
  const uid = String(req.body?.uid || '').trim().toUpperCase()
  let name = ''
  try {
    if (process.env.AGENT_REQUIRE_PASSWORD === 'true') { // AGENT_REQUIRE_PASSWORD=true: the user types the HIS password too
      const r = await checkHisLogin(uid, req.body?.password)
      if (!r.user) throw store.httpError(401, r.reason === 'expired' ? 'รหัสผู้ใช้หมดอายุ' : 'รหัสผู้ใช้หรือรหัสผ่านไม่ถูกต้อง')
      name = r.user.name
    } else {
      const u = await lookupHisUser(uid)
      if (!u || u.expired) throw store.httpError(404, 'ไม่พบรหัสผู้ใช้นี้ใน HIS หรือหมดอายุ')
      name = u.name
    }
  } catch (e) { if (e.status) throw e; throw store.httpError(503, 'เชื่อมต่อฐานข้อมูลผู้ใช้ของโรงพยาบาลไม่ได้ กรุณาลองใหม่') }
  const r = locations.identify(req.location, { clientId: req.body?.clientId, host: req.body?.host, ip: printing.clientIp(req), uid, name })
  auth.audit(uid.toLowerCase(), 'agent.identify', { location: req.location.name, host: String(req.body?.host || ''), ip: printing.clientIp(req) })
  res.json({ ...r, requirePassword: process.env.AGENT_REQUIRE_PASSWORD === 'true' })
}))
app.post('/api/agent/beat', agentAuth, (req, res) => res.json({ ...locations.beat(req.location, req.body?.clientId), requirePassword: process.env.AGENT_REQUIRE_PASSWORD === 'true' }))
app.post('/api/agent/signout', agentAuth, (req, res) => { locations.signOut(req.body?.clientId); res.json({ ok: true }) })
// the admin side: make a location (its key is shown once), pick its printer, see who sits where
const locView = () => ({ locations: locations.listLocations(), sessions: locations.sessionsView(), printers: printing.adminView(printerOnline).printers.map(p => ({ id: p.id, name: p.name })) })
app.get('/api/staff/locations', guard('master.manage'), (req, res) => res.json(locView()))
app.post('/api/staff/locations', guard('master.manage'), wrap((req, res) => {
  if (req.body?.printerId && !printing.getPrinter(req.body.printerId)) throw store.httpError(400, 'ไม่พบเครื่องพิมพ์')
  const made = locations.createLocation(req.body || {})
  auth.audit(req.user.id, 'location.created', { name: made.location.name })
  res.status(201).json({ ...locView(), created: made.location, key: made.key })
}))
app.put('/api/staff/locations/:id', guard('master.manage'), wrap((req, res) => {
  if (req.body?.printerId && !printing.getPrinter(req.body.printerId)) throw store.httpError(400, 'ไม่พบเครื่องพิมพ์')
  locations.updateLocation(req.params.id, req.body || {})
  res.json(locView())
}))
app.post('/api/staff/locations/:id/key', guard('master.manage'), wrap((req, res) => {
  const made = locations.regenerateKey(req.params.id)
  auth.audit(req.user.id, 'location.key-renewed', { name: made.location.name })
  res.json({ ...locView(), key: made.key })
}))
app.delete('/api/staff/locations/:id', guard('master.manage'), wrap((req, res) => {
  locations.deleteLocation(req.params.id)
  auth.audit(req.user.id, 'location.deleted', { id: req.params.id })
  res.json(locView())
}))
// the HIS users that registered today (for binding a printer to each kiosk user)
app.get('/api/staff/his-users', guard('master.manage'), wrap(async (req, res) => res.json({ users: await listUsers() })))
function savePrinterBindings (body) {
  const prn = body?.printers // station -> printer (optional: left as it is when not sent)
  if (prn !== undefined) {
    if (!prn || typeof prn !== 'object') throw store.httpError(400, 'ข้อมูลจุดพิมพ์ไม่ถูกต้อง')
    for (const [code, v] of Object.entries(prn)) for (const id of (typeof v === 'object' && v ? [v.queue, v.guide] : [v])) if (id && !printing.getPrinter(id)) throw store.httpError(400, `ไม่พบเครื่องพิมพ์ ${id} (หน่วยงาน ${code})`)
    saveStationPrinters(prn)
  }
  const upr = body?.userPrinters // HIS user -> printer (optional)
  if (upr !== undefined) {
    if (!upr || typeof upr !== 'object') throw store.httpError(400, 'ข้อมูลจุดพิมพ์ของผู้ใช้ไม่ถูกต้อง')
    for (const [uid, id] of Object.entries(upr)) if (id && !printing.getPrinter(id)) throw store.httpError(400, `ไม่พบเครื่องพิมพ์ ${id} (ผู้ใช้ ${uid})`)
    saveUserPrinters(upr)
  }
}
// the same bindings without touching the station mapping (page บัตรพิมพ์ที่ไหน)
app.put('/api/staff/his-printers', guard('master.manage'), wrap((req, res) => {
  savePrinterBindings(req.body)
  auth.audit(req.user.id, 'his-printers.saved', { stations: Object.keys(getStationPrinters()).length, users: Object.keys(getUserPrinters()).length })
  res.json({ stationPrinters: getStationPrinters(), userPrinters: getUserPrinters() })
}))
app.put('/api/staff/his-stations', guard('master.manage'), wrap((req, res) => {
  const map = req.body?.map
  if (!map || typeof map !== 'object') throw store.httpError(400, 'ข้อมูลไม่ถูกต้อง')
  for (const [code, value] of Object.entries(map)) {
    if (value === GUIDE_ONLY) continue // a guide slip only, no queue: nothing to check
    const [dept, zone, group] = String(value || '').split('@') // "GEN", "GEN@A", "GEN@A@CSH" (department@zone@group)
    if (dept && !store.getDept(dept)) throw store.httpError(400, `ไม่พบแผนก ${dept} (หน่วยงาน ${code})`)
    if (zone && !routing.zoneById(zone)) throw store.httpError(400, `ไม่พบโซน ${zone} (หน่วยงาน ${code})`)
    if (zone && routing.zoneById(zone).kind === 'reg') throw store.httpError(400, `โซน ${zone} เป็นของเวชระเบียน ใช้กับหน่วยงาน HIS ไม่ได้ (หน่วยงาน ${code})`)
    if (group && !routing.routingConfig().groups.some(g => g.id === group)) throw store.httpError(400, `ไม่พบกลุ่มผู้ป่วย ${group} (หน่วยงาน ${code})`)
  }
  // an empty list over a saved one stops every HIS queue: only when the page says the admin confirmed it
  if (!Object.keys(map).length && Object.keys(pendingStationMap()?.map || getStationMap()).length && req.body?.confirmEmpty !== true) throw store.httpError(409, 'ไม่ได้เลือกหน่วยงานใดเลย การบันทึกจะล้างการจับคู่เดิมทั้งหมด (ยกเลิกแล้ว ยังไม่ได้เปลี่ยนอะไร)')
  savePrinterBindings(req.body)
  const { map: saved, at } = scheduleStationMap(map) // used a minute from now
  auth.audit(req.user.id, 'his-stations.saved', { stations: Object.keys(saved).length, ...(at ? { effectiveAt: new Date(at).toISOString() } : {}) })
  res.json({ ok: true, saved: Object.keys(saved).length, pendingAt: at, now: Date.now() })
}))

// the colours of the patients' tracking page (one look for everybody of this hospital): the hospital's own /track page asks with /api/hospitals,
// the online site gets it with the visits (a change re-sends today's visits)
app.get('/api/hospitals', (req, res) => res.json({ default: '', hospitals: [], theme: trackTheme(), trackStyle: trackStyle() }))
app.get('/api/staff/track-theme', guard('master.manage'), (req, res) => res.json({ theme: trackTheme(), themes: TRACK_THEME_IDS, voiceRate: trackVoiceRate(), voiceRates: VOICE_RATES, style: trackStyle(), styles: TRACK_STYLES, show: trackShow(), order: trackOrder(), items: trackItems() }))
app.put('/api/staff/track-theme', guard('master.manage'), express.json({ limit: '16kb' }), wrap(async (req, res) => {
  // either the colours or the speed of the spoken alerts (or both)
  if (req.body?.theme != null) auth.audit(req.user.id, 'track-theme.saved', { theme: saveTrackTheme(String(req.body.theme)) })
  if (req.body?.voiceRate != null) auth.audit(req.user.id, 'track-voice-rate.saved', { voiceRate: saveTrackVoiceRate(req.body.voiceRate) })
  if (req.body?.style != null) auth.audit(req.user.id, 'track-style.saved', { style: saveTrackStyle(String(req.body.style)) })
  if (req.body?.show != null) auth.audit(req.user.id, 'track-show.saved', { show: saveTrackShow(req.body.show) })
  if (req.body?.order != null || req.body?.items != null) auth.audit(req.user.id, 'track-layout.saved', saveTrackLayout({ order: req.body.order, items: req.body.items }))
  onlineSync.rescan()
  res.json({ ok: true, theme: trackTheme(), voiceRate: trackVoiceRate(), style: trackStyle(), show: trackShow(), order: trackOrder(), items: trackItems() })
}))

// how this hospital hands the public queue to AIA-GO (the password and the feed key are never sent back)
app.get('/api/staff/online-sync', guard('master.manage'), wrap((req, res) => res.json(onlineSync.settingsView())))
app.put('/api/staff/online-sync', guard('master.manage'), wrap(async (req, res) => {
  const { generatedKey } = await onlineSync.saveSettings(req.body)
  auth.audit(req.user.id, 'online-sync.saved', { mode: req.body.mode, site: req.body.site, newKey: !!generatedKey }) // no password, no key
  res.json({ ok: true, generatedKey, ...onlineSync.settingsView() })
}))
app.post('/api/staff/online-sync/test', guard('master.manage'), wrap(async (req, res) => res.json(await onlineSync.testSql(req.body?.sql))))

// ---------- realtime ----------
io.on('connection', socket => {
  socket.emit('app:version', APP_VERSION) // a page that was open before the server was updated learns the new version when it reconnects
  socket.emit('queue:update', snapshot())
  socket.on('track', arg => {
    const code = typeof arg === 'object' && arg ? arg.code : arg
    const t = store.findTicket(code)
    if (!t) return
    socket.join(`ticket:${t.code}`)
    socket.emit('ticket:update', publicTicket(t))
  })
  socket.on('untrack', arg => socket.leave(`ticket:${String(typeof arg === 'object' && arg ? arg.code : arg).toUpperCase()}`))
  socket.on('printer:join', id => socket.join(`printer:${id}`))
  socket.on('staff:join', token => { if (auth.userFromToken(token)) socket.join('staff') })
})

// the user manual (docs/manual.html), for anyone on the network
app.get('/manual', (req, res) => res.sendFile(path.resolve('../docs/manual.html')))
app.get('/manual/update', (req, res) => res.sendFile(path.resolve('../docs/update-summary.html'))) // what the latest update changed, with pictures
app.use('/manual/videos', express.static(path.resolve('../docs/videos'), { index: false })) // the demo clips shown in the manual (range requests: seeking works)

// ---------- serve built frontend (production) ----------
// frontend/dist/<app>/ holds one independently built app each. Their assets are served under /_apps/<app>/ (with the
// app's own config.json), their pages at the same URLs as always. Any app can instead be hosted on its own: see README.
const dist = process.env.FRONTEND_DIST ? path.resolve(process.env.FRONTEND_DIST) : path.resolve('../frontend/dist')
const APP_PAGES = [['/kiosk', 'kiosk'], ['/display', 'display'], ['/staff', 'staff'], ['/printer', 'printer'], ['/dashboard', 'dashboard'], ['/track', 'patient']]
// when the page of an app was last built: a program that stays open for days (display, kiosk, printer station, call window) asks this and reloads by itself on a new version
app.get('/api/build', (req, res) => { try { res.json({ id: String(fs.statSync(path.join(dist, String(req.query.app || 'patient').replace(/[^a-z]/g, ''), 'index.html')).mtimeMs) }) } catch { res.json({ id: null }) } })
const isBuilt = (name) => fs.existsSync(path.join(dist, name, 'index.html'))
const pageOf = (name) => (req, res) => res.sendFile(path.join(dist, name, 'index.html'))

for (const name of new Set(['patient', ...APP_PAGES.map(([, n]) => n)])) {
  if (isBuilt(name)) app.use(`/_apps/${name}`, express.static(path.join(dist, name), { index: false, maxAge: '1h' }))
}
for (const [prefix, name] of APP_PAGES) {
  if (isBuilt(name)) app.get([prefix, `${prefix}/*`], pageOf(name))
}
// everything else (the home page, unknown paths) belongs to the patient app
if (isBuilt('patient')) app.get(/^\/(?!api|socket\.io|_apps).*/, pageOf('patient'))

app.use('/api', (req, res) => res.status(404).json({ error: `เซิร์ฟเวอร์นี้ไม่มีบริการ ${req.method} ${req.originalUrl.split('?')[0]} (ยังเป็นรุ่นเก่า? ลงไฟล์อัปเดตล่าสุดแล้วรีสตาร์ท)` }))
app.use((err, req, res, next) => {
  res.status(err.status || 500).json({ error: err.message || 'Server error', ...(typeof err.code === 'string' && err.status ? { code: err.code } : {}) })
})

server.listen(PORT, () => console.log(`🏥 Queue API running on http://localhost:${PORT}`))

// Optional HTTPS on its own port next to the plain one (no nginx needed): set HTTPS_CERT and HTTPS_KEY to the certificate files
// (e.g. an mkcert certificate the PCs already trust). The name in the certificate must be the name the PCs use to reach this server.
if (process.env.HTTPS_CERT && process.env.HTTPS_KEY) {
  try {
    const httpsPort = Number(process.env.HTTPS_PORT) || 3056
    const httpsServer = https.createServer({ cert: fs.readFileSync(process.env.HTTPS_CERT), key: fs.readFileSync(process.env.HTTPS_KEY) }, app)
    io.attach(httpsServer, { cors: { origin: '*' } })
    httpsServer.listen(httpsPort, () => console.log(`🔒 HTTPS also on port ${httpsPort}`))
  } catch (e) {
    console.error('[https] not started:', String(e?.message || e).slice(0, 200)) // the plain HTTP port keeps working
  }
}

const printZoneOf = new Map() // ticket code -> the zone it was registered in, for queues a right rule sent to another zone (kept in memory: after a restart they are found by search)
// the patient's data of each guide-only job (job id -> label), kept in memory so names and HNs are not written to the printers file
const guideOnlyData = new Map()
// a guide slip with no queue (a guide-only HIS station, or its reprint from the call page) at printer p
function printGuideJob (p, { ip, station, uid, hn, patientName, slip }, reason = 'guide') {
  const job = printing.createJob({ number: 'ใบนำทาง', code: '', printerId: p.id, reason, guideOnly: true })
  guideOnlyData.set(job.id, { fullName: String(patientName || '').replace(/\s+/g, ' ').trim(), hnRaw: String(hn || '').trim(), hn: String(hn || '').replace(/\s+/g, ' ').trim(), name: maskedName(patientName), ...(slip || {}) })
  if (guideOnlyData.size > 500) guideOnlyData.delete(guideOnlyData.keys().next().value)
  io.to(`printer:${p.id}`).emit('print:job', { id: job.id })
  hisRouted.unshift({ at: Date.now(), number: reason === 'reprint' ? 'ใบนำทาง (พิมพ์ซ้ำ)' : 'ใบนำทาง (ไม่ออกคิว)', zone: '', trigger: '', station: station || '', uid: uid || '', ip: ip || '', printerId: p.id, printerName: p.name, via: 'ip' })
  hisRouted.length = Math.min(hisRouted.length, 30)
  io.to('staff').emit('printing:update')
  return job
}
const hisRouted = [] // the last HIS tickets: { at, number, zone, ip, printerId, via } (via: ip = the issuing computer's printer, zone, forced, main, none)

// Tickets issued automatically from registrations in the hospital system (HIS_QUEUE_ENABLED=true; read-only on the HIS side)
store.setReservePlan(reserveEveries) // the numbers kept for the queues of a right (mode เว้นเลขคิว)
// the ID card number of today's patients, for finding a queue without the slip (read from the HIS a batch at a time; memory only)
onPatientInfo(() => onlineSync.rescan())
setInterval(() => { fillPatientInfo(store.todayVisits().map(t => t.hn)).catch(() => {}) }, 20_000).unref()
let lastRefsKey = ''
let lastRefsAt = 0
let warnedRefs = false
let warnedNoRefs = false
const hisDeps = {
  departmentForZone: store.departmentForZone,
  isEntryDepartment: (id) => !!store.getDept(id)?.entry,
  // the patient is at another station (or the station is restored after a restart): rooms limited to stations follow it
  setStation: (code, station) => { const t = store.findTicket?.(code); if (store.setTicketStation(code, station) && t) broadcast('route', t) },
  // the station's zone changed: the waiting queue is cancelled and a new one issued (create with `replaces`)
  replaceable: (code) => store.replaceableTicket(code),
  setChange: (change) => store.setTicketChange(change),
  // sent on in the HIS (cashier / pharmacy) without being called here: no longer counted ahead of the others on the patients' phones
  isFinalDepartment: (id) => { const d = store.getDept(id); return !!d && !d.entry && !d.addon && id !== store.REG_ID },
  setAway: (code, station) => { if (store.setTicketAway(code, station)) { const t = store.findTicket?.(code); if (t) broadcast('route', t) } },
  // the registration numbers (OcmNum) of today's queues, copied to SQL (table dbo.QueueHisRef, procedure dbo.usp_GetQueueByOcmNum) when something changed. Only with the SQL storage.
  saveRefs: (date, refs) => {
    const st = store.getStorage?.()
    if (!st?.saveHisRefs) { if (!warnedRefs) { warnedRefs = true; console.warn('[his] เก็บข้อมูลคิวเป็นไฟล์ ไม่ใช่ SQL: จึงไม่เขียนเลข OcmNum ลงตาราง dbo.QueueHisRef (ต้องตั้ง MEDIQ_SQL_SERVER)') } return }
    if (!refs.length) { if (!warnedNoRefs) { warnedNoRefs = true; console.warn('[his] ยังไม่มีเลข OcmNum ของคิววันนี้ที่มาจากทะเบียน HIS ให้เขียนลง SQL') } return }
    // sent when something changed, and again every 30 s: the SQL only takes a registration whose queue is already saved there (the queue is saved a moment after it is issued),
    // so the first copy of a new queue could be skipped and, with nothing changed, never sent again
    const key = date + '|' + JSON.stringify(refs)
    if (key === lastRefsKey && Date.now() - lastRefsAt < 30_000) return
    lastRefsKey = key
    lastRefsAt = Date.now()
    st.saveHisRefs(date, refs).catch(e => { lastRefsKey = ''; lastRefsAt = 0; console.error('[his] could not copy the registration numbers to SQL:', e.message) })
  },
  // the visits of a queue changed (one patient, more visits, one queue): the rooms see it at once
  setVisits: (code, visits) => { if (store.setTicketVisits(code, visits)) { const t = store.findTicket?.(code); if (t) broadcast('route', t) } },
  // a guide-only station: a guide slip, no queue, at the printer bound to the IP of the computer that registered the visit (null = no such printer on auto)
  printGuide: (a) => {
    const p = printing.routePrinter(a.ip)
    return p && p.auto !== false ? printGuideJob(p, a) : null
  },
  create: ({ doctorCode, registeringIp, trigger, station, uid, printZone, slip, replaces, ...data }) => {
    // printZone = the zone of the station the patient registered at. A rule by the patient's right can send the queue to another zone (data.zone): the slip
    // is still printed by the printer of the place the patient is at, so printers are chosen by printZone.
    const pz = printZone || data.zone || ''
    // HIS doctor code -> MediQ doctor (HIS_QUEUE_DOCTOR_MAP="D01:dr-1,..."): asked for only when that doctor is in the room now, else any room
    const pair = String(process.env.HIS_QUEUE_DOCTOR_MAP || '').split(',').map(x => x.split(':').map(y => y.trim())).find(p => p[0] && p[0].toUpperCase() === String(doctorCode || '').trim().toUpperCase())
    const doctorId = pair?.[1] && store.getDoctor(pair[1])?.active && store.isDoctorPresent(data.departmentId, pair[1]) ? pair[1] : null
    // HIS_QUEUE_REQUIRE_PRINTER=true: a queue is issued only when a slip can be printed for it; otherwise it waits and is tried again at the next poll
    if (process.env.HIS_QUEUE_REQUIRE_PRINTER === 'true') {
      const probe = printing.printerForHisVia({ ip: registeringIp, zone: pz, group: data.group || '', forcedId: process.env.HIS_QUEUE_PRINTER, trigger, stationPrinterId: stationQueueId(station), userPrinterId: getUserPrinters()[String(uid || '').toUpperCase()], locationPrinterId: locations.printerIdForUid(uid) })
      if (!probe.printer) throw Object.assign(new Error('ไม่มีเครื่องพิมพ์ที่ใช้ได้ จึงยังไม่ออกคิว (ตรวจที่หน้าเครื่องพิมพ์บัตรคิว: เปิดใช้งาน, โหมดอัตโนมัติ, ผูกสถานี/โซน)'), { noPrinter: true })
    }
    const t = store.createTicket({ ...data, station, doctorId, hisDoctor: doctorCode, insName: slip?.ins || '', hisDoctorName: slip?.doctor || '' })
    // stamped before anyone is told, so the screens and the slip of the new queue already say so
    const old = replaces ? store.replaceTicket(replaces.code, t, { station: replaces.station, reason: replaces.reason }) : null
    broadcast('created', t)
    if (old) { broadcast('route', old); auth.audit('system', 'queue.station-changed', { ...t.stationChange }) }
    if (slip && t?.code) { slipInfoOf.set(t.code, slip); if (slipInfoOf.size > 5000) slipInfoOf.delete(slipInfoOf.keys().next().value) }
    // print the slip at the printer of the computer that registered the visit in the HIS (its IP in the printers page table), else the zone's
    // printer, else HIS_QUEUE_PRINTER, else the main printer
    if (pz && pz !== (t.zone || '')) { printZoneOf.set(t.code, pz); if (printZoneOf.size > 3000) printZoneOf.delete(printZoneOf.keys().next().value) }
    const { printer, via } = printing.printerForHisVia({ ip: registeringIp, zone: pz, group: t.group || '', forcedId: process.env.HIS_QUEUE_PRINTER, trigger, stationPrinterId: stationQueueId(station), userPrinterId: getUserPrinters()[String(uid || '').toUpperCase()], locationPrinterId: locations.printerIdForUid(uid) })
    hisRouted.unshift({ at: Date.now(), number: t.number, zone: t.zone || '', trigger: trigger || '', station: station || '', uid: uid || '', ip: registeringIp || '', printerId: printer?.id || null, printerName: printer?.name || null, via }) // for the printers page: which computer issued it and where it printed
    hisRouted.length = Math.min(hisRouted.length, 30)
    if (printer) {
      // the zone has a printer of its own for the guide slip: the queue slip stays at the queue printer, the guide slip goes to the other one
      const guidePrinter = via === 'zone' ? printing.zoneGuidePrinter(pz || t.zone) : via === 'station' ? printing.enabledPrinter(stationGuideId(station)) : null
      if (guidePrinter && guidePrinter.id !== printer.id) {
        queuePrint(t, printer.id, 'new', 'queue')
        queuePrint(t, guidePrinter.id, 'new', 'guide')
      } else queuePrint(t, printer.id, 'new')
      io.to('staff').emit('printing:update')
    }
    return t
  }
}
startHisQueue(hisDeps)
// lab / X-ray orders in the HIS: each has its own switch (features hisOrderLab / hisOrderXray); nothing is read while both are off
const orderDeps = { featureOn, lacksInfo: (code) => store.lacksInfo(code), noteInfo: (code, v) => { if (code && store.noteTicketInfo(code, v)) { const t = store.findTicket(code); if (t) broadcast('route', t) } }, labCodes: (code) => store.labCodesOf(code), noteResult: (code, kind, res) => { if (store.noteOrderResult(code, kind, res)) { const t = store.findTicket(code); if (t) broadcast('route', t) } }, headsWithHn: () => store.headsWithHn(), noteDrug: (code, codes) => { store.noteDrugOrder(code, codes); const t = store.findTicket(code); if (t) broadcast('route', t) }, noteOrder: (code, kind, codes) => { const made = store.noteOrder(code, kind, codes); if (!made) return false; if (made.orderFrom) broadcast('created', made); const t = store.findTicket(code); if (t) broadcast('route', t); return true } }
let ordersBusy = false
// drugCheck: the waiting visits are copied to SQL (dbo.QueueDrugCheck); the ones another program confirmed there (by HN) go on to the cashier.
// With the switch off, anything still waiting goes on at once (as before).
let drugBusy = false
const drugLooked = new Map() // code -> when Qdee last looked in the HIS for its drug orders
let drugSynced = new Set()
let drugApplied = []
setInterval(async () => {
  if (drugBusy) return
  drugBusy = true
  try {
    if (!featureOn('drugCheck')) { for (const t of store.drugReceived({ all: true })) broadcast('created', t); return }
    // Qdee looks in the HIS itself for the visits it could not judge when the nurse sent them (HIS was unreachable then, or the drugs were keyed a little later)
    if (featureOn('drugAuto')) {
      for (const t of store.drugWaiting().filter(x => x.drugKnown !== 'has' && Date.now() - (drugLooked.get(x.code) || 0) > 20_000).slice(0, 5)) {
        drugLooked.set(t.code, Date.now())
        const look = await drugOrdersOf(t.code, t.hn)
        if (!look) continue
        if (!look.has) { const done = store.drugReceived({ code: t.code, hasDrug: false }); done.forEach(d => broadcast('created', d)); auth.audit('system', 'queue.drugAuto', { number: t.number, code: t.code, drug: 'none' }) }
        else if (!featureOn('drugCheckSql')) { const done = store.drugReceived({ code: t.code, hasDrug: true }); done.forEach(d => broadcast('created', d)); auth.audit('system', 'queue.drugAuto', { number: t.number, code: t.code, drug: 'has' }) }
        else { store.markDrugKnown(t.code, look.codes); broadcast('route', t) }
      }
    }
    if (!featureOn('drugCheckSql')) return // by hand only
    const waiting = store.drugWaiting()
    const st = store.getStorage?.()
    if (!st?.drugCheckSync) { if (!global.__drugFile) { global.__drugFile = true; console.warn('[drug] เก็บข้อมูลคิวเป็นไฟล์ ไม่ใช่ SQL: โปรแกรมอื่นจึงยืนยันรับยาทาง SQL ไม่ได้ (พยาบาลกด "รับยาแล้ว" เองได้)') } return }
    const codes = new Set(waiting.map(t => t.code))
    const gone = [...drugSynced].filter(c => !codes.has(c)) // sent on by hand meanwhile: closed in SQL too
    const confirmed = await st.drugCheckSync(new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), waiting.map(t => ({ code: t.code, number: t.number, hn: t.hn || '', name: t.patientName || '', at: new Date(t.drugWaitAt + 7 * 3600e3).toISOString().slice(0, 23) })), [...drugApplied, ...gone])
    drugApplied = []
    if (!confirmed) return
    drugSynced = new Set(codes)
    for (const { code: c, hasDrug } of confirmed) {
      const done = store.drugReceived({ code: c, hasDrug })
      if (done.length) { auth.audit('system', 'queue.drugReceived', { number: done[0].number, code: c, by: 'sql' }); done.forEach(t => broadcast('created', t)) }
      drugApplied.push(c)
    }
  } catch (e) { console.warn('[drug] ตรวจรับยาไม่สำเร็จ:', String(e?.message || e).slice(0, 200)) } finally { drugBusy = false }
}, 5000).unref?.()
// externalCall (script 027): requests another program wrote with dbo.usp_Qdee_Call / usp_Qdee_Complete (SQL Server only). Done here with the same rules as the web page; the result goes back to the row.
let extBusy = false
setInterval(async () => {
  if (extBusy) return
  const st = store.getStorage?.()
  if (!st?.externalCallsPending) return
  extBusy = true
  try {
    const rows = await st.externalCallsPending()
    for (const r of rows || []) {
      const body = { com: r.OcmNum, uid: r.Uid, departmentId: r.DepartmentId, counter: r.Counter, lang: r.Lang, addons: String(r.Addons || '').split(',').map(x => x.trim()).filter(Boolean), group: r.GroupId || '', zone: r.ZoneId || '' }
      try {
        const u = await embedUserBy(r.Uid, 'sql')
        const act = String(r.Action || '')
        let out, text = 'เรียกแล้ว'
        if (act === 'complete') { out = await embedDoComplete(u, body, 'sql'); text = 'เสร็จสิ้นแล้ว' }
        else if (act === 'pha-state') { out = await embedPhaState(u, { ...body, prepState: r.PrepState }, 'sql'); text = 'บันทึกสถานะห้องยาแล้ว' }
        else if (act === 'pha-skip') { out = await embedPhaSkipDone(u, body, 'sql', 'skip'); text = 'บันทึกไม่มาตามเรียกแล้ว' }
        else if (act === 'pha-done') { out = await embedPhaSkipDone(u, body, 'sql', 'done'); text = 'จ่ายยาเสร็จสิ้นแล้ว' }
        else if (act === 'pha-call') { out = await embedDoCall(u, { ...body, departmentId: 'PHA', floor: r.FloorName || '' }, 'sql') }
        else out = await embedDoCall(u, body, 'sql')
        await st.externalCallDone(r.CallId, true, text, out.ticket?.number)
      } catch (e) { await st.externalCallDone(r.CallId, false, e?.message || String(e)) }
    }
  } catch (e) { console.warn('[ext] เรียกจากโปรแกรมอื่นผ่าน SQL ไม่สำเร็จ:', String(e?.message || e).slice(0, 200)) } finally { extBusy = false }
}, 2000).unref?.()
// the pharmacy's list and counters for another program (script 028), refreshed every 5 s (only written when something changed)
let phaPubBusy = false
setInterval(async () => {
  if (phaPubBusy) return
  const st = store.getStorage?.()
  if (!st?.pharmacySync) return
  phaPubBusy = true
  try { await st.pharmacySync(new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), store.pharmacyRows(), store.pharmacyCounters()) } catch (e) { console.warn('[pha] ส่งสถานะห้องยาไป SQL ไม่สำเร็จ:', String(e?.message || e).slice(0, 200)) } finally { phaPubBusy = false }
}, 5000).unref?.()
setInterval(async () => { if (ordersBusy) return; ordersBusy = true; try { await pollOrders(orderDeps) } finally { ordersBusy = false } }, Math.max(5, Number(process.env.HIS_ORDER_INTERVAL) || 10) * 1000).unref?.()
const pollHisNow = () => pollOnce(hisDeps)

// leaving: write what is still pending before the process ends
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { try { await Promise.all([store.flush(), hisQueueSaved()]) } finally { process.exit(0) } })
