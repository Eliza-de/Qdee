// Ticket printing. Same idea as the production system: the machine that takes the ticket is routed by its IP to a
// printer, a print job is queued, and the PC next to that printer (/printer/<id>) claims the job and prints it.
import crypto from 'node:crypto'
import { httpError, getStorage } from './store.js'

const MAX_JOBS = 300
const PENDING_TTL = 10 * 60 * 1000 // an offline printer must not dump a stale pile of tickets when it comes back
const CLAIM_TTL = 120 * 1000 // claimed but never completed (agent crashed) -> back in the queue. Longer than the station waits for a printer to be ready (~45 s) plus for the slip to leave the Windows queue (30 s)

let cfg = { printers: [], defaultPrinterId: null, routes: [], zonePrinters: {}, jobs: [] }

export async function initPrinting () {
  const storage = getStorage()
  cfg = { ...cfg, ...((await storage.loadArea('printing')) ?? {}) }
  storage.register('printing', () => cfg)
}

const persist = () => getStorage().touch()

export const normalizeIp = (ip) => String(ip || '').replace(/^::ffff:/, '').replace(/^::1$/, '127.0.0.1')
export const clientIp = (req) => normalizeIp(req.ip || req.socket.remoteAddress)

export const getPrinter = (id) => cfg.printers.find(p => p.id === id)

export function adminView (isOnline) {
  return {
    printers: cfg.printers.map(p => ({ ...p, online: isOnline(p.id) })),
    defaultPrinterId: cfg.defaultPrinterId,
    routes: cfg.routes,
    zonePrinters: cfg.zonePrinters || {},
    jobs: cfg.jobs.slice(-50).reverse()
  }
}

// How the slip is arranged (the staff's own layout of a printer): the blocks in print order with their size / weight / alignment, the QR size and where it sits.
// The same limits as frontend/src/slipLayout.js. null = the built-in layouts.
const SLIP_KEYS = ['head', 'num', 'where', 'who', 'line', 'route', 'meta', 'qr', 'hint', 'code', 'time']
const SLIP_FIELDS = ['num', 'hn', 'name', 'ins', 'age', 'clinic', 'vn', 'date', 'clock', 'where', 'barcode', 'logo', 'birth', 'hnslash', 'datetime', 'idno', 'dept', 'doctor', 'zone', 'qrcode', 'visits']
const BARCODE_OF = ['hn', 'hnraw', 'vn', 'num', 'code']
const num = (v, lo, hi, d) => { const n = Math.round(Number(v)); return v !== '' && v !== null && v !== undefined && Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : d }
const mm = (v, lo, hi) => { const n = Number(v); return v !== '' && v !== null && v !== undefined && Number.isFinite(n) ? Math.round(Math.min(Math.max(n, lo), hi) * 10) / 10 : undefined }
export function cleanSlip (s) {
  if (!s || typeof s !== 'object') return null
  const seen = new Set()
  const blocks = []
  for (const b of Array.isArray(s.blocks) ? s.blocks : []) {
    // parts the staff add themselves (up to 40 of each): t = a text of their own (`text`, `box` = a tick box in front of it), l = a ruled line (`size` = thickness
    // in px, `dash`), f = a piece of the patient's data (`field`, `text` = the words in front of it, a barcode `of` what), b = a frame to stamp in (`size` = its height in mm)
    const kind = (c) => new RegExp(`^${c}(?:[1-9]|[1-3][0-9]|40)$`).test(String(b?.k))
    const text = kind('t'); const line = kind('l'); const field = kind('f'); const box = kind('b')
    if ((!SLIP_KEYS.includes(b?.k) && !text && !line && !field && !box) || seen.has(b.k)) continue
    if (field && !SLIP_FIELDS.includes(b.field)) continue
    seen.add(b.k)
    const o = { k: b.k, show: b.show !== false, size: b.k === 'qr' ? 0 : line ? num(b.size, 1, 10, 1) : num(b.size, 6, 120, 14), bold: !!b.bold, align: ['left', 'center', 'right'].includes(b.align) ? b.align : 'center', x: mm(b.x, 0, 300), y: mm(b.y, 0, 600), w: mm(b.w, 5, 300) }
    if (text || box) o.text = String(b.text ?? '').slice(0, 120)
    if (text) o.box = b.box === true
    if (text && ['cku', 'crn', 'vac', 'always'].includes(b.when)) o.when = b.when // printed only when that HIS check says CHECK, with a tick after it
    if (text || field) o.ul = b.ul === true // underlined
    if (field) o.dots = b.dots === true // printed on a dotted line, as on a paper form (the words in front, then the value on the dots)
    if (line) o.dash = b.dash === true
    if (field) { o.field = b.field; o.text = String(b.text ?? '').slice(0, 40); if (b.field === 'barcode' || b.field === 'qrcode') o.of = BARCODE_OF.includes(b.of) ? b.of : 'hn'; if (b.field === 'barcode') { o.sym = b.sym === '39' ? '39' : '128'; if (['0.25', '0.375', '0.5', '0.625'].includes(String(b.mod))) o.mod = String(b.mod) } }
    blocks.push(o)
  }
  for (const k of SLIP_KEYS) if (!seen.has(k)) blocks.push({ k, show: true, size: k === 'qr' ? 0 : 14, bold: false, align: 'center' })
  return { on: s.on === true, free: s.free === true, qrMm: num(s.qrMm, 12, 70, 34), qrBeside: s.qrBeside === 'left' || s.qrBeside === 'right' ? s.qrBeside : '', gap: num(s.gap, 0, 10, 2), blocks }
}

