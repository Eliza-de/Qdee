// Queue store. Everything the queue logic touches lives in memory and is synchronous; ./storage keeps it on disk
// (JSON files) or in SQL Server (MEDIQ_SQL_SERVER set) by following every change. Call `await init()` once at start-up.
import * as pharmacyLog from './pharmacyLog.js'
import * as activityLog from './activityLog.js'
import crypto from 'node:crypto'
import { screeningFor, SCREEN_DEPT, featureOn } from './features.js'
import { createStorage } from './storage/index.js'
import { counterAccepts, checkRoute, routeNeeds, zoneById, zoneOfDepartment, zoneCounterKey, formatNumber, defaultGroupOf, forgetDepartment, routingConfig, zoneName, groupName, zonesOfCounter, isRoomClosed, groupOfCounter } from './routing.js'

// Room names are generated so a ward with 12 rooms is one number, not 12 strings
const rooms = (label, n) => Array.from({ length: n }, (_, i) => `${label} ${i + 1}`)

// Defaults for a first run; after that the admin page edits data/departments.json (master data)
const DEFAULT_DEPARTMENTS = [
  { id: 'GEN', prefix: 'A', name: 'อายุรกรรมทั่วไป', nameEn: 'General Medicine', color: '#22d3ee', icon: '🩺', counters: rooms('ห้องตรวจ', 12), avgMinutes: 8, entry: true },
  { id: 'PED', prefix: 'B', name: 'กุมารเวช', nameEn: 'Pediatrics', color: '#a78bfa', icon: '🧸', counters: rooms('ห้องตรวจเด็ก', 6), avgMinutes: 10, entry: true },
  { id: 'DEN', prefix: 'C', name: 'ทันตกรรม', nameEn: 'Dental', color: '#34d399', icon: '🦷', counters: ['ยูนิต 1', 'ยูนิต 2'], avgMinutes: 15, entry: true, addon: true, addonOrder: 2 },
  { id: 'LAB', prefix: 'L', name: 'ห้องปฏิบัติการ / เจาะเลือด', nameEn: 'Laboratory', color: '#fbbf24', icon: '🧪', counters: ['จุดเจาะเลือด 1', 'จุดเจาะเลือด 2', 'จุดเจาะเลือด 3'], avgMinutes: 4, addon: true, addonOrder: 1 },
  { id: 'XRY', prefix: 'X', name: 'เอกซเรย์', nameEn: 'X-ray', color: '#fb923c', icon: '🦴', counters: ['ห้องเอกซเรย์ 1', 'ห้องเอกซเรย์ 2'], avgMinutes: 6, addon: true, addonOrder: 3 },
  { id: 'PHA', prefix: 'P', name: 'ห้องยา', nameEn: 'Pharmacy', color: '#f472b6', icon: '💊', counters: ['ช่องรับยา 1', 'ช่องรับยา 2'], avgMinutes: 3 },
  { id: 'FIN', prefix: 'F', name: 'การเงิน', nameEn: 'Cashier', color: '#60a5fa', icon: '💳', counters: ['ช่อง 1', 'ช่อง 2'], avgMinutes: 3 },
  // Registration: patients take this number themselves at the registration kiosk. A queue of its own (its own numbers, one step, kept out
  // of the exam-room figures); the exam queue starts after registration, from the HIS, and runs as one number up to the pharmacy.
  { id: 'REG', prefix: 'R', name: 'ลงทะเบียน', nameEn: 'Registration', color: '#f43f5e', icon: '📝', counters: rooms('จุดลงทะเบียน', 6), avgMinutes: 3 }
]
export const REG_ID = 'REG'

// Edited in place so every importer keeps seeing the live list
export const DEPARTMENTS = DEFAULT_DEPARTMENTS.map(d => ({ ...d }))
// FIN and PHA end every visit (see defaultJourney) and the exam-room flow depends on them, so they cannot be removed
const CORE_IDS = ['LAB', 'XRY', 'FIN', 'PHA', 'REG'] // the exam departments (GEN / PED / DEN) are only the starting set: a hospital builds its own

// Create or update one department from the admin page. Validates everything the queue logic relies on.
export function saveDepartment (id, input = {}) {
  id = String(id).toUpperCase()
  if (!/^[A-Z0-9]{2,5}$/.test(id)) throw httpError(400, 'รหัสแผนกใช้ A-Z และ 0-9 ยาว 2–5 ตัว')
  const existing = getDept(id)
  const name = String(input.name ?? existing?.name ?? '').trim().slice(0, 60)
  if (!name) throw httpError(400, 'กรุณาใส่ชื่อแผนก')
  const prefix = String(input.prefix ?? existing?.prefix ?? '').trim().toUpperCase()
  if (!/^[A-Z]$/.test(prefix)) throw httpError(400, 'ตัวอักษรนำหน้าเลขคิวต้องเป็น A-Z หนึ่งตัว')
  if (DEPARTMENTS.some(d => d.id !== id && d.prefix === prefix)) throw httpError(409, `ตัวอักษร ${prefix} ถูกใช้โดยแผนกอื่นแล้ว`)
  const color = String(input.color ?? existing?.color ?? '#22d3ee')
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw httpError(400, 'สีต้องเป็นรหัส #RRGGBB')
  const counters = [...new Set((input.counters ?? existing?.counters ?? []).map(c => String(c).trim().slice(0, 40)).filter(Boolean))]
  if (!counters.length || counters.length > 60) throw httpError(400, 'ต้องมีจุดบริการ 1–60 จุด')
  const avgMinutes = Math.min(Math.max(Number(input.avgMinutes ?? existing?.avgMinutes ?? 5) || 5, 1), 120)
  const dept = {
    id,
    prefix,
    name,
    nameEn: String(input.nameEn ?? existing?.nameEn ?? '').slice(0, 60),
    color,
    icon: String(input.icon ?? existing?.icon ?? '🏥').slice(0, 8),
    counters,
    avgMinutes,
    digits: Math.min(Math.max(Math.round(Number(input.digits ?? existing?.digits ?? 3)) || 3, 1), 5), // zero padding of the number when no zone gives one: A001 / A01 / A1
    entry: !!(input.entry ?? existing?.entry),
    addon: !!(input.addon ?? existing?.addon)
  }
  if (dept.addon) dept.addonOrder = Number(input.addonOrder ?? existing?.addonOrder ?? 50) || 50
  if (existing) Object.assign(existing, { addonOrder: undefined }, dept)
  else DEPARTMENTS.push(dept)
  save()
  return getDept(id)
}

// a room was renamed: the doctor in it today stays there
export function renameRoomState (departmentId, from, to) {
  const a = state.assignments?.[departmentId]
  if (a && from in a) { a[to] = a[from]; delete a[from]; save() }
}

export function removeDepartment (id) {
  id = String(id).toUpperCase()
  if (CORE_IDS.includes(id)) throw httpError(409, 'แผนกหลักของระบบลบไม่ได้ (แก้ไขได้)')
  const i = DEPARTMENTS.findIndex(d => d.id === id)
  if (i < 0) throw httpError(404, 'ไม่พบแผนก')
  if (state.tickets.some(t => t.departmentId === id && ['waiting', 'called', 'serving'].includes(t.status))) {
    throw httpError(409, 'ยังมีคิวค้างอยู่ในแผนกนี้')
  }
  DEPARTMENTS.splice(i, 1)
  // nothing may keep pointing at a department that is gone: doctors, today's room assignments, zones / service areas
  DOCTORS.forEach(d => { d.deptIds = d.deptIds.filter(x => x !== id) })
  delete state.assignments?.[id]
  forgetDepartment(id)
  save()
}

// ---------- doctors (master data) and who sits in which room today ----------
export const DOCTORS = []

export const getDoctor = (id) => DOCTORS.find(d => d.id === id)

// deptIds = exam departments the doctor works in (empty = any)
export function saveDoctor (id, input = {}) {
  id = String(id).toLowerCase()
  if (!/^[a-z0-9-]{1,20}$/.test(id)) throw httpError(400, 'รหัสแพทย์ใช้ a-z 0-9 และ - (ไม่เกิน 20 ตัว)')
  const existing = getDoctor(id)
  const name = String(input.name ?? existing?.name ?? '').trim().slice(0, 60)
  if (!name) throw httpError(400, 'กรุณาใส่ชื่อแพทย์')
  const deptIds = [...new Set(input.deptIds ?? existing?.deptIds ?? [])].filter(d => getDept(d)?.entry)
  const doctor = { id, name, deptIds, active: input.active ?? existing?.active ?? true }
  if (existing) Object.assign(existing, doctor)
  else DOCTORS.push(doctor)
  save()
  return getDoctor(id)
}

export function removeDoctor (id) {
  const i = DOCTORS.findIndex(d => d.id === id)
  if (i < 0) throw httpError(404, 'ไม่พบแพทย์')
  DOCTORS.splice(i, 1)
  for (const rooms of Object.values(state.assignments || {})) {
    for (const [counter, doctorId] of Object.entries(rooms)) if (doctorId === id) delete rooms[counter]
  }
  save()
  save()
}

// state.assignments = { GEN: { 'ห้องตรวจ 5': 'somchai' } }  (cleared at midnight: doctors sit down again each day)
export const roomDoctorId = (departmentId, counter) => state.assignments?.[departmentId]?.[counter] || null
export const isDoctorPresent = (departmentId, doctorId) => Object.values(state.assignments?.[departmentId] || {}).includes(doctorId)

export function assignments () {
  rollDay()
  return state.assignments
}

// doctorId = null empties the room. A doctor can only be in one room, so assigning moves them.
export function assignDoctor (departmentId, counter, doctorId) {
  rollDay()
  const dept = getDept(departmentId)
  if (!dept) throw httpError(404, 'ไม่พบแผนก')
  if (!dept.counters.includes(counter)) throw httpError(404, 'ไม่พบห้อง')
  state.assignments ||= {}
  if (doctorId) {
    const doctor = getDoctor(doctorId)
    if (!doctor || !doctor.active) throw httpError(404, 'ไม่พบแพทย์')
    if (doctor.deptIds.length && !doctor.deptIds.includes(departmentId)) throw httpError(409, `${doctor.name} ไม่ได้ประจำแผนกนี้`)
    for (const rooms of Object.values(state.assignments)) {
      for (const [c, d] of Object.entries(rooms)) if (d === doctorId) delete rooms[c]
    }
    state.assignments[departmentId] ||= {}
    state.assignments[departmentId][counter] = doctorId
  } else if (state.assignments[departmentId]) {
    delete state.assignments[departmentId][counter]
  }
  save()
  return state.assignments
}

// Priority: lower number = called first
export const PRIORITIES = {
  emergency: { level: 0, label: 'เร่งด่วน' },
  elderly: { level: 1, label: 'ผู้สูงอายุ / ผู้พิการ / ตั้งครรภ์ / รถนั่ง' },
  appointment: { level: 2, label: 'นัดหมาย' },
  normal: { level: 3, label: 'ทั่วไป' }
}

var todayAt = 0 // (var: today() is first called by the line below, before the rest of the file runs)
var todayStr = ''
let state = { date: today(), counters: {}, tickets: [], assignments: {} }

// Numbers kept free for the queues of a patient's right ("เว้นเลขคิว"): (zoneId, departmentId) -> [every, ...]. In a zone with a plan of 5, the ordinary
// queues skip B005, B010, B015...; a patient of that right takes the first of those not used yet and not passed yet (later than the last number called), so the
// number fits the order on the board and calling it does not look like jumping the queue. [] = nothing kept (the default, and the other modes).
let reservePlan = () => []
export function setReservePlan (fn) { reservePlan = typeof fn === 'function' ? fn : () => [] }
// every queue numbered from the zone's count keeps to the plan, whatever its department (a registration at another clinic of the zone, not an exam
// department, used to take the kept numbers one by one: B102 B104 B106 went to them and the patient of the right got B108); not the floors of REG
const everiesOf = (zone, dept) => { try { return (zone && zone.kind !== 'reg' && dept ? reservePlan(zone.id, dept.id) || [] : []).map(Number).filter(e => Number.isInteger(e) && e >= 2) } catch { return [] } }
// the numbers of today's tickets of a zone's series (B007 -> 7), with the first step of each
function seriesOf (zone) {
  const re = new RegExp(`^${zone.prefix.replace(/[^A-Za-z0-9]/g, '')}(\\d+)$`)
  const out = new Map()
  for (const t of state.tickets) { const m = re.exec(String(t.number || '')); if (m && (t.stepIndex ?? 0) === 0) out.set(Number(m[1]), t) }
  return out
}
// A kept number stands in the line by its NUMBER, not by when it was issued: right after the queue numbered just below it (B005 after B004; B015, issued
// while the numbers had only reached B009, moves along behind B009, then B014 as they come). Worked out again whenever the line is read, so it also holds
// after a restart (the place is not stored).
function placeReserved () {
  const byZone = new Map()
  for (const t of state.tickets) {
    if (t.status !== 'waiting' || (t.stepIndex ?? 0) !== 0 || !t.zone) continue
    const zone = zoneById(t.zone)
    if (!zone) continue
    const n = Number(String(t.number).slice(zone.prefix.length))
    if (!Number.isInteger(n)) continue
    if (!t.reserved) { const everies = everiesOf(zone, getDept(t.departmentId)); if (!everies.some(e => n % e === 0)) continue }
    if (!byZone.has(zone.id)) byZone.set(zone.id, { zone, kept: [] })
    byZone.get(zone.id).kept.push([n, t])
  }
  for (const { zone, kept } of byZone.values()) {
    const series = [...seriesOf(zone)].sort((a, b) => a[0] - b[0])
    for (const [n, t] of kept.sort((a, b) => a[0] - b[0])) {
      let before = null
      for (const [k, x] of series) { if (k >= n) break; if (x !== t) before = x }
      // just behind it (a kept one already placed uses its new place)
      t.queuedAt = before ? (before.queuedAt || before.createdAt) + 0.001 : t.createdAt
    }
  }
}

