<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, socket, fmtTime, getAudioContext, zonesFor, zoneVisible } from '../api.js'
import { speakNumber, warmVoice, setVoiceSettings, getVoiceRepeat } from '../voice.js'
import DisplayPicker from '../components/DisplayPicker.vue'
import { counterEn } from '../counterEn.js'
import { serverUrl } from '../config.js'
import { LAYOUTS, normalizeLayout } from '../displayLayouts.js'
import { THEMES, THEME_VARS, normalizeTheme, customTheme, cleanColors } from '../displayThemes.js'
import LayoutThumb from '../components/LayoutThumb.vue'
import LiveClock from '../components/LiveClock.vue'
import { TRACK_THEMES } from '../trackTheme.js'

// Which departments this screen shows (empty = all).
// /display/<id>  -> setup saved on the server for that screen, any device opening the link gets it.
// /display       -> unsaved: remembered in the URL (?depts=FIN,PHA) and this browser only.
const route = useRoute()
const router = useRouter()
const screenId = computed(() => route.params.id || '')
const readList = (v) => String(v || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean)
const selected = ref(route.params.id ? [] : readList(route.query.depts || localStorage.getItem('displayDepts')))
// the look of the screen (see displayLayouts.js): saved with the screen, or in the URL / this browser for an unsaved one
const layout = ref(route.params.id ? 'classic' : normalizeLayout(route.query.layout || localStorage.getItem('displayLayout')))
const theme = ref(route.params.id ? 'dark' : normalizeTheme(route.query.theme || localStorage.getItem('displayTheme'))) // colours: saved with the screen, or in the URL / this browser for an unsaved one
// the colours picked for "เลือกสีเอง" (saved with the screen, or in this browser for an unsaved one)
const colors = ref(cleanColors((() => { try { return JSON.parse(localStorage.getItem('displayColors') || 'null') } catch { return null } })()))
const themeNow = computed(() => (theme.value === 'custom' ? customTheme(colors.value) : THEMES.find(t => t.id === theme.value)))
const themeLight = computed(() => !!themeNow.value?.light)
// a Qdee look (theme with `look`): its palette, with the hospital's own colour as the accent (the airport board keeps its yellow)
const look = computed(() => themeNow.value?.look || '')
const hospitalTheme = ref('')
api.hospitals().then(r => { hospitalTheme.value = r.theme || '' }).catch(() => { /* offline: the look's own blue */ })
function applyTheme () {
  const root = document.documentElement.style
  THEME_VARS.forEach(v => root.removeProperty(v))
  const t = themeNow.value
  Object.entries(t?.vars || {}).forEach(([k, v]) => root.setProperty(k, v))
  const h = t?.look && t.look !== 'board' && TRACK_THEMES.find(x => x.id === (hospitalTheme.value === 'dark' || hospitalTheme.value === 'lightgreen' ? (hospitalTheme.value === 'dark' ? 'light' : 'green') : hospitalTheme.value) && !x.own)
  if (h) { const a = h.vars[t.light ? 'light' : 'dark']['--accent']; root.setProperty('--accent', a); root.setProperty('--link', a) }
  root.colorScheme = t?.light ? 'light' : 'dark'
}
watch([theme, colors, hospitalTheme], applyTheme, { immediate: true, deep: true })
onUnmounted(() => { THEME_VARS.forEach(v => document.documentElement.style.removeProperty(v)); document.documentElement.style.colorScheme = '' })
const screenName = ref('')
// Each screen keeps its own settings on its own device: whether the promo video is shown, and a lock. Locked = the setup (departments, look, video) cannot be
// changed by a tap on the screen; unlock to change, lock again to keep it. Remembered every time the page is opened.
const PREFS_KEY = 'displayPrefs:' + (route.params.id || 'local')
const readPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') } catch { return {} } }
const prefs0 = readPrefs()
const locked = ref(!!prefs0.locked)
const videoOff = ref(!!prefs0.videoOff)
// size of the queue numbers and room names (a multiplier of the layout's own size), kept per screen on this device like the lock
const FONT_SIZES = [{ v: 0.85, label: 'เล็ก' }, { v: 1, label: 'ปกติ' }, { v: 1.25, label: 'ใหญ่' }, { v: 1.5, label: 'ใหญ่มาก' }, { v: 1.8, label: 'ใหญ่สุด' }]
const fontScale = ref(FONT_SIZES.some(f => f.v === Number(prefs0.fontScale)) ? Number(prefs0.fontScale) : 1)
// finer than the five steps: the staff's own size, in percent of the step chosen (50-400), for the three things read from afar - the queue numbers being called,
// the room names, and the "waiting N" count - so each can be made to fit the TV it is on
const pct = (v) => { const n = Math.round(Number(v)); return v !== null && v !== '' && v !== undefined && Number.isFinite(n) ? Math.min(400, Math.max(50, n)) : 100 }
// board = the room boards at the bottom as a whole (the room tiles, their names and numbers): the size they are drawn at when the screen has room for it
const sizes = ref({ call: pct(prefs0.sizes?.call), room: pct(prefs0.sizes?.room), wait: pct(prefs0.sizes?.wait), board: pct(prefs0.sizes?.board) })
const cleanSizes = () => ({ call: pct(sizes.value.call), room: pct(sizes.value.room), wait: pct(sizes.value.wait), board: pct(sizes.value.board) }) // a box being typed in can be empty for a moment
const sizeVars = computed(() => { const z = cleanSizes(); return { '--fs': fontScale.value * z.call / 100, '--cs': (1 + (fontScale.value - 1) * 0.5) * z.room / 100, '--zw': z.wait / 100 } })
const bigness = computed(() => fontScale.value * pct(sizes.value.call) / 100) // from 1.25 the English lines of the call box go, from 1.5 its small captions too
// volume of the promo video's own sound (0-100); the call-out voice has its own level
const videoVol = ref(Number.isFinite(Number(prefs0.videoVol)) && prefs0.videoVol !== undefined ? Math.min(100, Math.max(0, Number(prefs0.videoVol))) : 60)
const stepVol = (d) => { videoVol.value = Math.min(100, Math.max(0, Math.round(videoVol.value / 10) * 10 + d)) }
const stepFont = (d) => { const i = FONT_SIZES.findIndex(f => f.v === fontScale.value); fontScale.value = FONT_SIZES[Math.min(Math.max(i + d, 0), FONT_SIZES.length - 1)].v }
// speed and pitch of the voice are one setting for every screen: /staff/voice
let voiceCfg = { zones: {}, groups: {}, areas: {} }
const loadVoiceSettings = () => api.voiceSettings().then((s) => { voiceCfg = s; setVoiceSettings(s) }).catch(() => {})
// the voice of the service group of the room (cashier / pharmacy / lab / x-ray), else of the zone of the call, else of its patient group, else the main one (set at กลุ่ม โซน และช่อง → เสียงเรียกคิว)
const voiceFor = (t) => {
  const area = (routing.value.areas?.[t.departmentId] || []).find(a => a.counters.includes(t.counter))
  return (area && voiceCfg.areas?.[t.departmentId + ':' + area.id]) || voiceCfg.zones?.[t.zone] || voiceCfg.groups?.[t.group] || voiceCfg
}
loadVoiceSettings()
watch([locked, videoOff, fontScale, videoVol, sizes], () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ locked: locked.value, videoOff: videoOff.value, fontScale: fontScale.value, videoVol: videoVol.value, sizes: cleanSizes() })) } catch { /* the choice just is not remembered */ } }, { deep: true })
const toggleLock = () => { locked.value = !locked.value; if (locked.value) showSetup.value = false }
const newId = ref('')
const setupErr = ref('')
const showSetup = ref(false)
const savedOnServer = ref(false)
const ready = ref(false) // setup loaded; avoids flashing the wrong overlay on refresh
// a screen that already has a setup only needs a tap to start (browsers need a tap for sound)
const configured = computed(() => screenId.value ? savedOnServer.value : selected.value.length > 0)
const isEntryDept = (id) => !!depts.value.find(d => d.id === id)?.entry
// the exam rooms and the procedure rooms of a zone are one queue: a screen showing any of those departments shows the calls of all of them (a procedure room is listed after the exam rooms, see byDept)
const shows = (id) => !selected.value.length || selected.value.includes(id) || (isEntryDept(id) && selected.value.some(isEntryDept))
// a screen can also be limited to some patient groups / zones (e.g. the ปกส. group of every zone on one screen, cash on another).
// A visit that has no group / zone yet is shown everywhere, so nobody is missed.
// an unsaved screen (/display) keeps its zones / floors / groups in the URL and in this browser, like its departments (ids keep their case)
const readIds = (key) => String(route.query[key] || (route.params.id ? '' : localStorage.getItem('display_' + key)) || '').split(',').map(x => x.trim()).filter(Boolean)
const groupsSel = ref(readIds('groups'))
const zonesSel = ref(readIds('zones'))
const areasSel = ref(readIds('areas')) // service areas (floors of cashier / pharmacy / lab / x-ray) this screen shows, "PHA:P1"; none = all of them
const routing = ref({ groups: [], zones: [], counterZone: {}, counterGroup: {}, areas: {}, map: [] })
const loadRouting = async () => { try { routing.value = await api.queueRouting() } catch { /* no groups: nothing to filter */ } }
// choosing a group shows every zone tied to that group; choosing a zone shows just that zone (see zonesFor)
// medical records (REG) has floors of its own: the floors picked only filter REG, the other zones only filter the other departments
const isRegZone = (id) => routing.value.zones.some(z => z.id === id && z.kind === 'reg')
const regZonesAll = computed(() => routing.value.zones.filter(z => z.kind === 'reg'))
const examZonesAll = computed(() => routing.value.zones.filter(z => z.kind !== 'reg'))
const allowedZones = computed(() => zonesFor(routing.value, groupsSel.value, zonesSel.value.filter(id => !isRegZone(id))))
const allowedReg = computed(() => { const f = zonesSel.value.filter(isRegZone); return f.length ? new Set(f) : null })
const allowedFor = (deptId) => (deptId === 'REG' ? allowedReg.value : allowedZones.value)
const showRegZones = computed(() => regZonesAll.value.length > 0 && (!selected.value.length || selected.value.includes('REG')))
// a floor picked for medical records shows that floor's tickets only (a ticket without a floor is no floor's); other zones keep the lenient rule
const zoneOk = (deptId, zone) => (deptId === 'REG' && allowedReg.value ? allowedReg.value.has(zone) : zoneVisible(allowedFor(deptId), zone))
// the area of a department a ticket is in: by its counter once called, else by the destination table (zone x group)
const selAreasOf = (deptId) => areasSel.value.filter(x => x.startsWith(deptId + ':')).map(x => x.slice(deptId.length + 1))
function areaOfTicket (deptId, t) {
  const list = routing.value.areas?.[deptId]
  if (!list?.length) return ''
  const entries = (routing.value.map || []).filter(m => m.zone === t.zone && m.areas?.[deptId])
  const target = (entries.find(m => m.group && m.group === t.group) || entries.find(m => !m.group))?.areas[deptId] || ''
  if (t.counter) {
    // a room may stand in several areas (shared by zone A and B): the visit belongs to the area the destination table sent it to, not to the room's first area
    const mine = list.filter(a => a.counters.includes(t.counter))
    return mine.find(a => a.id === target)?.id || mine[0]?.id || ''
  }
  return target
}
const areaOk = (t) => { const sel = selAreasOf(t.departmentId); return !sel.length || sel.includes(areaOfTicket(t.departmentId, t)) }
const showsTicket = (t) => shows(t.departmentId) && zoneOk(t.departmentId, t.zone) && areaOk(t) &&
  (!groupsSel.value.length || !t.group || groupsSel.value.includes(t.group))
