// The colours of the patients' queue-tracking page, in the Qdee look (style.css): the hospital's admin picks its ACCENT (server/src/trackTheme.js, page
// "เชื่อมต่อ AIA-GO"), the patient picks light or dark with the 🌙 button (prefs.js, kept on that phone). "contrast" is the one full look of its own
// (black and yellow, for low vision) and ignores the 🌙. The accent comes with the ticket and with the hospital list; the last one is remembered on the
// phone so the next visit starts in it (no flash). config.json "trackTheme" = the accent before any hospital is known.
// The ids are kept from the earlier full themes (old saved choices still work): light / dark = the Qdee hospital blue, lightgreen = green.
import { config } from './config.js'
import { prefs, look } from './prefs.js'

export const DEFAULT_TRACK_THEME = 'light'
// accent (light page) / accent (dark page): deep on cream so white text reads at 4.5:1+, bright on navy with navy text on it
const A = (id, name, light, dark, swatch) => ({ id, name, swatch, vars: { light: { '--accent': light, '--link': light, '--signal': light }, dark: { '--accent': dark, '--link': dark, '--signal': dark } } })
export const TRACK_THEMES = [
  A('light', 'ฟ้าโรงพยาบาล (Qdee)', '#0b6b8f', '#5cc3e8', ['#ffffff', '#0b6b8f', '#5cc3e8']),
  A('blue', 'น้ำเงิน', '#1d4ed8', '#93c5fd', ['#ffffff', '#1d4ed8', '#93c5fd']),
  A('green', 'เขียว', '#0f7a4f', '#6fd3a0', ['#ffffff', '#0f7a4f', '#6fd3a0']),
  A('ocean', 'เขียวน้ำทะเล', '#0f766e', '#5eead4', ['#ffffff', '#0f766e', '#5eead4']),
  A('navygold', 'กรมท่า · ทอง', '#1e3a6e', '#f5c542', ['#ffffff', '#1e3a6e', '#f5c542']),
  A('purple', 'ม่วง', '#6d28d9', '#c4b5fd', ['#ffffff', '#6d28d9', '#c4b5fd']),
  A('pink', 'ชมพู', '#be185d', '#f9a8d4', ['#ffffff', '#be185d', '#f9a8d4']),
  A('warm', 'ส้ม', '#b4470a', '#fdba74', ['#ffffff', '#b4470a', '#fdba74']),
  { id: 'contrast', name: 'คอนทราสต์สูง (ดำ · เหลือง)', swatch: ['#000000', '#ffe600', '#ffffff'], own: true,
    vars: { '--bg': '#000000', '--bg-2': '#0a0a0a', '--panel': '#111111', '--panel-solid': '#111111', '--line': '#555555', '--line-strong': '#bbbbbb', '--text': '#ffffff',
      '--muted': '#e5e5e5', '--accent': '#ffe600', '--accent-2': '#ffffff', '--on-accent': '#000000', '--blob': '#ffe600', '--on-blob': '#000000', '--blob-2': '#222222',
      '--signal': '#ffe600', '--on-signal': '#000000', '--link': '#ffe600', '--tint': 'rgba(255,255,255,.08)', '--topbar-bg': '#000000', '--topbar-fg': '#ffe600', '--input-bg': '#000000', '--btn-bg': '#111111', '--btn-hover': '#222222' } }
]
const ALIAS = { dark: 'light', lightgreen: 'green' }
const find = (id) => TRACK_THEMES.find(t => t.id === (ALIAS[id] || id))
const ALL_VARS = [...new Set(TRACK_THEMES.flatMap(t => (t.own ? Object.keys(t.vars) : Object.keys(t.vars.light))))]