// the date string is looked up for every ticket of every list: formatted once a second, not once per call (the formatting was a top cost with many screens)
function today () {
  const now = Date.now()
  if (now - todayAt > 1000 || !todayStr) { todayStr = new Date(now).toLocaleDateString('sv-SE', { timeZone: process.env.TZ_QUEUE || 'Asia/Bangkok' }); todayAt = now }
  return todayStr
}

let storage = null

// Connect to the storage, bring the saved master data and today's queue into memory.
export async function init () {
  storage = await createStorage()
  const saved = await storage.load({ today: today(), defaultDepartments: DEFAULT_DEPARTMENTS })
  DEPARTMENTS.splice(0, DEPARTMENTS.length, ...saved.departments)
  DOCTORS.splice(0, DOCTORS.length, ...saved.doctors)
  if (saved.state) state = saved.state
  storage.register('core', () => ({ departments: DEPARTMENTS, doctors: DOCTORS, state }))
  if (!getDept(REG_ID)) {
    const reg = { ...DEFAULT_DEPARTMENTS.find(d => d.id === REG_ID) }
    if (DEPARTMENTS.some(d => d.prefix === reg.prefix)) reg.prefix = 'RSTUVWYZ'.split('').find(c => !DEPARTMENTS.some(d => d.prefix === c)) || reg.prefix
    DEPARTMENTS.push(reg)
    save()
  }
  return storage.kind
}

// the other modules (users, printing, displays, media) keep their data through the same storage
export const getStorage = () => storage
const changeListeners = new Set()
// listeners hear about every change (the online sync uses this); they must be cheap or debounce themselves
export const onChange = (listener) => { changeListeners.add(listener) }
// raised by every change of the queue: lets the server reuse one answer for many screens asking the same thing between two changes
export let changeVersion = 0
function save () {
  changeVersion++
  storage?.touch()
  for (const listener of changeListeners) listener()
}

// the current step of every visit of the day: the ticket with the highest step (the last one created)
export function visitHeads () {
  const heads = new Map()
  for (const t of state.tickets) {
    const h = heads.get(t.code)
    if (!h || (t.stepIndex ?? 0) >= (h.stepIndex ?? 0)) heads.set(t.code, t)
  }
  return { date: state.date, heads: [...heads.values()] }
}
export const flush = () => storage?.flush()
export const storageStatus = () => storage?.status() ?? { kind: 'none', ok: false }

// Reset numbers at midnight; the finished day stays in storage for the reports
function rollDay () {
  if (state.date !== today()) {
    const finished = state
    state = { date: today(), counters: {}, tickets: [], assignments: {} }
    storage?.archiveDay(finished)
    save()
  }
}

export const getDept = (id) => DEPARTMENTS.find(d => d.id === id)

// One visit = one number that follows the patient through every step:
// exam room -> [blood draw -> dental -> X-ray, as chosen by the exam room] -> cashier -> pharmacy.
// Each step is its own ticket record (same number + code) so per-department stats keep working.
const isAddon = (id) => !!getDept(id)?.addon
const addonOrder = () => DEPARTMENTS.filter(d => d.addon).sort((a, b) => (a.addonOrder ?? 50) - (b.addonOrder ?? 50)).map(d => d.id)

function defaultJourney (dept) {
  return dept.entry ? [dept.id, 'FIN', 'PHA'] : [dept.id]
}

function newStep ({ number, code, departmentId, priority, patientName, hn, phone, journey, stepIndex, group = null, zone = null, station = '' }) {
  return {
    id: crypto.randomUUID(),
    code,
    number,
    departmentId,
    priority,
    patientName,
    hn,
    phone,
    journey,
    stepIndex,
    group, // patient group and zone: picked by the exam room, they decide which pharmacy / cashier counter may call the visit
    zone,
    station, // the HIS station the queue was issued for: a room may be limited to some stations (counterStation)
    status: 'waiting', // waiting -> called -> serving -> done | skipped | cancelled
    counter: null,
    createdAt: Date.now(),
    calledAt: null,
    servedAt: null,
    doneAt: null,
    recalls: 0
  }
}

// The exam department a queue of this zone belongs to: the entry department that has the most rooms in the zone
// (its default zone counts a little, so it wins a tie). Rooms not given a zone count a little too when their patient group is one the zone serves
// (zone A serves SSO, so the SSO rooms belong to it), so rooms set by group alone are found; rooms set to a zone always count more.
// null = no exam room is in this zone yet.
export function departmentForZone (zoneId) {
  const cfg = routingConfig()
  const zoneGroups = cfg.zones?.find(z => z.id === zoneId)?.groups || []
  let best = null
  let bestScore = 0
  for (const d of DEPARTMENTS) {
    if (!d.entry) continue
    const byGroup = zoneGroups.length ? d.counters.filter(c => !zonesOfCounter(d.id, c).length && zoneGroups.includes(cfg.counterGroup?.[d.id]?.[c])).length * 0.01 : 0
    const score = d.counters.filter(c => zonesOfCounter(d.id, c).includes(zoneId)).length + (cfg.departmentZone?.[d.id] === zoneId ? 0.5 : 0) + byGroup
    if (score > bestScore) { best = d; bestScore = score }
  }
  return best?.id || null
}

export function createTicket ({ departmentId, priority = 'normal', patientName = '', hn = '', phone = '', doctorId = null, group = '', zone = '', letter = '', reserve = 0, station = '', hisDoctor = '', insName = '', hisDoctorName = '' }) {
  rollDay()
  // the zone given (a HIS station's) wins; else the department's own zone; no zone = any room may call it and the department's letter is used
  const given = checkRoute({ zone }).zone
  const deptZone = zoneById(given) || zoneOfDepartment(departmentId)
  const route = checkRoute({ group: deptZone?.kind === 'reg' || departmentId === REG_ID ? '' : group || defaultGroupOf(deptZone?.id) || '', zone: deptZone?.id || '' })
  const dept = getDept(departmentId)
  if (!dept) throw httpError(400, 'ไม่พบแผนกที่เลือก')
  // medical records (REG) has floors of its own (zones of kind 'reg', no patient groups); every other department uses the ordinary zones
  const regZone = deptZone?.kind === 'reg'
  if (departmentId === REG_ID ? (deptZone && !regZone) : regZone) throw httpError(400, departmentId === REG_ID ? 'เวชระเบียนใช้ได้เฉพาะโซนของเวชระเบียน (ชั้น)' : 'โซนนี้ใช้กับเวชระเบียนเท่านั้น')
  if (!PRIORITIES[priority]) throw httpError(400, 'ประเภทคิวไม่ถูกต้อง')
  let doctor = null
  if (doctorId) {
    doctor = getDoctor(doctorId)
    if (!doctor?.active) throw httpError(400, 'ไม่พบแพทย์ที่เลือก')
    if (!isDoctorPresent(dept.id, doctor.id)) throw httpError(409, 'แพทย์ท่านนี้ยังไม่ได้เข้าห้องตรวจ')
  }
  // a letter given (queue by the patient's right, e.g. S / E) has a count of its own; '@' cannot be part of a department code or a zone key
  const own = /^[A-Z]$/.test(String(letter).toUpperCase()) ? String(letter).toUpperCase() : ''
  const counterKey = own ? `@${own}` : deptZone ? zoneCounterKey(deptZone) : dept.id // one count per zone (shared by its departments), else one per department
  // numbers kept for the queues of a right (see reservePlan): the ordinary queues step over them, a patient of the right takes one
  const everies = own ? [] : everiesOf(deptZone, dept)
  const keep = Number(reserve) >= 2 && deptZone && deptZone.kind !== 'reg' && !own ? Math.floor(Number(reserve)) : 0
  let n
  let kept = false
  if (keep) {
    const series = seriesOf(deptZone)
    let passed = 0
    for (const [k, x] of series) if (x.calledAt && k > passed) passed = k
    n = (Math.floor(passed / keep) + 1) * keep
    while (series.has(n)) n += keep
    kept = true
  } else {
    n = (state.counters[counterKey] || 0) + 1
    if (everies.length) { const used = seriesOf(deptZone); while (everies.some(e => n % e === 0) || used.has(n)) n++ }
    state.counters[counterKey] = n
  }
  const ticket = newStep({
    number: own ? `${own}${String(n).padStart(deptZone?.digits || dept.digits || 3, '0')}` : deptZone ? formatNumber(deptZone, n) : `${dept.prefix}${String(n).padStart(dept.digits || 3, '0')}`,
    code: crypto.randomBytes(3).toString('hex').toUpperCase(), // short code for online tracking
    departmentId: dept.id,
    priority,
    patientName: String(patientName).slice(0, 80),
    hn: String(hn).slice(0, 20),
    phone: String(phone).slice(0, 20),
    journey: defaultJourney(dept),
    stepIndex: 0,
    station: String(station || '').trim().toUpperCase().slice(0, 10),
    ...route
  })
  ticket.doctorId = doctor?.id ?? null // asked-for doctor (first step only)
  ticket.doctorName = doctor?.name ?? null
  ticket.hisDoctor = String(hisDoctor || '').trim().toUpperCase().slice(0, 20) // the doctor code on the HIS order (OcmDtrCod): a doctor who signs in with the same code sees these
  ticket.insName = String(insName || '').trim().slice(0, 60) // the patient's right (สิทธิ์การรักษา), by name, as the HIS has it: shown in the staff lists
  ticket.hisDoctorName = String(hisDoctorName || '').trim().slice(0, 80) // the doctor's name in the HIS (UidMst.UidNam)
  if (kept) ticket.reserved = true
  state.tickets.push(ticket)
  save()
  return ticket
}

// what the pharmacy / a screening point stamped on the visit (the order may reach the pharmacy before the cashier) goes with the visit to its next step
const VISIT_STAMPS = ['docAt', 'docBy', 'prepAt', 'prepBy', 'prepKind', 'prepDoneAt', 'hardDoneAt', 'readyAt', 'scrAt', 'scrCounter', 'scrBy', 'scrCalls', 'scrDoneAt', 'scrDoneBy', 'scrSkipAt', 'scrSkipBy']
function spawnStep (from, departmentId, stepIndex) {
  const next = newStep({ ...from, departmentId, stepIndex })
  for (const k of VISIT_STAMPS) if (from[k] !== undefined) next[k] = from[k]
  state.tickets.push(next)
  return next
}

// Mark a step done and, if the visit has more steps, put the patient in the next queue.
function finishStep (t) {
  t.status = 'done'
  t.doneAt = Date.now()
  // the queues called together with this one (mergeVisits) end with it, each on to its own next step
  for (const m of state.tickets.filter(x => x.mergedWith === t.code && x.id !== t.id && ['called', 'serving'].includes(x.status))) { delete m.mergedWith; finishStep(m) }
  const nextDept = t.journey?.[(t.stepIndex ?? 0) + 1]
  return nextDept ? spawnStep(t, nextDept, (t.stepIndex ?? 0) + 1) : null
}

// group / zone belong to the visit: every step of it (past and future) carries the same pair
export function setRoute (t, { group, zone }) {
  state.tickets.filter(x => x.code === t.code).forEach(x => { x.group = group ?? x.group ?? null; x.zone = zone ?? x.zone ?? null }) // what is not given stays as it was
  save()
}

// the visits of one queue (two or more when one patient opened more visits and gets one queue for them): shown to the rooms and on the slip
export function setTicketVisits (code, visits) {
  const list = Array.isArray(visits) && visits.length > 1 ? visits.map(v => ({ vn: String(v.vn || '').slice(0, 20), station: String(v.station || '').slice(0, 10), name: String(v.name || '').slice(0, 60) })) : null
  let any = false
  state.tickets.filter(x => x.code === code).forEach(x => { if (JSON.stringify(x.visits || null) !== JSON.stringify(list)) { x.visits = list; any = true } })
  return any
}
// the patient is at another HIS station now (or the station is known again after a restart): the rooms that take that station call the queue
export function setTicketStation (code, station) {
  const stn = String(station || '').trim().toUpperCase().slice(0, 10)
  let any = false
  state.tickets.filter(x => x.code === code && (x.station || '') !== stn).forEach(x => { x.station = stn; any = true })
  return any
}

// The patient was sent on in the HIS (cashier, pharmacy, a station that issues no queue) while the queue here was never called: it stays in the staff list
// (they may still call it) but is no longer counted ahead of the other patients (place in line, minutes, "waiting in this line"). '' = back at an exam station.
export function setTicketAway (code, station) {
  const away = String(station || '').trim().toUpperCase().slice(0, 10) || null
  let any = false
  state.tickets.filter(x => x.code === code && x.status === 'waiting' && (x.away || null) !== away).forEach(x => { if (away) x.away = away; else delete x.away; any = true })
  if (any) save()
  return any
}