export function savePrinter (id, { name, location = '', enabled = true, copies = 1, copiesReg = 1, paperW = 80, paperH = 0, group = '', zone = '', auto, locked = false, kind = '', slip, perSheet = 1, slipMode, guide, guideW, guideH, guideOwn } = {}) {
  if (!/^[a-z0-9-]{1,20}$/.test(id)) throw httpError(400, 'รหัสเครื่องพิมพ์ใช้ a-z 0-9 และ - (ไม่เกิน 20 ตัว)')
  // a printer added now starts "by hand": it prints nothing by itself until a group / zone is chosen and the automatic mode is switched on
  if (auto === undefined) auto = cfg.printers.find(p => p.id === id)?.auto !== false && cfg.printers.some(p => p.id === id)
  const clean = { id, name: String(name || '').trim().slice(0, 60), location: String(location).trim().slice(0, 80), enabled: !!enabled, copies: Math.min(Math.max(Math.round(Number(copies)) || 1, 1), 5), copiesReg: Math.min(Math.max(Math.round(Number(copiesReg)) || 1, 1), 5), // copies = slips of an exam-room queue, copiesReg = slips of a registration queue (a printer shared by both prints each its own number)
    paperW: Math.min(Math.max(Math.round(Number(paperW)) || 80, 30), 300), paperH: Number(paperH) > 0 ? Math.min(Math.max(Math.round(Number(paperH)), 30), 600) : 0, group: String(group || '').trim().slice(0, 12), zone: String(zone || '').trim().slice(0, 12), auto: auto !== false && auto !== 'false', locked: locked === true || locked === 'true', kind: kind === 'reg' ? 'reg' : '', perSheet: Number(perSheet) === 2 ? 2 : 1, slip: slip === undefined ? (cfg.printers.find(p => p.id === id)?.slip || null) : cleanSlip(slip) } // slips per queue ticket; kind 'reg' = prints the medical-records (registration) queues
  // What this printer prints for a queue: 'queue' = the queue slip only (as before), 'guide' = the guide slip only, 'both' = the queue slip and then the guide slip.
  // The guide slip has its own layout and paper (guide, guideW x guideH mm, 0 = as long as it is). Left out of a save = kept as it was.
  const old = cfg.printers.find(p => p.id === id) || {}
  clean.slipMode = ['guide', 'both'].includes(slipMode === undefined ? old.slipMode : slipMode) ? (slipMode === undefined ? old.slipMode : slipMode) : 'queue'
  clean.guide = guide === undefined ? (old.guide || null) : cleanSlip(guide)
  // the guide slip comes out of a second Windows printer (named GUIDE) of the same PC, taken care of by a second hidden browser of the same printer program
  clean.guideOwn = (guideOwn === undefined ? old.guideOwn : guideOwn) === true || (guideOwn === undefined ? old.guideOwn : guideOwn) === 'true'
  clean.guideW = Math.min(Math.max(Math.round(Number(guideW === undefined ? old.guideW : guideW)) || 80, 30), 300)
  const gh = Number(guideH === undefined ? old.guideH : guideH)
  clean.guideH = gh > 0 ? Math.min(Math.max(Math.round(gh), 30), 600) : 0
  if (!clean.name) throw httpError(400, 'กรุณาใส่ชื่อเครื่องพิมพ์')
  const i = cfg.printers.findIndex(p => p.id === id)
  if (i >= 0) cfg.printers[i] = clean
  else cfg.printers.push(clean)
  if (!cfg.defaultPrinterId) cfg.defaultPrinterId = id
  persist()
  return clean
}