// the look (layout) of the tracking page, chosen by the admin: clean (B), cream (A), ticket (C), band (D)
export const TRACK_STYLES = [
  { id: 'clean', letter: 'B', name: 'ขาวสะอาดแบบโรงพยาบาล', note: 'พื้นขาว แถบบนสีหลัก ดูเป็นทางการ' },
  { id: 'cream', letter: 'A', name: 'กระดาษครีม', note: 'อบอุ่น ก้อนโค้งสีเขียว ถึงคิวเป็นสีส้ม' },
  { id: 'ticket', letter: 'C', name: 'บัตรคิว', note: 'เหมือนบัตรคิวกระดาษ มีรอยปรุ' },
  { id: 'band', letter: 'D', name: 'แถบสีโรงพยาบาลเต็มบน', note: 'เลขคิวตัวขาวใหญ่บนสีหลัก' }
]
// What the page shows: the admin's check boxes (page "เชื่อมต่อ AIA-GO"). Same keys and defaults as server/src/trackTheme.js (SHOW_DEFAULTS).
export const TRACK_SHOW = [
  { id: 'ahead', name: 'จำนวนคิวที่รออยู่ข้างหน้า', on: true },
  { id: 'wait', name: 'เวลารอโดยประมาณ', on: true },
  { id: 'advice', name: 'คำแนะนำ (เช่น ควรเดินไปรอที่ห้องได้แล้ว)', on: true },
  { id: 'doctor', name: 'ชื่อแพทย์', on: true },
  { id: 'next', name: 'ขั้นตอนถัดไป ("หลังเสร็จจะไปต่อที่…")', on: true },
  { id: 'steps', name: 'แถบขั้นตอนทั้งหมดของวันนี้', on: true },
  { id: 'board', name: 'ห้องที่เปิดเรียกและเลขที่กำลังเรียก', on: true },
  { id: 'pharmacy', name: 'สถานะห้องยา (รับเอกสารแล้ว / กำลังจัดเตรียมยา)', on: true },
  { id: 'alerts', name: 'ปุ่มแจ้งเตือนเมื่อใกล้ถึงคิว', on: true },
  { id: 'rate', name: 'ให้คะแนนดาวหลังชำระเงิน (เฉพาะหน้าออนไลน์)', on: true },
  { id: 'suggest', name: 'กล่องติ๊กความพึงพอใจ + ข้อเสนอแนะ (ต่อจากดาว)', on: false },
  { id: 'comment', name: 'ช่องพิมพ์ข้อความข้อเสนอแนะ (ในกล่องข้างบน)', on: true }
]
// The blocks of the page the admin can drag (same ids as server/src/trackTheme.js DEFAULT_ORDER): the ones inside the ticket card, then the ones below it
export const TRACK_BLOCKS = [
  { id: 'notices', name: 'ข้อความแจ้งสถานะ (ซักประวัติ / ห้องยา / เปลี่ยนสถานี)', group: 'card' },
  { id: 'doctor', name: 'ชื่อแพทย์ที่เลือก', group: 'card' },
  { id: 'status', name: 'เวลารอโดยประมาณ + คำแนะนำ / ห้องที่ต้องไป', group: 'card' },
  { id: 'next', name: 'ขั้นตอนถัดไป', group: 'card' },
  { id: 'steps', name: 'แถบขั้นตอนทั้งหมด', group: 'card' },
  { id: 'board', name: 'ห้องที่เปิดเรียกและเลขที่กำลังเรียก', group: 'below' },
  { id: 'rate', name: 'ให้คะแนนดาว + กล่องติ๊กความพึงพอใจ', group: 'below' },
  { id: 'alerts', name: 'ปุ่มแจ้งเตือนเมื่อใกล้ถึงคิว', group: 'below' }
]
export const DEFAULT_ORDER = TRACK_BLOCKS.map(b => b.id)
// the order to use: the one the hospital set, with any block it does not know put back in the default place
export const orderOf = (order) => { const ok = (Array.isArray(order) ? order : []).filter((x, i, a) => DEFAULT_ORDER.includes(x) && a.indexOf(x) === i); return [...ok, ...DEFAULT_ORDER.filter(x => !ok.includes(x))] }
// The tick boxes under the stars (the hospital's own list comes with the ticket): the fixed ones a branch starts with
export const DEFAULT_ITEMS = [
  { id: 'wait', text: 'พอใจการรอคิว', on: true },
  { id: 'service', text: 'การบริการดี', on: true },
  { id: 'staff', text: 'เจ้าหน้าที่สุภาพ ดูแลดี', on: true },
  { id: 'clean', text: 'สถานที่สะอาด', on: true },
  { id: 'clear', text: 'ขั้นตอนและป้ายบอกทางชัดเจน', on: false },
  { id: 'cost', text: 'ค่าใช้จ่ายเหมาะสม', on: false }
]
export const showOf = (show, id) => (typeof show?.[id] === 'boolean' ? show[id] : TRACK_SHOW.find(x => x.id === id)?.on ?? true)
const STYLE_IDS =TRACK_STYLES.map(s => s.id)
const LAST_STYLE = 'qdeeTrackStyle'
let style = 'clean'
export function applyTrackStyle (id = '') {
  let saved = ''
  try { saved = localStorage.getItem(LAST_STYLE) || '' } catch { /* private mode */ }
  style = [id, saved, config.trackStyle, 'clean'].find(x => STYLE_IDS.includes(x))
  if (id && STYLE_IDS.includes(id)) { try { localStorage.setItem(LAST_STYLE, id) } catch { /* private mode */ } }
  document.documentElement.dataset.look = style
  return style
}
export const trackStyleNow = () => style

const LAST = 'qdeeTrackLook'
const lastSeen = () => { try { return localStorage.getItem(LAST) || '' } catch { return '' } }
let current = null
export function applyTrackTheme (id = '') {
  const th = [id, lastSeen(), config.trackTheme, DEFAULT_TRACK_THEME].map(find).find(Boolean)
  if (id && find(id)) { try { localStorage.setItem(LAST, id) } catch { /* private mode */ } }
  current = th
  look.paint = paint
  paint()
}
// light / dark from the 🌙 button; the hospital's accent on top
export function paint () {
  const th = current || find(DEFAULT_TRACK_THEME)
  const root = document.documentElement
  for (const v of ALL_VARS) root.style.removeProperty(v)
  const mode = th.own ? 'dark' : prefs.mode
  root.dataset.theme = mode
  for (const [k, v] of Object.entries(th.own ? th.vars : th.vars[mode])) root.style.setProperty(k, v)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', th.own ? '#000000' : mode === 'dark' ? '#13232e' : th.vars.light['--accent']) // the phone's status bar
}
// leaving the tracking page inside the hospital's own app (to its start page): the computer's own look again
export function clearTrackTheme () {
  current = null
  look.paint = null
  const root = document.documentElement
  delete root.dataset.look
  for (const v of ALL_VARS) root.style.removeProperty(v)
}