// The station's zone or the patient's right changed (see hisQueue.js): the waiting queue is cancelled and replaced by a new one. Only a queue still waiting at its first step; one
// already called / done is left alone.
export const replaceableTicket = (code) => state.tickets.find(x => x.code === code && (x.stepIndex ?? 0) === 0 && x.status === 'waiting') || null
// the stamp both queues carry: { at, fromCode, fromNumber, fromZone, fromStation, toCode, toNumber, toZone, toStation, reason: 'station' | 'ins' }
export function setTicketChange (change) {
  let any = false
  state.tickets.filter(x => x.code === change?.fromCode || x.code === change?.toCode).forEach(x => { x.stationChange = change; any = true })
  if (any) save()
  return any
}
export function replaceTicket (oldCode, next, { station = '', reason = 'station' } = {}) {
  const old = replaceableTicket(oldCode)
  if (!old || !next) return null
  old.status = 'cancelled'
  old.doneAt = Date.now()
  delete old.away
  setTicketChange({ at: old.doneAt, fromCode: old.code, fromNumber: old.number, fromZone: old.zone || '', fromStation: String(station || '').toUpperCase(), toCode: next.code, toNumber: next.number, toZone: next.zone || '', toStation: next.station || '', reason: reason === 'ins' ? 'ins' : 'station' })
  save()
  return old
}

const setJourney = (t, journey) => state.tickets.filter(x => x.code === t.code).forEach(x => { x.journey = journey })

// Exam room finishes and picks the extra steps (blood draw / dental / X-ray); cashier + pharmacy stay last.
export function completeStep (id, addons = [], route = null) {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (!['called', 'serving'].includes(t.status)) throw httpError(409, 'คิวนี้ยังไม่ได้ถูกเรียก')
  if (route) setRoute(t, checkRoute({ group: route.group, zone: route.zone || t.zone })) // checked against the zone the visit is in
  // where the visit ends up (cashier, pharmacy) is decided by zone and group: do not let it leave the room without them
  const needs = routeNeeds()
  // with the nurse hold the nurse picks the group / zone when sending the visit on (releaseHold asks for them), so the doctor may finish without
  if (!(featureOn('nurseHold') && getDept(t.departmentId)?.entry) && ((needs.zone && !t.zone) || (needs.group && !t.group))) throw httpError(409, 'กรุณาเลือกกลุ่มผู้ป่วยและโซนก่อนส่งต่อ')
  const journey = t.journey || [t.departmentId]
  const head = journey.slice(0, (t.stepIndex ?? 0) + 1)
  const picked = addonOrder().filter(a => addons.includes(a) && !head.includes(a))
  if (picked.length) setJourney(t, [...head, ...picked, ...journey.slice(head.length).filter(id => !isAddon(id))])
  // nurseHold: the exam room is finished but the visit does not go on by itself: it waits for the nurse (releaseHold), who picks where it goes next
  if (featureOn('nurseHold') && getDept(t.departmentId)?.entry && !t.hold && (t.journey || []).length > (t.stepIndex ?? 0) + 1) {
    t.status = 'done'
    t.doneAt = Date.now()
    const hold = { at: t.doneAt, from: t.departmentId, counter: t.counter || '' }
    stepsOf(t.code).forEach(x => { x.hold = hold })
    save()
    return t
  }
  finishStep(t)
  save()
  return t
}

// the visits waiting for the nurse in this department (finished by the doctor, not sent on yet) and the ones now in its rooms: the exam rooms and the procedure rooms are one place (every entry department)
export const heldForNurse = (departmentId) => state.tickets.filter(t => t.hold && !t.holdRelAt && t.status === 'done' && familyOf(departmentId).includes(t.hold.from) && t === stepsOf(t.code).reduce((a, b) => ((b.stepIndex ?? 0) > (a.stepIndex ?? 0) ? b : a)))
  .sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0))
export const inRoomList = (departmentId) => state.tickets.filter(t => familyOf(departmentId).includes(t.departmentId) && ['called', 'serving'].includes(t.status) && !t.mergedWith).sort((a, b) => (a.calledAt || 0) - (b.calledAt || 0))
// the nurse sends the visit on. addons = exactly the extra steps to go through (undefined = as the doctor / the HIS orders already set them)
export function releaseHold (id, addons, route = null, opts = {}) {
  const t = findTicket(id)
  if (!t || !t.hold || t.holdRelAt || t.status !== 'done') throw httpError(404, 'ไม่พบคิวที่รอพยาบาลส่งต่อ')
  if (route) setRoute(t, checkRoute({ group: route.group, zone: route.zone || t.zone }))
  const needs = routeNeeds()
  if ((needs.zone && !t.zone) || (needs.group && !t.group)) { // not asked of the nurse: the room the patient was seen in knows its zone, and its group (or the only group of that zone)
    const room = t.hold.counter || t.counter || ''
    const rz = zonesOfCounter(t.hold.from || t.departmentId, room)
    const onlyZone = routingConfig().zones.filter(z => z.kind !== 'reg')
    const zone = t.zone || (rz.length === 1 ? rz[0] : onlyZone.length === 1 ? onlyZone[0].id : '')
    const group = t.group || groupOfCounter(t.hold.from || t.departmentId, room)?.id || (zone ? defaultGroupOf(zone) : '') || ''
    if (zone || group) { try { setRoute(t, checkRoute({ group, zone })) } catch { /* the nurse is asked below */ } }
  }
  if ((needs.zone && !t.zone) || (needs.group && !t.group)) throw httpError(409, 'กรุณาเลือกกลุ่มผู้ป่วยและโซนก่อนส่งต่อ')
  const journey = t.journey || [t.departmentId]
  const head = journey.slice(0, (t.stepIndex ?? 0) + 1)
  const rest = journey.slice(head.length)
  // the lab / X-ray orders of the HIS that the nurse ticked get a queue of their own now (the exam visit goes on without them)
  const sentOrders = []
  const pendingKinds = Object.keys(ORDER_DEPT).filter(k => stepsOf(t.code).find(x => x.orders?.[k])?.orders[k] === 'pending')
  const chosen = Array.isArray(addons) ? addons : pendingKinds.map(k => ORDER_DEPT[k])
  for (const k of pendingKinds) if (chosen.includes(ORDER_DEPT[k])) sentOrders.push(sendOrder(t.code, k))
  const viaJourney = chosen.filter(a => !sentOrders.some(m => m.departmentId === a))
  if (Array.isArray(addons)) {
    const picked = addonOrder().filter(a => viaJourney.includes(a) && !head.includes(a))
    setJourney(t, [...head, ...picked, ...rest.filter(id => !isAddon(id))])
  }
  const now = Date.now()
  stepsOf(t.code).forEach(x => { x.holdRelAt = now })
  const next = t.journey?.[(t.stepIndex ?? 0) + 1]
  // drugCheck: the visit does not go to the cashier yet; it waits until another program confirms the drugs were keyed and saved in the HIS (drugReceived)
  if (next && featureOn('drugCheck')) {
    stepsOf(t.code).forEach(x => { x.drugWaitAt = now; if (opts.drugCodes?.length) x.drugCodes = opts.drugCodes; if (opts.drug === 'has') x.drugKnown = 'has' })
    save()
    // Qdee already looked in the HIS (opts.drug): no drug orders = the cashier at once; drug orders = the pharmacy path (at once too when there is no second program to confirm it)
    if (opts.drug === 'none' || (opts.drug === 'has' && !featureOn('drugCheckSql'))) {
      const [moved] = drugReceived({ id: t.id, hasDrug: opts.drug === 'has' })
      if (moved) { moved.sentOrders = sentOrders; return moved }
    }
    t.sentOrders = sentOrders
    return t
  }
  const spawned = next ? spawnStep(t, next, (t.stepIndex ?? 0) + 1) : null
  save()
  const out = spawned || t
  out.sentOrders = sentOrders
  return out
}

// ---- drugCheck: visits the nurse has finished, waiting for the drugs to be keyed in the HIS before the cashier gets them ----
const hnKey = (h) => String(h || '').replace(/\s+/g, '').toUpperCase()
export const drugWaiting = () => state.tickets.filter(t => t.drugWaitAt && !t.drugRecAt && t.status === 'done' && t === stepsOf(t.code).reduce((a, b) => ((b.stepIndex ?? 0) > (a.stepIndex ?? 0) ? b : a)))
  .sort((a, b) => (a.drugWaitAt || 0) - (b.drugWaitAt || 0))
export const heldForDrug = (departmentId) => drugWaiting().filter(t => t.hold?.from === departmentId)
// the drugs were looked at: every waiting visit of that HN (a patient may have several VNs) goes on. { all: true } = everyone (the switch was turned off).
// hasDrug = true : drugs were keyed: the pharmacy prepares them first (a "จัดยา" step, no call), then the cashier, then the pharmacy again to hand them over
//            false: no drugs: straight to the cashier and the visit ends there
//            undefined: the journey as it was (the switch was turned off)
// the pharmacy's "จัดยา" step: waiting at the pharmacy, not called; the pharmacy prepares the drugs and sends the visit on to the cashier
export const prepList = () => state.tickets.filter(t => t.phaPrep && t.status === 'waiting').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
export function prepDone (id) {
  const t = findTicket(id)
  if (!t || !t.phaPrep || t.status !== 'waiting') throw httpError(404, 'ไม่พบคิวที่รอจัดยา')
  const next = finishStep(t)
  stepsOf(t.code).forEach(x => { x.phaPrepAt = t.doneAt })
  save()
  return next || t
}
export function drugReceived ({ hn, id, code, all = false, hasDrug } = {}) {
  const now = Date.now()
  const out = []
  for (const t of drugWaiting()) {
    if (!all && !(id ? t.id === id : code ? t.code === code : hn && hnKey(t.hn) === hnKey(hn))) continue
    stepsOf(t.code).forEach(x => { delete x.drugWaitAt; x.drugRecAt = now; x.hasDrug = hasDrug === undefined ? undefined : !!hasDrug })
    const at = (t.stepIndex ?? 0) + 1
    if (hasDrug !== undefined && getDept('FIN') && getDept('PHA')) {
      const head = (t.journey || [t.departmentId]).slice(0, at)
      setJourney(t, hasDrug ? [...head, 'PHA', 'FIN', 'PHA'] : [...head, 'FIN'])
      const first = spawnStep(t, hasDrug ? 'PHA' : 'FIN', at)
      if (hasDrug) first.phaPrep = true
      out.push(first)
      continue
    }
    const next = t.journey?.[at]
    out.push(next ? spawnStep(t, next, at) : t)
  }
  if (out.length) save()
  return out
}

// ---- lab / X-ray orders found in the HIS (OdrInf) ----
// The patient gets a queue of its own in the lab / X-ray at once (its own number, L001 / X001): they may go there before seeing the doctor, and the lab calls
// them like anyone else. The exam visit is not touched. The visit keeps which queue it is (orders[kind] = the code), for the badge on the staff lists.
export const ORDER_DEPT = { lab: 'LAB', xray: 'XRY' }
export function noteOrder (code, kind, codes = []) {
  const deptId = ORDER_DEPT[kind]
  const steps = stepsOf(code)
  if (!deptId || !getDept(deptId) || !steps.length) return null
  const list = (Array.isArray(codes) ? codes : []).map(c => String(c).slice(0, 20)).slice(0, 40)
  if (steps.some(x => x.orders?.[kind])) { // already known: only the order codes may have grown
    if (JSON.stringify(steps[0].orderCodes?.[kind] || []) !== JSON.stringify(list)) { steps.forEach(x => { x.orderCodes = { ...(x.orderCodes || {}), [kind]: list } }); save() }
    // kept for the nurse, but the nurse hold was switched off since: the queue is made now
    if (steps.find(x => x.orders?.[kind])?.orders[kind] === 'pending' && !featureOn('nurseHold')) return sendOrder(code, kind)
    return null
  }
  const cur = steps.reduce((a, b) => ((b.stepIndex ?? 0) > (a.stepIndex ?? 0) ? b : a))
  const first = steps.find(x => (x.stepIndex ?? 0) === 0) || cur
  const inJourney = (cur.journey || []).includes(deptId) // the doctor already sent the patient there: that step is the queue
  const gone = ['cancelled', 'skipped'].includes(cur.status) || (cur.status === 'done' && !(cur.hold && !cur.holdRelAt) && (cur.stepIndex ?? 0) >= (cur.journey?.length ?? 1) - 1)
  // nurseHold on and the visit not sent on yet: the nurse sends the patient to the lab / X-ray ('pending' until then); otherwise the queue is made now
  const nurseFirst = featureOn('nurseHold') && !!getDept(first.departmentId)?.entry && !first.holdRelAt && (cur.stepIndex ?? 0) === 0
  steps.forEach(x => { x.orders = { ...(x.orders || {}), [kind]: inJourney || gone ? true : 'pending' }; x.orderCodes = { ...(x.orderCodes || {}), [kind]: list } })
  if (inJourney || gone || nurseFirst) { save(); return steps[0] }
  return sendOrder(code, kind)
}
// the lab / X-ray queue of an order (its own number), made when the order is sent on
function sendOrder (code, kind) {
  const steps = stepsOf(code)
  const first = steps.find(x => (x.stepIndex ?? 0) === 0) || steps[0]
  const made = createTicket({ departmentId: ORDER_DEPT[kind], priority: first.priority, patientName: first.patientName, hn: first.hn, phone: first.phone })
  made.orderFrom = { code, number: first.number, kind }
  steps.forEach(x => { x.orders = { ...(x.orders || {}), [kind]: made.code } })
  save()
  return made
}
// which orders (OdrCod) each kind has: { lab: ['LM007'], xray: ['XFCH25'] }. A lab / X-ray queue shows the codes of its own kind.
export function orderCodesOf (t) {
  const from = t.orderFrom
  const src = from ? stepsOf(from.code)[0]?.orderCodes?.[from.kind] : null
  if (from) return src?.length ? { [from.kind]: src } : null
  const c = stepsOf(t.code)[0]?.orderCodes
  const out = Object.fromEntries(Object.entries(c || {}).filter(([, v]) => v?.length))
  return Object.keys(out).length ? out : null
}
// drug orders seen in the HIS (OdrTrnDep PHA): only for the 💊 badge on the staff lists
// today's visits (first step) that have an HN: for the lab / X-ray / drug look-up of queues that carry no HIS registration number (hand-issued, SMR)
export function headsWithHn () {
  const m = new Map()
  for (const t of state.tickets) if (t.hn && !t.orderFrom && (t.stepIndex ?? 0) === 0 && !['cancelled', 'skipped'].includes(t.status)) m.set(t.code, { code: t.code, hn: t.hn })
  return [...m.values()]
}
// the HIS showed drug orders for a visit that waits for the drug check: it is known to have drugs (no buttons for the nurse), and waits for the other program
export function markDrugKnown (code, codes = []) {
  const steps = stepsOf(code)
  if (!steps.length || steps[0].drugKnown === 'has') return
  steps.forEach(x => { x.drugKnown = 'has'; if (codes.length) x.drugCodes = codes })
  save()
}
export function noteDrugOrder (code, codes = []) {
  const steps = stepsOf(code)
  if (!steps.length) return
  const list = (Array.isArray(codes) ? codes : []).map(c => String(c).slice(0, 20)).slice(0, 40)
  if (JSON.stringify(steps[0].hisDrug || []) === JSON.stringify(list)) return
  steps.forEach(x => { x.hisDrug = list })
  save()
}
export const hisDrugOf = (code) => stepsOf(code)[0]?.hisDrug || null
// 'wait' = ordered / going to it, 'done' = the patient has been called there. Only the kinds this visit has.
// the result of a lab / X-ray order read from the HIS: 'ok' (result out) or 'bad' (abnormal); shown on the staff lists
export function noteOrderResult (code, kind, res) {
  const steps = stepsOf(code)
  if (!steps.length || steps[0].orderResult?.[kind] === res) return false
  steps.forEach(x => { x.orderResult = { ...(x.orderResult || {}), [kind]: res } })
  save()
  return true
}
// the right / doctor name found later in the HIS (only fills what is empty); false when nothing changed
export const lacksInfo = (code) => { const t = stepsOf(code)[0]; return !!t && (!t.insName || (!t.hisDoctorName && !t.doctorName)) }
export function noteTicketInfo (code, { ins = '', doctor = '' } = {}) {
  const steps = stepsOf(code)
  if (!steps.length) return false
  let any = false
  for (const x of steps) {
    if (ins && !x.insName) { x.insName = String(ins).slice(0, 80); any = true }
    if (doctor && !x.hisDoctorName) { x.hisDoctorName = String(doctor).slice(0, 80); any = true }
  }
  if (any) save()
  return any
}
export const orderResultOf = (code) => stepsOf(code)[0]?.orderResult || null
// the lab order codes known for a queue (null = no lab order)
export const labCodesOf = (code) => { const s = stepsOf(code).find(x => x.orders?.lab); return s ? (s.orderCodes?.lab || []) : null }
export function orderStates (code) {
  const steps = stepsOf(code)
  if (!steps.length) return null
  const journey = steps[0].journey || []
  const out = {}
  for (const [kind, deptId] of Object.entries(ORDER_DEPT)) {
    const ref = steps.find(x => x.orders?.[kind])?.orders[kind]
    if (!ref && !journey.includes(deptId)) continue
    const own = typeof ref === 'string' && ref !== code && ref !== 'pending' ? stepsOf(ref) : steps.filter(x => x.departmentId === deptId)
    out[kind] = own.some(x => x.departmentId === deptId && ['called', 'serving', 'done'].includes(x.status)) ? 'done' : 'wait'
  }
  return Object.keys(out).length ? out : null
}