// what the station window sets: the patient group this printer prints by itself ('' = every group) and whether it prints new queues by itself
export function setStation (id, { group, zone, auto, locked, kind } = {}) {
  const p = getPrinter(id)
  if (!p) throw httpError(404, 'ไม่พบเครื่องพิมพ์')
  // locked: the group, zone and mode cannot change until it is unlocked (locking and unlocking themselves always can)
  if (p.locked && (group !== undefined || zone !== undefined || auto !== undefined || kind !== undefined)) throw httpError(423, 'ตั้งค่าถูกล็อกอยู่ ปลดล็อกก่อนจึงจะเปลี่ยนได้')
  if (kind !== undefined && (kind === 'reg' ? 'reg' : '') !== (p.kind || '')) { p.kind = kind === 'reg' ? 'reg' : ''; p.zone = ''; p.group = '' } // another kind of queue: floor / zone and group start again
  if (group !== undefined) { p.group = String(group || '').trim().slice(0, 12); if (group !== undefined && zone === undefined) p.zone = '' } // another group: the zone starts again
  if (zone !== undefined) p.zone = String(zone || '').trim().slice(0, 12)
  if (auto !== undefined) p.auto = auto !== false && auto !== 'false'
  if (locked !== undefined) p.locked = locked === true || locked === 'true'
  persist()
  return p
}

export function removePrinter (id) {
  if (!getPrinter(id)) throw httpError(404, 'ไม่พบเครื่องพิมพ์')
  cfg.printers = cfg.printers.filter(p => p.id !== id)
  cfg.routes = cfg.routes.filter(r => r.printerId !== id)
  const zp = {}
  for (const [zone, v] of Object.entries(cfg.zonePrinters || {})) { // a zone that pointed at this printer loses that part
    const queue = typeof v === 'object' && v ? v.queue : v
    const guide = typeof v === 'object' && v ? v.guide : ''
    const q = queue === id ? '' : queue
    const g = guide === id ? '' : guide
    if (q || g) zp[zone] = g && g !== q ? { queue: q, guide: g } : q
  }
  cfg.zonePrinters = zp
  if (cfg.defaultPrinterId === id) cfg.defaultPrinterId = cfg.printers[0]?.id ?? null
  persist()
}

export function saveRouting ({ defaultPrinterId, routes = [], zonePrinters } = {}) {
  if (defaultPrinterId && !getPrinter(defaultPrinterId)) throw httpError(400, 'ไม่พบเครื่องพิมพ์หลัก')
  if (zonePrinters !== undefined) { // zone id -> printer id for tickets issued from the HIS ('' = the main printer); left alone when not sent
    const zp = {}
    // a zone's value: one printer id (queue slip and guide slip as the printer is set), or { queue, guide }: the queue slip at one printer and the guide slip at another
    for (const [zone, value] of Object.entries(zonePrinters || {})) {
      if (!/^[A-Za-z0-9]{1,8}$/.test(zone)) throw httpError(400, `รหัสโซนไม่ถูกต้อง: ${zone}`)
      const queue = typeof value === 'object' && value ? value.queue : value
      const guide = typeof value === 'object' && value ? value.guide : ''
      for (const id of [queue, guide]) if (id && !getPrinter(id)) throw httpError(400, `ไม่พบเครื่องพิมพ์ของโซน ${zone}`)
      if (!queue && !guide) continue
      zp[zone] = guide && guide !== queue ? { queue: queue || '', guide } : queue
    }
    cfg.zonePrinters = zp
  }
  const seen = new Set()
  const clean = []
  for (const r of routes) {
    const ip = normalizeIp(String(r.ip || '').trim())
    if (!ip) continue
    if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) throw httpError(400, `IP ไม่ถูกต้อง: ${ip}`)
    if (!getPrinter(r.printerId)) throw httpError(400, `ไม่พบเครื่องพิมพ์ของ IP ${ip}`)
    if (seen.has(ip)) throw httpError(409, `IP ${ip} ซ้ำ`)
    seen.add(ip)
    clean.push({ ip, printerId: r.printerId })
  }
  cfg.defaultPrinterId = defaultPrinterId || null
  cfg.routes = clean
  persist()
}

