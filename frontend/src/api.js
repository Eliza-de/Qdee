import { reactive } from 'vue'
import { io } from 'socket.io-client'
import { config } from './config.js'
import { t } from './prefs.js'

// Same-origin by default; config.json ("apiUrl") points an app hosted elsewhere at the queue server
const BASE = config.apiUrl

export const PAGE_VERSION = typeof __APP_VERSION__ === 'undefined' ? 'dev' : __APP_VERSION__ // the version this page was built with
export const socket = io(BASE || undefined, { transports: ['websocket', 'polling'] })

// ---------- switches for the optional parts (what this branch uses; the admin sets them at ตั้งค่าห้อง) ----------
export const features = reactive({ pharmacyReceive: true, pharmacyPrep: true, manualIssue: true, screening: false, cashierDrugAsk: true, hisOrderLab: false, hisOrderXray: false, nurseHold: false, drugCheck: false, drugCheckSql: true, drugAuto: true, sendWarn: false, mergeVisits: false, orderBadge: false, screenOffZones: [], loaded: false })
export async function loadFeatures () {
  try { Object.assign(features, await request('GET', '/features'), { loaded: true }) } catch { /* the defaults stay */ }
}
socket.on('features:update', loadFeatures)

// ---------- sign-in session (token issued by /api/auth/login; permissions are enforced by the server) ----------
const TOKEN_KEY = 'authToken'
export function staffKey () { return localStorage.getItem(TOKEN_KEY) || '' } // the session token ('' = signed out)

export const me = reactive({ user: null, permissions: [] })
export const can = (permission) => me.permissions.includes(permission)
// departments this user may operate (admins and users without a limit: all)
export const canDept = (id) => !!me.user && (me.user.role === 'admin' || !me.user.deptIds.length || me.user.deptIds.includes(id))

function setSession (r) { me.user = r.user; me.permissions = r.permissions }
function clearSession () { localStorage.removeItem(TOKEN_KEY); me.user = null; me.permissions = [] }

export async function loadMe () {
  if (!staffKey()) return
  try { setSession(await request('GET', '/auth/me')) } catch { /* 401 already cleared the session */ }
}
export async function signIn (username, password) {
  const r = await request('POST', '/auth/login', { username, password })
  localStorage.setItem(TOKEN_KEY, r.token)
  localStorage.removeItem('staffKey') // old shared-key login
  setSession(r)
}
export async function signOut () {
  try { await request('POST', '/auth/logout') } catch { /* already gone */ }
  clearSession()
}
export async function changePassword (oldPassword, newPassword) {
  setSession(await request('POST', '/auth/change-password', { oldPassword, newPassword }))
}