// ---- one patient, more than one queue today (mergeVisits) ----
let sibIndex = { v: -1, byHn: new Map() }
function headsByHn () {
  if (sibIndex.v !== changeVersion) {
    const byHn = new Map()
    for (const t of state.tickets) {
      const hn = String(t.hn || '').trim()
      if (!hn) continue
      const m = byHn.get(hn) || byHn.set(hn, new Map()).get(hn)
      const h = m.get(t.code)
      if (!h || (t.stepIndex ?? 0) >= (h.stepIndex ?? 0)) m.set(t.code, t)
    }
    sibIndex = { v: changeVersion, byHn }
  }
  return sibIndex.byHn
}
// the other queues of this patient today, with where each one is now
export function siblingsOf (t) {
  const hn = String(t?.hn || '').trim()
  const m = hn && headsByHn().get(hn)
  if (!m || m.size < 2) return []
  return [...m.values()].filter(x => x.code !== t.code && x.status !== 'cancelled').map(x => ({ code: x.code, number: x.number, departmentId: x.departmentId, status: x.status, counter: x.counter || '', held: !!(x.hold && !x.holdRelAt), mergedWith: x.mergedWith || '' }))
}
// the cashier / pharmacy calls this queue and the patient's other queues waiting in the same department at the same time
function mergeInto (next) {
  const out = []
  for (const s of siblingsOf(next)) {
    const x = findTicket(s.code)
    if (x && x.departmentId === next.departmentId && x.status === 'waiting' && (x.stepIndex ?? 0) > 0) {
      x.status = 'called'; x.counter = next.counter; x.calledAt = next.calledAt; x.mergedWith = next.code; delete x.away
      out.push(x)
    }
  }
  return out
}

// Registration calls in the order the queues were taken: the type (appointment, senior, pregnant, wheelchair) is only shown to the staff, who decide
// themselves; sorting by it there made later numbers jump ahead. The other departments still call by type first.
const levelOf = (t) => (t.departmentId === REG_ID ? 0 : PRIORITIES[t.priority]?.level ?? 3)
function sortWaiting (a, b) {
  const pa = levelOf(a)
  const pb = levelOf(b)
  return pa - pb || (a.queuedAt || a.createdAt) - (b.queuedAt || b.createdAt) // queuedAt: when the visit was moved to another zone (it joins the end of that zone's queue)
}

export function waitingList (departmentId) {
  rollDay()
  placeReserved()
  return state.tickets
    .filter(t => t.status === 'waiting' && !t.phaPrep && (!departmentId || t.departmentId === departmentId))
    .sort(sortWaiting)
}

// The rooms of one zone share the zone's queue even when they belong to different entry departments (exam rooms + procedure rooms of zone A): the patients
// waiting in the zone show up in every room of it, and the room that calls a patient of another department takes the patient into its own (the number stays).
function sharedWaiting (departmentId, counter, zoneGiven = '') {
  const dept = getDept(departmentId)
  if (!dept?.entry) return []
  const roomZones = counter ? zonesOfCounter(departmentId, counter) : []
  const zones = roomZones.length ? roomZones : zoneGiven ? [zoneGiven] : [] // the room's zones (a shared room takes the waiting patients of each), else the zone the page is showing
  // a visit with no zone (its station is not tied to one) belongs to no zone's rooms in particular: every exam / procedure room may take it, as counterAccepts already allows
  return state.tickets.filter(t => t.status === 'waiting' && t.departmentId !== departmentId && getDept(t.departmentId)?.entry && (t.stepIndex ?? 0) === 0 && (!t.zone || zones.includes(t.zone)) && !t.doctorId)
}
// what one room can call: its department's waiting patients and the zone's shared ones
// A zone that uses history taking / blood pressure keeps its patients away from the exam rooms until that is done (or the exam room skips it).
// Held visits are the first step of an exam queue, not screened, not skipped; a visit the HIS already sent on (away) is not held.
export const heldForScreening = (t) => t.status === 'waiting' && (t.stepIndex ?? 0) === 0 && !!getDept(t.departmentId)?.entry && screeningFor(t.zone) && !t.scrDoneAt && !t.scrSkipAt && !t.away
export function waitingForRoom (departmentId, counter, zoneGiven = '') {
  return [...waitingList(departmentId), ...sharedWaiting(departmentId, counter, zoneGiven)].filter(t => !heldForScreening(t)).sort(sortWaiting)
}
// the visits an exam page does not list yet because they are still at history taking (so the exam room can skip it)
export function heldList (departmentId, counter, zoneGiven = '') {
  return [...waitingList(departmentId), ...sharedWaiting(departmentId, counter, zoneGiven)].filter(heldForScreening).sort(sortWaiting)
}
export function screenSkip (id, by = '') {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (!heldForScreening(t)) throw httpError(409, 'คิวนี้ไม่ได้รอซักประวัติอยู่')
  const at = Date.now()
  stepsOf(t.code).forEach(x => { x.scrSkipAt = at; x.scrSkipBy = String(by || '').slice(0, 40) })
  save()
  return findTicket(t.code)
}
// the departments whose rooms share one zone's queue (every entry department: exam rooms, procedure rooms), or just this one
const familyOf = (departmentId) => (getDept(departmentId)?.entry ? DEPARTMENTS.filter(d => d.entry).map(d => d.id) : [departmentId])
// what is being served / was finished in a zone by any of those departments (without a zone: this department only)
export function servingInZone (departmentId, zone = '') {
  const fam = zone ? familyOf(departmentId) : [departmentId]
  return nowServing().filter(t => fam.includes(t.departmentId) && (!zone || t.zone === zone))
}
export function finishedInZone (departmentId, zone = '', limit = 80) {
  if (!zone) return finishedInDepartment(departmentId, limit)
  const fam = familyOf(departmentId)
  return state.tickets
    .filter(t => fam.includes(t.departmentId) && t.zone === zone && ['done', 'skipped'].includes(t.status) && t.calledAt)
    .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0))
    .slice(0, limit)
}

// today's cancelled queues, listed the same way as the finished ones (newest first): to put back one cancelled by mistake
export function cancelledInZone (departmentId, zone = '', limit = 80) {
  rollDay()
  const fam = zone ? familyOf(departmentId) : [departmentId]
  return state.tickets
    .filter(t => t.status === 'cancelled' && fam.includes(t.departmentId) && (!zone || t.zone === zone))
    .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0))
    .slice(0, limit)
}

// Put a cancelled queue back to waiting: the same number, in its old place in line (createdAt is kept). Not one that was replaced by a new number
// (station / right change), nor when the patient has been given another queue meanwhile: either way they would hold two.
export function restoreTicket (id) {
  rollDay()
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (t.status !== 'cancelled') throw httpError(409, 'คิวนี้ไม่ได้ถูกยกเลิก')
  if (t.stationChange?.fromCode === t.code) throw httpError(409, `คิวนี้ถูกแทนด้วยคิว ${t.stationChange.toNumber} แล้ว กู้คืนไม่ได้`)
  const fam = familyOf(t.departmentId)
  const other = t.hn && state.tickets.find(x => x.code !== t.code && x.hn === t.hn && fam.includes(x.departmentId) && ['waiting', 'called', 'serving'].includes(x.status))
  if (other) throw httpError(409, `ผู้ป่วยมีคิว ${other.number} อยู่แล้ว ถ้าจะใช้คิวเดิมให้ยกเลิกคิว ${other.number} ก่อน`)
  t.status = 'waiting'
  t.counter = null
  t.calledAt = null
  t.servedAt = null
  t.doneAt = null
  delete t.away
  save()
  return t
}

// newest ticket of today for this HN (any step), or null
export function latestTicketOfHn (hn) {
  rollDay()
  const mine = state.tickets.filter(t => t.hn && t.hn === String(hn).trim())
  return mine.length ? mine.reduce((a, b) => (a.createdAt >= b.createdAt ? a : b)) : null
}