// Which printer prints for a machine at this IP (its own route, else the default one). Disabled printers print nothing.
export function printerFor (ip) {
  const printer = getPrinter(cfg.routes.find(r => r.ip === ip)?.printerId ?? cfg.defaultPrinterId)
  return printer?.enabled ? printer : null
}

// Which printer prints a ticket the HIS issued for this zone: the zone's own, else the main one. Disabled printers print nothing.
const enabled = (p) => (p?.enabled ? p : null)
export const routePrinter = (ip) => enabled(getPrinter(cfg.routes.find(r => r.ip === normalizeIp(ip))?.printerId)) // only an IP that is in the table, no main-printer fallback
const zoneValue = (zone) => { const v = cfg.zonePrinters?.[zone]; return typeof v === 'object' && v ? v : { queue: v || '', guide: '' } }
export const zonePrinter = (zone) => enabled(getPrinter(zoneValue(zone).queue))
// the printer set for the guide slip of a zone (null = the guide slip prints where the queue slip does, as the printer is set)
export const enabledPrinter = (id) => (id ? enabled(getPrinter(id)) : null)
export const zoneGuidePrinter = (zone) => enabled(getPrinter(zoneValue(zone).guide))
// The printer for a ticket the HIS issued: the printer of the computer that registered the visit (its IP), else its zone's, else forcedId, else the main one
// A queue issued when the OPD record is made (NRS) goes to the printer bound to its station (stationPrinterId); one issued when the visit is opened (REG) to the printer
// of the computer that opened it (its IP). Whatever is not set falls through the rest of the list.
export function printerForHisVia ({ ip, zone, group, forcedId, trigger, stationPrinterId, userPrinterId, locationPrinterId } = {}) {
  // on auto, and for this patient group and zone (a queue that has no patient group yet is not held back by a printer limited to one group)
  const takes = (p) => p && p.auto !== false && (!p.group || !group || p.group === group) && (!p.zone || p.zone === zone)
  let p
  // the agent on the PC where the user who made the visit sits said which location that is: its printer comes first, for REG and NRS alike (still not on "by hand")
  if (locationPrinterId && getPrinter(locationPrinterId)) { p = enabled(getPrinter(locationPrinterId)); return p && p.auto !== false ? { printer: p, via: 'location' } : { printer: null, via: 'none' } }
  // bound on purpose (a station's printer for NRS, a kiosk user's printer for REG): the queue prints there by itself, whatever group / zone that printer is set to — but not on "by hand" (the printer's own switch always wins)
  if (trigger === 'NRS' && stationPrinterId && getPrinter(stationPrinterId)) { p = enabled(getPrinter(stationPrinterId)); return p && p.auto !== false ? { printer: p, via: 'station' } : { printer: null, via: 'none' } }
  if (trigger !== 'NRS' && userPrinterId && getPrinter(userPrinterId)) { p = enabled(getPrinter(userPrinterId)); return p && p.auto !== false ? { printer: p, via: 'user' } : { printer: null, via: 'none' } }
  if (ip && takes(p = routePrinter(ip))) return { printer: p, via: 'ip' }
  if (zone && takes(p = zonePrinter(zone))) return { printer: p, via: 'zone' }
  if (forcedId && takes(p = enabled(getPrinter(forcedId)))) return { printer: p, via: 'forced' }
  if (takes(p = mainPrinter())) return { printer: p, via: 'main' }
  return { printer: null, via: 'none' }
}
// The printer that prints a ticket a patient took at a kiosk (registration): the printer of that kiosk's IP, else the main one; it must be on auto and
// for this floor / zone (a printer on "by hand" prints nothing by itself)
export function printerForKiosk ({ ip, zone, group, registration } = {}) {
  const p = printerFor(ip)
  if (!p) return null
  if (p.auto === false) return null // "by hand": nothing is printed by itself (the kiosk offers the print button on its own screen)
  if (p.kind !== 'reg') return p // an ordinary printer prints what its kiosk issues, as before
  if (!registration) return null // a registration printer takes registration tickets only
  if (p.zone && p.zone !== zone) return null
  if (p.group && group && p.group !== group) return null
  return p
}
export const printerForHis = (args) => printerForHisVia(args).printer
export const mainPrinter =() => enabled(getPrinter(cfg.defaultPrinterId))