// the visits whose drugs the pharmacy is preparing (queue numbers only), for this screen's groups / zones
// shown under the cashier when this screen shows the cashier (the patients wait there), else under the pharmacy; never twice
const prepHome = computed(() => (shows('FIN') ? 'FIN' : 'PHA'))
const prepAll = computed(() => (data.value.preparing || []).filter(p => showsTicket({ departmentId: prepHome.value, group: p.g, zone: p.z })))
const prepList = computed(() => prepAll.value.filter(p => !p.hard)) // waiting for the drugs to be prepared
const hardList = computed(() => prepAll.value.filter(p => p.hard)) // hard to prepare: takes longer
// the visits called to history taking / blood pressure while they wait for the exam room: shown on the board of their exam department
const scrOf = (deptId) => (data.value.screening || []).filter(p => p.d === deptId && showsTicket({ departmentId: deptId, group: p.g, zone: p.z }))
const toggleIn = (list, id) => { list.value = list.value.includes(id) ? list.value.filter(x => x !== id) : [...list.value, id] }
// the group of the room in front of its name, unless this screen shows exactly one group (then it is obvious)
const roomGroupTag = (t) => (t.counterGroup && groupsSel.value.length !== 1 ? t.counterGroup + ' · ' : '')
// the label of a room in a board: its number, with the floor in front when the department has floors ("ชั้น 1 · 2")
function rowLabel (deptId, c) {
  // a desk of medical records: its floor is the name of its zone
  const regFloor = deptId === 'REG' ? routing.value.zones.find(z => z.kind === 'reg' && z.id === routing.value.counterZone?.REG?.[c])?.name || '' : ''
  const floor = routing.value.areas[deptId]?.find(a => a.counters.includes(c))?.floor || regFloor
  const gid = routing.value.counterGroup?.[deptId]?.[c]
  const gname = routing.value.groups.find(g => g.id === gid)?.name || ''
  let plain = floor && c.startsWith(floor + ' ') ? c.slice(floor.length + 1) : c
  if (gname && plain.startsWith(gname + ' ')) plain = plain.slice(gname.length + 1)
  const num = plain.match(/\d+$/)?.[0] || plain
  return [floor, groupsSel.value.length === 1 ? '' : gname, num].filter(Boolean).join(' · ')
}
// counters of a department that has service areas: only those whose area serves the groups / zones this screen shows
function counterNames (d, strict = false) {
  const areas = routing.value.areas[d.id]
  const chosen = selAreasOf(d.id) // floors picked for this department on the screen
  if (chosen.length && areas?.length) return d.counters.filter(c => areas.some(x => chosen.includes(x.id) && x.counters.includes(c)))
  // rooms tied to a zone / patient group: only those of the zones / groups this screen shows
  const rz = routing.value.counterZone?.[d.id]
  const rzs = routing.value.counterZones?.[d.id]
  const zonesOfC = (c) => (rzs?.[c]?.length ? rzs[c] : rz?.[c] ? [rz[c]] : [])
  const rg = routing.value.counterGroup?.[d.id]
  // exam / procedure rooms with exam zones picked: a room belongs to a zone when it is set to it, or has no zone but is of a patient group
  // the zone serves; a room with neither belongs to every zone
  const pickedZones = zonesSel.value.map(id => routing.value.zones.find(z => z.id === id)).filter(z => z && z.kind !== 'reg')
  if (pickedZones.length && !areas?.length && d.id !== 'REG') {
    const mine = d.counters.filter(c => zonesOfC(c).length ? pickedZones.some(z => zonesOfC(c).includes(z.id)) : !rg?.[c] || pickedZones.some(z => z.groups?.includes(rg[c])))
    return mine.length || strict ? mine : d.counters
  }
  if ((rz && allowedFor(d.id)) || (rg && groupsSel.value.length)) {
    const ok = d.counters.filter(c => zoneVisible(allowedFor(d.id), rz?.[c]) && (!rg?.[c] || !groupsSel.value.length || groupsSel.value.includes(rg[c])))
    return ok.length ? ok : d.counters
  }
  if (!areas?.length || (!groupsSel.value.length && !zonesSel.value.length)) return d.counters
  const targets = new Set(routing.value.map
    .filter(m => m.areas[d.id] && zoneVisible(allowedZones.value, m.zone) && (!m.group || !groupsSel.value.length || groupsSel.value.includes(m.group)))
    .map(m => m.areas[d.id]))
  return d.counters.filter(c => { const a = areas.find(x => x.counters.includes(c)); return !a || targets.has(a.id) })
}
const presetIds = (p) => p.entry ? depts.value.filter(d => d.entry).map(d => d.id) : p.ids.filter(id => depts.value.some(d => d.id === id)) // only departments that exist
const PRESETS = [
  { label: 'ห้องตรวจ', entry: true, ids: [] },
  { label: 'เจาะเลือด + เอกซเรย์', ids: ['LAB', 'XRY'] },
  { label: 'การเงิน + ห้องยา', ids: ['FIN', 'PHA'] }
]
function toggle (id) {
  selected.value = selected.value.includes(id) ? selected.value.filter(x => x !== id) : [...selected.value, id]
}
watch([selected, layout, groupsSel, zonesSel, areasSel, theme], ([v, look]) => {
  if (!screenId.value) {
    localStorage.setItem('displayDepts', v.join(','))
    localStorage.setItem('displayLayout', look)
    localStorage.setItem('displayTheme', theme.value)
    localStorage.setItem('displayColors', JSON.stringify(cleanColors(colors.value)))
    const ids = { groups: groupsSel.value, zones: zonesSel.value, areas: areasSel.value }
    for (const [k, l] of Object.entries(ids)) localStorage.setItem('display_' + k, l.join(','))
    router.replace({ query: { ...(v.length ? { depts: v.join(',') } : {}), ...Object.fromEntries(Object.entries(ids).filter(([, l]) => l.length).map(([k, l]) => [k, l.join(',')])), ...(look !== 'classic' ? { layout: look } : {}), ...(theme.value !== 'dark' ? { theme: theme.value } : {}) } })
  }
  spotlight.value = recent.value[0] || null
}, { deep: true })

async function loadConfig () {
  if (!screenId.value) return
  const cfg = await api.displayConfig(screenId.value)
  selected.value = cfg.depts
  groupsSel.value = cfg.groups || []
  zonesSel.value = cfg.zones || []
  areasSel.value = cfg.areas || []
  layout.value = normalizeLayout(cfg.layout)
  theme.value = normalizeTheme(cfg.theme)
  if (cfg.colors) colors.value = cleanColors(cfg.colors)
  if (FONT_SIZES.some(f => f.v === Number(cfg.fontScale)) && cfg.fontScale !== null) fontScale.value = Number(cfg.fontScale) // set by staff: the same on every TV of this code
  if (cfg.sizes) sizes.value = { call: pct(cfg.sizes.call), room: pct(cfg.sizes.room), wait: pct(cfg.sizes.wait), board: pct(cfg.sizes.board) } // set by staff: the same on every TV of this code
  if (cfg.videoVol !== null && cfg.videoVol !== undefined && Number.isFinite(Number(cfg.videoVol))) videoVol.value = Math.min(100, Math.max(0, Number(cfg.videoVol)))
  screenName.value = cfg.name
  savedOnServer.value = cfg.saved
}
const onDisplays = (id) => id === screenId.value && loadConfig()
watch(screenId, loadConfig)

// Save this screen's setup on the server (staff only), then start
async function startFromSetup () {
  setupErr.value = ''
  const id = screenId.value || newId.value.trim().toLowerCase()
  if (id) {
    try { await api.saveDisplay(id, { name: screenName.value, depts: selected.value, layout: layout.value, theme: theme.value, colors: theme.value === 'custom' ? cleanColors(colors.value) : null, groups: groupsSel.value, zones: zonesSel.value, areas: areasSel.value, fontScale: fontScale.value, videoVol: videoVol.value, sizes: cleanSizes() }) } catch (e) { setupErr.value = e.message; return }
    savedOnServer.value = true
    if (!screenId.value) router.replace(`/display/${id}`)
  }
  enableSound(false)
}

const data = ref({ serving: [], recent: [], waiting: {} })
const depts = ref([])
const spotlight = ref(null)
const flash = ref(0)
const soundOn = ref(false)
watch(soundOn, async (on) => { if (on) { await nextTick(); videoEl.value?.play?.().catch(() => {}) } }) // a video that autoplay held back starts once sound is allowed
const now = ref(new Date())
const queue = [] // announcement queue so calls don't overlap
let speaking = false, clock, duckId = 0
const ducked = ref(false) // a call is being spoken: the promo video's own sound is off meanwhile

const onUpdate = (d) => { data.value = d }
// a call to the screening point (department SCR) belongs to the exam department of the visit: a screen that shows that department says it
const onCalled = (t) => { if (showsTicket(t.departmentId === 'SCR' ? { ...t, departmentId: t.steps?.[0]?.id || t.departmentId } : t)) { lastActivity.value = Date.now(); queue.push(t); next() } }

function next () {
  if (speaking || !queue.length) return
  speaking = true
  const t = queue.shift()
  spotlight.value = t
  flash.value++
  const mine = ++duckId
  const release = () => { if (mine === duckId) ducked.value = false } // the promo video's sound comes back once this call-out is over
  if (soundOn.value) {
    setVoiceSettings(voiceFor(t))
    ducked.value = true // the promo video is silent while the number is called, so the two never talk over each other
    speakNumber(t.number, t.counterLabel || t.counter, t.departmentId, t.lang || 'th', depts.value.find(d => d.id === t.departmentId)?.nameEn || '').catch(() => {}).finally(release)
  }
  setTimeout(() => { speaking = false; if (!queue.length) release(); next() }, (t.lang === 'both' ? 14000 : 7000) * getVoiceRepeat()) // long enough for the call-out(s) to finish (each time it is said)
}

const loadDepts = async () => { depts.value = await api.departments(); loadRouting() }
const doctors = ref([])
const assignments = ref({})
const loadDoctors = async () => { [doctors.value, assignments.value] = await Promise.all([api.doctors(), api.assignments()]).catch(() => [doctors.value, assignments.value]) }
const doctorIn = (deptId, counter) => doctors.value.find(d => d.id === assignments.value[deptId]?.[counter])?.name || ''

// Hospital name / logo / ticker / promo videos managed at /staff/media
const media = ref({ orgName: '', orgNameEn: '', announcements: [], logoUrl: null, videos: [] })
const loadMedia = async () => {
  const m = await api.media()
  const playing = video.value?.id // keep playing the same video if the list was only re-ordered
  media.value = { ...m, logoUrl: serverUrl(m.logoUrl), videos: m.videos.map(v => ({ ...v, url: serverUrl(v.url) })) }
  const at = media.value.videos.findIndex(v => v.id === playing)
  videoIdx.value = at >= 0 ? at : 0
}
const DEFAULT_TICKER = 'สแกน QR Code บนบัตรคิวเพื่อติดตามคิวผ่านมือถือ • กรุณาเตรียมบัตรประชาชนและบัตรนัดให้พร้อม • ผู้สูงอายุ ผู้พิการ และหญิงตั้งครรภ์ ได้รับบริการก่อน • หากพลาดคิว กรุณาติดต่อเจ้าหน้าที่ประจำจุด •'
const DEFAULT_TICKER_EN = 'Scan the QR code on your ticket to follow your queue on your phone • Please have your ID card and appointment slip ready • Seniors, people with disabilities and pregnant women are served first • If you miss your turn, please ask the staff at your service point •'
// an announcement may carry its English after a bar: "ข้อความไทย | English text" -> Thai on the upper line, English on the line below
const announcementParts = computed(() => media.value.announcements.map(a => { const [th, ...rest] = String(a).split(' | '); return { th: th.trim(), en: rest.join(' | ').trim() } }))
const ticker = computed(() => announcementParts.value.length ? announcementParts.value.map(p => p.th).join(' • ') + ' •' : DEFAULT_TICKER)
const tickerEn = computed(() => announcementParts.value.length ? (announcementParts.value.some(p => p.en) ? announcementParts.value.map(p => p.en).filter(Boolean).join(' • ') + ' •' : '') : DEFAULT_TICKER_EN)
const tickerSpeed = (text) => ({ animationDuration: Math.max(30, Math.round(String(text).length * 0.28)) + 's' })
const videoIdx = ref(0)
const video = computed(() => (videoOff.value ? undefined : media.value.videos[videoIdx.value % Math.max(media.value.videos.length, 1)]))
const nextVideo = () => { videoIdx.value = (videoIdx.value + 1) % Math.max(media.value.videos.length, 1) }