// ---------- pharmacy: the paper order reaches the pharmacy / the drugs are being prepared ----------
const keyOf = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z฀-๿]/g, '')
// what a scan may hold: the HN (as printed or with spaces / slashes), the queue number, or the tracking link of the slip (.../track/<code>)
export function findVisitByScan (text) {
  rollDay()
  let q = String(text || '').trim()
  if (!q) return null
  const m = q.match(/[?&#](?:code|c|q|t)=([^&#\s]+)/i)
  if (m) q = decodeURIComponent(m[1])
  else if (/^https?:\/\//i.test(q) || q.startsWith('/')) q = decodeURIComponent(q.split(/[?#]/)[0].split('/').filter(Boolean).pop() || '') // .../track/<hospital>/<code>
  const byCode = state.tickets.findLast(t => t.code === q.toUpperCase() || t.number === q.toUpperCase())
  if (byCode) return byCode
  const k = keyOf(q)
  if (!k) return null
  const hn = state.tickets.filter(t => t.hn && keyOf(t.hn) === k)
  if (!hn.length) return null
  // the visit still running (its latest step is not finished) before older ones of the same HN
  const codes = [...new Set(hn.map(t => t.code))].map(code => state.tickets.findLast(t => t.code === code))
  const open = codes.filter(t => !['done', 'cancelled', 'skipped'].includes(t.status))
  const pick = (open.length ? open : codes).reduce((a, b) => (a.createdAt >= b.createdAt ? a : b))
  return pick
}

// keep the pharmacy's times of a visit (the report of the pharmacy reads them back, also on other days)
function logPharmacy (code) {
  const steps = stepsOf(code)
  const first = steps[0]
  if (!first) return
  const v = steps.find(x => x.docAt) || steps.find(x => x.prepAt) || first
  pharmacyLog.record(state.date, { code, number: first.number, hn: first.hn, patientName: first.patientName, zone: first.zone, docAt: v.docAt, prepAt: v.prepAt, prepDoneAt: v.prepDoneAt, hardDoneAt: v.hardDoneAt, readyAt: v.readyAt })
}

// The pharmacy scanned the paper order of a visit: every step of it keeps the time. A second scan keeps the first time.
export function receiveDocument (text, by = '') {
  const t = findVisitByScan(text)
  if (!t) throw httpError(404, 'ไม่พบคิวของ HN / คิวนี้วันนี้')
  const steps = stepsOf(t.code)
  const already = steps.find(x => x.docAt)?.docAt || null
  const at = already || Date.now()
  steps.forEach(x => { x.docAt = at; if (!already) x.docBy = String(by || '').slice(0, 40) })
  save()
  logPharmacy(t.code)
  return { ticket: findTicket(t.code), already: !!already, at }
}

// The pharmacy picked a visit whose drugs are being prepared: patients see it as "waiting for the drugs to be prepared". on=false takes it off.
export const setPreparing = (id, on, by = '') => setPrepState(id, on ? 'prep' : 'none', by)

// The pharmacy's state of a visit whose paper order it has: 'prep' (being prepared), 'hard' (hard to prepare, takes longer), 'ready' (drugs ready), 'none' (taken off)
export function setPrepState (id, st, by = '') {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (!['prep', 'hard', 'ready', 'none'].includes(st)) throw httpError(400, 'สถานะไม่ถูกต้อง')
  if (st !== 'none' && ['done', 'cancelled', 'skipped'].includes(t.status)) throw httpError(409, 'คิวนี้จบแล้ว')
  if (st === 'ready' && !(t.prepDoneAt || t.hardDoneAt)) throw httpError(409, 'ต้องเลือก "จัดเตรียมยา" หรือ "จัดยายาก" อย่างใดอย่างหนึ่งก่อน จึงกด "เสร็จสิ้น" ได้')
  if (t.readyAt && st !== 'ready') throw httpError(409, 'คิวนี้กดเสร็จสิ้นแล้ว (ล็อก) แก้ไขไม่ได้')
  const at = Date.now()
  const who = String(by || '').slice(0, 40)
  const first = stepsOf(t.code).find(x => x.prepAt)
  stepsOf(t.code).forEach(x => {
    if (st === 'none') { delete x.prepAt; delete x.prepBy; delete x.prepKind; delete x.prepDoneAt; delete x.hardDoneAt; delete x.readyAt; return }
    x.prepAt = first?.prepAt || at; x.prepBy = who
    if (st === 'ready') x.readyAt = at
    else { x.prepKind = st === 'hard' ? 'hard' : 'normal'; delete x.readyAt }
  })
  save()
  logPharmacy(t.code)
  return findTicket(t.code)
}
// The two jobs of the pharmacy on a received visit: 'normal' (จัดเตรียมยา) and 'hard' (จัดยายาก). Each is ticked done (done=false takes the tick back); the visit may be
// marked "ready" (จัดยาเสร็จ) only when both are done, and un-ticking one after that takes the "ready" mark back (the drugs are being prepared again).
export function setPrepTask (id, task, done = true, by = '') {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (!['normal', 'hard'].includes(task)) throw httpError(400, 'งานจัดยาไม่ถูกต้อง')
  if (['done', 'cancelled', 'skipped'].includes(t.status)) throw httpError(409, 'คิวนี้จบแล้ว')
  if (t.readyAt) throw httpError(409, 'คิวนี้กดเสร็จสิ้นแล้ว (ล็อก) แก้ไขไม่ได้')
  const at = Date.now()
  const key = task === 'hard' ? 'hardDoneAt' : 'prepDoneAt'
  const first = stepsOf(t.code).find(x => x.prepAt)
  stepsOf(t.code).forEach(x => {
    x.prepAt = first?.prepAt || at; x.prepBy = String(by || '').slice(0, 40) // a task done = the visit is in the pharmacy's hands
    if (done) { x[key] = at; x.prepKind = task === 'hard' ? 'hard' : 'normal'; delete x[key === 'hardDoneAt' ? 'prepDoneAt' : 'hardDoneAt'] } // one of the two jobs, not both: choosing one replaces the other
    else { delete x[key]; delete x.readyAt }
  })
  save()
  logPharmacy(t.code)
  return findTicket(t.code)
}
// the cashier cannot call a visit while the pharmacy is still preparing its drugs (marked, not finished yet)
const inPharmacyHands = (t, deptId = t.departmentId) => deptId === 'FIN' && !!t.prepAt && !t.readyAt
export const prepStateOf = (t) => (t?.readyAt ? 'ready' : t?.prepAt ? (t.prepKind === 'hard' || t.hardDoneAt ? 'hard' : 'prep') : null)

// the visits marked as being prepared (not ready yet) that are still waiting for the pharmacy (once the pharmacy calls one it leaves the list), oldest mark first
export function preparingList () {
  rollDay()
  const seen = new Set()
  const out = []
  for (const t of state.tickets) {
    if (!t.prepAt || seen.has(t.code)) continue
    seen.add(t.code)
    const cur = findTicket(t.code)
    if (cur && cur.prepAt && !cur.readyAt && cur.status === 'waiting') out.push(cur)
  }
  return out.sort((a, b) => a.prepAt - b.prepAt)
}
// the visits whose paper order the pharmacy has received and that the pharmacy has not called yet (wherever the patient is now: cashier or pharmacy), oldest first
export function receivedList () {
  rollDay()
  const seen = new Set()
  const out = []
  for (const t of state.tickets) {
    if (!t.docAt || seen.has(t.code)) continue
    seen.add(t.code)
    const cur = findTicket(t.code)
    if (!cur || cur.status === 'cancelled') continue
    out.push(cur) // visits already handled stay in the list (greyed, at the end) so the pharmacy can look back at today
  }
  // still to do first, the finished ones (pressed เสร็จสิ้น, or the visit ended) below them; each group oldest first
  const open = (x) => !x.readyAt && ['waiting', 'called', 'serving'].includes(x.status) && !(x.departmentId === 'PHA' && x.status !== 'waiting' && !x.prepAt)
  return out.sort((a, b) => (open(b) - open(a)) || a.docAt - b.docAt)
}

// undo of "no drugs": the visit that ended at the cashier goes on to the pharmacy after all (the cashier step stays done)
export function addPharmacyStep (id) {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  const journey = t.journey || [t.departmentId]
  if (t.status !== 'done' || (t.stepIndex ?? 0) !== journey.length - 1) throw httpError(409, 'คิวนี้ไม่ได้จบที่ขั้นตอนนี้')
  if (journey.includes('PHA')) throw httpError(409, 'คิวนี้มีขั้นตอนห้องยาอยู่แล้ว')
  if (!getDept('PHA')) throw httpError(404, 'ไม่พบแผนกห้องยา')
  setJourney(t, [...journey, 'PHA'])
  const next = spawnStep(t, 'PHA', (t.stepIndex ?? 0) + 1)
  save()
  return next
}

// the cashier says the patient has no drugs to collect: the visit ends at this step (no pharmacy step) and the step is finished
export function finishHere (id) {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (!['called', 'serving'].includes(t.status)) throw httpError(409, 'คิวนี้ยังไม่ได้ถูกเรียก')
  setJourney(t, (t.journey || [t.departmentId]).slice(0, (t.stepIndex ?? 0) + 1))
  stepsOf(t.code).forEach(x => { delete x.prepAt; delete x.prepBy; delete x.prepKind; delete x.prepDoneAt; delete x.hardDoneAt; delete x.readyAt }) // nothing to prepare any more
  return updateStatus(id, 'done')
}

// ---- history taking / blood pressure before the exam room ("ซักประวัติ") ----
// The exam queue keeps its number and its place; a screening point (department SCR) calls the patient to it while the patient is still waiting for the exam room.
// scrAt/scrCounter/scrBy = called to a point, scrDoneAt = finished (stamped on every step of the visit).
// The visits a screening point may call: waiting at the first step of an exam department, not screened yet, of a zone that uses screening.
export function screenCandidates (counterZone = '') {
  rollDay()
  return state.tickets
    .filter(t => t.status === 'waiting' && (t.stepIndex ?? 0) === 0 && getDept(t.departmentId)?.entry && !t.scrDoneAt && !t.scrSkipAt && !t.away && screeningFor(t.zone) && (!counterZone || !t.zone || t.zone === counterZone))
    .sort(sortWaiting)
}
// why waiting visits of the exam rooms are NOT in a screening point's list (counts, for the staff screen): the point only lists the first step of an exam queue that still waits
export function screenHidden (accepts = () => true) {
  rollDay()
  const out = { away: 0, zoneOff: 0, otherRoom: 0, called: 0, notWaiting: 0 }
  for (const t of state.tickets) {
    if ((t.stepIndex ?? 0) !== 0 || !getDept(t.departmentId)?.entry || t.scrDoneAt) continue
    if (t.status !== 'waiting') { if (['called', 'serving'].includes(t.status)) out.notWaiting++; continue }
    if (t.scrAt) { out.called++; continue }
    if (t.away) out.away++
    else if (!screeningFor(t.zone)) out.zoneOff++
    else if (!accepts(t)) out.otherRoom++
  }
  return out
}
// the screening point department is made the first time screening is switched on (its rooms are then edited like any other: names, numbers, zones)
export function ensureScreenDept () {
  if (getDept(SCREEN_DEPT)) return getDept(SCREEN_DEPT)
  const used = new Set(DEPARTMENTS.map(d => d.prefix))
  const prefix = ['S', 'V', 'K', 'W', 'H', 'Y', 'Z', 'Q', 'J', 'U', 'T', 'N', 'M'].find(p => !used.has(p)) || 'S'
  return saveDepartment(SCREEN_DEPT, { prefix, name: 'ซักประวัติ / วัดความดัน', nameEn: 'History & Blood Pressure', color: '#2dd4bf', icon: '🩺', counters: rooms('จุดซักประวัติ', 2), avgMinutes: 3 })
}
export function screenCall (id, counter, by = '') {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (t.status !== 'waiting' || (t.stepIndex ?? 0) !== 0) throw httpError(409, 'คิวนี้ไม่ได้รอห้องตรวจอยู่')
  if (!getDept(SCREEN_DEPT)?.counters.includes(counter)) throw httpError(404, 'ไม่พบจุดซักประวัติ')
  const at = Date.now()
  stepsOf(t.code).forEach(x => { x.scrAt = at; x.scrCounter = counter; x.scrBy = String(by || '').slice(0, 40); x.scrCalls = (x.scrCalls || 0) + 1; delete x.scrDoneAt })
  save()
  return findTicket(t.code)
}
// done = true: finished (the patient goes on waiting for the exam room); false: the call is taken back (nothing is recorded)
export function screenFinish (id, done = true, by = '') {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  const at = Date.now()
  stepsOf(t.code).forEach(x => { if (done) { x.scrDoneAt = at; x.scrDoneBy = String(by || '').slice(0, 40) } else { delete x.scrAt; delete x.scrCounter; delete x.scrBy; delete x.scrCalls } })
  save()
  return findTicket(t.code)
}
// the visits called to a screening point and not finished (still waiting for the exam room), oldest call first
export function screeningList () {
  rollDay()
  const out = []
  const seen = new Set()
  for (const t of state.tickets) {
    if (!t.scrAt || t.scrDoneAt || seen.has(t.code)) continue
    seen.add(t.code)
    const cur = findTicket(t.code)
    if (cur && cur.scrAt && !cur.scrDoneAt && cur.status === 'waiting' && (cur.stepIndex ?? 0) === 0) out.push(cur) // only while it still waits for the exam room
  }
  return out.sort((a, b) => a.scrAt - b.scrAt)
}

// today's visits, newest first: the first step of each (what the printer station lists for printing by hand)
export function todayVisits () {
  rollDay()
  return state.tickets.filter(t => (t.stepIndex ?? 0) === 0).sort((a, b) => b.createdAt - a.createdAt)
}

// every step of one visit (same code), earliest first: each step keeps its own call time
export const stepsOf = (code) => state.tickets.filter(t => t.code === code)

export function findTicket (idOrCode) {
  const key = String(idOrCode).toUpperCase()
  const byId = state.tickets.find(t => t.id === idOrCode)
  if (byId) return byId
  // a code/number is shared by every step of the visit -> the latest step is the current one
  return state.tickets.findLast(t => t.code === key || t.number === key)
}

// A ticket that asked for a doctor is only called from that doctor's room. If the doctor has left, anyone may take it.
// A counter limited to a patient group / zone only calls tickets of that group / zone (never "anyone, if nobody else will").
// asDepartmentId: the department of the room that is calling (a procedure room calling a patient of the exam department of its zone)
export function canCallTicket (t, counter, asDepartmentId = t.departmentId) {
  if (heldForScreening(t)) return false
  if (inPharmacyHands(t, asDepartmentId)) return false
  if (!counterAccepts(asDepartmentId, counter, t)) return false
  if (asDepartmentId !== t.departmentId) return !t.doctorId // a patient who asked for a doctor stays with that doctor's department
  if (!t.doctorId) return true
  return t.doctorId === roomDoctorId(t.departmentId, counter) || !isDoctorPresent(t.departmentId, t.doctorId)
}

// why this counter cannot call the ticket, in words for the staff
export function callBlockReason (t, counter, asDepartmentId = t.departmentId) {
  if (inPharmacyHands(t, asDepartmentId)) return `ห้องยากำลัง${t.prepKind === 'hard' || t.hardDoneAt ? 'จัดยายาก' : 'จัดเตรียมยา'}อยู่ การเงินเรียกไม่ได้ จนกว่าห้องยาจะกดเสร็จสิ้น`
  if (!counterAccepts(asDepartmentId, counter, t)) return 'คิวนี้อยู่คนละกลุ่ม คนละโซน หรือคนละสถานีกับช่องนี้ ช่องนี้เรียกไม่ได้'
  return 'คิวนี้รอแพทย์ท่านอื่น ห้องนี้เรียกไม่ได้'
}

// tickets that compete for the same rooms as this one
const acceptingCounters = (ticket) => {
  const all = (getDept(ticket.departmentId)?.counters || []).filter(c => counterAccepts(ticket.departmentId, c, ticket))
  const open = all.filter(c => !isRoomClosed(ticket.departmentId, c, ticket.zone || '')) // a room closed today is not a place to wait for (unless every room is closed: then the line still counts)
  return open.length ? open : all
}
const sharesCounter = (a, b) => acceptingCounters(a).some(c => counterAccepts(b.departmentId, c, b))
// a queue whose patient has left for the cashier / pharmacy in the HIS (`away`, see setTicketAway) is not counted ahead of anybody
const competing = (ticket) => waitingList(ticket.departmentId).filter(x => (!x.away || x.id === ticket.id) && (!x.doctorId || !ticket.doctorId || x.doctorId === ticket.doctorId) && sharesCounter(ticket, x))

export function ticketPosition (ticket) {
  if (ticket.status !== 'waiting') return 0
  return competing(ticket).findIndex(t => t.id === ticket.id) + 1
}

// the place a patient is told: only the queues of the same letter count (B012 does not wait behind the A queue); 0 = not waiting
const letterOf = (number) => String(number || '').replace(/\d+$/, '')
export function ticketPositionInLetter (ticket) {
  if (ticket.status !== 'waiting') return 0
  const list = competing(ticket)
  const i = list.findIndex(t => t.id === ticket.id)
  if (i < 0) return 0
  const L = letterOf(ticket.number)
  return 1 + list.slice(0, i).filter(t => letterOf(t.number) === L).length
}

// A room is working when it has a patient now or called someone in the last ACTIVE_MS: the rooms set up but not opened today (no doctor yet,
// closed for lunch) do not shorten the wait. busy = the queue number in it now.
const ACTIVE_MS = 30 * 60_000
function roomsAt (ticket) {
  const deptId = ticket.departmentId
  const since = Date.now() - ACTIVE_MS
  const now = new Map()
  const recent = new Set()
  for (const t of state.tickets) {
    if (t.departmentId !== deptId || !t.counter) continue
    if (['called', 'serving'].includes(t.status)) now.set(t.counter, t)
    if (Math.max(t.calledAt || 0, t.doneAt || 0) >= since) recent.add(t.counter)
  }
  return acceptingCounters(ticket).map(c => ({ counter: c, number: now.get(c)?.number || null, open: now.has(c) || recent.has(c) }))
}
export function estimateWait (ticket) {
  const dept = getDept(ticket.departmentId)
  // the same count the patient is told ("อีก N คิว"): only the queues of their own letter wait ahead of them, so the minutes agree with the number
  const ahead = Math.max(ticketPositionInLetter(ticket) - 1, 0)
  const open = roomsAt(ticket).filter(r => r.open).length
  const activeCounters = ticket.doctorId && isDoctorPresent(dept.id, ticket.doctorId) ? 1 : Math.max(open, 1)
  const avg = averageServiceMinutes(dept.id) || dept.avgMinutes
  return Math.round((ahead * avg) / activeCounters)
}
// What the patient's phone shows about the place they wait for (PDPA: queue numbers only, the same as the screens in the hall): the rooms that can
// call this queue, the number each one has now, how many are open, how many wait in the same line and the minutes one patient takes there.
export function zoneBoard (ticket) {
  if (!['waiting', 'called', 'serving'].includes(ticket?.status)) return null
  const dept = getDept(ticket.departmentId)
  if (!dept) return null
  const rooms = roomsAt(ticket)
  return {
    rooms: rooms.slice(0, 24),
    open: rooms.filter(r => r.open).length,
    waiting: competing(ticket).length,
    avgMinutes: Math.max(1, Math.round(averageServiceMinutes(dept.id) || dept.avgMinutes || 5))
  }
}

// ticketId given = the staff picked that ticket from the waiting list; otherwise the next one in line
// force = a doctor asked for exactly this patient (the page another program opens): the ticket is called from any exam room whatever its zone / group,
// because the patient may have been moved to another zone after the queue was issued; the number stays the same
export function callNext (departmentId, counter, ticketId = null, force = false, merge = false) {
  const dept = getDept(departmentId)
  if (!dept) throw httpError(400, 'ไม่พบแผนก')
  if (isRoomClosed(departmentId, counter)) throw httpError(409, 'ห้องนี้ปิดอยู่วันนี้ (เปิดห้องที่หน้า "ห้องและจุดบริการ" ก่อน)')
  let picked = null
  if (ticketId) { // check first, so a refused pick does not end the ticket this counter is serving
    picked = state.tickets.find(t => t.id === ticketId)
    const mine = picked && picked.departmentId === departmentId
    const anyExamRoom = force && picked && dept.entry && getDept(picked.departmentId)?.entry && (picked.stepIndex ?? 0) === 0
    if (!picked || picked.status !== 'waiting' || (!mine && !anyExamRoom && !sharedWaiting(departmentId, counter).some(t => t.id === picked.id))) throw httpError(409, 'คิวนี้ไม่ได้รออยู่ในแผนกนี้แล้ว')
    if (heldForScreening(picked)) throw httpError(409, 'คิวนี้ยังซักประวัติ / วัดความดันไม่เสร็จ (กด "ข้ามซักประวัติ" ถ้าไม่ต้องซัก)')
    if (!force && !canCallTicket(picked, counter, departmentId)) throw httpError(409, callBlockReason(picked, counter, departmentId))
  }
  // Finish whatever this counter was handling
  state.tickets
    .filter(t => t.departmentId === departmentId && t.counter === counter && ['called', 'serving'].includes(t.status))
    .forEach(finishStep)
  const next = picked || waitingForRoom(departmentId, counter).find(t => canCallTicket(t, counter, departmentId))
  if (!next) { save(); return null }
  if (next.departmentId !== departmentId) { // a patient of the zone's other department: this room's department takes the patient (and the route follows)
    const was = next.departmentId
    state.tickets.filter(x => x.code === next.code && x.departmentId === was && (x.stepIndex ?? 0) === (next.stepIndex ?? 0)).forEach(x => { x.departmentId = departmentId })
    setJourney(next, (next.journey || [was]).map((id, i) => (i === (next.stepIndex ?? 0) ? departmentId : id)))
  }
  next.status = 'called'
  delete next.away
  next.counter = counter
  next.calledAt = Date.now()
  const calledBy = getDoctor(roomDoctorId(departmentId, counter))
  next.calledDoctorId = calledBy?.id ?? null // who was in the room when it was called, for the display and the reports
  next.calledDoctorName = calledBy?.name ?? null
  if (merge && featureOn('mergeVisits') && ['FIN', 'PHA'].includes(departmentId)) next.mergedCount = mergeInto(next).length
  save()
  return next
}

// what this counter has finished today (newest first): the list staff go back to when they need to call someone again
export function finishedAt (departmentId, counter, limit = 8) {
  rollDay()
  return state.tickets
    .filter(t => t.departmentId === departmentId && t.counter === counter && ['done', 'skipped'].includes(t.status) && t.calledAt)
    .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0))
    .slice(0, limit)
}

// every finished / skipped ticket of the department today, any room (newest first): to find a patient who turned up late and call them again
export function finishedInDepartment (departmentId, limit = 80) {
  rollDay()
  return state.tickets
    .filter(t => t.departmentId === departmentId && ['done', 'skipped'].includes(t.status) && t.calledAt)
    .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0))
    .slice(0, limit)
}

