// Saved TV screens: /display/<id> shows the departments configured here. Survives restarts and the midnight reset.
import { getDept, httpError, getStorage } from './store.js'
import { routingConfig } from './routing.js'

let displays = {}

export async function initDisplays () {
  const storage = getStorage()
  displays = (await storage.loadArea('displays')) ?? {}
  storage.register('displays', () => displays)
}

const persist = () => getStorage().touch()

export const listDisplays = () => Object.entries(displays).map(([id, d]) => ({ id, ...d }))

// An unknown id is not an error: a new TV just shows everything until someone saves its setup.
export const getDisplay = (id) => ({ id, name: '', depts: [], groups: [], zones: [], areas: [], layout: 'classic', theme: 'dark', colors: null, fontScale: null, videoVol: null, sizes: null, ...displays[id], saved: !!displays[id] })

export const LAYOUTS = ['classic', 'rooms', 'focus', 'list', 'video', 'side', 'cinema', 'quad', 'triple', 'wall', 'barbottom', 'duo', 'stack', 'split', 'bank', 'deptcards']
export const THEMES = ['dark', 'light', 'lightgreen', 'green', 'navygold', 'purple', 'warm', 'ocean', 'custom', 'contrast', 'qclean', 'qfilled', 'qboard', 'qcream', 'qnight'] // the colour themes the display app knows (frontend/src/displayThemes.js) // the looks the display app knows (frontend/src/displayLayouts.js)

// groups / zones: patient groups and zones this screen shows (empty = all), e.g. one screen for the ปกส. group of every zone
// areas: service areas (floors of cashier / pharmacy / lab / x-ray) this screen shows, as "PHA:P1" (empty = all of them)
// fontScale (size of the queue numbers) and videoVol (0-100, the promo video's sound): set here they are the same on the TV whatever it remembers itself; null = the TV keeps its own
const FONT_SCALES = [0.85, 1, 1.25, 1.5, 1.8]
// sizes: the staff's own text sizes, in percent of the size above (50-400, 100 = as it is): call = the queue numbers being called, room = the room names,
// wait = the "waiting N" count. null = the TV keeps its own.
const pct = (v) => { const n = Math.round(Number(v)); return v !== null && v !== '' && v !== undefined && Number.isFinite(n) ? Math.min(400, Math.max(50, n)) : 100 }
// colors: the background and the two accents of the "เลือกสีเอง" theme (#rrggbb), null for the others
const HEX = /^#[0-9a-f]{6}$/i
const cleanColors = (c) => (c && typeof c === 'object' && HEX.test(c.bg) && HEX.test(c.accent) && HEX.test(c.accent2) ? { bg: c.bg, accent: c.accent, accent2: c.accent2 } : null)
const cleanSizes = (s) => (s && typeof s === 'object' ? { call: pct(s.call), room: pct(s.room), wait: pct(s.wait), board: pct(s.board) } : null) // board = the room boards at the bottom
export function saveDisplay (id, { name = '', depts = [], layout = 'classic', groups = [], zones = [], areas = [], theme = 'dark', colors = null, fontScale = null, videoVol = null, sizes = null } = {}) {
  if (!/^[a-z0-9-]{1,30}$/.test(id)) throw httpError(400, 'ชื่อจอใช้ได้เฉพาะ a-z 0-9 และ - (ไม่เกิน 30 ตัว)')
  displays[id] = { name: String(name).slice(0, 40), depts: [...new Set(depts)].filter(getDept), groups: [...new Set(groups)].filter(g => routingConfig().groups.some(x => x.id === g)), zones: [...new Set(zones)].filter(z => routingConfig().zones.some(x => x.id === z)), areas: [...new Set(areas)].filter(a => { const [d, i] = String(a).split(':'); return routingConfig().areas?.[d]?.some(x => x.id === i) }), layout: LAYOUTS.includes(layout) ? layout : 'classic', theme: THEMES.includes(theme) ? theme : 'dark', fontScale: FONT_SCALES.includes(Number(fontScale)) && fontScale !== null && fontScale !== '' ? Number(fontScale) : null, videoVol: videoVol !== null && videoVol !== '' && Number.isFinite(Number(videoVol)) ? Math.min(100, Math.max(0, Math.round(Number(videoVol)))) : null, sizes: cleanSizes(sizes), colors: theme === 'custom' ? cleanColors(colors) : null }
  persist()
  return getDisplay(id)
}

export function deleteDisplay (id) {
  delete displays[id]
  persist()
}
