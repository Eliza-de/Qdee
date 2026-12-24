// The colours of the patients' queue-tracking page, chosen by an admin (page "เชื่อมต่อ AIA-GO"): ONE look for every patient of this hospital, on the
// hospital's own /track page and on the online site (it travels with the visits, on the first step, see onlineSync.js). Kept in data/track-theme.json.
// The ids are the themes of frontend/src/trackTheme.js.
import fs from 'node:fs'
import path from 'node:path'

const FILE = process.env.TRACK_THEME_FILE || path.resolve('data/track-theme.json')
export const TRACK_THEME_IDS = ['light', 'dark', 'blue', 'lightgreen', 'green', 'navygold', 'purple', 'ocean', 'warm', 'pink', 'contrast']
export const DEFAULT_TRACK_THEME = 'light'

// The speed of the patient page's spoken alerts lives here too (set on the same page; the display's call-out has its own at /staff/voice):
// 1 = as recorded, kept between 0.7 and 1.5.
export const VOICE_RATES = [0.8, 0.9, 1, 1.15, 1.3, 1.45]
const clampRate = (v) => Math.min(Math.max(Number(v) || 1, 0.7), 1.5)

// The look (layout) of the tracking page, also the admin's choice: clean (B, the rest of Qdee), cream (A), ticket (C), band (D)
export const TRACK_STYLES = ['clean', 'cream', 'ticket', 'band']
export const DEFAULT_TRACK_STYLE = 'clean'

// What the page shows (check boxes on the same admin page): each branch picks its own. Keep the keys and defaults the same as frontend/src/trackTheme.js (TRACK_SHOW).
export const SHOW_DEFAULTS = { ahead: true, wait: true, advice: true, doctor: true, next: true, steps: true, board: true, pharmacy: true, alerts: true, rate: true, suggest: false, comment: true }
const cleanShow = (j) => Object.fromEntries(Object.entries(SHOW_DEFAULTS).map(([k, d]) => [k, typeof j?.[k] === 'boolean' ? j[k] : d]))

// The order of the blocks of the page (the admin drags them on the same page): the blocks inside the ticket card, then the blocks below it.
// Same ids as frontend/src/trackTheme.js.
export const DEFAULT_ORDER = ['notices', 'doctor', 'status', 'next', 'steps', 'board', 'rate', 'alerts']
const cleanOrder = (list) => {
  const ok = (Array.isArray(list) ? list : []).filter((x, i, a) => DEFAULT_ORDER.includes(x) && a.indexOf(x) === i)
  return [...ok, ...DEFAULT_ORDER.filter(x => !ok.includes(x))]
}
// The tick boxes under the stars (the patient ticks what applies): the admin switches each on / off, adds and deletes them.
export const DEFAULT_ITEMS = [
  { id: 'wait', text: 'พอใจการรอคิว', on: true },
  { id: 'service', text: 'การบริการดี', on: true },
  { id: 'staff', text: 'เจ้าหน้าที่สุภาพ ดูแลดี', on: true },
  { id: 'clean', text: 'สถานที่สะอาด', on: true },
  { id: 'clear', text: 'ขั้นตอนและป้ายบอกทางชัดเจน', on: false },
  { id: 'cost', text: 'ค่าใช้จ่ายเหมาะสม', on: false }
]
const cleanItems = (list) => {
  if (!Array.isArray(list)) return DEFAULT_ITEMS.map(x => ({ ...x }))
  const seen = new Set()
  const out = []
  for (const x of list.slice(0, 12)) {
    const text = String(x?.text ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
    if (!text) continue
    let id = /^[a-z0-9]{1,10}$/.test(String(x?.id)) ? String(x.id) : ''
    while (!id || seen.has(id)) id = 'x' + Math.random().toString(36).slice(2, 8)
    seen.add(id)
    out.push({ id, text, on: x?.on !== false })
  }
  return out
}

let current = null // { theme, voiceRate, style, show, order, items }
function load () {
  if (current === null) {
    let j = {}
    try { j = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { /* not saved yet */ }
    current = { theme: TRACK_THEME_IDS.includes(j.theme) ? j.theme : DEFAULT_TRACK_THEME, voiceRate: clampRate(j.voiceRate), style: TRACK_STYLES.includes(j.style) ? j.style : DEFAULT_TRACK_STYLE, show: cleanShow(j.show), order: cleanOrder(j.order), items: cleanItems(j.items) }
  }
  return current
}
function write () {
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, JSON.stringify(current, null, 1))
}
export const trackTheme = () => load().theme
export const trackVoiceRate = () => load().voiceRate
export const trackStyle = () => load().style
export const trackShow = () => ({ ...load().show })
export const trackOrder = () => [...load().order]
export const trackItems = () => load().items.map(x => ({ ...x }))
// only what differs from the defaults travels to the online site: the order, and the boxes that are on
export const trackOrderChanged = () => (JSON.stringify(load().order) === JSON.stringify(DEFAULT_ORDER) ? null : [...load().order])
const onItems = (list) => list.filter(x => x.on).map(x => ({ i: x.id, t: x.text }))
export const trackItemsChanged = () => (JSON.stringify(onItems(load().items)) === JSON.stringify(onItems(DEFAULT_ITEMS)) ? null : onItems(load().items))
// the order and the boxes in one go (the admin page edits a draft, then sends it out once)
export function saveTrackLayout ({ order, items } = {}) {
  if (order != null) load().order = cleanOrder(order)
  if (items != null) load().items = cleanItems(items)
  write()
  return { order: trackOrder(), items: trackItems().length }
}
// only the boxes that differ from the defaults (what travels to the online site)
export const trackShowChanged = () => Object.fromEntries(Object.entries(load().show).filter(([k, v]) => v !== SHOW_DEFAULTS[k]))
export function saveTrackShow (show) {
  if (!show || typeof show !== 'object') { const e = new Error('ข้อมูลไม่ถูกต้อง'); e.status = 400; throw e }
  load().show = cleanShow({ ...load().show, ...show })
  write()
  return trackShow()
}
export function saveTrackStyle (style) {
  if (!TRACK_STYLES.includes(style)) { const e = new Error('ไม่รู้จักรูปแบบนี้'); e.status = 400; throw e }
  load().style = style
  write()
  return style
}
export function saveTrackTheme (theme) {
  if (!TRACK_THEME_IDS.includes(theme)) { const e = new Error('ไม่รู้จักชุดสีนี้'); e.status = 400; throw e }
  load().theme = theme
  write()
  return theme
}
export function saveTrackVoiceRate (rate) {
  if (!Number.isFinite(Number(rate))) { const e = new Error('ความเร็วเสียงไม่ถูกต้อง'); e.status = 400; throw e }
  load().voiceRate = clampRate(rate)
  write()
  return current.voiceRate
}