// Go back and call a finished (or skipped) ticket again from this counter. Whatever the counter is serving now is finished first,
// exactly like calling the next one. If the ticket was already sent on to its next step, that step is withdrawn while nobody has called it yet.
// asDepartmentId: the department of the room it is called from (a procedure room calling a patient of the zone's exam rooms: the patient moves to its department)
export function reopenTicket (id, counter, asDepartmentId = null) {
  rollDay()
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (!['done', 'skipped'].includes(t.status)) throw httpError(409, 'คิวนี้ยังไม่ได้เสร็จสิ้น')
  const target = asDepartmentId || t.departmentId
  const dept = getDept(target)
  if (!dept?.counters.includes(counter)) throw httpError(404, 'ไม่พบห้อง')
  if (target !== t.departmentId && !((t.stepIndex ?? 0) === 0 && dept.entry && getDept(t.departmentId)?.entry && !t.doctorId)) throw httpError(409, 'คิวนี้เรียกที่ห้องของแผนกอื่นไม่ได้')
  if (!counterAccepts(target, counter, t)) throw httpError(409, callBlockReason(t, counter, target))
  const next = state.tickets.find(x => x.code === t.code && (x.stepIndex ?? 0) === (t.stepIndex ?? 0) + 1)
  if (next && next.status !== 'waiting') throw httpError(409, 'คิวนี้ไปขั้นตอนถัดไปแล้ว เรียกกลับไม่ได้')
  state.tickets
    .filter(x => x.departmentId === target && x.counter === counter && ['called', 'serving'].includes(x.status) && x.id !== t.id)
    .forEach(finishStep)
  if (next) state.tickets.splice(state.tickets.indexOf(next), 1)
  if (target !== t.departmentId) { // taken into the department of the room that calls it (the number stays)
    const was = t.departmentId
    state.tickets.filter(x => x.code === t.code && x.departmentId === was && (x.stepIndex ?? 0) === (t.stepIndex ?? 0)).forEach(x => { x.departmentId = target })
    setJourney(t, (t.journey || [was]).map((d, i) => (i === (t.stepIndex ?? 0) ? target : d)))
  }
  const calledBy = getDoctor(roomDoctorId(t.departmentId, counter))
  t.status = 'called'
  delete t.away
  t.counter = counter
  t.calledAt = Date.now()
  t.doneAt = null
  t.recalls = (t.recalls || 0) + 1
  t.calledDoctorId = calledBy?.id ?? null
  t.calledDoctorName = calledBy?.name ?? null
  save()
  return t
}

// A called ticket becomes "being served" by itself a moment after the call (nobody presses "start"). Only if it is still the same call:
// calledAt tells it apart from a ticket that was skipped, finished, or called again in the meantime.
export function autoServe (id, calledAt) {
  const t = state.tickets.find(x => x.id === id)
  if (!t || t.status !== 'called' || t.calledAt !== calledAt) return null
  t.status = 'serving'
  t.servedAt = Date.now()
  save()
  return t
}

// the queues called together with this one go back to waiting when it is skipped / put back / cancelled
function unmerge (t) { state.tickets.filter(x => x.mergedWith === t.code && x.id !== t.id).forEach(x => { delete x.mergedWith; x.status = 'waiting'; x.counter = null }); delete t.mergedCount }

export function updateStatus (id, action) {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  const now = Date.now()
  switch (action) {
    case 'recall': t.recalls++; t.calledAt = now; break
    case 'serve': t.status = 'serving'; t.servedAt = now; break
    case 'done': finishStep(t); break
    case 'skip': t.status = 'skipped'; t.doneAt = now; unmerge(t); break
    case 'requeue': t.status = 'waiting'; t.counter = null; t.createdAt = now; unmerge(t); break
    case 'cancel': t.status = 'cancelled'; t.doneAt = now; unmerge(t); break
    default: throw httpError(400, 'คำสั่งไม่ถูกต้อง')
  }
  save()
  return t
}

export function transfer (id, toDepartmentId) {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (!getDept(toDepartmentId)) throw httpError(400, 'ไม่พบแผนกปลายทาง')
  // manual detour: same number + code, insert the new department as the next step
  const journey = t.journey || [t.departmentId]
  const head = journey.slice(0, (t.stepIndex ?? 0) + 1)
  setJourney(t, [...head, toDepartmentId, ...journey.slice(head.length).filter(id => id !== toDepartmentId)])
  const nt = spawnStep(t, toDepartmentId, head.length)
  t.status = 'done'; t.doneAt = Date.now()
  save()
  return nt
}

export function nowServing () {
  rollDay()
  return state.tickets
    .filter(t => ['called', 'serving'].includes(t.status) && !t.mergedWith)
    .sort((a, b) => b.calledAt - a.calledAt)
}

export function recentCalls (limit = 8) {
  return state.tickets
    .filter(t => t.calledAt)
    .sort((a, b) => b.calledAt - a.calledAt)
    .slice(0, limit)
}

function averageServiceMinutes (deptId) {
  const done = state.tickets.filter(t => t.departmentId === deptId && t.status === 'done' && t.calledAt && t.doneAt).slice(-20)
  if (done.length < 3) return null
  return done.reduce((s, t) => s + (t.doneAt - t.calledAt), 0) / done.length / 60000
}

// deptIds = a signed-in user's own departments: figures then cover only those (empty / missing = the whole hospital)
export function stats (deptIds = [], { groupId, zoneId } = {}) {
  rollDay()
  const tickets = state.tickets.filter(t => (!groupId || t.group === groupId) && (!zoneId || t.zone === zoneId)) // one patient group / zone, or everything
  const limited = deptIds.length > 0
  const mine = (t) => !limited || deptIds.includes(t.departmentId)
  // a hospital-wide visit is counted once, at its first step; for one department, every ticket that reached it
  const exam = (t) => t.departmentId !== REG_ID // registration is counted on its own (see `registration` below)
  const pool = limited ? tickets : tickets.filter(exam)
  const visits = limited ? tickets.filter(mine) : pool.filter(t => !t.stepIndex)
  const byDept = DEPARTMENTS.filter(d => (limited ? deptIds.includes(d.id) : d.id !== REG_ID)).map(d => {
    const ts = tickets.filter(t => t.departmentId === d.id)
    const called = ts.filter(t => t.calledAt)
    const avgWait = called.length ? called.reduce((s, t) => s + (t.calledAt - t.createdAt), 0) / called.length / 60000 : 0
    return {
      id: d.id,
      name: d.name,
      color: d.color,
      total: ts.length,
      waiting: ts.filter(t => t.status === 'waiting').length,
      serving: ts.filter(t => ['called', 'serving'].includes(t.status)).length,
      done: ts.filter(t => t.status === 'done').length,
      skipped: ts.filter(t => t.status === 'skipped').length,
      avgWaitMinutes: Math.round(avgWait * 10) / 10,
      avgServiceMinutes: Math.round((averageServiceMinutes(d.id) || d.avgMinutes) * 10) / 10
    }
  })
  const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, count: 0 }))
  visits.forEach(t => {
    const h = Number(new Date(t.createdAt).toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'Asia/Bangkok' })) % 24
    hourly[h].count++
  })
  return {
    date: state.date,
    total: visits.length,
    scope: limited ? DEPARTMENTS.filter(d => deptIds.includes(d.id)).map(d => d.name) : null,
    waiting: pool.filter(t => mine(t) && t.status === 'waiting').length,
    done: limited ? tickets.filter(t => mine(t) && t.status === 'done').length : pool.filter(t => t.status === 'done' && (t.stepIndex ?? 0) >= (t.journey?.length ?? 1) - 1).length,
    registration: limited ? null : registrationSummary(tickets),
    byDept,
    hourly
  }
}