// The promo video's frame always has the video's own proportions (no black bars, no cropping, no stretching).
// Every look has two arrangements: a landscape video goes into a wide slot, a portrait one gets a tall column of its own.
const stageEl = ref(null)
const videoEl = ref(null)
const boardsEl = ref(null)
const stageSize = ref({ w: 0, h: 0 })
const boardsH = ref(0)
// ?aspect=0.5625 pretends the video is portrait (9:16) so every look can be previewed without a portrait video
const forcedAspect = Number(new URLSearchParams(location.search).get('aspect')) || 0
const videoAspect = ref(forcedAspect || 16 / 9) // width / height of the video playing now, known once its metadata has loaded
const videoLoaded = ref(false)
const portrait = computed(() => !!video.value && videoAspect.value < 1)
// No call for the number of minutes set at /staff/media: the promo video takes half of the screen, the calls the other half.
// A new call (or a change in who is being served) brings the normal look back at once.
const lastActivity = ref(Date.now())
const idleMs = computed(() => (Number(media.value.idleMinutes) || 0) * 60000)
const idle = computed(() => !!video.value && idleMs.value > 0 && now.value.getTime() - lastActivity.value >= idleMs.value)
watch(() => data.value.serving.filter(showsTicket).map(t => t.id + ':' + t.status + ':' + (t.counter || '')).join(','), () => { lastActivity.value = Date.now() })
// "video" without a video falls back to the big number
const mode = computed(() => (idle.value ? 'idle' : layout.value === 'video' && !video.value ? 'focus' : layout.value))
const orient = computed(() => (!video.value ? 'v-none' : portrait.value ? 'v-port' : 'v-land'))
const GAP = 18
const BAR = 150 // height kept for the call bar under the video in the "video" look
const RECENT_BAR = 96 // the row of latest calls in the "focus" look
const fit = (maxW, maxH, ratio) => { const w = Math.floor(Math.max(0, Math.min(maxW, maxH * ratio))); return { w, h: Math.floor(w / ratio) } }
const videoBox = computed(() => {
  const { w: W, h: H } = stageSize.value
  if (!video.value || !W) return null
  const a = videoAspect.value
  const p = portrait.value
  if (W < 1100) return p ? fit(W * 0.5, window.innerHeight * 0.6, a) : fit(W, window.innerHeight * 0.4, a) // narrow screen: stacked, sized from the window
  const avail = H - (mode.value === 'video' ? 0 : boardsH.value + GAP) // what is left above the room boards
  switch (mode.value) {
    case 'idle': return fit((W - GAP) / 2, H, a) // the left half of the screen, as large as the video's own shape allows
    case 'rooms': return p ? fit(W * 0.26, H, a) : fit(W * 0.3, H * 0.26, a)
    case 'focus': return p ? fit(W * 0.28, avail - RECENT_BAR - GAP, a) : fit(W * 0.32, avail - RECENT_BAR - GAP, a)
    case 'list': return p ? fit(W * 0.24, avail, a) : fit((W - GAP) * 0.42, avail * 0.5, a)
    case 'video': return p ? fit(W * 0.45, H, a) : fit(W, H - BAR - GAP, a)
    case 'side': return p ? fit(W * 0.24, H, a) : fit(W * 0.42 - GAP, avail * 0.5, a)
    case 'cinema': return p ? fit(W * 0.3, avail, a) : fit(W * 0.66, avail, a)
    case 'triple': return p ? fit(W * 0.22, avail, a) : fit((W - 2 * GAP) / 3.4, avail * 0.6, a)
    case 'wall': return p ? fit(W * 0.12, H * 0.8, a) : fit(W * 0.24 - GAP, H * 0.28, a)
    case 'barbottom': return p ? fit(W * 0.2, H, a) : fit(W * 0.3, H * 0.6, a)
    case 'duo': return p ? fit(W * 0.3, avail, a) : fit((W - GAP) / 2, avail, a)
    case 'stack': return p ? fit(W * 0.3, avail, a) : fit((W - GAP) / 2, avail * 0.42, a)
    case 'quad': return p ? fit(W * 0.28, H, a) : fit((W - GAP) / 2, (H - GAP) / 2, a)
    default: return p ? fit(W * 0.34, avail, a) : fit((W - GAP) / 2.7, avail * 0.55, a)
  }
})
// how many "latest calls" fit in the box they are shown in (rows stretch to fill it, nothing is cut off at the bottom)
const rowsFit = (avail, row) => Math.max(1, Math.min(8, Math.floor((avail - 90) / row)))
const recentCount = computed(() => {
  const { w, h } = stageSize.value
  if (!h || w < 1100) return mode.value === 'focus' ? 5 : (video.value && !portrait.value ? 3 : 7)
  const above = h - boardsH.value - GAP
  if (mode.value === 'focus') return Math.max(2, Math.min(6, Math.floor((w - (portrait.value && videoBox.value ? videoBox.value.w + GAP : 0)) / 330)))
  if (mode.value === 'list') return Math.max(3, rowsFit(above, 84))
  if (mode.value === 'bank') return Math.max(3, Math.min(7, Math.floor((h - 40) / 110)))
  if (mode.value === 'split') return Math.max(3, Math.min(7, Math.floor((h - (video.value && !portrait.value && videoBox.value ? videoBox.value.h + GAP : 0) - 60) / 100)))
  if (mode.value === 'video') return rowsFit(h * 0.6, 80)
  if (mode.value === 'idle') return rowsFit(h * 0.5, 80)
  const beside = video.value && !portrait.value && videoBox.value ? videoBox.value.h + GAP : 0 // classic: the video sits above this list
  return rowsFit(above - beside, 80)
})
const onVideoMeta = (e) => {
  if (!forcedAspect && e.target.videoWidth && e.target.videoHeight) videoAspect.value = e.target.videoWidth / e.target.videoHeight
  videoLoaded.value = true
}
watch(() => video.value?.id, () => { videoLoaded.value = false })
let stageObserver
const measureStage = () => {
  const r = stageEl.value?.getBoundingClientRect()
  if (r) stageSize.value = { w: r.width, h: r.height }
  // only while the room boards are on screen: in the idle look (video + calls) they are not, and a height of 0 kept from then sized the video of the normal
  // look as if there were no boards, so after the first call the video stayed huge and pushed the boards down to 30%
  if (boardsEl.value) boardsH.value = boardsEl.value.getBoundingClientRect().height || boardsH.value
}

// The room boards at the bottom are drawn at the size set for them ("ตารางห้องด้านล่าง", 100% = as designed) but must never push past the screen (many rooms,
// a big number size): when the stage is taller than the screen allows, they are made a little smaller, step by step, until everything fits (never below 30%).
const boardFit = ref(1)
let fitting = false
async function fitBoards () {
  if (fitting) return
  fitting = true
  try {
    let s = pct(sizes.value.board) / 100
    boardFit.value = s
    await nextTick()
    const el = stageEl.value
    while (el && el.scrollHeight > el.clientHeight + 2 && s > 0.3) { s = Math.round((s - 0.05) * 100) / 100; boardFit.value = s; await nextTick() }
  } finally { fitting = false; measureStage() }
}

onMounted(async () => {
  await Promise.all([loadDepts(), loadDoctors(), loadMedia().catch(() => {})])
  await loadConfig()
  ready.value = true
  if (configured.value) tryAutoStart()
  data.value = await api.display()
  spotlight.value = recent.value[0] || null
  socket.on('queue:update', onUpdate)
  socket.on('queue:called', onCalled)
  socket.on('displays:update', onDisplays)
  socket.on('departments:update', loadDepts)
  socket.on('media:update', loadMedia)
  socket.on('voice:update', loadVoiceSettings)
  socket.on('assignments:update', loadDoctors)
  socket.on('doctors:update', loadDoctors)
  clock = setInterval(() => (now.value = new Date()), 5000) // only the idle check reads it (the clock on screen ticks by itself, LiveClock)
  window.addEventListener('pointerdown', unlock)
  window.addEventListener('keydown', unlock)
  window.addEventListener('keydown', onKey)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  if (typeof ResizeObserver !== 'undefined') { stageObserver = new ResizeObserver(measureStage); stageObserver.observe(stageEl.value) }
  watch(boardsEl, (el, old) => { if (old) stageObserver?.unobserve(old); if (el) stageObserver?.observe(el); measureStage() }, { immediate: true })
  measureStage()
})
onUnmounted(() => {
  socket.off('queue:update', onUpdate); socket.off('queue:called', onCalled); socket.off('displays:update', onDisplays); socket.off('departments:update', loadDepts); socket.off('media:update', loadMedia); socket.off('assignments:update', loadDoctors); socket.off('doctors:update', loadDoctors); clearInterval(clock); stageObserver?.disconnect(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); window.removeEventListener('keydown', onKey); document.removeEventListener('fullscreenchange', onFullscreenChange)
})

// Rooms are shown as compact cells in ~2 rows so 12+ rooms still fit on one TV screen
const recent = computed(() => data.value.recent.filter(showsTicket))
// still being called / served (not marked finished yet): these numbers blink on the screen
const deptEn = (id) => depts.value.find(d => d.id === id)?.nameEn || ''
const placeEn = (t) => counterEn(t?.counter, t?.departmentId, deptEn(t?.departmentId))
// English for the header: the hospital's English name (set at สื่อบนจอ), the screen's departments in English, today's date
const zoneEn = computed(() => screenName.value ? '' : (selected.value.length ? depts.value.filter(d => selected.value.includes(d.id)).map(d => d.nameEn).filter(Boolean).join(' · ') : 'All departments'))
const isLive = (t) => !!t && ['called', 'serving'].includes(t.status)
const spotLive = computed(() => !!spotlight.value && data.value.serving.some(t => t.id === spotlight.value.id))
const title = computed(() => {
  const base = selected.value.length ? depts.value.filter(d => selected.value.includes(d.id)).map(d => d.name).join(' · ') : 'ทุกแผนก'
  const gs = routing.value.groups.filter(g => groupsSel.value.includes(g.id)).map(g => g.name)
  const zs = routing.value.zones.filter(z => zonesSel.value.includes(z.id)).map(z => z.name)
  const as = areasSel.value.map(x => { const [d, i] = x.split(':'); return routing.value.areas?.[d]?.find(a => a.id === i)?.name }).filter(Boolean)
  return [base, ...(gs.length ? [gs.join('/')] : []), ...(zs.length ? [zs.join('/')] : []), ...(as.length ? [as.join('/')] : [])].join(' · ')
})

// the latest call of a department (the deptcards arrangement shows it large on the department's card)
const lastOf = (d) => [...d.serving].sort((a, b) => (b.calledAt || 0) - (a.calledAt || 0))[0] || null
const byDept = computed(() => {
  const shown = depts.value.filter(d => d.id !== 'SCR' && shows(d.id))
  const entries = shown.filter(d => d.entry)
  const main = entries[0] // the exam board: the procedure rooms (the other entry departments) are listed after its rooms, each tied to its zone
  const build = (d, merged) => {
    const family = merged ? entries : [d]
    const rows = family.flatMap(x => counterNames(x, x.id !== d.id).map(c => ({ c, did: x.id, key: x.id + '|' + c })))
    return {
      ...d,
      hasDoctors: family.some(x => x.counters.some(c => doctorIn(x.id, c))),
      cols: rows.length <= 3 ? rows.length : Math.ceil(rows.length / 2),
      counterNames: rows.map(r => r.c),
      rows,
      serving: data.value.serving.filter(t => family.some(x => x.id === t.departmentId) && showsTicket(t)),
      waiting: family.reduce((n, x) => n + (data.value.waitingTickets ? data.value.waitingTickets.filter(w => w.d === x.id && showsTicket({ departmentId: x.id, group: w.g, zone: w.z })).length : data.value.waiting[x.id] || 0), 0)
    }
  }
  return shown.filter(d => !d.entry || d.id === main?.id).map(d => build(d, d.id === main?.id))
})