// guideOnly = a guide slip with no queue (a guide-only HIS station): no ticket code; the patient's data for it is kept in memory by the caller, not here
export function createJob ({ number, code, printerId, reason = 'new', reg = false, guideOnly = false, only = '' }) {
  const job = { id: crypto.randomUUID(), printerId, number, code, reason, reg: !!reg, ...(guideOnly ? { guideOnly: true } : {}), ...(only === 'queue' || only === 'guide' ? { only } : {}), status: 'pending', createdAt: Date.now(), claimedAt: null, doneAt: null, error: null }
  cfg.jobs.push(job)
  if (cfg.jobs.length > MAX_JOBS) cfg.jobs.splice(0, cfg.jobs.length - MAX_JOBS)
  persist()
  return job
}

// A new queue slip of this printer is still being printed (waiting for the agent or on paper now): the kiosk must not issue another until it is done.
// Only recent jobs count, so a printer that is switched off cannot block the kiosk for long.
const BUSY_WINDOW = 25000
// a slip of a new queue is already queued / printed on this printer (the HIS flow may have printed it by itself)
export const hasNewJob = (printerId, code) => cfg.jobs.some(j => j.printerId === printerId && j.code === code && j.reason === 'new')
export const busy = (printerId) => cfg.jobs.some(j => j.printerId === printerId && j.reason === 'new' && (j.status === 'pending' || j.status === 'claimed') && Date.now() - j.createdAt < BUSY_WINDOW)
export const jobStatus = (jobId) => { const j = cfg.jobs.find(x => x.id === jobId); return j ? { status: j.status, error: j.error || null } : null }

// the queues (by ticket code) that this printer has printed (a job that finished), with the time: the control window marks them so the ones still to print stand out
export function printedCodes (printerId) {
  const m = new Map()
  for (const j of cfg.jobs) if (j.printerId === printerId && j.status === 'done' && j.code) m.set(j.code, Math.max(m.get(j.code) || 0, j.doneAt || 0))
  return m
}

// the queues whose LAST print job on this printer failed (and no later one finished): code -> the reason
export function failedCodes (printerId) {
  const last = new Map()
  for (const j of cfg.jobs) if (j.printerId === printerId && j.code && (j.status === 'done' || j.status === 'failed')) last.set(j.code, j)
  const m = new Map()
  for (const [code, j] of last) if (j.status === 'failed') m.set(code, j.error || 'พิมพ์ไม่สำเร็จ')
  return m
}

export function pendingFor (printerId) {
  const now = Date.now()
  let changed = false
  for (const j of cfg.jobs) {
    if (j.printerId !== printerId) continue
    if (j.status === 'claimed' && now - j.claimedAt > CLAIM_TTL) { j.status = 'pending'; j.claimedAt = null; changed = true }
    if (j.status === 'pending' && now - j.createdAt > PENDING_TTL) { j.status = 'failed'; j.doneAt = now; j.error = 'หมดอายุ (เครื่องพิมพ์ออฟไลน์)'; changed = true }
  }
  if (changed) persist()
  return cfg.jobs.filter(j => j.printerId === printerId && j.status === 'pending')
}

const jobOf = (printerId, jobId) => {
  const j = cfg.jobs.find(j => j.id === jobId && j.printerId === printerId)
  if (!j) throw httpError(404, 'ไม่พบงานพิมพ์')
  return j
}

// The first agent to claim wins, so two browsers open on the same printer never print twice
export function claim (printerId, jobId) {
  const j = jobOf(printerId, jobId)
  if (j.status !== 'pending') throw httpError(409, 'งานนี้ถูกรับไปแล้ว')
  j.status = 'claimed'
  j.claimedAt = Date.now()
  persist()
  return j
}

export function complete (printerId, jobId, { ok, error } = {}) {
  const j = jobOf(printerId, jobId)
  if (j.status !== 'claimed') throw httpError(409, 'งานนี้ไม่ได้อยู่ระหว่างพิมพ์')
  j.status = ok ? 'done' : 'failed'
  j.doneAt = Date.now()
  j.error = ok ? null : String(error || 'พิมพ์ไม่สำเร็จ').slice(0, 200)
  persist()
  return j
}