function registrationSummary (tickets) {
  const ts = tickets.filter(t => t.departmentId === REG_ID)
  const called = ts.filter(t => t.calledAt)
  const avg = called.length ? called.reduce((s, t) => s + (t.calledAt - t.createdAt), 0) / called.length / 60000 : 0
  return { total: ts.length, waiting: ts.filter(t => t.status === 'waiting').length, serving: ts.filter(t => ['called', 'serving'].includes(t.status)).length, done: ts.filter(t => t.status === 'done').length, avgWaitMinutes: Math.round(avg * 10) / 10 }
}

export function resetDay () {
  const date = state.date
  state = { date: today(), counters: {}, tickets: [], assignments: state.assignments || {} } // doctors stay in their rooms
  storage?.resetDay(date)
  save()
}

export function httpError (status, message) {
  const e = new Error(message); e.status = status; return e
}

// ---------- reports ----------
const minutes = (ms) => Math.round(ms / 600) / 100 // 2 decimals
const avg = (xs) => xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length * 100) / 100 : 0

function eachDate (from, to) {
  const out = []
  for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10))
  return out
}

function summarize (rows) {
  const waits = rows.filter(r => r.waitMinutes != null).map(r => r.waitMinutes)
  const services = rows.filter(r => r.status === 'done' && r.serviceMinutes != null).map(r => r.serviceMinutes)
  return {
    total: rows.length,
    done: rows.filter(r => r.status === 'done').length,
    skipped: rows.filter(r => r.status === 'skipped').length,
    cancelled: rows.filter(r => r.status === 'cancelled').length,
    unfinished: rows.filter(r => ['waiting', 'called', 'serving'].includes(r.status)).length,
    avgWaitMinutes: avg(waits),
    maxWaitMinutes: waits.length ? Math.max(...waits) : 0,
    avgServiceMinutes: avg(services)
  }
}

// The pharmacy report: one row per visit whose paper order the pharmacy received (or whose drugs it handled), with the times and the gaps between them.
export async function pharmacyReport ({ from, to } = {}) {
  rollDay()
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v))
  if (!isDate(from) || !isDate(to) || from > to) throw httpError(400, 'ช่วงวันที่ไม่ถูกต้อง')
  const dates = eachDate(from, to)
  if (dates.length > 366) throw httpError(400, 'เลือกช่วงได้ไม่เกิน 366 วัน')
  const past = await storage.ticketsOn(dates.filter(d => d !== state.date))
  const pha = new Map() // the pharmacy step of a visit: when it was sent to the pharmacy, called, finished
  for (const date of dates) for (const t of (date === state.date ? state.tickets : past.get(date) || [])) if (t.departmentId === 'PHA') pha.set(`${date}|${t.code}`, t)
  const gap = (a, b) => (a && b && b >= a ? minutes(b - a) : null)
  const acts = activityLog.forDates(dates).filter(a => a.a.startsWith('pharmacy/') || (a.d === 'PHA' && CALL_ACTIONS.has(a.a)))
  const lastBy = (date, code, test) => { const hit = acts.filter(a => a.date === date && a.c === code && test(a)).sort((x, y) => y.at - x.at)[0]; return hit ? personOf(hit) : '' }
  const rows = pharmacyLog.forDates(dates).map(r => {
    const p = pha.get(`${r.date}|${r.code}`)
    return {
      date: r.date, number: r.number, hn: r.hn, patientName: r.patientName,
      receivedBy: lastBy(r.date, r.code, a => a.a === 'pharmacy/receive'),
      prepBy: lastBy(r.date, r.code, a => a.a === 'pharmacy/:id/task' && a.x?.task !== 'hard' && a.x?.done !== false),
      hardBy: lastBy(r.date, r.code, a => a.a === 'pharmacy/:id/task' && a.x?.task === 'hard' && a.x?.done !== false),
      readyBy: lastBy(r.date, r.code, a => a.a === 'pharmacy/:id/prepare' && a.x?.state === 'ready'),
      calledBy: lastBy(r.date, r.code, a => CALL_ACTIONS.has(a.a)),
      sentAt: p?.createdAt || null, docAt: r.docAt, prepDoneAt: r.prepDoneAt, hardDoneAt: r.hardDoneAt, readyAt: r.readyAt, calledAt: p?.calledAt || null, doneAt: p?.doneAt || null,
      docToPrepMinutes: gap(r.docAt, r.prepDoneAt), docToHardMinutes: gap(r.docAt, r.hardDoneAt), docToReadyMinutes: gap(r.docAt, r.readyAt),
      prepToReadyMinutes: gap(r.prepDoneAt && r.hardDoneAt ? Math.max(r.prepDoneAt, r.hardDoneAt) : null, r.readyAt),
      readyToCalledMinutes: gap(r.readyAt, p?.calledAt), docToCalledMinutes: gap(r.docAt, p?.calledAt)
    }
  }).sort((a, b) => (a.docAt || a.readyAt || 0) - (b.docAt || b.readyAt || 0))
  const stat = (key) => { const xs = rows.map(r => r[key]).filter(v => v != null); return { count: xs.length, avg: avg(xs), max: xs.length ? Math.max(...xs) : 0, min: xs.length ? Math.min(...xs) : 0 } }
  const byDay = dates.map(date => { const rs = rows.filter(r => r.date === date); const a = (k) => avg(rs.map(r => r[k]).filter(v => v != null)); return { date, visits: rs.length, ready: rs.filter(r => r.readyAt).length, avgDocToPrep: a('docToPrepMinutes'), avgDocToHard: a('docToHardMinutes'), avgDocToReady: a('docToReadyMinutes'), avgReadyToCalled: a('readyToCalledMinutes') } }).filter(d => d.visits)
  return {
    from, to,
    summary: { visits: rows.length, ready: rows.filter(r => r.readyAt).length, notReady: rows.filter(r => !r.readyAt).length, docToPrep: stat('docToPrepMinutes'), docToHard: stat('docToHardMinutes'), docToReady: stat('docToReadyMinutes'), readyToCalled: stat('readyToCalledMinutes'), docToCalled: stat('docToCalledMinutes') },
    byDay, rows
  }
}

// ---- who did what (from the activity log of the signed-in staff) ----
const CALL_ACTIONS = new Set(['call-next', 'tickets/:id/reopen', 'tickets/:id/recall'])
const CLOSE_ACTIONS = new Set(['tickets/:id/done', 'tickets/:id/complete', 'tickets/:id/finish', 'tickets/:id/skip', 'tickets/:id/cancel'])
const CLOSE_WORD = { done: 'เสร็จสิ้น', complete: 'ส่งต่อ', finish: 'จบที่การเงิน', skip: 'ข้าม', cancel: 'ยกเลิก' }
// reports name a person by the staff code they sign in with (the full name is kept apart, for the staff table)
const personOf = (a) => a.u || a.name
// per step of a visit: who called it first and who closed it last
function whoByStep (acts) {
  const m = new Map()
  for (const a of acts.slice().sort((x, y) => x.at - y.at)) {
    const k = `${a.date}|${a.c}|${a.d}|${a.s ?? 0}`
    const w = m.get(k) || {}
    if (CALL_ACTIONS.has(a.a) && !w.calledBy) w.calledBy = personOf(a)
    if (CLOSE_ACTIONS.has(a.a)) { w.closedBy = personOf(a); w.closedAction = CLOSE_WORD[a.a.split('/').pop()] || '' }
    m.set(k, w)
  }
  return m
}
// per person: how many of each action
function byUserOf (acts) {
  const m = new Map()
  for (const a of acts) {
    const u = m.get(a.u) || { user: a.u, name: a.name || a.u, calls: 0, finished: 0, skipped: 0, cancelled: 0, pharmacy: 0, screening: 0, other: 0, total: 0 }
    const last = a.a.split('/').pop()
    if (CALL_ACTIONS.has(a.a)) u.calls++
    else if (['done', 'complete', 'finish'].includes(last) && a.a.startsWith('tickets/')) u.finished++
    else if (a.a === 'tickets/:id/skip') u.skipped++
    else if (a.a === 'tickets/:id/cancel') u.cancelled++
    else if (a.a.startsWith('pharmacy/')) u.pharmacy++
    else if (a.a.startsWith('screening/')) u.screening++
    else u.other++
    u.total++
    u.name = a.name || a.u
    m.set(a.u, u)
  }
  return [...m.values()].sort((x, y) => y.total - x.total)
}