// re-fit the boards whenever what they show, the number size, the look or the screen changes
// (the key is one string: a new array every time would count as a change and re-run this forever)
watch(() => [byDept.value.map(d => d.id + ':' + d.counterNames.length + ':' + d.serving.map(s => s.number).join('/') + ':' + (d.hasDoctors ? 1 : 0)).join(','), fontScale.value, Object.values(sizeVars.value).join('/'), pct(sizes.value.board), mode.value, layout.value, Math.round(stageSize.value.w), Math.round(stageSize.value.h), !!video.value, ready.value].join('|'), () => fitBoards(), { flush: 'post' })

// Browsers keep sound locked until someone has touched the page. If this one is already allowed (kiosk flag, site setting,
// earlier visit) the audio engine starts "running" by itself and we begin at once; otherwise a small banner asks for one tap.
async function tryAutoStart () {
  try {
    const ctx = getAudioContext()
    if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), new Promise(r => setTimeout(r, 300))])
    if (ctx.state === 'running') enableSound(false)
  } catch { /* stays locked: the banner is shown */ }
}

// a tap anywhere on a screen that is already set up unlocks the sound (the setup dialog handles its own taps)
// full screen: a button at the top (and the F key); the browser only allows it on a tap or key press
const isFullscreen = ref(!!document.fullscreenElement)
const onFullscreenChange = () => { isFullscreen.value = !!document.fullscreenElement }
if (window.mediq) { window.mediq.isFullscreen().then(v => (isFullscreen.value = v)); window.mediq.onFullscreen(v => (isFullscreen.value = v)) }
function toggleFullscreen () {
  if (window.mediq?.toggleFullscreen) return window.mediq.toggleFullscreen() // inside the Qdee program the whole window goes full screen (Esc / F11 leave it)
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
  else document.documentElement.requestFullscreen?.().catch(() => {})
}
const onKey = (e) => { if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName)) toggleFullscreen() }

const unlock = (e) => {
  if (e?.target?.closest?.('.gear, .sound-banner .btn, .overlay')) return // those have their own meaning
  if (e?.type === 'keydown' && (e.key === 'f' || e.key === 'F')) return // F only toggles full screen (onKey)
  if (!soundOn.value && configured.value && !showSetup.value) enableSound()
}

// full screen only when asked for (the ⛶ button or F): starting a screen no longer switches to it by itself
function enableSound (fullscreen = false) {
  soundOn.value = true
  showSetup.value = false
  getAudioContext().resume().catch(() => {})
  speechSynthesis?.getVoices()
  warmVoice() // decode the recorded clips now so the first call-out starts at once
  if (fullscreen === true) document.documentElement.requestFullscreen?.().catch(() => {})
}
</script>

<template>
  <main class="tv" :class="[{ 'theme-light': themeLight, 'fs-l': bigness >= 1.25, 'fs-xl': bigness >= 1.5, qlook: !!look }, look ? 'look-' + look : '']" :style="sizeVars">
    <header class="tv-head">
      <div class="mono brand">
        <img v-if="media.logoUrl" :src="media.logoUrl" class="logo logo-raised" alt="" />
        <span class="bt">
          <span class="bt-th"><template v-if="media.orgName">{{ media.orgName }}</template><template v-else><b>Q</b>dee<em class="qdot">.</em> · จอเรียกคิว</template>
            <span class="muted zone">{{ screenName || title }}</span></span>
          <span v-if="media.orgNameEn || zoneEn" class="bt-en">{{ media.orgNameEn }} <span class="muted zone">{{ zoneEn }}</span></span>
        </span>
      </div>
      <div class="date"><LiveClock part="date" /><small class="en-line"><LiveClock part="dateEn" /></small></div>
      <div class="clock mono"><LiveClock /></div>
      <button class="gear" :title="isFullscreen ? 'ออกจากเต็มจอ (กด F)' : 'เต็มจอ (กด F)'" @click="toggleFullscreen">{{ isFullscreen ? '🗗' : '⛶' }}</button>
      <button class="gear" :class="{ off: videoOff }" :disabled="locked" :title="locked ? 'ปลดล็อกก่อนจึงจะเปลี่ยนได้' : videoOff ? 'เปิดวิดีโอบนจอนี้' : 'ปิดวิดีโอบนจอนี้'" @click="videoOff = !videoOff">{{ videoOff ? '🚫' : '🎬' }}</button>
      <button v-if="!locked && video" class="gear gear-a" :disabled="videoVol <= 0" :title="'ลดเสียงวีดีโอ (' + videoVol + '%)'" @click="stepVol(-10)">🔉</button>
      <button v-if="!locked && video" class="gear gear-a" :disabled="videoVol >= 100" :title="'เพิ่มเสียงวีดีโอ (' + videoVol + '%)'" @click="stepVol(10)">🔊</button>
      <button v-if="!locked" class="gear gear-a" :disabled="fontScale <= FONT_SIZES[0].v" title="ลดขนาดตัวเลขคิว" @click="stepFont(-1)">A−</button>
      <button v-if="!locked" class="gear gear-a" :disabled="fontScale >= FONT_SIZES.at(-1).v" title="เพิ่มขนาดตัวเลขคิว" @click="stepFont(1)">A+</button>
      <button v-if="!locked" class="gear" title="เลือกแผนกที่แสดงบนจอนี้" @click="showSetup = true">⚙</button>
      <button class="gear" :class="{ on: locked }" :title="locked ? 'ล็อกอยู่ — กดเพื่อปลดล็อก' : 'ล็อกการตั้งค่าของจอนี้ (จำค่าไว้)'" @click="toggleLock">{{ locked ? '🔒' : '🔓' }}</button>
    </header>

    <section ref="stageEl" class="body" :class="['l-' + mode, orient]">
      <div class="spot glass" :key="flash" :style="{ '--c': spotlight?.color || 'var(--accent)' }">
        <div class="ring"></div>
        <template v-if="spotlight">
          <div class="spot-label">ขอเชิญหมายเลข<small class="en">NOW CALLING</small></div>
          <div class="spot-num mono" :class="{ blink: spotLive }">{{ spotlight.number }}</div>
          <div class="spot-arrow">ไปที่<small class="en">PLEASE PROCEED TO</small></div>
          <div class="spot-counter">{{ spotlight.floor ? spotlight.floor + ' · ' : '' }}{{ roomGroupTag(spotlight) }}{{ spotlight.counterLabel || spotlight.counter }}<small v-if="placeEn(spotlight)" class="spot-en">{{ placeEn(spotlight) }}</small></div>
          <div v-if="spotlight.doctorName" class="spot-doc">👨‍⚕️ {{ spotlight.doctorName }}</div>
          <div class="spot-dept muted">{{ spotlight.departmentName }}<small v-if="deptEn(spotlight.departmentId)" class="en-line">{{ deptEn(spotlight.departmentId) }}</small></div>
        </template>
        <div v-else class="spot-empty muted">ยังไม่มีการเรียกคิว<small class="en-line">No calls yet</small></div>
      </div>

      <video v-if="video && videoBox" :key="video.id + videoIdx" ref="videoEl" class="vid-frame" :src="video.url" autoplay :muted="!soundOn || videoVol === 0 || ducked" :volume="videoVol / 100" playsinline
             :style="{ width: videoBox.w + 'px', height: videoBox.h + 'px', opacity: videoLoaded ? 1 : 0 }"
             :loop="media.videos.length === 1" @loadedmetadata="onVideoMeta" @ended="nextVideo" @error="nextVideo"></video>

      <aside class="recent glass">
        <div class="section-title">เรียกล่าสุด<small class="en-line">Recent calls</small></div>
        <transition-group name="list" tag="ul">
          <li v-for="t in recent.slice(0, recentCount)" :key="t.id + t.calledAt" :style="{ '--c': t.color }">
            <span class="mono r-num" :class="{ blink: isLive(t) }">{{ t.number }}</span>
            <span class="r-counter">{{ t.floor ? t.floor + ' · ' : '' }}{{ roomGroupTag(t) }}{{ t.counterLabel || t.counter }}<small v-if="t.doctorName" class="muted"> · {{ t.doctorName }}</small><small v-if="placeEn(t)" class="en-line">{{ placeEn(t) }}</small></span>
            <span class="mono muted r-time">{{ fmtTime(t.calledAt) }}</span>
          </li>
        </transition-group>
      </aside>

      <section v-if="mode !== 'video' && mode !== 'idle'" ref="boardsEl" class="boards" :style="{ '--bs': boardFit }">
      <div v-for="d in byDept" :key="d.id" class="board glass" :style="{ '--c': d.color, '--cols': d.cols }">
        <div class="b-head">
          <span class="b-name">{{ d.icon }} {{ d.name }}<small v-if="d.nameEn" class="en-line">{{ d.nameEn }}</small></span>
          <span class="b-wait"><span class="mono">รอ {{ d.waiting }}</span><small class="en-line">Waiting</small></span>
        </div>
        <div class="b-big" v-if="mode === 'deptcards'">
          <template v-if="lastOf(d)"><small>กำลังเรียก</small><b class="mono" :class="{ blink: isLive(lastOf(d)) }">{{ lastOf(d).number }}</b><span>{{ lastOf(d).counterLabel || lastOf(d).counter }}</span></template>
          <small v-else>ยังไม่มีการเรียก</small>
        </div>
        <div class="b-rows">
          <div v-for="r in d.rows" :key="r.key" class="b-row" :class="{ on: d.serving.some(t => t.counter === r.c && t.departmentId === r.did) }" :title="r.c">
            <span class="muted">{{ rowLabel(r.did, r.c) }}</span>
            <span v-if="d.hasDoctors" class="b-doc">{{ doctorIn(r.did, r.c) }}</span>
            <span class="mono b-num" :class="{ blink: d.serving.some(t => t.counter === r.c && t.departmentId === r.did) }">{{ d.serving.find(t => t.counter === r.c && t.departmentId === r.did)?.number || '—' }}</span>
          </div>
        </div>
        <div v-if="scrOf(d.id).length" class="b-prep b-scr">
          <span class="bp-t">🩺 เชิญซักประวัติ / วัดความดัน<small class="en-line">History &amp; blood pressure</small></span>
          <span v-for="p in scrOf(d.id)" :key="p.number" class="bp-n"><b class="mono">{{ p.number }}</b> → {{ p.floor ? p.floor + ' · ' : '' }}{{ p.room }}</span>
        </div>
        <div v-if="d.id === prepHome && hardList.length" class="b-prep b-hard">
          <span class="bp-t">🔴 จัดยายาก (ใช้เวลานานกว่าปกติ)<small class="en-line">Preparing — takes longer</small></span>
          <span v-for="p in hardList" :key="p.number" class="mono bp-n">{{ p.number }}</span>
        </div>
        <div v-if="d.id === prepHome && prepList.length" class="b-prep">
          <span class="bp-t">⏳ คิวที่รอจัดเตรียมยา<small class="en-line">Preparing your medicine</small></span>
          <span v-for="p in prepList" :key="p.number" class="mono bp-n">{{ p.number }}</span>
        </div>
      </div>
      </section>
    </section>

    <footer class="ticker">
      <!-- Thai and English are two lines of ONE moving block, so they scroll together at the same speed -->
      <div class="ticker-track" :style="tickerSpeed(ticker.length > tickerEn.length ? ticker : tickerEn)">
        <div class="tl">{{ ticker }}</div>
        <div v-if="tickerEn" class="tl en">{{ tickerEn }}</div>
      </div>
    </footer>

    <div v-if="ready && configured && !soundOn && !showSetup" class="sound-banner" @click="enableSound()">
      🔇 แตะที่ใดก็ได้เพื่อเปิดเสียงประกาศ
      <button v-if="!locked" class="btn ghost sm" @click.stop="showSetup = true">⚙ เปลี่ยนแผนกที่แสดง</button>
    </div>

    <div v-if="ready && ((!soundOn && !configured) || showSetup) && !(locked && configured)" class="overlay" @click="enableSound()">
      <div class="glass ov-box" @click.stop>
        <h2>🔊 ตั้งค่าจอเรียกคิว</h2>
        <div class="ov-cols">
          <section class="ov-card">
            <h3>จอนี้แสดงแผนกอะไร</h3>
            <DisplayPicker :depts="depts" :routing="routing" v-model:selected="selected" v-model:zones="zonesSel" v-model:areas="areasSel" />
          </section>
          <section class="ov-card">
            <h3>หน้าตาของจอ</h3>
            <label class="ov-field">รูปแบบหน้าจอ
              <div class="pick-row">
                <select class="input" v-model="layout">
                  <option v-for="l in LAYOUTS" :key="l.id" :value="l.id">{{ l.name }}</option>
                </select>
                <div class="thumb-box"><LayoutThumb :layout="layout" /></div>
              </div>
              <small class="muted">{{ LAYOUTS.find(l => l.id === layout)?.desc }}</small>
            </label>
            <label class="ov-field">โทนสี
              <div class="pick-row">
                <select class="input" v-model="theme">
                  <option v-for="t in THEMES" :key="t.id" :value="t.id">{{ t.name }}</option>
                </select>
                <span class="sw3 big"><i v-for="c in (themeNow?.swatch || [])" :key="c" :style="{ background: c }"></i></span>
              </div>
              <div v-if="theme === 'custom'" class="pick-row colors">
                <label>พื้นหลัง <input type="color" v-model="colors.bg" /></label>
                <label>สีหลัก <input type="color" v-model="colors.accent" /></label>
                <label>สีรอง <input type="color" v-model="colors.accent2" /></label>
              </div>
            </label>
            <div class="ov-field">เสียงวีดีโอโฆษณา: {{ videoVol }}%
              <input type="range" min="0" max="100" step="5" v-model.number="videoVol" />
              <small class="muted">0% = ปิดเสียงวีดีโอ · เสียงจะออกหลังกดเริ่มจอ · ปรับด่วนได้ด้วยปุ่ม 🔉 🔊 ที่มุมบนขวา</small>
            </div>
            <div class="ov-field">ขนาดตัวเลขคิวและชื่อห้อง
              <div class="size-row">
                <button v-for="f in FONT_SIZES" :key="f.v" type="button" class="size-btn" :class="{ on: fontScale === f.v }" @click="fontScale = f.v"><span :style="{ fontSize: (12 + f.v * 8) + 'px' }">A</span>{{ f.label }}</button>
              </div>
              <small class="muted">เห็นผลทันทีบนจอด้านหลัง · ปรับด่วนได้ด้วยปุ่ม A− A+ ที่มุมบนขวา · จำไว้เฉพาะเครื่องนี้</small>
            </div>
            <div class="ov-field">ปรับขนาดเองทีละส่วน (%)
              <div class="pct-row">
                <label>เลขคิวที่เรียก <input class="input" type="number" min="50" max="400" step="10" v-model.number="sizes.call" /></label>
                <label>ชื่อห้อง <input class="input" type="number" min="50" max="400" step="10" v-model.number="sizes.room" /></label>
                <label>ตารางห้องด้านล่าง <input class="input" type="number" min="50" max="400" step="10" v-model.number="sizes.board" /></label>
                <label>จำนวนที่รอ <input class="input" type="number" min="50" max="400" step="10" v-model.number="sizes.wait" /></label>
                <button type="button" class="chip-btn" @click="sizes = { call: 100, room: 100, wait: 100, board: 100 }">คืน 100%</button>
              </div>
              <small class="muted">100 = ตามขนาดที่เลือกด้านบน · ใส่ได้ 50–400 · เห็นผลทันทีบนจอด้านหลัง · ถ้าใหญ่จนล้นช่อง ระบบจะย่อทั้งกลุ่มห้องให้พอดีจอเอง</small>
            </div>
          </section>
        </div>
        <div class="save-row">
          <input class="input" v-model="screenName" placeholder="ชื่อที่แสดงบนจอ (ไม่บังคับ)" />
          <input v-if="!screenId" class="input mono" v-model="newId" placeholder="รหัสจอ เช่น lobby (ถ้าจะบันทึก)" />
          <span v-else class="mono muted">/display/{{ screenId }}</span>
        </div>
        <details class="ov-help"><summary>ค่านี้จำไว้ที่ไหน</summary>
          <template v-if="screenId">ค่านี้บันทึกไว้ที่ server ของจอ <b>{{ screenId }}</b> เปิดลิงก์นี้จากเครื่องไหนก็ได้ค่าเดิม</template>
          <template v-else>ค่านี้จำไว้เฉพาะเบราว์เซอร์นี้เท่านั้น · จะให้จำถาวรที่ server ให้ตั้งจอที่ <b>เจ้าหน้าที่ → 📺 จอเรียกคิว</b> แล้วเปิดลิงก์ /display/รหัสจอ บนทีวีเครื่องนี้</template>
          · เสียงประกาศเฉพาะแผนกที่เลือก
        </details>
        <p v-if="setupErr" class="err">⚠ {{ setupErr }}</p>
        <button class="btn primary big" @click="startFromSetup">{{ screenId || newId ? 'บันทึกและเริ่มจอเรียกคิว' : 'เริ่มจอเรียกคิว' }}</button>
      </div>
    </div>
  </main>