// the page can be hosted apart from the server (Cloudflare Pages): when the server cannot be reached (stopped, tunnel down: the proxy answers with its own HTML page) say so, and let the caller retry
const offlineError = () => Object.assign(new Error('ระบบติดตามคิวยังไม่พร้อมใช้งานชั่วคราว (เซิร์ฟเวอร์กำลังปรับปรุงหรือขาดการเชื่อมต่อ) ระบบจะลองเชื่อมต่อใหม่ให้เอง'), { offline: true })
async function request (method, url, body) {
  let res
  try {
    res = await fetch(BASE + '/api' + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(staffKey() ? { Authorization: 'Bearer ' + staffKey() } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
  } catch { throw offlineError() }
  const data = await res.json().catch(() => null)
  if (data === null && res.status >= 500) throw offlineError() // not our API talking (a proxy's own error page)
  if (res.status >= 502 && res.status <= 504) throw offlineError()
  if (res.status === 401 && staffKey()) clearSession() // expired or revoked
  if (!res.ok) throw Object.assign(new Error((data && data.error) || `เกิดข้อผิดพลาด (HTTP ${res.status} ${String(url).split('?')[0]})`), { status: res.status, code: data?.code })
  return data || {}
}

// Upload a file as the raw request body (streamed to disk by the server); reports progress 0..1
export function uploadMedia (kind, file, name, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${BASE}/api/staff/media/upload?kind=${kind}&name=${encodeURIComponent(name || '')}`)
    xhr.setRequestHeader('Content-Type', file.type)
    xhr.setRequestHeader('Authorization', 'Bearer ' + staffKey())
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total)
    xhr.onload = () => {
      let data = {}
      try { data = JSON.parse(xhr.responseText) } catch { /* not json */ }
      xhr.status < 300 ? resolve(data) : reject(new Error(data.error || 'อัปโหลดไม่สำเร็จ'))
    }
    xhr.onerror = () => reject(new Error('เชื่อมต่อ server ไม่ได้'))
    xhr.send(file)
  })
}

export const api = {
  appVersion: () => request('GET', '/version'),
  departments: () => request('GET', '/departments'),
  priorities: () => request('GET', '/priorities'),
  createTicket: (payload) => request('POST', '/tickets', payload),
  hospitals: () => request('GET', '/hospitals'),
  rate: (hospital, code, stars, comment = '', topics = []) => request('POST', '/rate', { hospital, code, stars, comment, topics }), // 1-5 stars after paying (online site only)
  reportBranches: () => request('GET', '/report/branches'),
  ratingReport: (month, branch, key) => fetch(BASE + '/api/report/ratings?month=' + encodeURIComponent(month), { headers: { 'X-Report-Key': key, 'X-Report-Branch': branch }, cache: 'no-store' }).then(async r => { const d = await r.json().catch(() => null); if (!r.ok) throw new Error(d?.error || 'โหลดรายงานไม่ได้'); return d }),
  lookup: (hospital, id) => request('POST', '/lookup', { hospital, id }), // HN or ID card number -> today's queues
  push: {
    key: () => request('GET', '/push/key'),
    subscribe: (hospital, code, subscription) => request('POST', '/push/subscribe', { hospital, code, subscription }),
    unsubscribe: (hospital, code, endpoint) => request('POST', '/push/unsubscribe', { hospital, code, endpoint })
  },
  ticket: (key, hospital = '') => request('GET', `/tickets/${hospital ? encodeURIComponent(hospital) + '/' : ''}${encodeURIComponent(key)}`),
  hospital: () => request('GET', '/hospital'),
  cancel: (code) => request('POST', `/tickets/${encodeURIComponent(code)}/cancel`),
  display: () => request('GET', '/display'),
  stats: (q = {}) => request('GET', '/stats' + (Object.keys(q).length ? '?' + new URLSearchParams(q) : '')),
  hisStations: () => request('GET', '/staff/his-stations'),
  saveHisStations: (map, printers, userPrinters, confirmEmpty) => request('PUT', '/staff/his-stations', { map, ...(confirmEmpty ? { confirmEmpty: true } : {}), ...(printers ? { printers } : {}), ...(userPrinters ? { userPrinters } : {}) }),
  hisUsers: () => request('GET', '/staff/his-users'),
  saveHisPrinters: (printers, userPrinters) => request('PUT', '/staff/his-printers', { printers, userPrinters }),
  testPrintRules: (body) => request('POST', '/staff/printing/test', body),
  onlineSync: () => request('GET', '/staff/online-sync'),
  trackTheme: () => request('GET', '/staff/track-theme'),
  saveTrackTheme: (theme) => request('PUT', '/staff/track-theme', { theme }),
  saveTrackVoiceRate: (voiceRate) => request('PUT', '/staff/track-theme', { voiceRate }),
  saveTrackShow: (show) => request('PUT', '/staff/track-theme', { show }),
  saveTrackAll: (body) => request('PUT', '/staff/track-theme', body),
  saveTrackStyle: (style) => request('PUT', '/staff/track-theme', { style }),
  saveOnlineSync: (settings) => request('PUT', '/staff/online-sync', settings),
  testOnlineSync: (sql) => request('POST', '/staff/online-sync/test', { sql }),
  hisRouting: () => request('GET', '/staff/his-routing'),
  locations: () => request('GET', '/staff/locations'),
  addLocation: (body) => request('POST', '/staff/locations', body),
  saveLocation: (id, body) => request('PUT', `/staff/locations/${id}`, body),
  renewLocationKey: (id) => request('POST', `/staff/locations/${id}/key`, {}),
  deleteLocation: (id) => request('DELETE', `/staff/locations/${id}`),
  hisIns: () => request('GET', '/staff/his-ins'),
  saveHisTicketPer: (per) => request('PUT', '/staff/his-ticket-per', { per }),
  saveHisIns: (rules, mode) => request('PUT', '/staff/his-ins', { rules, mode }),
  saveHisTriggers: (triggers) => request('PUT', '/staff/his-triggers', { triggers }),
  statsRange: (q) => request('GET', '/stats/range?' + new URLSearchParams(q)),
  users: () => request('GET', '/staff/users'),
  saveUser: (id, user) => request('PUT', `/staff/users/${encodeURIComponent(id)}`, user),
  removeUser: (id) => request('DELETE', `/staff/users/${encodeURIComponent(id)}`),
  audit: (limit = 100) => request('GET', `/staff/audit?limit=${limit}`),
  staffQueue: (dept, counter, zone = '') => request('GET', `/staff/queue/${dept}?counter=${encodeURIComponent(counter || '')}${zone ? '&zone=' + encodeURIComponent(zone) : ''}`),
  callNext: (departmentId, counter, ticketId, lang, merge = false) => request('POST', '/staff/call-next', { departmentId, counter, ticketId, lang, ...(merge ? { merge: true } : {}) }),
  demoSeed: () => request('POST', '/staff/demo-seed', {}),
  staffHold: (dept) => request('GET', `/staff/hold/${encodeURIComponent(dept)}`),
  drugReceived: (id, hasDrug = true) => request('POST', `/staff/tickets/${id}/drug-received`, { hasDrug }),
  drugPrep: () => request('GET', '/staff/drug-prep'),
  prepDone: (id) => request('POST', `/staff/tickets/${id}/prep-done`),
  release: (id, addons, route = null) => request('POST', `/staff/tickets/${id}/release`, { addons, ...(route?.group || route?.zone ? { group: route.group || '', zone: route.zone || '' } : {}) }),
  reopen: (id, counter, lang, departmentId) => request('POST', `/staff/tickets/${id}/reopen`, { counter, lang, departmentId }),
  action: (id, action, lang) => request('POST', `/staff/tickets/${id}/${action}`, { lang }),
  hisFind: (q) => request('GET', `/staff/his-find?q=${encodeURIComponent(q)}`),
  hisIssue: (ocmNum) => request('POST', '/staff/his-issue', { ocmNum }),
  features: () => request('GET', '/features'),
  saveFeatures: (patch) => request('PUT', '/staff/features', patch),
  screening: (counter) => request('GET', `/staff/screening?counter=${encodeURIComponent(counter || '')}`),
  screenCall: (id, counter, lang) => request('POST', `/staff/screening/${id}/call`, { counter, lang }),
  screenSkip: (id) => request('POST', `/staff/screening/${id}/skip`),
  screenDone: (id, done = true) => request('POST', `/staff/screening/${id}/done`, { done }),
  receiveDocument: (text) => request('POST', '/staff/pharmacy/receive', { text }),
  pharmacyReceived: () => request('GET', '/staff/pharmacy/received'),
  pharmacyPreparing: (dept) => request('GET', '/staff/preparing?dept=' + encodeURIComponent(dept)),
  setPrepState: (id, state) => request('POST', `/staff/pharmacy/${id}/prepare`, { state }),
  setPrepTask: (id, task, done) => request('POST', `/staff/pharmacy/${id}/task`, { task, done }),
  addDrugs: (id) => request('POST', `/staff/tickets/${id}/add-drugs`),
  finishVisit: (id, drugs) => request('POST', `/staff/tickets/${id}/finish`, { drugs }),
  setPreparing: (id, on) => request('POST', `/staff/pharmacy/${id}/prepare`, { on }),
  restore: (id) => request('POST', `/staff/tickets/${id}/restore`, {}),
  saveDepartment: (id, dept) => request('PUT', `/staff/departments/${encodeURIComponent(id)}`, dept),
  removeDepartment: (id) => request('DELETE', `/staff/departments/${encodeURIComponent(id)}`),
  media: () => request('GET', '/media'),
  staffMedia: () => request('GET', '/staff/media'),
  saveMedia: (settings) => request('PUT', '/staff/media', settings),
  reorderVideos: (ids) => request('PUT', '/staff/media-order', { ids }),
  setVideoActive: (id, active) => request('PATCH', `/staff/media/${id}`, { active }),
  removeMedia: (id) => request('DELETE', `/staff/media/${id}`),
  pharmacyReport: (from, to) => request('GET', `/staff/report/pharmacy?from=${from}&to=${to}`),
  report: (from, to, dept, fromTime = '00:00', toTime = '23:59', zone = '', group = '') => request('GET', `/staff/report?from=${from}&to=${to}&fromTime=${fromTime}&toTime=${toTime}${dept ? '&dept=' + dept : ''}${zone ? '&zone=' + zone : ''}${group ? '&group=' + group : ''}`),
  voiceStatus: () => request('GET', '/voice/status'),
  // the room of a call for the patient's page: the hospital answers from its clips (counter + dept), the online site from the queue (hospital + code)
  placeVoice: (hospital, code, counter, dept) => request('GET', `/voice/place?hospital=${encodeURIComponent(hospital || '')}&code=${encodeURIComponent(code || '')}&counter=${encodeURIComponent(counter || '')}&dept=${encodeURIComponent(dept || '')}`),
  voiceWords: () => request('GET', '/voice/words'),
  voiceSettings: () => request('GET', '/voice/settings'),
  saveVoiceSettings: (s) => request('PUT', '/staff/voice/settings', s),
  // the sound before a call that the hospital uploads (.wav .mp3 .ogg .m4a): the file itself is the body
  async uploadChime (file) {
    const ext = String(file.name).split('.').pop().toLowerCase()
    let res
    try { res = await fetch(`${BASE}/api/staff/voice/chime-file?ext=${encodeURIComponent(ext)}&name=${encodeURIComponent(file.name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', ...(staffKey() ? { Authorization: 'Bearer ' + staffKey() } : {}) }, body: file }) } catch { throw offlineError() }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `เกิดข้อผิดพลาด (HTTP ${res.status})`)
    return data
  },
  deleteChime: (id) => request('DELETE', `/staff/voice/chime-file?id=${id}`),
  printJob: (id) => request('GET', `/printing/jobs/${id}`),
  kioskReady: (zone = '') => request('GET', '/kiosk/ready' + (zone ? '?zone=' + zone : '')),
  voicePlan: (number, counter, dept, lang = 'th') => request('GET', `/voice/plan?number=${encodeURIComponent(number)}&counter=${encodeURIComponent(counter)}&dept=${encodeURIComponent(dept || '')}&lang=${lang}`),
  whoami: () => request('GET', '/whoami'),
  printing: () => request('GET', '/staff/printing'),
  savePrinter: (id, printer) => request('PUT', `/staff/printers/${encodeURIComponent(id)}`, printer),
  removePrinter: (id) => request('DELETE', `/staff/printers/${encodeURIComponent(id)}`),
  saveRouting: (routing) => request('PUT', '/staff/printing/routing', routing),
  reprint: (number, printerId) => request('POST', '/staff/printing/reprint', { number, printerId }),
  printerList: () => request('GET', '/printers'),
  stationInfo: (id) => request('GET', `/printers/${encodeURIComponent(id)}/station`),
  stationFind: (id, q) => request('GET', `/printers/${encodeURIComponent(id)}/station?q=${encodeURIComponent(q)}`),
  saveStation: (id, body) => request('PUT', `/printers/${encodeURIComponent(id)}/station`, body),
  stationHisFind: (id, q) => request('GET', `/printers/${encodeURIComponent(id)}/his-find?q=${encodeURIComponent(q)}`),
  stationHisIssue: (id, ocmNum) => request('POST', `/printers/${encodeURIComponent(id)}/his-issue`, { ocmNum }),
  stationPrint: (id, number) => request('POST', `/printers/${encodeURIComponent(id)}/print`, { number }),
  printerPending: (id, agent = '') => request('GET', `/printers/${encodeURIComponent(id)}/pending${agent}`),
  claimPrintJob: (id, jobId) => request('POST', `/printers/${encodeURIComponent(id)}/jobs/${jobId}/claim`),
  completePrintJob: (id, jobId, result) => request('POST', `/printers/${encodeURIComponent(id)}/jobs/${jobId}/complete`, result),
  doctors: () => request('GET', '/doctors'),
  assignments: () => request('GET', '/assignments'),
  saveDoctor: (id, doctor) => request('PUT', `/staff/doctors/${encodeURIComponent(id)}`, doctor),
  removeDoctor: (id) => request('DELETE', `/staff/doctors/${encodeURIComponent(id)}`),
  assignDoctor: (departmentId, counter, doctorId) => request('PUT', '/staff/assignments', { departmentId, counter, doctorId }),
  displays: () => request('GET', '/displays'),
  displayConfig: (id) => request('GET', `/displays/${encodeURIComponent(id)}`),
  removeDisplay: (id) => request('DELETE', `/staff/displays/${encodeURIComponent(id)}`),
  saveDisplay: (id, cfg) => request('PUT', `/staff/displays/${encodeURIComponent(id)}`, cfg),
  complete: (id, addons, route = {}) => request('POST', `/staff/tickets/${id}/complete`, { addons, ...route }),
  queueRouting: () => request('GET', '/routing'),
  // the page another program opens (/staff/call?com=&uid=): no sign-in, the server checks the HIS user code
  embedVisit: (com, uid) => request('GET', `/embed/visit?com=${encodeURIComponent(com)}&uid=${encodeURIComponent(uid)}`),
  embedComplete: (com, uid, departmentId, counter, addons, group, zone) => request('POST', '/embed/complete', { com, uid, departmentId, counter, addons, ...(group ? { group } : {}), ...(zone ? { zone } : {}) }),
  embedCall: (com, uid, departmentId, counter, lang) => request('POST', '/embed/call', { com, uid, departmentId, counter, lang }),
  embedGuidePrint: (com, uid) => request('POST', '/embed/guide-print', { com, uid }),
  saveQueueRouting: (routing) => request('PUT', '/staff/routing', routing),
  saveRooms: (body) => request('PUT', '/staff/rooms', body),
  setRoomOpen: (departmentId, counter, open, zone = '') => request('PUT', '/staff/rooms/open', { departmentId, counter, open, zone }),
  setRoute: (id, route) => request('PUT', `/staff/tickets/${id}/route`, route),
  transfer: (id, toDepartmentId) => request('POST', `/staff/tickets/${id}/transfer`, { toDepartmentId })
}

// A room's stored name may start with its floor and/or patient group ("เงินสด ห้องตรวจ 1": that keeps names unique inside a department).
// People read the plain name ("ห้องตรวจ 1"), so every screen shows it through roomLabel().
export const roomNames = reactive({ groups: [], floors: [], zones: [] })
export async function loadRoomNames () {
  try {
    const cfg = await request('GET', '/routing')
    roomNames.groups = cfg.groups.map(g => g.name)
    roomNames.zones = (cfg.zones || []).filter(z => z.kind !== 'reg').map(z => z.name) // rooms made by an older "by zone" version start with the zone's name
    roomNames.floors =[...new Set([...Object.values(cfg.areas || {}).flat().map(a => a.floor), ...(cfg.zones || []).filter(z => z.kind === 'reg').map(z => z.name)].filter(Boolean))] // a floor of medical records is the name its desks start with
  } catch { /* names stay as stored */ }
}
export function roomLabel (name) {
  let label = String(name ?? '')
  for (const floor of roomNames.floors) if (label.startsWith(floor + ' ')) { label = label.slice(floor.length + 1); break }
  for (const group of roomNames.groups) if (label.startsWith(group + ' ')) { label = label.slice(group.length + 1); break }
  for (const zone of roomNames.zones) if (label.startsWith(zone + ' ')) { label = label.slice(zone.length + 1); break }
  return label
}

// Which zones a choice of patient groups / zones lets through (null = every zone). A group has the zones it is tied to in the master
// (a zone with no group listed belongs to every group); choosing only a zone shows just that zone.
export function zonesFor (cfg, groupIds = [], zoneIds = []) {
  let allowed = null
  if (groupIds.length) allowed = new Set((cfg.zones || []).filter(z => !z.groups?.length || z.groups.some(g => groupIds.includes(g))).map(z => z.id))
  if (zoneIds.length) { const zs = new Set(zoneIds); allowed = allowed ? new Set([...allowed].filter(z => zs.has(z))) : zs }
  return allowed
}
export const zoneVisible = (allowed, zone) => !allowed || !zone || allowed.has(zone) // a ticket / room without a zone is shown everywhere

// the label follows the language chosen on this computer (prefs.js)
const status = (th, tone) => ({ get label () { return t(th) }, tone })
export const STATUS = {
  waiting: status('รอเรียก', 'muted'),
  called: status('กำลังเรียก', 'accent'),
  serving: status('กำลังรับบริการ', 'ok'),
  done: status('เสร็จสิ้น', 'ok'),
  skipped: status('ข้ามคิว', 'warn'),
  cancelled: status('ยกเลิกแล้ว', 'warn')
}

let audioCtx
// one audio context for the whole page: the chime and the recorded call-out clips (voice.js) share it
export function getAudioContext () {
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)()
  return audioCtx
}

// the sound before a call: 1-10 (0 = none). notes = Hz, step = seconds between notes, len = seconds each note rings, type = wave
export const CHIMES = [
  { id: 1, name: 'ติ๊ง-ต่อง-ติ๊ง (เดิม)', notes: [880, 660, 990], step: 0.22, len: 0.5, type: 'sine' },
  { id: 2, name: 'ดิ้ง-ด่อง', notes: [784, 587], step: 0.4, len: 0.8, type: 'sine' },
  { id: 3, name: 'กระดิ่งเดียว', notes: [1047], step: 0.3, len: 1.2, type: 'sine' },
  { id: 4, name: 'ไล่ขึ้น 3 เสียง', notes: [523, 659, 784], step: 0.18, len: 0.5, type: 'sine' },
  { id: 5, name: 'ไล่ลง 3 เสียง', notes: [784, 659, 523], step: 0.18, len: 0.5, type: 'sine' },
  { id: 6, name: 'ป้ายสนามบิน', notes: [659, 659, 880], step: 0.26, len: 0.4, type: 'triangle' },
  { id: 7, name: 'ไม้ตีนุ่ม (มาริมบา)', notes: [880, 1109, 1319], step: 0.2, len: 0.45, type: 'triangle' },
  { id: 8, name: 'บี๊บคู่', notes: [1000, 1000], step: 0.2, len: 0.12, type: 'square' },
  { id: 9, name: 'ฆ้องทุ้ม', notes: [220], step: 0.3, len: 1.6, type: 'sine' },
  { id: 10, name: 'ไล่เสียงเร็ว 4 โน้ต', notes: [523, 659, 784, 1047], step: 0.11, len: 0.35, type: 'sine' }
]
let chimeId = 1
let customChimes = [] // [{ id, ext, v, name }]: the sounds the hospital uploaded (11, 12, …)
const customDur = {}
export const chimeUrl = (id) => { const c = customChimes.find(x => x.id === id); return c ? `${BASE}/api/voice/chimes/custom-${id}.${c.ext}?v=${c.v}` : '' }
export function setCustomChimes (list) {
  customChimes = Array.isArray(list) ? list : []
  for (const c of customChimes) if (!customDur[c.id + ':' + c.v]) { const a = new Audio(chimeUrl(c.id)); a.preload = 'metadata'; a.onloadedmetadata = () => { if (Number.isFinite(a.duration)) customDur[c.id + ':' + c.v] = Math.min(Math.round(a.duration * 1000) + 150, 4000) } }
}
// how long the call-out waits for the sound before it to finish
export const chimeWaitMs = () => { const c = customChimes.find(x => x.id === chimeId); return c ? (customDur[c.id + ':' + c.v] || 1500) : 900 }
export const setChimeId = (id) => { const n = Math.round(Number(id)); chimeId = Number.isFinite(n) && n >= 0 && n <= 30 ? n : 1 }
export const chimeOn = () => chimeId > 0
export function chime (id = chimeId) {
  if (id > 10) { const u = chimeUrl(id); if (u) { try { new Audio(u).play().catch(() => {}) } catch { /* audio blocked */ } } return }
  const c = CHIMES.find(x => x.id === id)
  if (!c) return // off
  try {
    getAudioContext()
    c.notes.forEach((f, i) => {
      const o = audioCtx.createOscillator()
      const g = audioCtx.createGain()
      o.type = c.type; o.frequency.value = f
      const t = audioCtx.currentTime + i * c.step
      const peak = c.type === 'square' ? 0.08 : 0.25
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(peak, t + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + c.len)
      o.connect(g).connect(audioCtx.destination)
      o.start(t); o.stop(t + c.len + 0.05)
    })
  } catch { /* audio blocked until user interacts */ }
}

export function fmtTime (ts) {
  return ts ? new Date(ts).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '-'
}