// One row per step ticket in the date range (optionally one department), plus summaries.
// Door-to-door visit time is measured over every step of a visit, regardless of the department filter.
export async function report ({ from, to, departmentId, departmentIds, fromTime, toTime, zoneId, groupId, rowLimit = 20000 } = {}) {
  rollDay()
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v))
  if (!isDate(from) || !isDate(to) || from > to) throw httpError(400, 'ช่วงวันที่ไม่ถูกต้อง')
  const dates = eachDate(from, to)
  if (dates.length > 366) throw httpError(400, 'เลือกช่วงได้ไม่เกิน 366 วัน')
  if (departmentId && !getDept(departmentId)) throw httpError(404, 'ไม่พบแผนก')
  if (zoneId && !zoneById(zoneId)) throw httpError(404, 'ไม่พบโซน/ชั้น')

  const past = await storage.ticketsOn(dates.filter(d => d !== state.date))
  // optional time of day (HH:MM, Bangkok) on every day of the range, by the time the ticket was issued
  const hhmm = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : null)
  const tFrom = hhmm(fromTime) || '00:00'
  const tTo = hhmm(toTime) || '23:59'
  if (tFrom > tTo) throw httpError(400, 'ช่วงเวลาไม่ถูกต้อง')
  const timeOf = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Bangkok' })
  const inTime = (t) => { if (tFrom === '00:00' && tTo === '23:59') return true; const h = timeOf(t.createdAt); return h >= tFrom && h <= tTo }
  // one zone / floor only (a medical-records floor, an exam zone): the visits that were issued in it
  const inZone = (t) => !zoneId || t.zone === zoneId
  const inGroup = (t) => !groupId || t.group === groupId // one patient group
  const all = dates.flatMap(date => (date === state.date ? state.tickets : past.get(date) || []).filter(t => inTime(t) && inZone(t) && inGroup(t)).map(t => ({ date, t })))
  // medical-records tickets by date + HN: shown as the first column of a visit that has the same HN (the patient registered, then went to the room)
  const regByHn = new Map()
  dates.forEach(date => (date === state.date ? state.tickets : past.get(date) || []).filter(t => t.departmentId === REG_ID && t.hn).sort((x, y) => x.createdAt - y.createdAt).forEach(t => regByHn.set(`${date}|${t.hn}`, [...(regByHn.get(`${date}|${t.hn}`) || []), t])))
  // the registration queue stays out of the all-departments figures: ask for department REG (or be limited to it) to see it
  const regOnly = departmentId === REG_ID
  if ((!departmentId && !departmentIds?.length) || regOnly) for (let i = all.length - 1; i >= 0; i--) if ((all[i].t.departmentId === REG_ID) !== regOnly) all.splice(i, 1)
  // limited to some departments: only visits that touched one of them (their other steps still count for the door-to-door time)
  if (departmentIds?.length) {
    const touched = new Set(all.filter(({ t }) => departmentIds.includes(t.departmentId)).map(({ date, t }) => `${date}|${t.code}`))
    for (let i = all.length - 1; i >= 0; i--) if (!touched.has(`${all[i].date}|${all[i].t.code}`)) all.splice(i, 1)
  }
  const acts = activityLog.forDates(dates)
  const who = whoByStep(acts)
  const rows = all
    .filter(({ t }) => (!departmentId || t.departmentId === departmentId) && (!departmentIds?.length || departmentIds.includes(t.departmentId)))
    .map(({ date, t }) => ({
      date,
      calledBy: who.get(`${date}|${t.code}|${t.departmentId}|${t.stepIndex ?? 0}`)?.calledBy || '',
      closedBy: who.get(`${date}|${t.code}|${t.departmentId}|${t.stepIndex ?? 0}`)?.closedBy || '',
      closedAction: who.get(`${date}|${t.code}|${t.departmentId}|${t.stepIndex ?? 0}`)?.closedAction || '',
      number: t.number,
      stepIndex: t.stepIndex ?? 0,
      departmentId: t.departmentId,
      departmentName: getDept(t.departmentId)?.name || t.departmentId,
      zone: t.zone || null,
      zoneName: zoneName(t.zone) || '',
      counter: t.counter,
      doctorName: t.calledDoctorName || null,
      requestedDoctorName: t.doctorName || null,
      status: t.status,
      priority: t.priority,
      patientName: t.patientName,
      hn: t.hn,
      createdAt: t.createdAt,
      calledAt: t.calledAt,
      servedAt: t.servedAt,
      doneAt: t.doneAt,
      waitMinutes: t.calledAt ? minutes(t.calledAt - t.createdAt) : null,
      serviceMinutes: t.calledAt && t.doneAt ? minutes(t.doneAt - t.calledAt) : null
    }))
    .sort((a, b) => a.createdAt - b.createdAt)

  const group = (keyOf) => {
    const m = new Map()
    rows.forEach(r => { const k = keyOf(r); m.set(k, [...(m.get(k) || []), r]) })
    return m
  }
  const byDept = [...group(r => r.departmentId)].map(([id, rs]) => ({ id, name: rs[0].departmentName, ...summarize(rs) }))
  // per zone / floor (rows without a zone are grouped apart)
  const byZone = [...group(r => r.zone || '')].map(([id, rs]) => ({ id, name: id ? rs[0].zoneName || id : 'ไม่ระบุโซน', prefix: zoneById(id)?.prefix || '', kind: zoneById(id)?.kind || '', ...summarize(rs) })).sort((a, b) => a.id.localeCompare(b.id))
  const byDay = [...group(r => r.date)].map(([date, rs]) => ({ date, ...summarize(rs) })).sort((a, b) => a.date.localeCompare(b.date))

  const visits = new Map()
  all.forEach(({ date, t }) => visits.set(`${date}|${t.code}`, [...(visits.get(`${date}|${t.code}`) || []), t]))
  const completed = [...visits.values()].map(steps => {
    const first = steps.reduce((a, b) => (a.createdAt < b.createdAt ? a : b))
    const last = steps.reduce((a, b) => ((a.stepIndex ?? 0) > (b.stepIndex ?? 0) ? a : b))
    const finished = last.status === 'done' && (last.stepIndex ?? 0) >= (last.journey?.length ?? 1) - 1
    return finished && last.doneAt ? minutes(last.doneAt - first.createdAt) : null
  }).filter(v => v != null)

  // One row per visit, as a line across the departments: when it was registered, when each department called it, the gap from the step before, and the
  // time from registration to the pharmacy. (A medical-records ticket is not part of a visit: ask for department REG to see those, row by row.)
  const orderOf = (id) => { const d = getDept(id); return id === REG_ID ? -1 : !d ? 60 : d.id === 'FIN' ? 90 : d.id === 'PHA' ? 95 : d.entry ? 0 : d.addon ? 10 + (d.addonOrder ?? 50) / 100 : 50 }
  const visitList = regOnly ? [] : [...visits.entries()].map(([key, steps]) => {
    const ordered = steps.slice().sort((x, y) => (x.stepIndex ?? 0) - (y.stepIndex ?? 0))
    const first = ordered[0]
    const regT = first.hn ? (regByHn.get(`${key.split('|')[0]}|${first.hn}`) || []).filter(x => x.createdAt <= first.createdAt).pop() : null
    const created = ordered.reduce((m, t) => Math.min(m, t.createdAt), regT ? regT.createdAt : Infinity)
    let before = created // the gap of a step is counted from the step before it that was called (the first one: from registration)
    const cols = (regT ? [regT, ...ordered] : ordered).map(t => {
      const gap = t.calledAt ? minutes(t.calledAt - before) : null
      if (t.calledAt) before = t.calledAt
      return { departmentId: t.departmentId, name: getDept(t.departmentId)?.name || t.departmentId, stepIndex: t.stepIndex ?? 0, counter: t.counter || '', createdAt: t.createdAt, calledAt: t.calledAt, doneAt: t.doneAt, gapMinutes: gap }
    })
    const pha = cols.find(c => c.departmentId === 'PHA' && c.calledAt)
    const lastCalled = cols.filter(c => c.calledAt).pop()
    return { date: key.split('|')[0], number: first.number, code: first.code, hn: first.hn || '', patientName: first.patientName || '', group: first.group || '', groupName: groupName(first.group) || '', zone: first.zone || '', zoneName: zoneName(first.zone) || '', createdAt: created, steps: cols, toPharmacyMinutes: pha ? minutes(pha.calledAt - created) : null, toLastMinutes: lastCalled ? minutes(lastCalled.calledAt - created) : null }
  }).filter(v => !departmentId || v.steps.some(c => c.departmentId === departmentId)).filter(v => !departmentIds?.length || v.steps.some(c => departmentIds.includes(c.departmentId))).sort((x, y) => x.createdAt - y.createdAt)
  const columnIds = [...new Set(visitList.flatMap(v => v.steps.map(c => c.departmentId)))].sort((x, y) => orderOf(x) - orderOf(y))
  const visitSummary = {
    columns: columnIds.map(id => {
      const cs = visitList.flatMap(v => v.steps.filter(c => c.departmentId === id && c.calledAt))
      return { id, name: getDept(id)?.name || id, count: cs.length, avgGapMinutes: avg(cs.map(c => c.gapMinutes).filter(g => g != null)) }
    }),
    avgToPharmacyMinutes: avg(visitList.map(v => v.toPharmacyMinutes).filter(m => m != null)),
    avgToLastMinutes: avg(visitList.map(v => v.toLastMinutes).filter(m => m != null)),
    withPharmacy: visitList.filter(v => v.toPharmacyMinutes != null).length
  }

  const LIMIT = rowLimit
  return {
    from,
    to,
    departmentId: departmentId || null,
    zoneId: zoneId || null,
    summary: { ...summarize(rows), visits: visits.size, completedVisits: completed.length, avgVisitMinutes: avg(completed) },
    byDept,
    byZone,
    byDay,
    byUser: byUserOf(acts.filter(a => { const inDept = (id) => a.d === id || (id === 'PHA' && a.a.startsWith('pharmacy/')); return (!departmentId || inDept(departmentId)) && (!departmentIds?.length || departmentIds.some(inDept)) })),
    rows: rows.slice(0, LIMIT),
    truncated: rows.length > LIMIT,
    visitTable: visitList.slice(0, 1000),
    visitTableTruncated: visitList.length > 1000,
    visitSummary
  }
}

// Dashboard figures for a date + time range, in the same shape as stats() (no patient names; deptIds limits to a user's departments)
export async function statsRange ({ from, to, fromTime, toTime, groupId, zoneId } = {}, deptIds = []) {
  const limited = deptIds.length > 0
  const rep = await report({ from, to, fromTime, toTime, groupId, zoneId, rowLimit: Infinity, departmentIds: limited ? deptIds : undefined })
  const regRep = limited ? null : await report({ from, to, fromTime, toTime, rowLimit: Infinity, departmentId: REG_ID })
  const rows = limited ? rep.rows.filter(r => deptIds.includes(r.departmentId)) : rep.rows
  const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, count: 0 }))
  rows.filter(r => limited || !r.stepIndex).forEach(r => { hourly[Number(new Date(r.createdAt).toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'Asia/Bangkok' })) % 24].count++ })
  const byDept = DEPARTMENTS.filter(d => (limited ? deptIds.includes(d.id) : d.id !== REG_ID)).map(d => {
    const rs = rows.filter(r => r.departmentId === d.id)
    const sm = summarize(rs)
    return { id: d.id, name: d.name, color: d.color, total: sm.total, waiting: 0, serving: sm.unfinished, done: sm.done, skipped: sm.skipped, avgWaitMinutes: sm.avgWaitMinutes, avgServiceMinutes: sm.avgServiceMinutes }
  })
  const sm = summarize(rows)
  return {
    date: from === to ? from : `${from} – ${to}`,
    range: { from, to, fromTime: fromTime || '00:00', toTime: toTime || '23:59' },
    scope: limited ? DEPARTMENTS.filter(d => deptIds.includes(d.id)).map(d => d.name) : null,
    total: limited ? sm.total : rep.summary.visits,
    waiting: sm.unfinished, // earlier days: still open when the day closed
    done: limited ? sm.done : rep.summary.completedVisits,
    avgVisitMinutes: limited ? null : rep.summary.avgVisitMinutes,
    registration: regRep ? { total: regRep.summary.total, done: regRep.summary.done, avgWaitMinutes: regRep.summary.avgWaitMinutes, waiting: regRep.summary.unfinished } : null,
    byDept,
    byDay: rep.byDay.map(d => ({ date: d.date, total: d.total, done: d.done, avgWaitMinutes: d.avgWaitMinutes })),
    hourly
  }
}

// ---- the pharmacy as another program sees it (SQL: dbo.QueuePharmacyStatus, usp_Qdee_Pha_*) ----
export const ocmOfCode = (code) => { for (const [k, v] of Object.entries(state.refs || {})) if (v === code && k[0] === 'o') return k.slice(1); return '' }

// The pharmacy's own marks, set by another program: 'prep' (being prepared), 'hard' (hard to prepare), 'ready' (finished: needs one of the two jobs ticked, done here when it is not),
// 'none' (taken off). Same rules and the same fields as the pharmacy page (setPrepState / setPrepTask).
export function setPrepExternal (id, st, by = '') {
  const t = findTicket(id)
  if (!t) throw httpError(404, 'ไม่พบคิว')
  if (st === 'ready' && !(t.prepDoneAt || t.hardDoneAt)) setPrepTask(id, t.prepKind === 'hard' ? 'hard' : 'normal', true, by)
  return setPrepState(id, st, by)
}

const PHA_STAGE = {
  BEFORE: 'ยังไม่ถึงห้องยา', CHECK: 'รอยืนยันยา', PREP_WAIT: 'รอห้องยาจัดยา', CASHIER: 'อยู่ที่การเงิน', PHA_WAIT: 'ชำระเงินแล้ว รอเรียกรับยา',
  CALLED: 'กำลังเรียกรับยา', SERVING: 'กำลังจ่ายยา', DONE: 'จ่ายยาเสร็จสิ้น', SKIPPED: 'ไม่มาตามเรียก', CANCELLED: 'ยกเลิก'
}
const PHA_PREP = { prep: 'กำลังจัดเตรียมยา', hard: 'จัดยายาก', ready: 'จัดยาเสร็จสิ้น' }
const bkkIso = (ms) => (ms ? new Date(ms + 7 * 3600e3).toISOString().slice(0, 23) : null)

// one row per visit that has drugs (or may have: the HIS has not confirmed yet), at its current step. Published to SQL for the other program.
export function pharmacyRows () {
  rollDay()
  const seen = new Set()
  const out = []
  for (const t0 of state.tickets) {
    if (seen.has(t0.code)) continue
    seen.add(t0.code)
    const t = findTicket(t0.code)
    if (!t || !(t.journey || []).includes('PHA') || t.hasDrug === false) continue
    const waitingCheck = !!t.drugWaitAt && !t.drugRecAt && t.status === 'done'
    let stage = 'BEFORE'
    if (t.status === 'cancelled') stage = 'CANCELLED'
    else if (waitingCheck) stage = 'CHECK'
    else if (t.departmentId === 'PHA') {
      stage = t.status === 'called' ? 'CALLED' : t.status === 'serving' ? 'SERVING' : t.status === 'done' ? 'DONE' : t.status === 'skipped' ? 'SKIPPED' : t.phaPrep ? 'PREP_WAIT' : 'PHA_WAIT'
    } else if (t.departmentId === 'FIN') stage = t.status === 'skipped' ? 'SKIPPED' : 'CASHIER'
    const prep = prepStateOf(t) || ''
    const area = (routingConfig().areas?.PHA || []).find(a => a.counters.includes(t.counter))
    const stageText = stage === 'BEFORE' ? `${PHA_STAGE.BEFORE} (อยู่ที่ ${getDept(t.departmentId)?.name || t.departmentId})` : PHA_STAGE[stage]
    out.push({
      ocm: ocmOfCode(t.code), code: t.code, number: t.number, hn: t.hn || '', name: t.patientName || '', hasDrug: t.hasDrug === true ? true : null,
      stage, stageText, prep, prepText: PHA_PREP[prep] || '', statusText: stageText + (PHA_PREP[prep] ? ' · ' + PHA_PREP[prep] : ''),
      dept: t.departmentId, deptName: getDept(t.departmentId)?.name || '', counter: t.departmentId === 'PHA' || t.departmentId === 'FIN' ? (t.counter || '') : '',
      group: groupName(t.group) || '', zone: zoneName(t.zone) || '', floor: area?.floor || '',
      docAt: bkkIso(t.docAt), prepAt: bkkIso(t.prepAt), prepDoneAt: bkkIso(t.prepDoneAt), hardDoneAt: bkkIso(t.hardDoneAt), readyAt: bkkIso(t.readyAt),
      calledAt: bkkIso(t.departmentId === 'PHA' ? t.calledAt : null), servedAt: bkkIso(t.departmentId === 'PHA' ? t.servedAt : null), doneAt: bkkIso(t.departmentId === 'PHA' ? t.doneAt : null), recalls: t.departmentId === 'PHA' ? (t.recalls || 0) : 0
    })
  }
  return out
}
// the pharmacy counters with their service area (floor), group and zone: so the other program knows which counter to call from
export function pharmacyCounters () {
  const cfg = routingConfig()
  return (getDept('PHA')?.counters || []).map(c => {
    const areas = (cfg.areas?.PHA || []).filter(a => a.counters.includes(c))
    return { counter: c, area: areas.map(a => a.name).join(', '), floor: areas.map(a => a.floor).filter(Boolean).join(', '), group: groupName(cfg.counterGroup?.PHA?.[c]) || '', zone: zonesOfCounter('PHA', c).map(z => zoneName(z)).join(', '), closed: isRoomClosed('PHA', c) }
  })
}