</template>

<style scoped>
.tv { height: 100vh; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; gap: 18px; padding: 20px 24px 0; overflow: hidden; }
.tv-head { display: flex; align-items: center; gap: 24px; }
.brand { font-size: 22px; display: flex; align-items: center; gap: 12px; } .brand b { color: var(--accent); } .qdot { font-style: normal; color: #fbbf24; }
.logo { height: 44px; max-width: 160px; }
.en { display: block; font-size: .62em; letter-spacing: .12em; opacity: .85; font-weight: 500; line-height: 1.2; }
.en-line { display: block; font-size: .72em; opacity: .75; font-weight: 400; line-height: 1.25; }
.spot-label, .spot-arrow, .spot-dept { text-align: center; }
.b-name { display: flex; flex-direction: column; }
.b-wait { display: flex; flex-direction: column; align-items: flex-end; }
.bt { display: flex; flex-direction: column; line-height: 1.25; }
.bt-en { font-size: .68em; opacity: .8; letter-spacing: .02em; }
.date { line-height: 1.25; }
.r-counter { display: flex; flex-direction: column; }
.spot-counter { text-align: center; }
.spot-en { display: block; font-size: .5em; color: var(--muted); font-weight: 500; line-height: 1.2; }
/* a number that is still being called blinks until it is marked finished */
.blink { animation: callblink 1s steps(1, end) infinite; }
@keyframes callblink { 0%, 55% { opacity: 1; } 56%, 100% { opacity: .12; } }
.date { flex: 1; text-align: center; color: var(--muted); font-size: 20px; }
.clock { font-size: 40px; color: var(--accent); }
.body { display: grid; gap: 18px; min-height: 0; overflow: hidden; }
/* blurring what is behind a panel is invisible on a TV, but it pushes the text inside (and the blinking numbers) onto a separate layer that is drawn at low resolution */
.body .glass { backdrop-filter: none; -webkit-backdrop-filter: none; }
.spot > :not(.ring) { position: relative; z-index: 1; }
.body > .spot { grid-area: spot } .body > .vid-frame { grid-area: video } .body > .recent { grid-area: recent } .body > .boards { grid-area: boards; min-height: 0 }
.spot {
  position: relative; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: center;
  border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); animation: pulseIn .8s ease-out;
  background: radial-gradient(circle at 50% 40%, color-mix(in srgb, var(--c) 16%, transparent), var(--panel) 65%);
}
/* no scale() here: scaling the box makes the browser draw the big number as a small picture and stretch it (soft, blocky edges on a large TV) */
@keyframes pulseIn { 0% { box-shadow: 0 0 0 0 var(--c); } 40% { box-shadow: 0 0 0 10px color-mix(in srgb, var(--c) 35%, transparent); } 100% { box-shadow: 0 0 0 0 transparent; } }
.ring { position: absolute; width: 560px; height: 560px; border-radius: 50%; border: 1px solid color-mix(in srgb, var(--c) 30%, transparent); animation: spin 18s linear infinite; border-top-color: var(--c); }
@keyframes spin { to { transform: rotate(360deg); } }
.spot-label, .spot-arrow { font-size: clamp(20px, 2.2vw, 30px); color: var(--muted); }
.spot-num { font-size: clamp(110px, 15vw, 220px); font-weight: 700; line-height: 1; color: var(--c); text-rendering: geometricPrecision; } /* plain solid glyphs: a glow around the digits blurs their edges */
.spot-counter { font-size: clamp(36px, 4.4vw, 64px); font-weight: 600; }
/* classic look: the call box sizes its text by its own width and height, so Thai + English lines always fit whatever the screen */
.l-classic .spot, .l-side .spot, .l-cinema .spot, .l-quad .spot, .l-triple .spot, .l-wall .spot, .l-duo .spot, .l-stack .spot { container-type: size; }
.l-classic .spot-num, .l-side .spot-num, .l-cinema .spot-num, .l-quad .spot-num, .l-triple .spot-num, .l-wall .spot-num, .l-duo .spot-num, .l-stack .spot-num { font-size: clamp(64px, min(15cqw, 30cqh), 220px); }
.l-classic .spot-counter, .l-side .spot-counter, .l-cinema .spot-counter, .l-quad .spot-counter, .l-triple .spot-counter, .l-wall .spot-counter, .l-duo .spot-counter, .l-stack .spot-counter { font-size: clamp(28px, min(4.4cqw, 9.5cqh), 64px); }
.l-classic .spot-label, .l-classic .spot-arrow, .l-side .spot-label, .l-side .spot-arrow, .l-cinema .spot-label, .l-cinema .spot-arrow, .l-quad .spot-label, .l-quad .spot-arrow, .l-triple .spot-label, .l-triple .spot-arrow, .l-wall .spot-label, .l-wall .spot-arrow, .l-duo .spot-label, .l-duo .spot-arrow, .l-stack .spot-label, .l-stack .spot-arrow { font-size: clamp(14px, min(2.2cqw, 6cqh), 30px); }
.l-side .spot-num { font-size: clamp(80px, min(22cqw, 30cqh), 340px); }
.l-triple .spot-num, .l-duo .spot-num { font-size: clamp(80px, min(24cqw, 34cqh), 360px); }
.l-stack .spot-num { font-size: clamp(70px, min(16cqw, 60cqh), 300px); }
@container (max-height: 380px) { .spot-dept { display: none; } }
.spot-doc { font-size: clamp(20px, 2.4vw, 32px); margin-top: 4px; color: var(--c); }
.b-doc { font-size: 11px; color: var(--muted); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-height: 14px; }
.spot-dept { font-size: 20px; margin-top: 6px; }
.spot-empty { font-size: 28px; }
.recent { padding: 20px; overflow: hidden; display: flex; flex-direction: column; gap: 10px; }
/* the frame is sized in script to the video's own aspect ratio, so the picture fills it exactly (fill = no bars, no crop) */
.vid-frame { object-fit: fill; border-radius: 12px; background: #000; align-self: center; justify-self: center; transition: opacity .25s; }
.recent ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.recent { min-height: 0; } .recent ul { min-height: 0; overflow: hidden; }
.recent li { display: grid; grid-template-columns: 110px 1fr auto; align-items: center; padding: 12px 16px; border-radius: 12px; background: var(--tint); border-left: 3px solid var(--c); }
.r-num { font-size: 30px; font-weight: 700; color: var(--c); }
.r-counter { font-size: 19px; }
.r-time { font-size: 14px; }
.list-enter-active { transition: all .5s; } .list-enter-from { opacity: 0; transform: translateX(-30px); }
.list-leave-active { display: none; }
.boards { display: flex; flex-wrap: wrap; gap: 12px; }
.board { flex: var(--cols) 1 0; min-width: calc(var(--cols) * 76px + 32px); padding: 12px 16px; border-top: 3px solid var(--c); }
.b-head { display: flex; justify-content: space-between; font-weight: 600; margin-bottom: 8px; font-size: 15px; gap: 6px; }
.b-wait { color: var(--c); font-size: 13px; white-space: nowrap; }
.b-prep { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; margin-top: 8px; border-top: 1.5px dashed var(--line, rgba(255,255,255,.25)); }
.b-prep .bp-t { font-weight: 700; margin-right: 6px; }
.b-hard .bp-n { border-color: #f87171; background: color-mix(in srgb, #f87171 26%, transparent); }
.b-scr .bp-n { font-weight: 600; }
.b-prep .bp-n { padding: 2px 10px; border-radius: 8px; font-weight: 700; background: color-mix(in srgb, var(--c) 28%, transparent); border: 1px solid var(--c); }
.b-rows { display: grid; grid-template-columns: repeat(var(--cols), 1fr); gap: 6px; }
.b-row { display: flex; flex-direction: column; align-items: center; padding: 4px 2px; border-radius: 8px; background: var(--tint); font-size: 12px; line-height: 1.2; }
.b-row.on { background: color-mix(in srgb, var(--c) 20%, transparent); }
.b-num { font-size: 20px; font-weight: 700; color: var(--text); }
.ticker { position: relative; z-index: 3; margin: 0 -24px; border-top: 1px solid var(--line); background: color-mix(in srgb, var(--accent) 6%, var(--bg, #0b1220)); overflow: hidden; white-space: nowrap; padding: 8px 0; font-size: 18px; }
.tl.en { font-size: .82em; opacity: .85; margin-top: 2px; }
.ticker-track { display: inline-block; padding-left: 100%; animation: marquee 40s linear infinite; }
@keyframes marquee { to { transform: translateX(-100%); } }
.sound-banner { position: fixed; top: 84px; right: 36px; z-index: 40; display: flex; align-items: center; gap: 14px; padding: 10px 20px; border-radius: 999px; background: rgba(251, 191, 36, .18); border: 1px solid rgba(251, 191, 36, .6); color: #fde68a; font-size: 18px; cursor: pointer; }
@keyframes bannerPulse { 50% { background: rgba(251, 191, 36, .32); } }
.overlay { position: fixed; inset: 0; display: grid; place-items: center; background: rgba(2,5,10,.82); cursor: pointer; z-index: 50; }
.ov-box { padding: 40px 56px; text-align: center; }
.ov-box h2 { margin: 12px 0 14px; }
.ov-box { max-width: 760px; display: flex; flex-direction: column; gap: 14px; align-items: center; }
.ov-box p { margin: 0; font-size: 14px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
.chip-btn { font: inherit; font-size: 16px; padding: 8px 16px; border-radius: 999px; border: 1px solid var(--line-strong); background: var(--tint); color: var(--text); cursor: pointer; }
.chip-btn.on { background: color-mix(in srgb, var(--accent) 25%, transparent); border-color: var(--accent); }
.save-row { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; align-items: center; }
.err { color: var(--danger); }
.zone { font-size: 15px; margin-left: 8px; }
.theme-light .spot-num, .theme-light .r-num, .theme-light .spot-doc, .theme-light .b-wait { color: color-mix(in srgb, var(--c) 55%, #0b1b33); } /* the department colours are made for dark screens (a colour, not a filter: filters blur text) */
.pick-row { display: flex; gap: 14px; align-items: center; justify-content: center; }
.pick-row .input { min-width: 260px; }
.thumb-box { width: 130px; }
.pick-desc { margin: 0; max-width: 560px; text-align: center; }
.sw3.big i { width: 22px; height: 30px; }
.sw3 { display: inline-flex; border-radius: 6px; overflow: hidden; border: 1px solid var(--line-strong); }
.sw3 i { width: 12px; height: 16px; display: block; }
/* the setup box: two cards side by side (what to show / how it looks), always inside the screen; the start button stays reachable */
.ov-box { padding: 22px 28px 20px; max-width: min(1000px, 96vw); max-height: 94vh; overflow: auto; text-align: left; align-items: stretch; gap: 12px; }
.ov-box h2 { margin: 0; font-size: 22px; text-align: center; }
.ov-cols { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 14px; }
.ov-card { border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; background: var(--tint); display: flex; flex-direction: column; gap: 10px; }
.ov-card h3 { margin: 0; font-size: 15px; color: var(--muted); font-weight: 600; letter-spacing: .02em; }
.ov-field { display: flex; flex-direction: column; gap: 6px; font-size: 14px; color: var(--muted); }
.ov-field small { font-size: 12.5px; line-height: 1.35; }
.ov-box .pick-row { justify-content: flex-start; }
.ov-box .pick-row .input { min-width: 0; flex: 1; }
.thumb-box { width: 96px; flex: none; }
.size-row { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
.size-btn { font: inherit; font-size: 12.5px; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 2px; padding: 6px 4px; min-height: 58px; border-radius: 10px; border: 1px solid var(--line-strong); background: transparent; color: var(--text); cursor: pointer; }
.size-btn span { font-weight: 700; line-height: 1; }
.size-btn.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 22%, transparent); }
.ov-box .save-row { justify-content: flex-start; }
.ov-box .save-row .input { flex: 1; min-width: 200px; }
.ov-help { font-size: 13px; color: var(--muted); }
.ov-help summary { cursor: pointer; }
.ov-box .btn.big { align-self: center; }
.gear-a { font-size: 15px; font-weight: 700; }
@media (max-width: 760px) { .ov-cols { grid-template-columns: 1fr; } }
/* sharp, high-contrast text on every look: heavier strokes, nothing semi-transparent, no glow, nothing small */
.tv { font-weight: 500; text-rendering: optimizeLegibility; -webkit-font-smoothing: auto; -moz-osx-font-smoothing: auto; --muted: color-mix(in srgb, var(--text) 82%, var(--bg)); }
.tv .en, .tv .en-line, .tv .bt-en, .tv .spot-en, .tv .tl.en { opacity: 1; color: var(--muted); }
.clock { text-shadow: none; font-weight: 700; }
.spot-num, .r-num, .b-num { font-weight: 700; }
.spot-counter, .r-counter, .b-head { font-weight: 700; }
.b-head { font-size: 17px; }
.b-wait { font-size: 15px; font-weight: 600; }
.b-row { font-size: 14px; }
.b-num { font-size: 24px; }
.b-doc { font-size: 13px; }
.r-counter { font-size: 21px; }
.r-time { font-size: 16px; color: var(--muted); }
.ticker { font-size: 20px; font-weight: 600; }
.gear { background: none; border: 0; color: var(--muted); font-size: 22px; cursor: pointer; opacity: .35; }
.gear:hover { opacity: 1; }
.gear.on { opacity: .9; color: var(--accent); }
.gear.off { opacity: .8; }
.gear:disabled { cursor: not-allowed; opacity: .15; }
/* ---- looks (displayLayouts.js), each in two arrangements: v-land (landscape video), v-port (portrait video), v-none (no video).
   Wide screens only: a narrow one stacks everything. */
@media (min-width: 1101px) {
  /* classic */
  .l-classic.v-none { grid-template-columns: 1.7fr 1fr; grid-template-rows: 1fr auto; grid-template-areas: "spot recent" "boards boards"; }
  .l-classic.v-land { grid-template-columns: 1.7fr 1fr; grid-template-rows: auto 1fr auto; grid-template-areas: "spot video" "spot recent" "boards boards"; }
  .l-classic.v-port { grid-template-columns: 1.6fr auto 1fr; grid-template-rows: 1fr auto; grid-template-areas: "spot video recent" "boards boards boards"; }

  /* side: a tall call box on the left, everything else stacked on the right */
  .l-side.v-none { grid-template-columns: 1.3fr 1fr; grid-template-rows: 1fr auto; grid-template-areas: "spot recent" "spot boards"; }
  .l-side.v-land { grid-template-columns: 1.3fr 1fr; grid-template-rows: auto 1fr auto; grid-template-areas: "spot video" "spot recent" "spot boards"; }
  .l-side.v-port { grid-template-columns: 1.3fr auto 1fr; grid-template-rows: 1fr auto; grid-template-areas: "spot video recent" "spot video boards"; }
  .l-side .boards { overflow: hidden; align-content: start; }

  /* cinema: a big video, the call and the latest calls in a column beside it, the rooms underneath */
  .l-cinema.v-none { grid-template-columns: 1.3fr 1fr; grid-template-rows: 1fr auto; grid-template-areas: "spot recent" "boards boards"; }
  .l-cinema.v-land { grid-template-columns: 2.1fr 1fr; grid-template-rows: 1fr 1fr auto; grid-template-areas: "video spot" "video recent" "boards boards"; }
  .l-cinema.v-port { grid-template-columns: auto 1.2fr 1fr; grid-template-rows: 1fr auto; grid-template-areas: "video spot recent" "boards boards boards"; }

  /* quad: four equal parts */
  .l-quad.v-none { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; grid-template-areas: "spot recent" "boards boards"; }
  .l-quad.v-land { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; grid-template-areas: "spot video" "recent boards"; }
  .l-quad.v-port { grid-template-columns: 1fr auto 1fr; grid-template-rows: 1fr 1fr; grid-template-areas: "spot video boards" "recent video boards"; }
  .l-quad .boards { overflow: hidden; align-content: start; }

  /* triple: latest calls | the call | video, rooms underneath */
  .l-triple.v-none { grid-template-columns: 1fr 1.4fr; grid-template-rows: 1fr auto; grid-template-areas: "recent spot" "boards boards"; }
  .l-triple.v-land { grid-template-columns: 1fr 1.4fr 1fr; grid-template-rows: 1fr auto; grid-template-areas: "recent spot video" "boards boards boards"; }
  .l-triple.v-port { grid-template-columns: 1fr 1.4fr auto; grid-template-rows: 1fr auto; grid-template-areas: "recent spot video" "boards boards boards"; }
  .l-triple .recent li { grid-template-columns: auto 1fr; gap: 2px 14px; }
  .l-triple .r-time { display: none; }

  /* wall: the rooms take most of the screen (like rooms), a narrow column on the left has the call, the video and the latest calls */
  .l-wall.v-none { grid-template-columns: 1fr 3fr; grid-template-rows: 1fr 1fr; grid-template-areas: "spot boards" "recent boards"; }
  .l-wall.v-land { grid-template-columns: 1fr 3fr; grid-template-rows: 1.2fr auto 1fr; grid-template-areas: "spot boards" "video boards" "recent boards"; }
  .l-wall.v-port { grid-template-columns: 0.9fr auto 3.6fr; grid-template-rows: 1fr 1fr; grid-template-areas: "spot video boards" "recent video boards"; }
  .l-wall .recent li { grid-template-columns: auto 1fr; gap: 2px 12px; padding: 8px 12px; }
  .l-wall .r-time { display: none; }
  .l-wall .boards { align-content: stretch; }
  .l-wall .boards, .l-barbottom .boards { min-width: 0; }
  .l-wall .board, .l-barbottom .board { min-width: calc(var(--cols) * 52px + 24px); }

  /* barbottom: rooms on top, the call as a bar at the bottom */
  .l-barbottom.v-none { grid-template-columns: 1fr; grid-template-rows: minmax(0, 1fr) auto; grid-template-areas: "boards" "spot"; }
  .l-barbottom.v-land { grid-template-columns: 1fr auto; grid-template-rows: minmax(0, 1fr) auto; grid-template-areas: "boards video" "spot spot"; }
  .l-barbottom.v-port { grid-template-columns: 1fr auto; grid-template-rows: minmax(0, 1fr) auto; grid-template-areas: "boards video" "spot video"; }
  .l-barbottom .recent { display: none; }
  .l-barbottom .boards { min-height: 0; overflow: hidden; }
  .l-barbottom .boards { align-content: stretch; }

  /* duo: the call and the video side by side, rooms underneath */
  .l-duo.v-none { grid-template-columns: 1fr; grid-template-rows: 1fr auto; grid-template-areas: "spot" "boards"; }
  .l-duo.v-land { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr auto; grid-template-areas: "spot video" "boards boards"; }
  .l-duo.v-port { grid-template-columns: 1.4fr auto; grid-template-rows: 1fr auto; grid-template-areas: "spot video" "boards boards"; }
  .l-duo .recent { display: none; }

  /* stack: the call across the top, video and latest calls side by side below it */
  .l-stack.v-none { grid-template-columns: 1fr 1fr; grid-template-rows: 1.2fr 1fr auto; grid-template-areas: "spot spot" "recent recent" "boards boards"; }
  .l-stack.v-land { grid-template-columns: 1fr 1fr; grid-template-rows: 1.1fr 1fr auto; grid-template-areas: "spot spot" "video recent" "boards boards"; }
  .l-stack.v-port { grid-template-columns: 1.4fr auto 1fr; grid-template-rows: 1fr auto; grid-template-areas: "spot video recent" "boards boards boards"; }

  /* rooms: every room's number large; the call is a bar on top */
  .l-rooms.v-none { grid-template-columns: 1fr; grid-template-rows: auto 1fr; grid-template-areas: "spot" "boards"; }
  .l-rooms.v-land { grid-template-columns: 1fr auto; grid-template-rows: auto 1fr; grid-template-areas: "spot video" "boards boards"; }
  .l-rooms.v-port { grid-template-columns: 1fr auto; grid-template-rows: 2fr 7fr; grid-template-areas: "spot video" "boards video"; }
  .l-rooms .recent { display: none; }
  .l-rooms .boards { align-content: stretch; }
  .l-rooms .board, .l-wall .board, .l-barbottom .board { display: flex; flex-direction: column; padding: 16px 20px; }
  .l-rooms .b-head, .l-wall .b-head, .l-barbottom .b-head { font-size: 22px; margin-bottom: 12px; }
  .l-rooms .b-wait, .l-wall .b-wait, .l-barbottom .b-wait { font-size: 18px; }
  .l-rooms .b-rows, .l-wall .b-rows, .l-barbottom .b-rows { flex: 1; grid-auto-rows: 1fr; gap: 10px; }
  .l-rooms .b-row, .l-wall .b-row, .l-barbottom .b-row { justify-content: center; font-size: 17px; border-radius: 12px; }
  .l-rooms .b-num, .l-wall .b-num, .l-barbottom .b-num { font-size: clamp(30px, 3.6vw, 62px); }
  .l-rooms .b-doc, .l-wall .b-doc, .l-barbottom .b-doc { font-size: 14px; }
  .l-rooms.v-port .b-num { font-size: clamp(26px, 3vw, 52px); }

  /* focus: the number takes the screen, the latest calls sit under it as a row */
  .l-focus.v-none { grid-template-columns: 1fr; grid-template-rows: 1fr auto auto; grid-template-areas: "spot" "recent" "boards"; }
  .l-focus.v-land { grid-template-columns: 1fr auto; grid-template-rows: 1fr auto auto; grid-template-areas: "spot video" "recent recent" "boards boards"; }
  .l-focus.v-port { grid-template-columns: 1fr auto; grid-template-rows: 1fr auto auto; grid-template-areas: "spot video" "recent video" "boards boards"; }
  /* sized from the number's own box (like the classic look): the big number, the room and the labels always fit inside it, whatever else is on the screen */
  .l-focus .spot { container-type: size; }
  .l-focus .spot-num { font-size: min(calc(clamp(70px, min(24cqw, 34cqh), 380px) * var(--fs, 1)), 58cqh); }
  .l-focus .spot-counter { font-size: calc(clamp(28px, min(6cqw, 9cqh), 96px) * var(--cs, 1)); }
  .l-focus .spot-label, .l-focus .spot-arrow { font-size: clamp(14px, min(3cqw, 5cqh), 44px); }
  .l-focus .ring { width: min(760px, 90vh); height: min(760px, 90vh); }
  .l-focus:not(.v-none) .spot-num { font-size: min(calc(clamp(60px, min(14cqw, 30cqh), 280px) * var(--fs, 1)), 58cqh); }
  .l-focus:not(.v-none) .spot-arrow { display: none; }
  .l-focus:not(.v-none) .spot-counter { font-size: calc(clamp(26px, min(4cqw, 9cqh), 80px) * var(--cs, 1)); }
  .l-focus:not(.v-none) .ring { width: min(560px, 70vh); height: min(560px, 70vh); }
  .l-focus .recent { padding: 12px 16px; flex-direction: row; align-items: center; gap: 16px; }
  .l-focus .recent .section-title { white-space: nowrap; }
  .l-focus .recent ul { flex-direction: row; flex: 1; gap: 12px; }
  .l-focus .recent li { flex: 1; grid-template-columns: auto 1fr; gap: 4px 14px; padding: 8px 14px; min-width: 0; }
  .l-focus .r-time { display: none; }

  /* list: a big table of the latest calls, the current call and the video beside it */
  .l-list.v-none { grid-template-columns: 1.4fr 1fr; grid-template-rows: 1fr auto; grid-template-areas: "recent spot" "boards boards"; }
  .l-list.v-land { grid-template-columns: 1.4fr 1fr; grid-template-rows: auto 1fr auto; grid-template-areas: "recent spot" "recent video" "boards boards"; }
  .l-list.v-port { grid-template-columns: 1.3fr 1fr auto; grid-template-rows: 1fr auto; grid-template-areas: "recent spot video" "boards boards boards"; }
  .l-list .recent { padding: 24px; }
  .l-list .recent ul { gap: 12px; flex: 1; min-height: 0; }
  .l-list .recent li { grid-template-columns: auto 1fr auto; gap: 0 24px; padding: 8px 22px; flex: 1; min-height: 0; border-left-width: 6px; }
  .l-list .recent li { line-height: 1.15; }
  .l-list .r-num { font-size: calc(clamp(30px, min(4.4vw, 6vh), 72px) * var(--fs, 1)); }
  .l-list .r-counter { font-size: calc(clamp(20px, min(2.4vw, 3.6vh), 38px) * var(--cs, 1)); }
  .l-list .r-time { font-size: 20px; }
  .l-list .spot { padding: 16px 0; }
  .l-list .spot-num { font-size: calc(clamp(60px, min(10vw, 15vh), 180px) * var(--fs, 1)); }
  .l-list .spot-counter { font-size: calc(clamp(26px, min(3vw, 5vh), 52px) * var(--cs, 1)); }
  .l-list .spot-label, .l-list .spot-arrow { font-size: clamp(16px, 2vh, 26px); }
  .l-list .ring, .l-list .spot-dept { display: none; }
  .l-list.v-port .spot-num { font-size: calc(clamp(56px, min(7vw, 14vh), 140px) * var(--fs, 1)); }
  .l-list.v-port .r-counter { font-size: calc(clamp(20px, 1.9vw, 32px) * var(--cs, 1)); }

  /* video: the promo video as large as it fits; landscape = call bar below it, portrait = call and latest calls beside it */
  .l-video.v-land { grid-template-columns: 1fr; grid-template-rows: 1fr auto; grid-template-areas: "video" "spot"; }
  .l-video.v-port { grid-template-columns: auto 1fr; grid-template-rows: 2fr 3fr; grid-template-areas: "video spot" "video recent"; }
  .l-video.v-land .recent { display: none; }
  .l-video.v-port .spot { container-type: size; }
  .l-video.v-port .spot-num { font-size: min(calc(clamp(48px, min(14cqw, 34cqh), 200px) * var(--fs, 1)), 58cqh); }
  .l-video.v-port .spot-counter { font-size: calc(clamp(22px, min(4.4cqw, 11cqh), 56px) * var(--cs, 1)); }
  .l-video.v-port .spot-label, .l-video.v-port .spot-arrow { font-size: clamp(12px, min(2.2cqw, 7cqh), 26px); }
  .l-video.v-port .spot-dept { display: none; }
  .l-video.v-port .ring { display: none; }

  /* idle: no call for a while -> the promo video on the left half, the call and the latest calls on the right half (whatever the look and the video's shape) */
  .l-idle { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; grid-template-areas: "video spot" "video recent"; }
  .l-idle .vid-frame { box-shadow: 0 0 60px color-mix(in srgb, var(--accent) 25%, transparent); }
  .l-idle .spot { container-type: size; }
  .l-idle .spot-num { font-size: min(calc(clamp(48px, min(20cqw, 34cqh), 260px) * var(--fs, 1)), 58cqh); }
  .l-idle .spot-counter { font-size: calc(clamp(22px, min(5cqw, 11cqh), 64px) * var(--cs, 1)); }
  .l-idle .spot-label, .l-idle .spot-arrow { font-size: clamp(12px, min(2.6cqw, 7cqh), 30px); }
  .l-idle .spot-dept, .l-idle .ring { display: none; }

  /* the call as a wide bar: number, then where to go, side by side (rooms; video in landscape) */
  .l-rooms .spot, .l-barbottom .spot, .l-video.v-land .spot { flex-direction: row; flex-wrap: wrap; gap: 8px 28px; padding: 10px 24px; min-height: 0; }
  .l-rooms .ring, .l-barbottom .ring, .l-video.v-land .ring, .l-rooms .spot-dept, .l-barbottom .spot-dept, .l-video.v-land .spot-dept, .l-rooms .spot-arrow, .l-barbottom .spot-arrow, .l-video.v-land .spot-arrow { display: none; }
  .l-rooms .spot-num, .l-barbottom .spot-num, .l-video.v-land .spot-num { font-size: calc(clamp(64px, 8vw, 130px) * var(--fs, 1)); }
  .l-rooms .spot-counter, .l-barbottom .spot-counter, .l-video.v-land .spot-counter { font-size: calc(clamp(30px, 3.4vw, 54px) * var(--cs, 1)); }
  .l-rooms .spot-doc, .l-barbottom .spot-doc, .l-video.v-land .spot-doc { margin-top: 0; }
  .l-rooms .spot-label, .l-barbottom .spot-label, .l-video.v-land .spot-label { font-size: clamp(18px, 1.8vw, 26px); }
}
@media (max-width: 1100px) {
  .tv { height: auto; min-height: 100vh; }
  .body { display: flex; flex-direction: column; }
  .body > .spot { order: 1; } .body > .vid-frame { order: 2; align-self: center; } .body > .recent { order: 3; } .body > .boards { order: 4; }
  .spot { min-height: 420px; }
  .date { display: none; }
  /* phone / small window: nothing may be wider than the screen */
  .tv { grid-template-columns: minmax(0, 1fr); padding: 12px 12px 0; gap: 12px; }
  .tv-head { flex-wrap: wrap; gap: 6px 14px; }
  .brand { font-size: 16px; flex: 1 1 0; min-width: 0; flex-wrap: wrap; }
  .logo { height: 34px; }
  .clock { font-size: 28px; }
  .body > * { min-width: 0; }
  .body { gap: 12px; }
  .spot-num { font-size: calc(clamp(72px, 24vw, 150px) * var(--fs, 1)); }
  .spot-counter { font-size: calc(clamp(28px, 8vw, 48px) * var(--cs, 1)); }
  .ring { width: 300px; height: 300px; }
  .board { flex: 1 1 100%; min-width: 0; }
  .ticker { margin: 0 -12px; font-size: 15px; }
  .sound-banner { left: 12px; right: 12px; top: auto; bottom: 12px; border-radius: 16px; font-size: 15px; justify-content: center; flex-wrap: wrap; }
}
/* size of the queue numbers and room names = the layout's own size x the screen's choice (--fs). The call box keeps everything inside itself: the number may take up to
   58% of its height, the room name grows at half the rate (--cs) and wraps, and from "ใหญ่" the English lines go, from "ใหญ่มาก" the small captions go too */
.tv { --cs: calc(1 + (var(--fs, 1) - 1) * .5); }
.spot-num { font-size: clamp(110px, calc(15vw * var(--fs, 1)), calc(220px * var(--fs, 1))); }
.spot-counter { font-size: clamp(36px, calc(4.4vw * var(--cs, 1)), calc(64px * var(--cs, 1))); max-width: 96%; line-height: 1.15; text-wrap: balance; }
.l-classic .spot-num, .l-side .spot-num, .l-cinema .spot-num, .l-quad .spot-num, .l-triple .spot-num, .l-wall .spot-num, .l-duo .spot-num, .l-stack .spot-num { font-size: clamp(64px, min(calc(15cqw * var(--fs, 1)), min(calc(30cqh * var(--fs, 1)), 58cqh)), calc(220px * var(--fs, 1))); }
.l-classic .spot-counter, .l-side .spot-counter, .l-cinema .spot-counter, .l-quad .spot-counter, .l-triple .spot-counter, .l-wall .spot-counter, .l-duo .spot-counter, .l-stack .spot-counter { font-size: clamp(28px, min(calc(4.4cqw * var(--cs, 1)), calc(9.5cqh * var(--cs, 1))), calc(64px * var(--cs, 1))); }
.l-side .spot-num { font-size: clamp(80px, min(calc(22cqw * var(--fs, 1)), min(calc(30cqh * var(--fs, 1)), 58cqh)), calc(340px * var(--fs, 1))); }
.l-triple .spot-num, .l-duo .spot-num { font-size: clamp(80px, min(calc(24cqw * var(--fs, 1)), min(calc(34cqh * var(--fs, 1)), 58cqh)), calc(360px * var(--fs, 1))); }
.l-stack .spot-num { font-size: clamp(70px, min(calc(16cqw * var(--fs, 1)), min(calc(60cqh * var(--fs, 1)), 58cqh)), calc(300px * var(--fs, 1))); }
.tv.fs-l .spot-en, .tv.fs-l .spot-dept, .tv.fs-l .spot-label .en, .tv.fs-l .spot-arrow .en { display: none; }
.tv.fs-xl .spot-label, .tv.fs-xl .spot-arrow, .tv.fs-xl .spot-doc { display: none; }
.recent li { grid-template-columns: calc(110px * var(--fs, 1)) 1fr auto; gap: 8px; }
.r-num { font-size: calc(30px * var(--fs, 1)); line-height: 1.1; }
.r-counter { font-size: calc(21px * var(--cs, 1)); line-height: 1.2; }
.b-num { font-size: calc(24px * var(--fs, 1) * var(--bs, 1)); line-height: 1.15; }
/* the board's own captions grow with the numbers (the department line, "รอ N", the room names), at half the rate */
.b-head { font-size: calc(17px * var(--cs, 1) * var(--bs, 1)); }
.b-wait { font-size: calc(15px * var(--cs, 1) * var(--zw, 1) * var(--bs, 1)); }
.pct-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.pct-row label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
.pct-row .input { width: 96px; }
.b-row { font-size: calc(14px * var(--cs, 1) * var(--bs, 1)); }
.b-doc { font-size: calc(13px * var(--cs, 1) * var(--bs, 1)); }
@media (min-width: 1101px) {
  .l-rooms .b-head, .l-wall .b-head, .l-barbottom .b-head { font-size: calc(22px * var(--cs, 1) * var(--bs, 1)); }
  .l-rooms .b-wait, .l-wall .b-wait, .l-barbottom .b-wait { font-size: calc(18px * var(--cs, 1) * var(--zw, 1) * var(--bs, 1)); }
  .l-rooms .b-row, .l-wall .b-row, .l-barbottom .b-row { font-size: calc(17px * var(--cs, 1) * var(--bs, 1)); }
  .l-rooms .b-num, .l-wall .b-num, .l-barbottom .b-num { font-size: calc(clamp(30px, 3.6vw, 62px) * var(--fs, 1) * var(--bs, 1)); }
  .l-rooms.v-port .b-num { font-size: calc(clamp(26px, 3vw, 52px) * var(--fs, 1) * var(--bs, 1)); }
  .l-rooms .b-doc, .l-wall .b-doc, .l-barbottom .b-doc { font-size: calc(14px * var(--cs, 1) * var(--bs, 1)); }
}
.colors { gap: 14px; margin-top: 8px; }
.colors label { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; }
.colors input[type=color] { width: 44px; height: 30px; padding: 0; border: 1px solid var(--line-strong); border-radius: 6px; background: none; cursor: pointer; }

/* ---- the Qdee looks (screen colour sets qclean / qfilled / qboard / qcream / qnight): calm panels, no glow, no spinning ring, one colour ---- */
.qlook .glass { box-shadow: none; border-radius: 16px; background: var(--panel); border: 1.5px solid var(--line); }
.qlook .ring { display: none; }
.qlook .spot { animation: none; background: var(--panel); border: 3px solid var(--accent); }
.qlook .spot-num, .qlook .r-num { color: var(--accent); font-family: var(--display, var(--mono)); }
.qlook .spot-doc, .qlook .b-wait { color: var(--accent); }
.qlook .clock { color: var(--text); font-family: var(--display, var(--mono)); }
.qlook .recent li { border-left: 0; background: var(--tint); }
.qlook .board { border-top: 0; }
.qlook .b-head .b-name { color: var(--text); }
.qlook .b-row.on { background: var(--accent); color: var(--on-accent, #fff); }
.qlook .b-row.on .muted, .qlook .b-row.on .b-num, .qlook .b-row.on .b-doc { color: var(--on-accent, #fff); }
.qlook .ticker { background: var(--panel); border-top: 1.5px solid var(--line); }
.qlook.theme-light .spot-num, .qlook.theme-light .r-num, .qlook.theme-light .spot-doc, .qlook.theme-light .b-wait { color: var(--accent); }
/* A clean: the header in the hospital colour */
.look-clean .tv-head, .look-filled .tv-head { margin: -20px -24px 0; padding: 14px 24px; }
.look-clean .tv-head { background: var(--accent); color: var(--on-accent, #fff); }
.look-clean .tv-head .brand, .look-clean .tv-head .bt-th, .look-clean .tv-head .bt-th b, .look-clean .tv-head .qdot, .look-clean .tv-head .en-line, .look-clean .tv-head .muted, .look-clean .tv-head .date, .look-clean .tv-head .clock, .look-clean .tv-head .gear, .look-clean .tv-head .bt-en { color: var(--on-accent, #fff); }
/* B filled: the call box is the hospital colour, the number white */
.look-filled .tv-head { background: var(--panel); border-bottom: 3px solid var(--accent); }
.look-filled .spot { background: var(--accent); border-color: var(--accent); }
.look-filled .spot, .look-filled .spot .muted, .look-filled .spot-num, .look-filled .spot-label, .look-filled .spot-arrow, .look-filled .spot-en, .look-filled .spot-doc, .look-filled .spot-dept { color: var(--on-accent, #fff); }
/* C airport board: yellow on black, printer-style numbers */
.look-board .spot-num, .look-board .r-num, .look-board .b-num, .look-board .clock { font-family: ui-monospace, 'Consolas', var(--mono), monospace; letter-spacing: .04em; }
.look-board .tv-head { border-bottom: 3px solid var(--accent); padding-bottom: 10px; }
.look-board .b-num { color: var(--accent); }
.look-board .b-row.on .b-num { color: var(--on-accent); }
/* D cream: the call sits in an organic shape tinted with the hospital colour */
.look-cream .spot { border: 0; background: color-mix(in srgb, var(--accent) 26%, var(--panel)); border-radius: 46% 54% 52% 48% / 52% 46% 54% 48%; }
.look-cream .spot-num { color: var(--text); }
.look-cream .tv-head { border-bottom: 3px solid var(--text); padding-bottom: 10px; }
/* H night: like A on navy */
.look-night .tv-head { border-bottom: 1.5px solid var(--line); padding-bottom: 10px; }

/* ---- the new arrangements: split (E), bank (F), deptcards (G) ---- */
@media (min-width: 1101px) {
  .l-split.v-none { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr; grid-template-areas: "spot recent"; }
  .l-split.v-land { grid-template-columns: 1fr 1fr; grid-template-rows: auto 1fr; grid-template-areas: "spot video" "spot recent"; }
  .l-split.v-port { grid-template-columns: 1fr auto 1fr; grid-template-rows: 1fr; grid-template-areas: "spot video recent"; }
  .l-bank.v-none { grid-template-columns: 1fr; grid-template-rows: 1fr; grid-template-areas: "recent"; }
  .l-bank.v-land, .l-bank.v-port { grid-template-columns: 1.5fr auto; grid-template-rows: 1fr; grid-template-areas: "recent video"; }
  .l-deptcards.v-none { grid-template-columns: 1fr; grid-template-rows: 1fr; grid-template-areas: "boards"; }
  .l-deptcards.v-land, .l-deptcards.v-port { grid-template-columns: 2.4fr auto; grid-template-rows: 1fr; grid-template-areas: "boards video"; }
}
.l-split .boards, .l-bank .boards, .l-bank .spot, .l-deptcards .spot, .l-deptcards .recent { display: none; }
/* split: the left half is the hospital colour with the number in white */
.l-split .spot { container-type: size; background: var(--accent); border-color: var(--accent); border-radius: 18px; }
.l-split .spot, .l-split .spot .muted, .l-split .spot-num, .l-split .spot-label, .l-split .spot-arrow, .l-split .spot-en, .l-split .spot-doc, .l-split .spot-dept { color: var(--on-accent, #fff) !important; }
.l-split .ring { display: none; }
.l-split .spot-num { font-size: min(calc(clamp(90px, min(26cqw, 34cqh), 420px) * var(--fs, 1)), 58cqh); }
.l-split .spot-counter { font-size: calc(clamp(30px, min(6cqw, 9cqh), 90px) * var(--cs, 1)); }
.l-split .recent ul { flex: 1; }
.l-split .recent li { flex: 1; padding: 10px 22px; border-left: 0; grid-template-columns: auto minmax(0, 1fr) auto; gap: 0 28px; }
.l-split .r-num { font-size: calc(clamp(34px, min(4.4vw, 7vh), 80px) * var(--fs, 1)); }
.l-split .r-counter { font-size: calc(clamp(20px, min(2.4vw, 3.8vh), 40px) * var(--cs, 1)); }
/* bank: the latest calls as big table rows, the newest in the hospital colour */
.l-bank .recent { padding: 22px 26px; }
.l-bank .recent ul { flex: 1; gap: 12px; }
.l-bank .recent li { flex: 1; grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr) auto; padding: 8px 28px; border-left: 0; background: var(--panel); border: 1.5px solid var(--line); }
.l-bank .recent li:first-child { background: var(--accent); border-color: var(--accent); }
.l-bank .recent li:first-child, .l-bank .recent li:first-child .r-num, .l-bank .recent li:first-child .muted, .l-bank .recent li:first-child .en-line { color: var(--on-accent, #fff); }
.l-bank .r-num { font-size: calc(clamp(36px, min(5vw, 8vh), 96px) * var(--fs, 1)); }
.l-bank .recent li:first-child .r-num { font-size: calc(clamp(44px, min(6.4vw, 10vh), 130px) * var(--fs, 1)); }
.l-bank .r-counter { font-size: calc(clamp(22px, min(2.8vw, 4.4vh), 50px) * var(--cs, 1)); }
.l-bank .r-time { font-size: clamp(18px, 1.6vw, 28px); }
/* deptcards: one card per department, the latest call large on it */
.l-deptcards .boards { align-content: stretch; }
.l-deptcards .board { display: flex; flex-direction: column; border-top: 0; padding: 0; overflow: hidden; }
.l-deptcards .b-head { background: var(--c); color: #0b1720; padding: 12px 18px; margin: 0; font-size: calc(clamp(20px, 1.8vw, 32px) * var(--cs, 1)); }
.l-deptcards .b-head .b-wait, .l-deptcards .b-head .en-line, .l-deptcards .b-head .mono { color: #0b1720; } /* the department colours are bright: dark text reads on all of them */
.l-deptcards .b-big { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; text-align: center; padding: 12px; container-type: size; min-height: 0; }
.l-deptcards .b-big small { font-size: clamp(16px, 1.6vw, 26px); color: var(--muted); }
.l-deptcards .b-big b { font-family: var(--display, var(--mono)); font-size: min(calc(clamp(60px, min(18cqw, 40cqh), 260px) * var(--fs, 1)), 50cqh); line-height: 1; color: color-mix(in srgb, var(--c) 60%, var(--text)); }
.l-deptcards .b-big span { font-size: calc(clamp(22px, min(5cqw, 9cqh), 56px) * var(--cs, 1)); font-weight: 700; }
.l-deptcards .b-rows { padding: 10px 14px 14px; border-top: 1.5px solid var(--line); }
.b-big { display: none; }
.l-deptcards .b-big { display: flex; }
/* the English lines (NOW CALLING / PLEASE PROCEED TO / room / department) on a spot filled with the accent colour take the colour of that text, not the grey of a plain page */
.look-filled .spot :is(.en, .en-line, small), .l-split .spot :is(.en, .en-line, small) { color: var(--on-accent, #fff) !important; opacity: .92; }
</style>
