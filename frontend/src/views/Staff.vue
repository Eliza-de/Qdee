<script setup>
import LangFlag from '../components/LangFlag.vue'
import { ref, reactive, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { askConfirm } from '../confirm.js'
import { useRoute } from 'vue-router'
import { searchTickets, vnMatches } from '../hn.js'
import { api, socket, features, loadFeatures, staffKey, me, can, canDept, loadMe, signIn, signOut, changePassword, STATUS, fmtTime, roomLabel, loadRoomNames, zonesFor, zoneVisible } from '../api.js'
import { appUrl, config } from '../config.js'
const manualUrl = () => (config.apiUrl || '').replace(/\/$/, '') + '/manual'

// /staff/GEN/5 = this screen belongs to room 5 of General Medicine: no pickers, nothing to choose wrong
const route = useRoute()
const lockedRoom = route.params.dept ? { dept: String(route.params.dept).toUpperCase(), room: Number(route.params.room) } : null

const authed = ref(!!staffKey())
const username = ref('')
const password = ref('')
const pwInput = ref(null)
// Enter in the user name moves down to the password (a filled-in password, e.g. by the browser, signs in at once)
const userEnter = (e) => { if (!password.value) { e.preventDefault(); pwInput.value?.focus() } }
// password form: forced on first sign-in, or opened from the account menu
const showPw = ref(false)
const pw = ref({ old: '', next: '', again: '' })
const mustChange = computed(() => authed.value && !!me.user?.mustChangePassword)
const err = ref('')
const depts = ref([])
const deptId = ref(lockedRoom?.dept || localStorage.getItem('staffDept') || 'GEN')
const counter = ref(lockedRoom ? '' : localStorage.getItem('staffCounter') || '')
const queue = ref({ waiting: [], serving: [] })
// a switch that reloads the page (lock the room / pick rooms by hand) keeps the settings open, so the next switch is one click, not two
const KEEP_OPEN = 'qdee.keepSettings'
const keepOpen = (() => { try { const v = sessionStorage.getItem(KEEP_OPEN) === '1'; sessionStorage.removeItem(KEEP_OPEN); return v } catch { return false } })()
const openTodayPop = ref(false) // the open / close rooms of today are in a pop-up (many rooms would take the page)
const showSettings = ref(keepOpen) // the room / zone / language pickers stay folded away until asked for (opened by itself while no room is chosen)
const settingsOpen = computed(() => showSettings.value || (!lockedRoom && !counter.value))
const langLabel = computed(() => LANGS.find(l => l.id === callLang.value)?.label || '')
// the settings (mode, sort, account, room, language, rooms open today) are one panel: a click on anything else folds it
function foldSettings (e) { if (showSettings.value && !e.target.closest?.('.setwrap, .ot-pop')) showSettings.value = false }
// the top of the page (shortcuts, account, room / settings bar) stays in view; the lists below follow its height
const pinEl = ref(null)
const pinH = ref(0)
let pinObs = null
onMounted(() => { if (typeof ResizeObserver !== 'undefined') { pinObs = new ResizeObserver(() => { pinH.value = pinEl.value ? Math.round(pinEl.value.getBoundingClientRect().height) : 0 }); watch(pinEl, (el, old) => { if (old) pinObs.unobserve(old); if (el) pinObs.observe(el) }, { immediate: true }) } })
onUnmounted(() => pinObs?.disconnect())
onMounted(() => document.addEventListener('click', foldSettings))
onUnmounted(() => document.removeEventListener('click', foldSettings))
const transferTo = ref('')
const toast = ref('')
const busy = ref(false)
// doctor sitting in this room today (exam departments only)
const doctors = ref([])
const assignments = ref({})
const loadDoctors = async () => { [doctors.value, assignments.value] = await Promise.all([api.doctors(), api.assignments()]) }
// language of the call-out on the TV: Thai, English, or Thai then English (remembered on this machine)
const LANGS = [{ id: 'th', label: 'ไทย' }, { id: 'en', label: 'English' }, { id: 'both', label: 'ไทย + EN' }]
const callLang = ref(['th', 'en', 'both'].includes(localStorage.getItem('callLang')) ? localStorage.getItem('callLang') : 'th')
watch(callLang, (v) => { try { localStorage.setItem('callLang', v) } catch { /* not remembered */ } })
const showRoute = ref(false)
const picked = ref([])
// patient groups / zones (ประกันสังคม, เงินสด…, A B C): the exam room picks them when sending the patient on to the cashier / pharmacy
const routingCfg = ref({ groups: [], zones: [], departmentZone: {}, counterZone: {}, counterGroup: {}, areas: {}, map: [] })
const loadRouting = async () => { loadRoomNames(); try { routingCfg.value = await api.queueRouting() } catch { /* the old behaviour: no groups */ } }
// show only one patient group (all the zones tied to it) or one zone: rooms and the waiting list follow (remembered on this machine)
const fZone = ref(localStorage.getItem('staffZone') || '')
watch(fZone, (v) => { try { localStorage.setItem('staffZone', v) } catch { /* not remembered */ } })
// a remembered zone that belongs to the other kind (a floor of medical records / an exam zone) does not filter this department
const effZone = computed(() => (zoneChoices.value.some(z => z.id === fZone.value) ? fZone.value : ''))
const allowedZones = computed(() => zonesFor(routingCfg.value, [], effZone.value ? [effZone.value] : []))
// cashier / pharmacy / lab / x-ray: pick the service area (the floor or point) this screen calls for; rooms and the waiting list follow (remembered per department)
const fAreas = ref((() => { try { return JSON.parse(localStorage.getItem('staffAreas') || '{}') } catch { return {} } })())
watch(fAreas, (v) => { try { localStorage.setItem('staffAreas', JSON.stringify(v)) } catch { /* not remembered */ } }, { deep: true })
const deptAreas = computed(() => (deptId.value === 'SCR' ? [] : routingCfg.value.areas?.[deptId.value] || [])) // history-taking points are always shown in every area
const fArea = computed({
  get: () => (deptAreas.value.some(a => a.id === fAreas.value[deptId.value]) ? fAreas.value[deptId.value] : ''),
  set: (v) => { fAreas.value = { ...fAreas.value, [deptId.value]: v } }
})
// the area a ticket is sent to in this department (same rule as the server: the zone x group entry, a group-less entry as the fallback)
function areaOfTicket (t) {
  const entries = routingCfg.value.map.filter(m => m.zone === t.zone && m.areas?.[deptId.value])
  const best = entries.find(m => m.group && m.group === t.group) || entries.find(m => !m.group)
  return best?.areas[deptId.value] || ''
}
// medical records: a floor picked on this page shows that floor's tickets only (a ticket without a floor is no floor's)
const zoneShows = (t) => (deptId.value === 'REG' && effZone.value ? t.zone === effZone.value : zoneVisible(allowedZones.value, t.zone))
// The lists of calls ALREADY made (served now, called, skipped, search) follow the same floor / service area / patient group as the waiting list,
// otherwise the cashier of floor 1 sees the people floor 2 has called. The area is the one picked above, else the area of the room on this page;
// a called ticket is placed by the room that called it. A ticket without a group (or a room without one) is not held back.
const roomAreaId = computed(() => (counter.value ? deptAreas.value.find(a => a.counters.includes(counter.value))?.id || '' : ''))
const roomGroupId = computed(() => (counter.value ? routingCfg.value.counterGroup?.[deptId.value]?.[counter.value] || '' : ''))
const listArea = computed(() => fArea.value || roomAreaId.value)
const areaOfCalled = (t) => (t.counter && deptAreas.value.find(a => a.counters.includes(t.counter))?.id) || areaOfTicket(t)
const listShows = (t) => zoneShows(t) &&
  (!listArea.value || !deptAreas.value.length || areaOfCalled(t) === listArea.value) &&
  (!roomGroupId.value || !t.group || t.group === roomGroupId.value)
// On a zone tab a room remembered from another zone / group must not decide what this zone's list shows (its tickets would all be "not for this room" and vanish)
const queueCounter = computed(() => (!lockedRoom && roomTab.value === 'zone' && activeZone.value && counter.value && !roomInZone(activeZone.value, deptId.value, counter.value) ? '' : counter.value))
// the waiting list shows what the chosen room can call (its floor / zone / group / area); the rest only when asked for
const showAllWaiting = ref(false)
const hiddenWaiting = computed(() => (queue.value.waiting || []).filter(t => zoneShows(t) && t.eligible === false).length)
const waitingShown = computed(() => (queue.value.waiting || []).filter(t => zoneShows(t) && (showAllWaiting.value || !queueCounter.value || t.eligible !== false) && (!fArea.value || areaOfTicket(t) === fArea.value)))
// medical records (REG) has its own zones (floors) and no patient groups; every other department uses the ordinary zones
const examZones = computed(() => routingCfg.value.zones.filter(z => z.kind !== 'reg'))
// cashier / pharmacy / lab / x-ray pick a service area, so they are not asked for a zone as well (patient groups are not a filter any more)
const zoneChoices = computed(() => (deptAreas.value.length ? [] : deptId.value === 'REG' ? routingCfg.value.zones.filter(z => z.kind === 'reg') : examZones.value))
const pickGroup = ref('')
const pickZone = ref('')
const groupOfRoom = (deptCode, name) => routingCfg.value.groups.find(g => g.id === routingCfg.value.counterGroup?.[deptCode]?.[name])?.name || ''
// the room name without the floor / group it starts with (they are shown on their own)
function roomText (r) {
  let t = r.name
  if (r.floor && t.startsWith(r.floor + ' ')) t = t.slice(r.floor.length + 1)
  if (r.group && t.startsWith(r.group + ' ')) t = t.slice(r.group.length + 1)
  return roomLabel(t) // a room made by zone starts with its zone's name too
}
const zoneOfRoom = (deptCode, name) => routingCfg.value.counterZone?.[deptCode]?.[name] || ''
// every zone a room serves (a room may serve several)
const zonesOfRoom = (deptCode, name) => { const m = routingCfg.value.counterZones?.[deptCode]?.[name]; return m?.length ? m : (zoneOfRoom(deptCode, name) ? [zoneOfRoom(deptCode, name)] : []) }
// pick the patient group first, then what to work in: a zone (its exam + procedure rooms), or cashier / pharmacy / lab / x-ray (by floor, as before)
const FIXED_AREA_DEPTS = ['FIN', 'PHA', 'LAB', 'XRY', 'SCR'] // grouped into service areas (floors), picked with the department picker as before (SCR = history taking / blood pressure points)
const SERVICE_TABS = [{ id: 'FIN', label: 'การเงิน' }, { id: 'PHA', label: 'ห้องยา' }, { id: 'LAB', label: 'แล็บ' }, { id: 'XRY', label: 'เอกซเรย์' }, { id: 'SCR', label: 'ซักประวัติ' }]
const store_ = (k, d = '') => { try { return localStorage.getItem(k) || d } catch { return d } }
const selGroup = ref(store_('staffGroup'))
const roomTab = ref(store_('staffTab', 'zone')) // 'zone' | 'FIN' | 'PHA' | 'LAB' | 'XRY' | 'other' (the other departments, e.g. medical records)
const byZone = ref(store_('staffByZone'))
watch([selGroup, roomTab, byZone], () => { if (lockedRoom) { try { localStorage.setItem('staffByZone', byZone.value) } catch { /* not remembered */ } return } /* a locked room's page leaves the tab of the "pick" way alone */ try { localStorage.setItem('staffGroup', selGroup.value); localStorage.setItem('staffTab', roomTab.value); localStorage.setItem('staffByZone', byZone.value) } catch { /* not remembered */ } })
const groupList = computed(() => routingCfg.value.groups.filter(g => g.id))
const curGroup = computed(() => (lockedRoom ? null : groupList.value.find(g => g.id === selGroup.value) || groupList.value[0] || null)) // a locked room is not narrowed by the group picked in the "pick" way
// the zones that serve the chosen group (a zone not tied to any group serves all)
const zoneTabs = computed(() => examZones.value.filter(z => z.id && (!curGroup.value || !z.groups?.length || z.groups.includes(curGroup.value.id))))
const activeZone = computed(() => (roomTab.value === 'zone' ? zoneTabs.value.find(z => z.id === byZone.value) || zoneTabs.value[0] || null : null))
// a room is in a zone when it is set to it, or has no zone but is of a patient group the zone serves
const roomInZone = (z, deptCode, name) => {
  const set = zonesOfRoom(deptCode, name)
  return set.length ? set.includes(z.id) : !!z.groups?.length && z.groups.includes(routingCfg.value.counterGroup?.[deptCode]?.[name])
}
// only exam / procedure… rooms (every kind of room that is not medical records or a cashier / pharmacy / lab / x-ray point), of the chosen group
const zoneRooms = computed(() => {
  const z = activeZone.value
  if (!z) return []
  return visibleDepts.value.filter(d => d.id !== 'REG' && !FIXED_AREA_DEPTS.includes(d.id)).flatMap(d => d.counters
    .filter(c => roomInZone(z, d.id, c) && (zonesOfRoom(d.id, c).length || !curGroup.value || !routingCfg.value.counterGroup?.[d.id]?.[c] || routingCfg.value.counterGroup[d.id][c] === curGroup.value.id)) // a room ticked to the zone is always offered, whatever its group
    .map(c => ({ d, name: c, group: groupOfRoom(d.id, c), ticket: d.id === deptId.value ? queue.value.serving.find(t => t.counter === c) : null })))
})
async function pickRoom (r) {
  if (deptId.value !== r.d.id) { deptId.value = r.d.id; await nextTick() } // the department follows the room; its watcher resets the room first
  counter.value = r.name
  fZone.value = activeZone.value?.id || ''
}
function pickTab (id) {
  roomTab.value = id
  if (FIXED_AREA_DEPTS.includes(id) && visibleDepts.value.some(d => d.id === id)) deptId.value = id
  if (id === 'zone' && activeZone.value) fZone.value = activeZone.value.id
}
function pickZoneTab (id) { byZone.value = id; fZone.value = id }
const floorOf = (deptCode, name) => routingCfg.value.areas[deptCode]?.find(a => a.counters.includes(name))?.floor || ''
// this department has service areas: tickets without a zone / group cannot be called there
const hasRules = computed(() => !!routingCfg.value.areas[deptId.value]?.length)
// the exam room must choose what the destination table needs (the zone usually comes from the department itself)
const needZone = computed(() => routingCfg.value.map.length > 0)
const needGroup = computed(() => routingCfg.value.map.some(m => m.group))
// the groups a zone serves (all when it is not tied to any)
const groupChoices = (zoneId) => { const z = routingCfg.value.zones.find(x => x.id === zoneId); return z?.groups?.length ? routingCfg.value.groups.filter(g => z.groups.includes(g.id)) : routingCfg.value.groups }
// the zone says it (a zone belongs to its patient group); the group is shown only for a ticket that has no zone yet
const routeTags = (t) => t.zoneName || t.groupName || ''
const editRoute = ref({}) // ticket id -> { group, zone } being chosen for a ticket that has none yet
function chooseRoute (t, key, value) {
  const e = (editRoute.value[t.id] = { group: t.group || '', zone: t.zone || '', ...editRoute.value[t.id], [key]: value })
  if (e.group && e.zone) run(() => api.setRoute(t.id, { group: e.group, zone: e.zone }), `ตั้งกลุ่ม/โซนของ ${t.number} แล้ว`)
}

// a user limited to some departments only sees those
const visibleDepts = computed(() => depts.value.filter(d => canDept(d.id) && (d.id !== 'SCR' || features.screening))) // the screening point only while it is switched on
// history taking / blood pressure: the visits still waiting for the exam room that this point may call, and the ones called and not finished
const scr = ref({ rows: [], calling: [], hidden: null })
const scrSearch = ref('')
const scrRows = computed(() => { const q = scrSearch.value.trim().toLowerCase(); const rows = scr.value.rows.filter(zoneShows); return q ? rows.filter(t => (t.number + ' ' + (t.hn || '') + ' ' + (t.patientName || '')).toLowerCase().includes(q)) : rows })
const scrCall = (t, room = counter.value) => (room ? run(() => api.screenCall(t.id, room, callLang.value), `เรียก ${t.number} ซักประวัติที่ ${roomLabel(room)} แล้ว`) : notify('เลือกจุดซักประวัติก่อน'))
// like the other departments: on a machine that picks the room each time, every row has its own room drop-down and the call button comes with it
const scrCallIn = async (t) => {
  const o = roomOptions.value.find(x => x.key === rowRoom.value[t.id])
  if (!o) return
  counter.value = o.name
  await scrCall(t, o.name)
  delete rowRoom.value[t.id]
}
const scrSkip = (t) => run(() => api.screenSkip(t.id), `${t.number} ข้ามซักประวัติแล้ว เข้ารายการห้องตรวจ`)
const scrDone = (t, done = true) => run(() => api.screenDone(t.id, done), done ? `${t.number} ซักประวัติเสร็จแล้ว` : `ยกเลิกการเรียก ${t.number} แล้ว`)
const dept = computed(() => depts.value.find(d => d.id === deptId.value))
// a desk shared by two floors shows only the queue of the floor chosen (X is never mixed with R)
const mine = computed(() => queue.value.serving.find(t => t.counter === counter.value && (deptId.value !== 'REG' || !effZone.value || t.zone === effZone.value)))
// the exam room (first step of a visit) decides the extra steps: blood draw / dental / X-ray
const needsRoute = computed(() => dept.value?.entry && mine.value && mine.value.stepIndex === 0)
const roomDoctorId = computed(() => assignments.value[deptId.value]?.[counter.value] || '')
const doctorOptions = computed(() => doctors.value.filter(d => d.active && (!d.deptIds.length || d.deptIds.includes(deptId.value))))
const addonOptions = computed(() => depts.value.filter(d => d.addon && d.id !== deptId.value))
const nextName = computed(() => {
  const names = picked.value.map(id => depts.value.find(d => d.id === id)?.name).filter(Boolean)
  return [...names, 'การเงิน', 'ห้องยา'].join(' → ')
})

async function login () {
  err.value = ''
  try {
    await signIn(username.value, password.value)
    password.value = ''
    authed.value = true
    if (!me.user.mustChangePassword) init()
  } catch (e) { err.value = e.message }
}

async function savePassword () {
  err.value = ''
  if (pw.value.next !== pw.value.again) { err.value = 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน'; return }
  try {
    await changePassword(pw.value.old, pw.value.next)
    pw.value = { old: '', next: '', again: '' }
    showPw.value = false
    notify('เปลี่ยนรหัสผ่านแล้ว')
    init()
  } catch (e) { err.value = e.message }
}

const ROOM_KEY = 'staffRoom'
function savedRoom () { try { const r = JSON.parse(localStorage.getItem(ROOM_KEY) || 'null'); return r && r.dept && r.room ? r : null } catch { return null } }
function rememberRoom (r) { try { localStorage.setItem(ROOM_KEY, JSON.stringify({ dept: r.dept, room: r.room })) } catch { /* private mode: just not remembered */ } }
function forgetRoom () { try { localStorage.removeItem(ROOM_KEY) } catch { /* nothing to forget */ } }

async function logout () {
  await signOut()
  authed.value = false
  username.value = ''
  window.location.href = appUrl('patient', '/') // back to the home page
}

// One request at a time: every change anywhere sends "staff:update", and several requests in flight could come back out of order (an older answer, or
// one for the room / zone shown before, overwrote the newer one and the list stayed wrong until the mode was switched). Asked again while one runs = one
// more round after it; an answer for other choices than those on screen now is dropped and fetched again.
const queueArgs = () => [deptId.value, queueCounter.value, roomTab.value === 'zone' ? (activeZone.value?.id || '') : '']
let refreshLoop = null
let refreshAgain = false
function refresh () {
  if (!authed.value) return Promise.resolve()
  refreshAgain = true
  refreshLoop ??= (async () => {
    try {
      while (refreshAgain && authed.value) {
        refreshAgain = false
        const args = queueArgs()
        try {
          const r = await api.staffQueue(...args)
          if (args.join('|') === queueArgs().join('|')) queue.value = r
          else refreshAgain = true
          if (deptId.value === 'PHA' && features.pharmacyReceive) { try { recv.value = (await api.pharmacyReceived()).rows } catch { /* the list stays */ } }
          if (deptId.value === 'FIN' && features.pharmacyPrep) { try { prepLists.value = await api.pharmacyPreparing(deptId.value) } catch { /* the list stays */ } }
          if (features.nurseHold && dept.value?.entry) { try { hold.value = await api.staffHold(deptId.value) } catch { /* the list stays */ } }
          if (deptId.value === 'PHA' && features.drugCheck) { try { prepL.value = (await api.drugPrep()).prep } catch { /* the list stays */ } }
          if (deptId.value === 'SCR' && features.screening) { try { scr.value = await api.screening(counter.value) } catch { /* the list stays */ } }
        } catch (e) {
          if (!staffKey()) authed.value = false // session expired or revoked -> back to the sign-in form
        }
      }
    } finally { refreshLoop = null }
  })()
  return refreshLoop
}
// the server's "something changed" comes in bursts (a call = called + serving + the next step): one request for a burst
let updateTimer
const refreshSoon = () => { clearTimeout(updateTimer); updateTimer = setTimeout(refresh, 150) }

const loadDepts = async () => { depts.value = await api.departments(); loadRouting() }

async function init () {
  const [, deps] = await Promise.all([loadMe(), api.departments().catch(() => [])]) // one round trip, not two
  if (!me.user) { authed.value = false; return }
  if (me.user.mustChangePassword) return
  depts.value = deps.length ? deps : await api.departments()
  loadFeatures()
  loadRouting()
  // this machine remembers its room (chosen once at 🔗 ลิงก์ประจำห้อง) until someone presses "เปลี่ยนห้อง"
  if (switching.value) return // the person already pressed to change the way/room: don't write the old choice back over theirs
  if (lockedRoom) roomTab.value = dept.value?.entry ? 'zone' : FIXED_AREA_DEPTS.includes(deptId.value) ? deptId.value : 'other' // what this room is: decides whether the list follows a zone
  if (lockedRoom) { rememberRoom(lockedRoom); try { localStorage.setItem(MODE_KEY, 'fixed') } catch { /* not remembered */ } }
  else {
    const saved = savedRoom()
    if (staffMode.value === 'fixed' && saved && canDept(saved.dept) && depts.value.find(d => d.id === saved.dept)?.counters[saved.room - 1]) {
      window.location.replace(appUrl('staff', `/staff/${saved.dept}/${saved.room}`))
      return
    }
    if (saved && staffMode.value === 'fixed') forgetRoom() // that room no longer exists, or this account may not use it
  }
  if (!lockedRoom && (!canDept(deptId.value) || !dept.value)) deptId.value = visibleDepts.value[0]?.id || deptId.value // the remembered department may be gone
  if (lockedRoom) counter.value = dept.value?.counters[lockedRoom.room - 1] || ''
  else if (!dept.value?.counters.includes(counter.value)) counter.value = dept.value?.counters[0] || ''
  socket.emit('staff:join', staffKey())
  loadDoctors()
  refresh()
}

watch(deptId, (v) => {
  if (lockedRoom) return
  localStorage.setItem('staffDept', v)
  counter.value = dept.value?.counters[0] || ''
  refresh()
})
watch(queueCounter, () => refresh())
watch(counter, (v) => { if (!lockedRoom) localStorage.setItem('staffCounter', v); refresh() })
watch(() => (roomTab.value === 'zone' ? activeZone.value?.id : ''), () => refresh()) // another zone: its queue, called and skipped lists

onMounted(() => { socket.on('staff:update', refreshSoon); socket.on('departments:update', loadDepts); socket.on('assignments:update', loadDoctors); socket.on('doctors:update', loadDoctors); if (authed.value) init() })
onUnmounted(() => { socket.off('staff:update', refreshSoon); clearTimeout(updateTimer); socket.off('departments:update', loadDepts); socket.off('assignments:update', loadDoctors); socket.off('doctors:update', loadDoctors) })

function notify (msg) { toast.value = msg; setTimeout(() => (toast.value = ''), 2500) }

async function run (fn, msg) {
  busy.value = true
  try { const r = await fn(); if (msg) notify(typeof msg === 'function' ? msg(r) : msg); await refresh() } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

const setDoctor = (id) => run(async () => { assignments.value = await api.assignDoctor(deptId.value, counter.value, id) }, id ? 'กำหนดแพทย์ประจำห้องแล้ว' : 'ปล่อยห้องว่างแล้ว')

// no argument = next in line (Space); with a waiting ticket = the one the staff picked from the list
function callNext (ticket, merge = false) {
  if (ticket && !ticket.id) ticket = null // a click event, not a ticket
  const p = run(() => api.callNext(deptId.value, counter.value, ticket?.id, callLang.value, merge === true), r => r ? `เรียกคิว ${r.number} แล้ว${r.mergedCount ? ` (รวมอีก ${r.mergedCount} คิว)` : ''}` : 'ไม่มีคิวรอ')
  if (widget && autoFold.value) p.then(() => setCollapsed(true))
  return p
}

// ---- the compact call window (the desktop program mediq-call.ps1 opens this page as /staff?widget=1): folded it is a small always-on-top icon that shows
// how many queues are waiting and blinks; a click opens it, "พับเก็บ" folds it again. The program on this PC (127.0.0.1) moves and resizes the window.
const widget = new URLSearchParams(location.search).get('widget') === '1'
const agentPort = ref(0)
const collapsed = ref(false)
const autoFold = ref(localStorage.getItem('widgetAutoFold') === '1')
watch(autoFold, v => localStorage.setItem('widgetAutoFold', v ? '1' : '0'))
async function agent (path, method = 'GET') {
  for (const p of agentPort.value ? [agentPort.value] : [47641, 47642, 47643, 47644]) {
    try { const r = await fetch(`http://127.0.0.1:${p}${path}`, { method }); if (r.ok) { agentPort.value = p; return await r.json() } } catch { /* the next port */ }
  }
  agentPort.value = 0
  return null
}
async function syncWidget () {
  const s = await agent('/state')
  if (s) collapsed.value = !!s.collapsed
  document.title = `Qdee Call · ${waitingShown.value.length} รอ` // the program finds its window by this title
}
// inside the Qdee program (Electron) "fold" puts the call window away and the small pill stays; with the old PowerShell window it folds the window itself
const nextTicketNo = computed(() => waitingShown.value[0]?.number || '')
const inApp = !!window.mediq?.hideCallWindow
async function setCollapsed (v) {
  if (inApp) { if (v) window.mediq.hideCallWindow(); return }
  const s = await agent(v ? '/collapse' : '/expand', 'POST'); if (s) collapsed.value = v
}
// the pill shows how many queues wait (–  when nobody has signed in)
watch([() => waitingShown.value.length, nextTicketNo, authed], () => window.mediq?.queueCount?.(authed.value && me.user ? waitingShown.value.length : -1, nextTicketNo.value), { immediate: true })
let widgetTimer
onMounted(() => { if (!widget) return; syncWidget(); widgetTimer = setInterval(syncWidget, 1500) })
onUnmounted(() => clearInterval(widgetTimer))
const flashing = ref(false) // a new queue has just arrived
let flashTimer
watch(() => waitingShown.value.length, (n, o) => { if (widget && n > (o ?? 0)) { flashing.value = true; clearTimeout(flashTimer); flashTimer = setTimeout(() => (flashing.value = false), 8000) } })
// the nurse closes the exam room for a patient the doctor has finished (the doctor's own button is on the room page / the program that opens /staff/call)
const inRoomDone = (t) => run(() => api.complete(t.id, [], t.group || t.zone ? { group: t.group || '', zone: t.zone || '' } : null), `เสร็จสิ้น ${t.number} รอส่งต่อ`)
const finishRoute = (t) => {
  if ((needGroup.value && !pickGroup.value) || (needZone.value && !(t.zone || pickZone.value))) { notify('⚠ กรุณาเลือกกลุ่มผู้ป่วยและโซนก่อน'); return }
  return run(() => api.complete(t.id, picked.value, { group: pickGroup.value, zone: t.zone || pickZone.value }), 'ส่งต่อ ' + t.number + ' แล้ว').then(() => { showRoute.value = false; picked.value = []; pickGroup.value = ''; pickZone.value = '' })
}
// the cashier finishing a visit: drugs to collect (go on to the pharmacy) or none (the visit ends here)
const askDrug = ref('') // id of the visit the cashier is being asked about
const hasPharmacyNext = (t) => (t.steps || []).some(s => s.id === 'PHA' && s.state === 'pending')
const finishVisit = (t, drugs) => { askDrug.value = ''; return run(() => api.finishVisit(t.id, drugs), drugs ? `เสร็จสิ้น ${t.number} ส่งต่อห้องยา` : `เสร็จสิ้น ${t.number} ไม่มียา จบที่การเงิน`) }
const onDone = (t) => {
  if (deptId.value === 'FIN' && features.cashierDrugAsk && !features.drugCheck && hasPharmacyNext(t)) { askDrug.value = askDrug.value === t.id ? '' : t.id; return }
  if (!needsRoute.value) return act(t, 'done', 'เสร็จสิ้น')
  // nurse hold on: the doctor just finishes; the nurse picks where the patient goes (the "รอส่งต่อ" tab). Asked here only for the group / zone, if the site needs them
  // the group / zone are not asked again: the visit's own, else the ones this page is working in (the group and zone chosen above)
  if (showNurse.value) {
    const group = t.group || (!lockedRoom && curGroup.value?.id) || ''
    const zone = t.zone || effZone.value || ''
    return run(() => api.complete(t.id, [], group || zone ? { group, zone } : null), 'เสร็จสิ้น ' + t.number + ' รอพยาบาลส่งต่อ')
  }
  showRoute.value = !showRoute.value
  if (showRoute.value) { pickGroup.value = t.group || ''; pickZone.value = t.zone || '' }
}
// find a ticket that was skipped (or finished) in any room of this department, e.g. a patient who turns up several calls later
const findNo = ref('')
const missed = computed(() => (queue.value.finished || []).filter(t => t.status === 'skipped' && listShows(t)))
const cancelled = computed(() => (queue.value.cancelled || []).filter(listShows))
const cancelQueue = async (t) => { if (await askConfirm(`ยกเลิกคิว ${t.number} ใช่ไหม?
คิวนี้จะถูกยกเลิก (กู้คืนได้ที่แท็บ "ยกเลิก" ถ้ากดผิด)`)) act(t, 'cancel', 'ยกเลิกคิว ' + t.number) }
// pharmacy: scan the QR / HN of the paper order (the scanner types it and presses Enter) -> the time it reached the pharmacy is kept
const scanText = ref('')
const scanned = ref(null) // { ticket, already, at }
async function scanDoc () {
  const text = scanText.value.trim()
  if (!text) return
  busy.value = true
  try {
    scanned.value = await api.receiveDocument(text)
    notify(scanned.value.already ? `HN นี้รับเอกสารไว้แล้วเมื่อ ${fmtTime(scanned.value.at)}` : `บันทึกเวลารับเอกสาร ${fmtTime(scanned.value.at)} แล้ว`)
    scanText.value = ''
    await refresh()
  } catch (e) { scanned.value = null; notify('⚠ ' + e.message) } finally { busy.value = false }
}
const setPrep = (t, on) => run(async () => { const r = await api.setPreparing(t.id, on); if (scanned.value?.ticket?.code === t.code) scanned.value.ticket = r }, on ? `คิว ${t.number} รอจัดเตรียมยา (แสดงบนจอ)` : `เอาคิว ${t.number} ออกจากรายการจัดเตรียมยาแล้ว`)
// the visits whose paper order the pharmacy has received (wherever the patient is now), with the pharmacy's state of each: being prepared / hard to prepare / ready
const recv = ref([])
const prepLists = ref({ prep: [], hard: [] })
const showDone = ref(localStorage.getItem('qdee.showDone') !== '0') // the finished visits of the pharmacy list: folded away or shown
watch(showDone, v => { try { localStorage.setItem('qdee.showDone', v ? '1' : '0') } catch { /* not remembered */ } })
const recvDone = (t) => t.prepState === 'ready' || t.status === 'done' || t.status === 'skipped'
const PREP_LABEL = { prep: '⏳ รอจัดเตรียมยา', hard: '🔴 จัดยายาก', ready: '✅ จัดยาเสร็จ' }
const setPrepTask = (t, task) => { const done = !(task === 'hard' ? t.hardDoneAt : t.prepDoneAt); return run(async () => { const r = await api.setPrepTask(t.id, task, done); if (scanned.value?.ticket?.code === t.code) scanned.value.ticket = r }, `คิว ${t.number}: ${task === 'hard' ? 'จัดยายาก' : 'จัดเตรียมยา'} ${done ? 'เสร็จแล้ว' : 'ยกเลิกแล้ว'}`) }
const isLocked = (t) => t.prepState === 'ready' // pressed เสร็จสิ้น: locked, nobody can change it
const prepReadyOk = (t) => !!(t.prepDoneAt || t.hardDoneAt) // one of the two jobs is enough
// the cashier cannot call a visit the pharmacy is still preparing: the row is grey and says what the pharmacy is doing
const prepHold = (t) => deptId.value === 'FIN' && !!t.prepAt && t.prepState !== 'ready'
const prepDoing = (t) => (t.hardDoneAt || t.prepState === 'hard' ? '🔴 ห้องยากำลังจัดยายาก' : '💊 ห้องยากำลังจัดเตรียมยา')
const setPrepState = (t, st) => run(async () => { const r = await api.setPrepState(t.id, st); if (scanned.value?.ticket?.code === t.code) scanned.value.ticket = r }, st === 'none' ? `ถอดสถานะของคิว ${t.number} แล้ว` : `คิว ${t.number}: ${PREP_LABEL[st]}`)
// the cashier pressed "no drugs" by mistake: the visit goes on to the pharmacy after all
const addDrugs = async (t) => { if (await askConfirm(`ส่งคิว ${t.number} ไปห้องยา (มียา) ใช่ไหม?`)) run(() => api.addDrugs(t.id), `ส่งคิว ${t.number} ไปห้องยาแล้ว`) }
const restore = (t) => run(() => api.restore(t.id), `กู้คืนคิว ${t.number} แล้ว กลับไปรอเรียก`)
// the tabs of the right-hand list: waiting / already called (being served now + finished) / skipped / cancelled
const tab = ref('waiting')
// nurse hold (switch nurseHold): the visits the doctor has finished wait here until the nurse says where they go; the patients now in the exam rooms
const hold = ref({ hold: [], inRoom: [], drug: [] })
const prepL = ref([]) // pharmacy: visits whose drugs are to be prepared (drugCheck)
const holdPick = reactive({}) // ticket id -> the extra steps ticked (default: the ones already set)
// the nurse only chooses between the lab and the X-ray; nothing chosen = the visit just goes on (finish)
const HOLD_CHOICES = [
  { key: '', label: '— ไม่ส่งต่อ —' },
  { key: 'LAB', label: '🧪 Lab' },
  { key: 'XRY', label: '🦴 X-ray' },
  { key: 'LAB,XRY', label: '🧪 Lab + 🦴 X-ray' }
]
// what the HIS ordered is ticked for the nurse (nextAddons already holds the orders waiting to be sent): lab -> send to the lab, X-ray -> send to the X-ray, none -> finish
const holdSel = (t) => (holdPick[t.id] ?? [...new Set([...(t.nextAddons || []), ...(t.pendingOrders || [])])].filter(x => x === 'LAB' || x === 'XRY')).join(',')
const holdBtn = (t) => { const k = holdSel(t); return k === 'LAB' ? '➡ ส่ง Lab' : k === 'XRY' ? '➡ ส่ง X-ray' : k ? '➡ ส่ง Lab + X-ray' : '✓ เสร็จสิ้น' }
// the visit has waited a while for the drug check and Qdee could not tell (HIS unreachable): then the nurse may decide by hand
const drugStuck = (t) => !t.drugKnown && (!features.drugAuto || Date.now() - (t.drugWaitAt || Date.now()) > 120_000)
const holdSet = (t, key) => { holdPick[t.id] = key ? key.split(',') : [] }
const KIND = { lab: { dept: 'LAB', label: '🧪 Lab' }, xray: { dept: 'XRY', label: '🦴 X-ray' } }
async function holdSend (t) {
  // a Lab / X-ray that is still open and is not being sent to now: ask before the visit goes on to the pharmacy / cashier
  const sending = holdSel(t) ? holdSel(t).split(',') : []
  const open = features.sendWarn ? (t.openOrders || []).filter(k => KIND[k] && !sending.includes(KIND[k].dept)) : []
  if (open.length && !(await askConfirm(`คิว ${t.number} ยังไม่ได้ save รับ ${open.map(k => KIND[k].label).join(' และ ')}
ยังไม่ได้เรียกตรวจที่ห้อง Lab / X-ray ต้องการส่งต่อไป${features.drugCheck ? 'ตรวจยา/ห้องยา' : 'การเงิน'}เลยไหม?`, { ok: 'ยืนยันส่งต่อ', cancel: 'ยังไม่ส่ง', danger: true }))) return
  return holdSendNow(t)
}
const holdRoute = (t) => ({ group: t.group || (!lockedRoom && curGroup.value?.id) || '', zone: t.zone || effZone.value || '' }) // never asked again: the visit's own, else what this page works in
const holdSendNow = (t) => run(() => api.release(t.id, holdSel(t) ? holdSel(t).split(',') : [], holdRoute(t)), holdSel(t) ? `ส่งต่อคิว ${t.number} แล้ว` : `เสร็จสิ้นคิว ${t.number} แล้ว`).then(() => { delete holdPick[t.id] })
const drugIn = (t, hasDrug) => run(() => api.drugReceived(t.id, hasDrug), hasDrug ? `คิว ${t.number} มียา ส่งห้องยาจัดยา` : `คิว ${t.number} ไม่มียา ส่งการเงิน`)
const prepFinish = (t) => run(() => api.prepDone(t.id), `จัดยาคิว ${t.number} เสร็จ ส่งการเงินแล้ว`)
const showNurse = computed(() => features.nurseHold && !!dept.value?.entry)
// the other queues of the same patient, for the cashier / pharmacy (switch mergeVisits)
const STATUS_TH = { waiting: 'รอเรียก', called: 'เรียกแล้ว', serving: 'กำลังรับบริการ', done: 'เสร็จ', skipped: 'ข้าม' }
const sibText = (s) => `${s.number} · ${s.held ? 'รอพยาบาลส่งต่อ' : s.deptName + ' ' + (STATUS_TH[s.status] || s.status)}`
const sibPop = reactive({ id: '', top: 0, bottom: 0, up: true, left: 0 })
function openSibs (t, e) {
  if (sibPop.id === t.id) { sibPop.id = ''; return }
  const r = e.currentTarget.getBoundingClientRect()
  // opens ABOVE the button (the patients below stay readable); under it only when there is no room above
  Object.assign(sibPop, { id: t.id, up: r.top > 170, bottom: Math.round(window.innerHeight - r.top + 6), top: Math.round(r.bottom + 6), left: Math.max(8, Math.min(Math.round(r.left), window.innerWidth - 328)) })
}
const sibTicket = computed(() => (queue.value.waiting || []).find(t => t.id === sibPop.id) || null)
// the lab / X-ray queues are already shown as the order codes: only the patient's other (exam / cashier ...) queues are listed here
const sibRows = computed(() => ((features.mergeVisits ? sibTicket.value?.sibs : null) || []).filter(x => !(sibTicket.value?.orderCodes && ['LAB', 'XRY'].includes(x.departmentId))))
const closeSibs = () => { sibPop.id = '' }
onMounted(() => { document.addEventListener('click', closeSibs); document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSibs() }) })
onUnmounted(() => document.removeEventListener('click', closeSibs))
const canMerge = (t) => features.mergeVisits && ['FIN', 'PHA'].includes(deptId.value) && (t.sibs || []).some(s => s.departmentId === deptId.value && s.status === 'waiting')
// "Lab/X-ray (done/ordered)" under the wait time, as in the doctor's screen of the HIS: yellow while something waits, green when all are done
const orderSum = (t) => {
  if (!features.orderBadge || !t.orders) return null
  const k = Object.keys(t.orders); const done = k.filter(x => t.orders[x] === 'done').length
  const names = { lab: 'Lab', xray: 'X-ray' }
  return { done, total: k.length, tone: done === k.length ? 'ok' : 'wait', text: done === k.length ? 'ตรวจครบแล้ว' : `${k.length === 2 ? 'Lab/X-ray' : names[k[0]]} (${done}/${k.length})`, tip: k.map(x => `${x === 'lab' ? '🧪 Lab' : '🦴 X-ray'}: ${t.orders[x] === 'done' ? 'ตรวจแล้ว' : 'รอตรวจ'}`).join(' · ') }
}
// one coloured pill per order: Lab blue, X-ray violet; a tinted pill = waiting for the exam, a solid one with a tick = the patient was called there
const orderPills = (t) => {
  if (!features.orderBadge) return []
  const out = t.orders ? Object.keys(t.orders).map(k => ({ k, done: t.orders[k] === 'done', label: k === 'lab' ? '🧪 Lab' : '🦴 X-ray', tip: (k === 'lab' ? 'Lab' : 'X-ray') + (t.orders[k] === 'done' ? ': ตรวจแล้ว' : ': รอตรวจ') })) : []
  if (t.hisDrug?.length) out.push({ k: 'drug', done: false, label: '💊 มียา', tip: 'มีรายการยาใน HIS: ' + t.hisDrug.join(', '), plain: true })
  return out
}
// the three fixed lanes of the waiting list: Lab, X-ray and drugs. 'wait' = ordered, 'done' = the patient was called there (Lab / X-ray); the drug lane shows that the HIS has drug orders
const LANES = [{ k: 'lab', name: 'Lab' }, { k: 'xray', name: 'X-ray' }, { k: 'rx', name: 'ยา' }]
// states: wait = ordered (white), done = called at the Lab / X-ray room (yellow), ok = result out (green), bad = abnormal result (red). ok / bad come from t.orderResult (the HIS result, not read yet)
const laneOf = (t, k) => (k === 'rx' ? (t.hisDrug?.length ? 'wait' : null) : t.orders?.[k] ? (t.orderResult?.[k] === 'bad' ? 'bad' : t.orderResult?.[k] === 'ok' ? 'ok' : t.orders[k]) : null)
const laneOpen = reactive({}) // 'ticketId' + lane -> the order codes of that lane are shown
const toggleLane = (t, k) => { const key = t.id + k; const was = !!laneOpen[key]; for (const x of Object.keys(laneOpen)) delete laneOpen[x]; if (!was) laneOpen[key] = true }
const closeLanes = () => { for (const x of Object.keys(laneOpen)) delete laneOpen[x] }
onMounted(() => document.addEventListener('click', closeLanes))
onUnmounted(() => document.removeEventListener('click', closeLanes))
const laneCodes = (t, k) => (k === 'rx' ? t.hisDrug : t.orderCodes?.[k]) || []
const laneText = (t, k) => { const c = laneCodes(t, k); return c.length ? c[0] + (c.length > 1 ? ' +' + (c.length - 1) : '') : (['done', 'ok', 'bad'].includes(laneOf(t, k)) ? 'ตรวจแล้ว' : k === 'rx' ? 'มียา' : 'รอตรวจ') }
const laneTip = (t, L) => { const v = laneOf(t, L.k); const c = laneCodes(t, L.k).join(', '); return v === 'bad' ? `${L.name}: ผลผิดปกติ${c ? ' · ' + c : ''}` : v === 'ok' ? `${L.name}: ผลออกแล้ว${c ? ' · ' + c : ''}` : v === 'done' ? `${L.name}: กำลังตรวจ / ตรวจแล้ว (ถูกเรียกที่ห้อง ${L.name} แล้ว)${c ? ' · ' + c : ''}` : v ? (L.k === 'rx' ? `มียา${c ? ' (รายการยาใน HIS: ' + c + ')' : ''}` : `${L.name}: รอตรวจ${c ? ' · ' + c : ''}`) : `ไม่มี${L.k === 'rx' ? 'รายการยา' : ' ' + L.name}` }
const orderChip = (t, k) => (features.orderBadge && t.orders?.[k] ? { tone: t.orders[k] === 'done' ? 'ok' : 'warn', text: (k === 'lab' ? '🧪 Lab ' : '🦴 X-ray ') + (t.orders[k] === 'done' ? '✓ ตรวจแล้ว' : 'รอตรวจ'), tip: t.orders[k] === 'done' ? 'เรียกเข้าตรวจที่ห้องนี้แล้ว' : 'ผู้ป่วยมีรายการตรวจนี้ ยังไม่ได้เรียกเข้าตรวจ' } : null)
watch(deptId, (v) => { if (v !== 'PHA' && tab.value === 'received') tab.value = 'waiting' })
// the other rooms of the department that are busy now, limited by the same group / zone / floor filter as the rest of the page
const otherServing = computed(() => (queue.value.serving || []).filter(t => t.counter !== counter.value && listShows(t)))
const calledList = computed(() => [
  ...(queue.value.serving || []).filter(listShows).map(t => ({ id: t.id, number: t.number, counter: t.counter, status: t.status, at: t.calledAt, patientName: t.patientName, live: true })),
  ...(queue.value.finished || []).filter(t => t.status === 'done' && listShows(t)).map(t => ({ id: t.id, number: t.number, counter: t.counter, status: t.status, at: t.doneAt || t.calledAt, patientName: t.patientName, live: false, noDrugs: t.departmentId === 'FIN' && !(t.steps || []).some(s => s.id === 'PHA') }))
].sort((a, b) => (b.at || 0) - (a.at || 0)))
const found = computed(() => {
  const q = findNo.value.trim().toUpperCase()
  return q ? (queue.value.finished || []).filter(t => listShows(t) && t.number.toUpperCase().includes(q)).slice(0, 8) : []
})
const reopen = (t) => run(() => api.reopen(t.id, counter.value, callLang.value, deptId.value), `เรียกคิว ${t.number} อีกครั้งแล้ว`)
// room cards (the "show every room" way of working): the number being served in each room of this department
// a desk of medical records: its floor is the name of its zone (shown as the floor, not as a zone code)
const regFloorOf = (name) => (deptId.value === 'REG' ? routingCfg.value.zones.find(z => z.kind === 'reg' && z.id === (effZone.value && zonesOfRoom('REG', name).includes(effZone.value) ? effZone.value : zoneOfRoom('REG', name)))?.name || '' : '')
const roomCards = computed(() => (dept.value?.counters || []).filter(name => (!zonesOfRoom(deptId.value, name).length || zonesOfRoom(deptId.value, name).some(z => zoneVisible(allowedZones.value, z))) && (!fArea.value || deptAreas.value.find(a => a.id === fArea.value)?.counters.includes(name))).map((name, i) => ({ name, n: i + 1, floor: floorOf(deptId.value, name) || regFloorOf(name), zone: deptId.value === 'REG' ? '' : zoneOfRoom(deptId.value, name), group: groupOfRoom(deptId.value, name), ticket: queue.value.serving.find(t => t.counter === name && (deptId.value !== 'REG' || !effZone.value || t.zone === effZone.value)) })))
// the filter hid the room that was selected: move to the first room that is still shown (not on a machine fixed to one room)
watch(roomCards, (cards) => { if (!lockedRoom && staffMode.value !== 'pick' && !activeZone.value && cards.length && !cards.some(r => r.name === counter.value)) counter.value = cards[0].name })
// Two ways of working with this page (the choice is kept on this PC):
//  fixed = the room is tied to this PC: it opens straight on that room, with the call button (📌 ใช้ห้องนี้ประจำเครื่อง);
//  pick  = the room is chosen from a drop-down each time, the call button comes when a room is chosen, and the page shows only the number being served and
//          the button for the next one (one queue at a time, no waiting list).
const MODE_KEY = 'staffMode'
// switching = the page is being replaced (slow on an iPad): stop the old page from writing its remembered room/mode again, and show it at once
const switching = ref(false)
function goTo (save, path) {
  try { if (settingsOpen.value) sessionStorage.setItem(KEEP_OPEN, '1') } catch { /* not kept */ }
  switching.value = true
  toast.value = 'กำลังสลับ…'
  save()
  setTimeout(() => window.location.replace(appUrl('staff', path)), 30) // let the "switching…" notice paint first
}
const staffMode = ref(lockedRoom ? 'fixed' : (localStorage.getItem(MODE_KEY) === 'pick' ? 'pick' : savedRoom() ? 'fixed' : 'pick')) // "locked" only while a room is saved
// search by number / name / HN (the position stays the true place in the queue). The HN as staff type it: 6097/69, 69 6097 or 6097 all find "69  6097"
const qWait = ref('')
const waitingAll = computed(() => searchTickets(qWait.value.trim(), waitingShown.value.map((t, i) => ({ t, i })), (r) => r.t))
// only the first rows are drawn (the position stays the true place in the queue); "แสดงเพิ่ม" draws more, a search looks through all of them
const ROW_STEP = 40
const rowLimit = ref(ROW_STEP)
watch(qWait, () => { rowLimit.value = ROW_STEP })
// exam / procedure rooms: the waiting list by doctor (the doctor of the visit from the HIS), each doctor's patients together in the order of the queue
const WSORT_KEY = 'qdee.waitSort'
const waitSort = ref(localStorage.getItem(WSORT_KEY) === 'doctor' ? 'doctor' : 'queue')
watch(waitSort, v => localStorage.setItem(WSORT_KEY, v))
const doctorOf = (t) => t.requestedDoctorName || ''
const sortable = computed(() => !!dept.value?.entry) // the switch is always there for exam / procedure rooms
const hasDoctors = computed(() => waitingShown.value.some(t => doctorOf(t)))
const byDoctor = computed(() => sortable.value && waitSort.value === 'doctor')
const waitingSorted = computed(() => {
  if (!byDoctor.value) return waitingAll.value
  return [...waitingAll.value].sort((a, b) => {
    const x = doctorOf(a.t), y = doctorOf(b.t)
    if (x === y) return a.i - b.i
    if (!x) return 1
    if (!y) return -1
    return x.localeCompare(y, 'th')
  })
})
const doctorCount = computed(() => { const m = {}; for (const r of waitingSorted.value) m[doctorOf(r.t)] = (m[doctorOf(r.t)] || 0) + 1; return m })
const docHead = (k) => { const rows = waitingRows.value; return byDoctor.value && (k === 0 || doctorOf(rows[k - 1].t) !== doctorOf(rows[k].t)) ? `👨‍⚕️ ${doctorOf(rows[k].t) || 'ไม่ระบุแพทย์'} · ${doctorCount.value[doctorOf(rows[k].t)]} คิว` : null }
const waitingRows = computed(() => waitingSorted.value.slice(0, rowLimit.value))
const moreRows = computed(() => Math.max(waitingAll.value.length - rowLimit.value, 0))
// digits typed (3+) that end no VN in the list: the rows shown matched the queue number / HN instead, say so (they look like a wrong VN hit)
const vnMissed = computed(() => /^\d{3,}$/.test(qWait.value.replace(/\s+/g, '')) && !waitingAll.value.some(r => vnMatches(qWait.value, r.t)))
// a locked exam / procedure room: the zones it serves (all zones when it is not tied to one), the page follows the one chosen here
const lockedZoneOptions = computed(() => {
  if (!lockedRoom || !dept.value?.entry || !counter.value) return []
  const mine = zonesOfRoom(deptId.value, counter.value)
  return examZones.value.filter(z => z.id && (!mine.length || mine.includes(z.id)))
})
watch(lockedZoneOptions, (opts) => { if (lockedRoom && opts.length && !opts.some(z => z.id === byZone.value)) pickZoneTab(opts[0].id) })
// the "pick" way, zone tab: the list is of an exam department that has rooms in the zone (not the cashier / other department left from a locked room)
watch([roomTab, zoneRooms], () => { if (!lockedRoom && roomTab.value === 'zone' && zoneRooms.value.length && !zoneRooms.value.some(x => x.d.id === deptId.value)) deptId.value = zoneRooms.value[0].d.id })
watch(() => (roomTab.value === 'zone' ? activeZone.value?.id : ''), (id) => { if (id) fZone.value = id }, { immediate: true })
const compact = computed(() => staffMode.value === 'pick' && !lockedRoom)
function setMode (m) {
  if (switching.value) return
  if (m === 'fixed') {
    if (lockedRoom) return
    if (!counter.value || !(dept.value?.counters || []).includes(counter.value)) { notify('เลือกห้องจากรายการก่อน แล้วกด "ใช้ห้องนี้ประจำเครื่อง"'); return } // nothing is switched while there is no room to lock
    try { localStorage.setItem(MODE_KEY, m) } catch { /* not remembered */ }
    staffMode.value = 'fixed'
    pinRoom()
  } else {
    try { localStorage.setItem(MODE_KEY, m) } catch { /* not remembered */ }
    if (lockedRoom) goTo(() => forgetRoom(), '/staff')
    else staffMode.value = 'pick'
  }
}
// the drop-down of rooms (the "pick" way): every room of what is chosen above
const roomOptionsAll = computed(() => (roomTab.value === 'zone'
  ? zoneRooms.value.map(x => ({ key: x.d.id + '|' + x.name, dept: x.d.id, name: x.name, label: roomText({ name: x.name, group: x.group }) + (x.d.id !== deptId.value ? '' : x.ticket ? ' · กำลังเรียก ' + x.ticket.number : ''), pick: () => pickRoom(x) }))
  : roomCards.value.map(x => ({ key: deptId.value + '|' + x.name, dept: deptId.value, name: x.name, label: (x.group ? x.group + ' · ' : '') + (x.zone ? x.zone + ' · ' : '') + (x.floor ? x.floor + ' · ' : '') + roomText(x) + (x.ticket ? ' · กำลังเรียก ' + x.ticket.number : ''), pick: () => { counter.value = x.name } }))))
// open / closed is kept per zone: the zone the page shows (exam zone, or the floor of the registration desks); rooms with no zone are open or closed for everybody
// cashier / pharmacy / lab / x-ray: per service area (floor) = '@' + the area id; a room standing in two floors is opened or closed on one of them
const openZone = computed(() => (roomTab.value === 'zone' ? activeZone.value?.id || '' : deptAreas.value.length ? (fArea.value ? '@' + fArea.value : '') : deptId.value === 'REG' ? fZone.value || '' : ''))
const openZoneName = computed(() => (openZone.value.startsWith('@') ? deptAreas.value.find(a => a.id === openZone.value.slice(1))?.name : routingCfg.value.zones.find(z => z.id === openZone.value)?.name) || openZone.value)
const roomClosedIn = (dept, name) => !!routingCfg.value.closed?.[dept]?.includes(name) || (!!openZone.value && !!routingCfg.value.closedZone?.[dept]?.[openZone.value]?.includes(name))
const roomOpenToday = (o) => !roomClosedIn(o.dept, o.name)
const roomShort = (o) => roomLabel(o.name) // the room's own name (the long label of the drop-down also says group / floor / who is called)
async function toggleRoomOpen (o, open) {
  try {
    const r = await api.setRoomOpen(o.dept, o.name, open, openZone.value)
    routingCfg.value = { ...routingCfg.value, closed: r.closed, closedZone: r.closedZone || {} }
    const z = openZone.value.startsWith('@') ? deptAreas.value.find(a => a.id === openZone.value.slice(1))?.name : openZone.value ? routingCfg.value.zones.find(x => x.id === openZone.value)?.name : ''
    notify(`${open ? 'เปิด' : 'ปิด'}ห้อง ${roomLabel(o.name)}${z ? ' ใน' + z : ''} แล้ว`)
  } catch (e) { notify('⚠ ' + e.message); loadRouting() }
}
// a room closed today (the room master page) is not offered
const roomOptions = computed(() => roomOptionsAll.value.filter(o => !roomClosedIn(o.dept, o.name)))
const roomOptionKey = computed(() => (counter.value ? deptId.value + '|' + counter.value : ''))
// "pick" way: every row of the lists has its own room drop-down, and the call button comes only once a room is chosen there
const heldOpen = ref(false)
const rowRoom = ref({}) // ticket id -> key of the room chosen on that row
async function callIn (t) {
  const o = roomOptions.value.find(x => x.key === rowRoom.value[t.id])
  if (!o) return
  await o.pick() // the page follows the room it called from
  await run(() => api.callNext(o.dept, o.name, t.id, callLang.value), res => (res ? `เรียกคิว ${res.number} ที่ ${roomLabel(o.name)} แล้ว` : 'ไม่มีคิวรอ'))
  delete rowRoom.value[t.id]
}
async function reopenIn (t) {
  const o = roomOptions.value.find(x => x.key === rowRoom.value[t.id])
  if (!o) return
  await o.pick()
  await reopen(t)
  delete rowRoom.value[t.id]
}
// open the panel (call again / finish / skip / send on) of a room that is serving someone
const openServing = (t) => { const o = roomOptions.value.find(x => x.key === t.departmentId + '|' + t.counter); if (o) o.pick() }
const chooseRoom = (key) => { const o = roomOptions.value.find(x => x.key === key); if (o) o.pick(); else counter.value = '' }
// pin the chosen room to this machine: it opens straight on that room next time (until "เปลี่ยนห้อง")
function pinRoom () {
  const n = (dept.value?.counters || []).indexOf(counter.value) + 1
  if (!n) return
  goTo(() => rememberRoom({ dept: deptId.value, room: n }), `/staff/${deptId.value}/${n}`)
}
// a locked room: another room of the same department (of the zone chosen, for exam / procedure rooms) without leaving the locked way: the machine now keeps that room
// a locked room opens on its own service area (known once the routing has loaded), not one left from another room
watch(roomAreaId, (id) => { if (lockedRoom && id && fArea.value !== id) fArea.value = id }, { immediate: true })
const lockedRoomOptions = computed(() => {
  if (!lockedRoom || !dept.value) return []
  const z = activeZone.value
  const area = deptAreas.value.find(x => x.id === listArea.value) // cashier / pharmacy / lab / x-ray: the rooms of the service area chosen (the area of this room until another is picked)
  const inZone = (name) => { const m = zonesOfRoom(deptId.value, name); return !effZone.value || !m.length || m.includes(effZone.value) } // history taking / registration: the zone (floor) chosen
  if (dept.value.entry) { // the exam rooms and the procedure rooms of a zone are one place: every room of the zone, whichever of these departments it belongs to
    return visibleDepts.value.filter(d => d.entry).flatMap(d => d.counters.map((name, i) => ({ name, n: i + 1, d: d.id })))
      .filter(o => (o.d === deptId.value && o.name === counter.value) || !z || roomInZone(z, o.d, o.name))
      .map(o => ({ ...o, key: o.d + '|' + o.n }))
  }
  return dept.value.counters.map((name, i) => ({ name, n: i + 1, d: deptId.value, key: deptId.value + '|' + (i + 1) })).filter(o => o.name === counter.value || (area ? area.counters.includes(o.name) : inZone(o.name)))
})
function switchLockedRoom (key) { const [d, n0] = String(key).split('|'); const n = Number(n0); if (!d || !n || switching.value || (d === deptId.value && n === lockedRoom.room)) return; goTo(() => rememberRoom({ dept: d, room: n }), `/staff/${d}/${n}`) }
function changeRoom () { if (!switching.value) goTo(() => { forgetRoom(); try { localStorage.setItem(MODE_KEY, 'pick') } catch { /* not remembered */ } }, '/staff') } // the room is let go: the page is in the "pick" way again, not in a "locked" way with no room
const act = (t, a, msg) => run(() => api.action(t.id, a, a === 'recall' ? callLang.value : undefined), msg)
const doTransfer = (t) => transferTo.value && run(() => api.transfer(t.id, transferTo.value), r => `ส่งต่อเป็นคิว ${r.number}`).then(() => (transferTo.value = ''))

const regOf = (t) => t.regAt || t.createdAt
// time since the visit was registered as "ชม. นาที" and the clock time of registering (the row's time block)
const waitHM = (t) => { const m = Math.max(0, Math.round((Date.now() - regOf(t)) / 60000)); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0') }
const waitLate = (t) => Date.now() - regOf(t) >= 60 * 60000 // an hour or more
const waitMin = (t) => Math.max(0, Math.round((Date.now() - t.createdAt) / 60000))
const prioLabel = { emergency: 'เร่งด่วน', elderly: 'สูงอายุ/พิการ/ตั้งครรภ์/รถนั่ง', appointment: 'นัดหมาย', normal: '' }

function onKey (e) {
  if (!authed.value || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return
  if (e.code === 'Space' || e.key === 'Enter') { e.preventDefault(); callNext() }
  if (e.key === 'r' && mine.value) act(mine.value, 'recall', 'เรียกซ้ำแล้ว')
}
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <main class="container">
    <svg width="0" height="0" style="position:absolute" aria-hidden="true">
      <symbol id="q-lab" viewBox="0 0 24 24"><path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-9V3M7.5 14h9" /></symbol>
      <symbol id="q-xray" viewBox="0 0 24 24"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M12 7.5v9M9 10.5h6M9.5 13.5h5" /></symbol>
      <symbol id="q-rx" viewBox="0 0 24 24"><path d="M10.5 20.5 3.5 13.5a4.95 4.95 0 0 1 7-7l7 7a4.95 4.95 0 0 1-7 7ZM8.5 8.5l7 7" /></symbol>
      <symbol id="q-check" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5" /></symbol>
    </svg>
    <div v-if="widget && collapsed" class="mini" :class="{ flash: flashing, has: authed && waitingShown.length > 0 }" title="กดเพื่อขยาย" @click="setCollapsed(false)">
      <template v-if="authed && me.user">
        <div class="mini-n mono">{{ waitingShown.length }}</div>
        <div class="mini-l">คิวรอ</div>
        <div v-if="nextTicketNo" class="mini-next mono">ถัดไป {{ nextTicketNo }}</div>
      </template>
      <div v-else class="mini-l">กดเพื่อเข้าสู่ระบบ</div>
    </div>
    <div v-if="widget && !collapsed && (agentPort || inApp)" class="fold-bar">
      <label class="muted"><input type="checkbox" v-model="autoFold" /> พับเก็บเองหลังเรียก</label>
      <button class="btn ghost sm" @click="setCollapsed(true)">{{ inApp ? '▁ ซ่อน (เหลือไอคอน)' : '▁ พับเก็บเป็นไอคอน' }}</button>
    </div>
    <section v-if="!authed" class="login glass">
      <h2>เข้าสู่ระบบเจ้าหน้าที่</h2>
      <p class="muted">ใช้ชื่อผู้ใช้และรหัสผ่านของตัวเอง</p>
      <form @submit.prevent="login" class="grid">
        <input class="input" v-model="username" placeholder="ชื่อผู้ใช้" autocomplete="username" autocapitalize="off" autofocus @keydown.enter="userEnter" />
        <input ref="pwInput" class="input" type="password" v-model="password" placeholder="รหัสผ่าน" autocomplete="current-password" />
        <button class="btn primary">เข้าสู่ระบบ</button>
        <p v-if="err" class="err">{{ err }}</p>
        <a class="btn ghost" :href="manualUrl()" target="_blank" rel="noopener">📖 คู่มือการใช้งาน</a>
      </form>
    </section>

    <section v-else-if="mustChange || showPw" class="login glass">
      <h2>{{ mustChange ? 'ตั้งรหัสผ่านใหม่' : 'เปลี่ยนรหัสผ่าน' }}</h2>
      <p v-if="mustChange" class="muted">รหัสผ่านที่ใช้อยู่ถูกตั้งโดยผู้ดูแลระบบ กรุณาตั้งรหัสผ่านของคุณเองก่อนใช้งาน (อย่างน้อย 8 ตัวอักษร)</p>
      <form @submit.prevent="savePassword" class="grid">
        <input class="input" type="password" v-model="pw.old" placeholder="รหัสผ่านปัจจุบัน" autocomplete="current-password" />
        <input class="input" type="password" v-model="pw.next" placeholder="รหัสผ่านใหม่" autocomplete="new-password" />
        <input class="input" type="password" v-model="pw.again" placeholder="รหัสผ่านใหม่อีกครั้ง" autocomplete="new-password" />
        <button class="btn primary">บันทึกรหัสผ่าน</button>
        <button v-if="!mustChange" type="button" class="btn ghost" @click="showPw = false; err = ''">ยกเลิก</button>
        <button v-else type="button" class="btn ghost" @click="logout">ออกจากระบบ</button>
        <p v-if="err" class="err">{{ err }}</p>
      </form>
    </section>

    <template v-else>
      <!-- always visible: the sort of the waiting list, the shortcuts, who is signed in -->
      <div ref="pinEl" class="pin-top">
      <section class="topbar">
        <div v-if="sortable" class="seg-row set-sort" role="group" aria-label="เรียงรายการรอ">
          <span class="muted small">เรียงรายการรอ</span>
          <button type="button" class="seg" :class="{ on: waitSort === 'queue' }" @click="waitSort = 'queue'">ตามคิว</button>
          <button type="button" class="seg" :class="{ on: waitSort === 'doctor' }" @click="waitSort = 'doctor'">👨‍⚕️ ตามแพทย์</button>
          <span v-if="waitSort === 'doctor' && !hasDoctors" class="muted small seg-note">ยังไม่มีคิวที่ระบุแพทย์ (ชื่อแพทย์มาจากคิวที่ออกจาก HIS)</span>
        </div>
        <div v-if="!lockedRoom" class="kbd muted"><span class="mono">Space</span> เรียกคิวถัดไป · <span class="mono">R</span> เรียกซ้ำ</div>
        <div class="account muted">
          <span>👤 {{ me.user?.name }} · {{ me.user?.roleLabel }}</span>
          <button class="link" @click="logout">ออกจากระบบ</button>
        </div>
      </section>
      <section v-if="lockedRoom" class="toolbar glass setwrap">
        <div v-if="lockedRoom" class="room-badge" :style="{ '--c': dept?.color }">
          <span class="muted">{{ dept?.icon }} {{ dept?.name }}</span>
          <b>{{ counter ? roomLabel(counter) : 'ไม่พบห้องนี้' }}</b>
        </div>
        <button type="button" class="btn ghost sm" :aria-expanded="settingsOpen" @click="showSettings = !showSettings">{{ settingsOpen ? '▴ พับตั้งค่า' : '⚙ ตั้งค่า' }}</button>
        <span class="muted small">🔊 <LangFlag :id="callLang" /></span>
        <button v-if="lockedRoom" v-show="settingsOpen" type="button" class="btn ghost sm" title="เครื่องนี้จะเลิกจำห้อง แล้วแสดงทุกห้องให้เลือกเอง" @click="changeRoom">เปลี่ยนห้อง / เลือกห้องเอง</button>
        <label v-if="lockedRoom && lockedRoomOptions.length > 1" v-show="settingsOpen">ห้อง
          <select class="input" :value="deptId + '|' + lockedRoom.room" @change="switchLockedRoom($event.target.value)"><option v-for="o in lockedRoomOptions" :key="o.key" :value="o.key">{{ roomLabel(o.name) }}</option></select>
        </label>
        <label v-if="lockedRoom && lockedZoneOptions.length" v-show="settingsOpen">โซน
          <select class="input" :value="activeZone?.id" @change="pickZoneTab($event.target.value)"><option v-for="z in lockedZoneOptions" :key="z.id" :value="z.id">{{ z.name || z.id }}</option></select>
        </label>
        <label v-else-if="lockedRoom && zoneChoices.length" v-show="settingsOpen">{{ deptId === 'REG' ? 'ชั้น' : 'โซน' }}
          <select class="input" v-model="fZone"><option value="">{{ deptId === 'REG' ? 'ทุกชั้น' : 'ทุกโซน' }}</option><option v-for="z in zoneChoices" :key="z.id" :value="z.id">{{ z.name }}</option></select>
        </label>
        <label v-if="lockedRoom && deptAreas.length" v-show="settingsOpen">พื้นที่บริการ
          <select class="input" :value="listArea" @change="fArea = $event.target.value"><option v-for="a in deptAreas" :key="a.id" :value="a.id">{{ a.floor ? a.floor + ' · ' : '' }}{{ a.name }}</option></select>
        </label>
        <div class="kbd muted"><span class="mono">Space</span> เรียกคิวถัดไป · <span class="mono">R</span> เรียกซ้ำ</div>
      </section>
      <section v-if="lockedRoom" v-show="settingsOpen" class="glass setwrap set-extra">
        <div class="modebar">
          <span class="muted">วิธีใช้หน้านี้</span>
          <button type="button" class="seg" :class="{ on: staffMode === 'fixed' }" title="ผูกห้องไว้กับเครื่องนี้ เปิดมาเข้าห้องนั้นเลย" @click="setMode('fixed')">📌 ล็อกห้องประจำเครื่อง</button>
          <button type="button" class="seg" :class="{ on: staffMode === 'pick' }" title="เลือกห้องจากรายการ แล้วเรียกทีละคิว" @click="setMode('pick')">🔽 เลือกห้องเอง (เรียกทีละคิว)</button>
        </div>
      </section>

      <!-- "show every room, pick one": each room with the number it is serving; tap a room, then call from it -->
      <section v-if="!lockedRoom && dept" class="rooms-pick glass setwrap">
        <div class="set-bar">
          <span class="set-now"><b>📍 {{ counter ? roomLabel(counter) : 'ยังไม่ได้เลือกห้อง' }}</b><span class="muted"> · {{ dept?.icon }} {{ dept?.name }}<template v-if="roomTab === 'zone' && activeZone"> · {{ activeZone.name || activeZone.id }}</template> · 🔊 <LangFlag :id="callLang" /></span></span>
          <button type="button" class="btn ghost sm" :aria-expanded="settingsOpen" @click="showSettings = !showSettings">{{ settingsOpen ? '▴ พับตั้งค่า' : '⚙ เปลี่ยนห้อง / โซน / ภาษา' }}</button>
        </div>
        <div v-show="settingsOpen" class="set-body">
        <div class="set-extra">
          <div class="modebar">
            <span class="muted">วิธีใช้หน้านี้</span>
            <button type="button" class="seg" :class="{ on: staffMode === 'fixed' }" title="ผูกห้องไว้กับเครื่องนี้ เปิดมาเข้าห้องนั้นเลย" @click="setMode('fixed')">📌 ล็อกห้องประจำเครื่อง</button>
            <button type="button" class="seg" :class="{ on: staffMode === 'pick' }" title="เลือกห้องจากรายการ แล้วเรียกทีละคิว" @click="setMode('pick')">🔽 เลือกห้องเอง (เรียกทีละคิว)</button>
          </div>
        </div>
        <div v-if="staffMode === 'fixed'" class="rp-head">
          <div class="section-title">เลือกห้อง / จุดบริการ</div>
          <button class="btn sm primary" :disabled="!counter" @click="pinRoom">📌 ใช้ห้องนี้ประจำเครื่อง</button>
        </div>
        <!-- 1 the patient group, 2 what to work in: a zone (exam + procedure rooms) or cashier / pharmacy / lab / x-ray (by floor) -->
        <div class="rp-selects">
          <label v-if="groupList.length && roomTab === 'zone'">กลุ่มผู้ป่วย
            <select class="input" :value="curGroup?.id" @change="selGroup = $event.target.value">
              <option v-for="g in groupList" :key="g.id" :value="g.id">{{ g.name }}</option>
            </select>
          </label>
          <label>เลือก
            <select class="input" :value="roomTab" @change="pickTab($event.target.value)">
              <option v-if="examZones.length" value="zone">โซน</option>
              <option v-for="s in SERVICE_TABS" :key="s.id" :value="s.id" :disabled="!visibleDepts.some(d => d.id === s.id)">{{ s.label }}</option>
              <option value="other">อื่นๆ (เวชระเบียน / แผนกอื่น)</option>
            </select>
          </label>
          <label v-if="roomTab === 'zone' && zoneTabs.length">โซน
            <select class="input" :value="activeZone?.id" @change="pickZoneTab($event.target.value)">
              <option v-for="z in zoneTabs" :key="z.id" :value="z.id">{{ z.name || z.id }}</option>
            </select>
          </label>
          <label v-if="roomTab !== 'zone' && roomTab !== 'other' && deptAreas.length">พื้นที่บริการ
            <select class="input" v-model="fArea"><option value="">ทุกพื้นที่</option><option v-for="a in deptAreas" :key="a.id" :value="a.id">{{ a.floor ? a.floor + ' · ' : '' }}{{ a.name }}</option></select>
          </label>
          <label v-if="roomTab === 'other'">แผนก
            <select class="input" v-model="deptId">
              <option v-for="d in visibleDepts" :key="d.id" :value="d.id">{{ d.icon }} {{ d.name }}</option>
            </select>
          </label>
          <label v-if="roomTab === 'other' && zoneChoices.length">{{ deptId === 'REG' ? 'ชั้น' : 'โซน' }}
            <select class="input" v-model="fZone"><option value="">{{ deptId === 'REG' ? 'ทุกชั้น' : 'ทุกโซน' }}</option><option v-for="z in zoneChoices" :key="z.id" :value="z.id">{{ z.name }}</option></select>
          </label>
          <label v-if="staffMode === 'fixed'" class="rp-room">ห้อง / จุดบริการ
            <select class="input" :value="roomOptionKey" @change="chooseRoom($event.target.value)">
              <option value="">— เลือกห้อง —</option>
              <option v-for="o in roomOptions" :key="o.key" :value="o.key">{{ o.label }}</option>
            </select>
          </label>
        </div>
        <template v-if="roomTab === 'zone'">
          <p v-if="!zoneTabs.length" class="muted small">กลุ่มนี้ยังไม่มีโซน ผูกโซนกับกลุ่มที่หน้า "กลุ่ม/โซน/ช่อง"</p>
          <p v-if="activeZone && !zoneRooms.length" class="muted small">โซนนี้ยังไม่มีห้องตรวจ/ห้องหัตถการ ตั้งห้องของโซนที่หน้า "กลุ่ม/โซน/ช่อง" หรือ "ตั้งค่าแผนก/ห้อง"</p>
        </template>
        <!-- which rooms are open today: an on / off switch per room of what is shown above (the same setting as the room master page) -->
        <div v-if="roomOptionsAll.length" class="open-today">
          <button type="button" class="ot-btn" @click="openTodayPop = true"><b>🚪 วันนี้เปิดห้องไหนบ้าง<template v-if="openZone"> · {{ openZoneName }}</template></b><span class="muted small">เปิด {{ roomOptionsAll.filter(roomOpenToday).length }} / {{ roomOptionsAll.length }} ห้อง</span><span class="ot-edit">เปิด/ปิดห้อง ▸</span></button>
          <Teleport to="body"><div v-if="openTodayPop" class="ot-pop" role="dialog" aria-modal="true" @click.self="openTodayPop = false" @keydown.esc="openTodayPop = false">
            <div class="ot-card">
              <div class="ot-head"><b>วันนี้เปิดห้องไหนบ้าง<template v-if="openZone"> · {{ openZoneName }}</template></b><span class="muted small">เปิด {{ roomOptionsAll.filter(roomOpenToday).length }} / {{ roomOptionsAll.length }} ห้อง · ห้องที่ปิดจะไม่ถูกเรียกคิวและไม่ถูกเลือกได้<template v-if="openZone"> · ปิดเฉพาะ{{ routingCfg.zones.find(z => z.id === openZone)?.kind === 'reg' ? 'ชั้น' : 'โซน' }}นี้ โซนอื่นไม่กระทบ</template></span><button type="button" class="btn sm" @click="openTodayPop = false">✕ ปิด</button></div>
              <div class="ot-scroll">
          <div class="ot-list">
            <label v-for="o in roomOptionsAll" :key="o.key" class="tgl" :class="{ off: !roomOpenToday(o) }">
              <input type="checkbox" role="switch" :checked="roomOpenToday(o)" :disabled="busy || !can('doctor.assign')" @change="toggleRoomOpen(o, $event.target.checked)" />
              <span class="knob" aria-hidden="true"></span>
              <span class="tgl-name">{{ roomShort(o) }}</span>
              <span class="tgl-state">{{ roomOpenToday(o) ? 'เปิด' : 'ปิด' }}</span>
            </label>
          </div>
              </div>
            </div>
          </div></Teleport>
        </div>
        <div class="langs" role="group" aria-label="ภาษาเสียงเรียก">
          <span class="muted">เสียงเรียก</span>
          <button v-for="l in LANGS" :key="l.id" type="button" class="seg" :class="{ on: callLang === l.id }" @click="callLang = l.id" :title="l.label" :aria-label="l.label"><LangFlag :id="l.id" /></button>
        </div>
        </div>
      </section>
      </div>

      <!-- history taking / blood pressure: calls the patients who still wait for the exam room (their exam queue keeps its place) -->
      <section v-if="deptId === 'SCR'" class="scr-panel glass">
        <div class="section-title">🩺 ซักประวัติ / วัดความดัน — {{ roomLabel(counter) || 'เลือกจุดบริการด้านบน' }}</div>
        <p v-if="!features.screening" class="muted">สาขานี้ปิดการเรียกซักประวัติไว้ (เปิดที่ ตั้งค่าห้อง → ฟีเจอร์เสริม)</p>
        <template v-else>
          <div v-if="scr.calling.length" class="scr-calling">
            <div class="muted small">เรียกแล้ว กำลังซักประวัติ / วัดความดัน</div>
            <ul>
              <li v-for="t in scr.calling" :key="'k' + t.id">
                <span class="mono num">{{ t.number }}</span>
                <span v-if="orderPills(t).length" class="ordbars"><span v-for="o in orderPills(t)" :key="o.k" class="ordbar" :class="[o.k, { done: o.done }]" :title="o.tip">{{ o.label }}{{ o.plain ? '' : o.done ? ' ✓' : ' รอ' }}</span></span>
                <span class="who muted">{{ t.scrLabel || t.scrCounter }} · {{ fmtTime(t.scrAt) }}<template v-if="t.scrCalls > 1"> · เรียก {{ t.scrCalls }} ครั้ง</template><template v-if="t.patientName"> · {{ t.patientName }}</template></span>
                <button class="btn sm" :disabled="busy || !(counter || t.scrCounter)" title="เรียกซ้ำที่จุดนี้" @click="scrCall(t, counter || t.scrCounter)">🔁 เรียกซ้ำ</button>
                <button class="btn primary sm" :disabled="busy" @click="scrDone(t)">✓ เสร็จแล้ว</button>
                <button class="btn ghost sm" :disabled="busy" title="ยกเลิกการเรียก (ไม่บันทึก)" @click="scrDone(t, false)">✕</button>
              </li>
            </ul>
          </div>
          <div class="muted small">รอห้องตรวจอยู่ ยังไม่ได้ซักประวัติ <b>{{ scr.rows.length }}</b> คิว</div>
          <input v-if="scr.rows.length > 5" class="input qfind" v-model="scrSearch" placeholder="🔍 ค้นหาเลขคิว / ชื่อ / HN" autocapitalize="characters" />
          <ul>
            <li v-for="t in scrRows" :key="t.id">
              <span class="mono num">{{ t.number }}</span>
              <span class="wt" :class="{ late: waitLate(t) }" :title="'ลงทะเบียน ' + fmtTime(regOf(t))"><b class="mono">{{ waitHM(t) }}</b><small>ลงทะเบียน {{ fmtTime(regOf(t)) }}</small></span>
              <span class="who">
                <span v-if="prioLabel[t.priority]" class="chip warn">{{ prioLabel[t.priority] }}</span>
                <span v-if="routeTags(t)" class="chip">{{ routeTags(t) }}</span>
                <span class="muted">{{ t.patientName || 'รอ ' + waitMin(t) + ' นาที' }}</span>
                <span v-if="t.hn" class="muted small mono hnvn">HN {{ t.hn }}<template v-if="t.vns?.length"> · VN {{ t.vns.join(', ') }}</template></span>
                <span v-if="orderPills(t).length" class="ordbars"><span v-for="o in orderPills(t)" :key="o.k" class="ordbar" :class="[o.k, { done: o.done }]" :title="o.tip">{{ o.label }}{{ o.plain ? '' : o.done ? ' ✓' : ' รอ' }}</span></span>
              </span>
              <template v-if="compact">
                <select v-if="!t.scrAt" class="input sel" :value="rowRoom[t.id] || ''" @change="rowRoom[t.id] = $event.target.value"><option value="">— เลือกจุด —</option><option v-for="o in roomOptions" :key="o.key" :value="o.key">{{ o.label }}</option></select>
                <button class="btn sm" :disabled="busy || !rowRoom[t.id] || !!t.scrAt" :title="t.scrAt ? 'เรียกไปแล้ว ดูด้านบน' : 'เรียกมาซักประวัติ / วัดความดัน'" @click="scrCallIn(t)">📣 เรียก</button>
              </template>
                            <button v-else class="btn sm" :disabled="busy || !counter || !!t.scrAt" :title="t.scrAt ? 'เรียกไปแล้ว ดูด้านบน' : 'เรียกมาซักประวัติ / วัดความดัน'" @click="scrCall(t)">📣 เรียก</button>
            </li>
          </ul>
          <p v-if="!scrRows.length" class="muted empty">ไม่มีคิวที่รอซักประวัติ</p>
          <ul v-if="!scrRows.length && scr.hidden && (scr.hidden.away || scr.hidden.zoneOff || scr.hidden.otherRoom || scr.hidden.notWaiting)" class="muted small scr-why">
            <li v-if="scr.hidden.otherRoom"><b>{{ scr.hidden.otherRoom }}</b> คิวรอห้องตรวจอยู่ แต่เป็นคนละโซน / กลุ่ม / สถานีกับ <b>{{ roomLabel(counter) || 'จุดนี้' }}</b> → ตั้งโซนของจุดซักประวัติให้ตรงกับโซนของห้องตรวจ (ตั้งค่าห้อง → แผนก "ซักประวัติ")</li>
            <li v-if="scr.hidden.zoneOff"><b>{{ scr.hidden.zoneOff }}</b> คิวอยู่ในโซนที่เอาติ๊ก "ต้องซักประวัติ" ออก (ตั้งค่าห้อง → ฟีเจอร์เสริม)</li>
            <li v-if="scr.hidden.away"><b>{{ scr.hidden.away }}</b> คิวที่ HIS แจ้งว่าไปที่การเงิน / ห้องยาแล้ว จึงไม่เรียกซักประวัติ</li>
            <li v-if="scr.hidden.notWaiting"><b>{{ scr.hidden.notWaiting }}</b> คิวถูกเรียกเข้าห้องตรวจไปแล้ว (เรียกซักประวัติได้เฉพาะคิวที่ยังรอห้องตรวจ)</li>
          </ul>
        </template>
      </section>

      <!-- still at history taking / blood pressure: kept out of the exam list until done; the exam room may skip it -->
      <section v-if="deptId !== 'SCR' && features.screening && queue.held?.length" class="held glass">
        <div class="set-bar">
          <span class="set-now"><b>🩺 รอซักประวัติ / วัดความดัน {{ queue.held.length }} คิว</b><span class="muted"> · ยังไม่ขึ้นในรายการห้องตรวจ จนกว่าซักประวัติเสร็จ</span></span>
          <button type="button" class="btn ghost sm" :aria-expanded="heldOpen" @click="heldOpen = !heldOpen">{{ heldOpen ? '▴ พับ' : '▾ ดูรายการ / ข้ามซักประวัติ' }}</button>
        </div>
        <ul v-if="heldOpen" class="held-list">
          <li v-for="t in queue.held" :key="t.id">
            <span class="mono num">{{ t.number }}</span>
            <span class="muted">{{ t.patientName || 'รอ ' + waitMin(t) + ' นาที' }}<template v-if="t.scrAt"> · เรียกซักประวัติที่ {{ t.scrLabel || t.scrCounter }}</template></span>
            <button class="btn sm" :disabled="busy" title="ไม่ต้องซักประวัติ: ให้ขึ้นรายการห้องตรวจเลย" @click="scrSkip(t)">⏭ ข้ามซักประวัติ</button>
          </li>
        </ul>
      </section>

      <section v-if="deptId !== 'SCR'" class="layout" :class="{ solo: compact && !mine }" :style="{ '--pin-h': pinH + 'px' }">
        <div v-if="!compact || mine" class="current glass" :style="{ '--c': dept?.color }">
          <div class="section-title">กำลังให้บริการที่ {{ roomLabel(counter) }}</div>
          <template v-if="mine">
            <div class="cur-num mono">{{ mine.number }}</div>
            <div class="cur-meta">
              <span class="chip" :class="STATUS[mine.status].tone">{{ STATUS[mine.status].label }}</span>
              <span v-if="prioLabel[mine.priority]" class="chip warn">{{ prioLabel[mine.priority] }}</span>
              <span v-if="routeTags(mine)" class="chip">{{ routeTags(mine) }}</span>
              <span v-if="mine.stationChange" class="chip warn" title="คิวเดิมถูกยกเลิกแล้ว ออกเลขใหม่แทน">↪ {{ mine.stationChange.reason === 'ins' ? 'เปลี่ยนสิทธิ์' : 'เปลี่ยนสถานี' }} · เดิม {{ mine.stationChange.fromNumber }}</span>
              <span v-if="mine.visits?.length > 1" class="chip warn" :title="mine.visits.map(v => (v.name || v.station) + (v.vn ? ' VN ' + v.vn : '')).join('\n')">📋 มี {{ mine.visits.length }} Visit · อีกที่: {{ mine.visits.slice(1).map(v => v.name || v.station).join(', ') }}</span>
              <span class="muted">เรียกเมื่อ {{ fmtTime(mine.calledAt) }}</span>
              <span v-if="mine.recalls" class="muted">· เรียกซ้ำ {{ mine.recalls }} ครั้ง</span>
            </div>
            <div v-if="mine.patientName || mine.hn" class="patient">
              <span v-if="mine.hn" class="mono">HN {{ mine.hn }}</span> {{ mine.patientName }}
            </div>
            <div class="actions">
              <button class="btn" :disabled="busy" @click="act(mine, 'recall', 'เรียกซ้ำแล้ว')">🔁 เรียกซ้ำ</button>
              <button class="btn" :disabled="busy" @click="onDone(mine)">{{ mine.phaDispense ? '💊 จ่ายยาแล้ว · เสร็จสิ้น' : '✓ เสร็จสิ้น' }}</button>
              <button class="btn danger" :disabled="busy" @click="act(mine, 'skip', 'ข้ามคิวแล้ว')">⏭ ไม่มาตามเรียก</button>
            </div>
            <div v-if="askDrug === mine.id" class="drug-ask" role="alertdialog" aria-label="ผู้ป่วยมียาที่ต้องรับไหม">
              <b>ผู้ป่วยรายนี้มียาที่ต้องรับไหม?</b>
              <div class="drug-btns">
                <button class="btn primary big" :disabled="busy" @click="finishVisit(mine, true)">💊 มียา · ไปห้องยา</button>
                <button class="btn big" :disabled="busy" @click="finishVisit(mine, false)">🚫 ไม่มียา · จบที่การเงิน</button>
              </div>
              <button class="btn ghost sm" @click="askDrug = ''">ยกเลิก</button>
            </div>
            <ol v-if="deptId !== 'REG'" class="journey">
              <li v-for="s in mine.steps" :key="s.id" :class="s.state">{{ s.icon }} {{ s.name }}</li>
            </ol>
            <div v-if="showRoute && needsRoute" class="route">
              <div class="section-title">{{ showNurse ? 'เลือกกลุ่มผู้ป่วยและโซน' : 'ผู้ป่วยต้องไปที่ไหนต่อ? (ติ๊กได้หลายรายการ)' }}</div>
              <label v-for="d in (showNurse ? [] : addonOptions)" :key="d.id" class="opt">
                <input type="checkbox" :value="d.id" v-model="picked" /> {{ d.icon }} {{ d.name }}
              </label>
              <div v-if="routingCfg.groups.length" class="rt-pick">
                <label>กลุ่มผู้ป่วย<span v-if="needGroup" class="req"> *</span>
                  <select class="input" v-model="pickGroup"><option value="">— เลือก —</option><option v-for="g in groupChoices(mine.zone || pickZone)" :key="g.id" :value="g.id">{{ g.name }}</option></select>
                </label>
                <label v-if="!mine.zone">โซน<span v-if="needZone" class="req"> *</span>
                  <select class="input" v-model="pickZone"><option value="">— เลือก —</option><option v-for="z in examZones" :key="z.id" :value="z.id">{{ z.name }}</option></select>
                </label>
              </div>
              <div v-if="!showNurse" class="muted">ลำดับถัดไป: <b>{{ nextName }}</b></div>
              <button class="btn primary" :disabled="busy" @click="finishRoute(mine)">{{ showNurse ? '✓ เสร็จสิ้น (รอพยาบาลส่งต่อ)' : '✓ ยืนยันและส่งต่อ' }}</button>
            </div>
            <!-- registration is a single step: nothing to send on, so no transfer box there (and nobody is sent on to registration) -->
            <div v-if="deptId !== 'REG'" class="transfer">
              <select class="input" v-model="transferTo">
                <option value="">ส่งต่อไปแผนก…</option>
                <option v-for="d in depts.filter(d => d.id !== deptId && d.id !== 'REG')" :key="d.id" :value="d.id">{{ d.icon }} {{ d.name }}</option>
              </select>
              <button class="btn" :disabled="!transferTo || busy" @click="doTransfer(mine)">ส่งต่อ</button>
            </div>
          </template>
          <div v-else class="idle muted">ว่าง — พร้อมเรียกคิวถัดไป</div>
          <div v-if="lockedRoom && settingsOpen" class="langs" role="group" aria-label="ภาษาเสียงเรียก">
            <span class="muted">เสียงเรียก</span>
            <button v-for="l in LANGS" :key="l.id" type="button" class="seg" :class="{ on: callLang === l.id }" @click="callLang = l.id" :title="l.label" :aria-label="l.label"><LangFlag :id="l.id" /></button>
          </div>
          <button class="btn primary big call" :disabled="busy || !counter" @click="callNext">
            📣 เรียกคิวถัดไป <span class="mono">({{ waitingShown.length }} รอ)</span>
          </button>
          <p v-if="mine" class="muted auto-note">กดเรียกคิวถัดไป คิว {{ mine.number }} จะเสร็จสิ้นให้เองอัตโนมัติ</p>
        </div>

        <div class="waiting glass">
          <div class="wait-head">
          <p v-if="queue.onlyMine" class="muted small">🩺 แสดงเฉพาะคนไข้ของ {{ me.user?.id }} (ล็อกอินแพทย์)</p>
          <p v-else-if="me.user?.isDoctor === undefined" class="muted small">⚠ เซิร์ฟเวอร์ยังไม่ใช่รุ่นที่แยกแพทย์</p>
          <div v-if="deptId === 'PHA' && features.pharmacyReceive" class="pha-box">
            <form class="pha-scan" @submit.prevent="scanDoc">
              <span class="section-title">📄 รับเอกสารที่ห้องยา</span>
              <input class="input" v-model="scanText" placeholder="ยิง QR / HN ของใบเอกสารที่นี่ แล้วกด Enter" autocomplete="off" />
              <button class="btn primary" :disabled="busy || !scanText.trim()">บันทึกเวลารับ</button>
            </form>
            <div v-if="scanned" class="pha-got">
              <span class="mono">{{ scanned.ticket.number }}</span>
              <span v-if="scanned.ticket.hn" class="mono muted">HN {{ scanned.ticket.hn }}</span>
              <span class="chip ok">รับเอกสาร {{ fmtTime(scanned.ticket.docAt) }}</span>
              <template v-if="features.pharmacyPrep"><button class="btn sm" :class="{ primary: scanned.ticket.prepDoneAt }" :disabled="busy || isLocked(scanned.ticket)" title="กดเมื่อจัดเตรียมยาเสร็จ (กดซ้ำเพื่อยกเลิก)" @click="setPrepTask(scanned.ticket, 'normal')">💊 จัดเตรียมยา{{ scanned.ticket.prepDoneAt ? ' ✓' : '' }}</button>
              <button class="btn sm" :class="{ primary: scanned.ticket.hardDoneAt }" :disabled="busy || isLocked(scanned.ticket)" title="กดเมื่อจัดยายากเสร็จ (กดซ้ำเพื่อยกเลิก)" @click="setPrepTask(scanned.ticket, 'hard')">🔴 จัดยายาก{{ scanned.ticket.hardDoneAt ? ' ✓' : '' }}</button>
              <button class="btn sm" :class="{ primary: scanned.ticket.prepState === 'ready' }" :disabled="busy || isLocked(scanned.ticket) || !prepReadyOk(scanned.ticket)" :title="prepReadyOk(scanned.ticket) || scanned.ticket.prepState === 'ready' ? 'จัดยาเสร็จแล้ว แจ้งสถานะ ยาพร้อม' : 'เลือก จัดเตรียมยา หรือ จัดยายาก อย่างใดอย่างหนึ่งก่อน'" @click="setPrepState(scanned.ticket, 'ready')">{{ isLocked(scanned.ticket) ? '🔒 เสร็จสิ้นแล้ว' : '✅ เสร็จสิ้น' }}</button>
              <button v-if="scanned.ticket.prepAt && !isLocked(scanned.ticket)" class="btn ghost sm" :disabled="busy" @click="setPrep(scanned.ticket, false)">เอาออกจากรายการจัดยา</button></template>
            </div>
          </div>
          <div v-if="deptId === 'FIN' && features.pharmacyPrep && (prepLists.prep.length || prepLists.hard.length)" class="prep-strips">
            <div class="prep-strip"><b>⏳ รอจัดเตรียมยา {{ prepLists.prep.length }}</b><span v-for="r in prepLists.prep" :key="'p' + r.id" class="chip" :title="(r.patientName || r.hn) + (r.where === 'FIN' ? ' · อยู่ที่การเงิน' : ' · อยู่ที่ห้องยา')">{{ r.number }}</span><span v-if="!prepLists.prep.length" class="muted small">—</span></div>
            <div class="prep-strip hard"><b>🔴 จัดยายาก {{ prepLists.hard.length }}</b><span v-for="r in prepLists.hard" :key="'h' + r.id" class="chip warn" :title="(r.patientName || r.hn) + (r.where === 'FIN' ? ' · อยู่ที่การเงิน' : ' · อยู่ที่ห้องยา')">{{ r.number }}</span><span v-if="!prepLists.hard.length" class="muted small">—</span></div>
          </div>
          <div class="stickhead">
          <div class="tabs" role="tablist">
            <button v-if="deptId === 'PHA' && features.pharmacyReceive" class="tab" :class="{ on: tab === 'received' }" role="tab" @click="tab = 'received'"title="ใบที่ยิงรับไว้วันนี้ · 💊 จัดยา · 🔴 จัดยายาก · ✅ จัดเสร็จแล้ว (คิวที่รอเรียกยังเป็นคิวที่การเงินส่งมาเหมือนเดิม)" aria-label="รับใบแล้ว"><span class="ti">📄</span><span class="tl"> รับใบแล้ว</span> <b>{{ recv.length }}</b> <span class="tab-sub"><span title="จัดยา">💊{{ recv.filter(t => t.prepDoneAt).length }}</span> <span title="จัดยายาก">🔴{{ recv.filter(t => t.hardDoneAt).length }}</span> <span title="จัดเสร็จแล้ว">✅{{ recv.filter(t => t.readyAt || t.prepState === 'ready').length }}</span></span></button>
            <button class="tab" :class="{ on: tab === 'waiting' }" role="tab" @click="tab = 'waiting'" title="รอเรียก" aria-label="รอเรียก"><span class="ti">⏳</span><span class="tl"> รอเรียก</span> <b>{{ waitingShown.length }}</b></button>
            <button v-if="showNurse" class="tab" :class="{ on: tab === 'inroom' }" role="tab" title="คนไข้ที่เรียกเข้าห้องตรวจแล้ว (อยู่ในห้องตรวจตอนนี้)" @click="tab = 'inroom'" aria-label="ในห้องตรวจ"><span class="ti">🚪</span><span class="tl"> ในห้องตรวจ</span> <b>{{ hold.inRoom.length }}</b></button>
            <button v-if="showNurse" class="tab" :class="{ on: tab === 'hold' }" role="tab" title="หมอกดเสร็จแล้ว รอพยาบาลเลือกว่าไปไหนต่อ" @click="tab = 'hold'" aria-label="รอส่งต่อ"><span class="ti">🧑‍⚕️</span><span class="tl"> รอส่งต่อ</span> <b>{{ hold.hold.length + (hold.drug?.length || 0) }}</b></button>
            <button v-if="deptId === 'PHA' && features.drugCheck" class="tab" :class="{ on: tab === 'prep' }" role="tab" title="คิวที่มียาคีย์ไว้ รอห้องยาจัดยา แล้วส่งไปการเงิน (ไม่ต้องเรียก)" @click="tab = 'prep'" aria-label="จัดยา"><span class="ti">💊</span><span class="tl"> จัดยา</span> <b>{{ prepL.length }}</b></button>
            <button class="tab" :class="{ on: tab === 'called' }" role="tab" @click="tab = 'called'" title="เรียกแล้ว" aria-label="เรียกแล้ว"><span class="ti">📣</span><span class="tl"> เรียกแล้ว</span> <b>{{ calledList.length }}</b></button>
            <button class="tab" :class="{ on: tab === 'skipped' }" role="tab" @click="tab = 'skipped'" title="ข้าม" aria-label="ข้าม"><span class="ti">⏭</span><span class="tl"> ข้าม</span> <b>{{ missed.length }}</b></button>
            <button class="tab" :class="{ on: tab === 'cancelled' }" role="tab" @click="tab = 'cancelled'" title="ยกเลิก" aria-label="ยกเลิก"><span class="ti">✕</span><span class="tl"> ยกเลิก</span> <b>{{ cancelled.length }}</b></button>
            <template v-if="tab === 'waiting'">
  <input v-if="waitingShown.length || qWait" class="input qfind" v-model="qWait" placeholder="🔍 ค้นหาเลขคิว / ชื่อ / HN (เช่น 6097/69) / VN ในคิวที่รอ" autocapitalize="characters" />
              <div v-if="features.orderBadge && waitingRows.length" class="q7legend"><span><i style="background:#fff"></i>สั่งแล้ว</span><span><i style="background:#f6c928"></i>กำลังตรวจ</span><span><i style="background:#1f9d55"></i>ผลออก</span><span><i style="background:#d93a3a"></i>ผลผิดปกติ</span></div>
            </template>
          </div>
          <div v-if="tab === 'waiting' && features.orderBadge && waitingRows.length" class="q7head" :class="{ many: waitingRows.length > 10, q7c: compact }" aria-hidden="true">
            <div class="q7h"><span>คิว</span><span>ชื่อ · HN · VN · รอมา · สิทธิ์ · แพทย์</span><span class="q7hl"><span>Lab</span><span>X-ray</span><span>ยา</span></span><span>{{ compact ? 'ห้อง' : '' }}</span></div>
          </div>
            <div v-if="tab === 'hold' && showNurse && hold.hold.length" class="q7head hold7h" aria-hidden="true"><div class="q7h"><span>คิว</span><span>ชื่อ · HN · หมอเสร็จ</span><span class="q7hl"><span>Lab</span><span>X-ray</span><span>ยา</span></span><span>ส่งต่อไป</span></div></div>
          </div>
          </div>

          <!-- pharmacy: the paper orders already received (the patient may still be at the cashier); the pharmacy marks which drugs are hard to prepare and which are ready -->
          <template v-if="tab === 'received' && deptId === 'PHA'">
            <ul>
              <template v-for="(t, k) in recv" :key="'r' + t.id">
              <li v-if="recvDone(t) && (k === 0 || !recvDone(recv[k - 1]))" class="done-head"><button type="button" class="link" :aria-expanded="showDone" @click="showDone = !showDone">{{ showDone ? '▾' : '▸' }} ✅ จัดยาเสร็จแล้ว (ล็อก) {{ recv.filter(recvDone).length }} คิว <span class="muted small">{{ showDone ? 'พับเก็บ' : 'กดเพื่อดูประวัติ' }}</span></button></li>
              <li v-show="!recvDone(t) || showDone" :class="{ dim: recvDone(t) }">
                <span class="mono num">{{ t.number }}</span>
                <span class="who">
                  <span class="muted">{{ t.patientName || (t.hn ? 'HN ' + t.hn : '') }}</span>
                  <span class="chip ok">📄 {{ fmtTime(t.docAt) }}</span>
                  <span class="chip">{{ t.status === 'done' ? 'เสร็จสิ้นแล้ว' : t.where === 'PHA' ? (t.status === 'waiting' ? 'รอเรียกที่ห้องยา' : 'เรียกที่ห้องยาแล้ว') : 'อยู่ที่' + t.whereName }}</span>
                  <span v-if="t.prepState" class="chip" :class="t.prepState === 'hard' ? 'warn' : t.prepState === 'ready' ? 'ok' : ''">{{ PREP_LABEL[t.prepState] }}</span>
                </span>
                <button v-if="features.pharmacyPrep && t.status !== 'done'" class="btn sm" :class="{ primary: t.prepDoneAt }" :disabled="busy || isLocked(t)" title="กดเมื่อจัดเตรียมยาเสร็จ (กดซ้ำเพื่อยกเลิก)" @click="setPrepTask(t, 'normal')">💊 จัดเตรียมยา{{ t.prepDoneAt ? ' ✓' : '' }}</button>
                <button v-if="features.pharmacyPrep && t.status !== 'done'" class="btn sm" :class="{ primary: t.hardDoneAt }" :disabled="busy || isLocked(t)" title="กดเมื่อจัดยายากเสร็จ (กดซ้ำเพื่อยกเลิก)" @click="setPrepTask(t, 'hard')">🔴 จัดยายาก{{ t.hardDoneAt ? ' ✓' : '' }}</button>
                <button v-if="features.pharmacyPrep && t.status !== 'done'" class="btn sm" :class="{ primary: t.prepState === 'ready' }" :disabled="busy || isLocked(t) || !prepReadyOk(t)" :title="prepReadyOk(t) || t.prepState === 'ready' ? 'จัดยาเสร็จแล้ว แจ้งสถานะ ยาพร้อม' : 'เลือก จัดเตรียมยา หรือ จัดยายาก อย่างใดอย่างหนึ่งก่อน'" @click="setPrepState(t, 'ready')">{{ isLocked(t) ? '🔒 เสร็จสิ้นแล้ว' : '✅ เสร็จสิ้น' }}</button>
              </li>
              </template>
            </ul>
            <p v-if="!recv.length" class="muted empty">ยังไม่มีใบที่รับไว้ ยิง QR / HN ที่ช่องด้านบน</p>
          </template>

          <template v-else-if="tab === 'inroom' && showNurse">
            <ul>
              <li v-for="t in hold.inRoom" :key="'ir' + t.id">
                <span class="mono num">{{ t.number }}</span>
                <span class="who"><span class="muted">{{ roomLabel(t.counter) }} · เรียก {{ fmtTime(t.calledAt) }}<template v-if="t.patientName"> · {{ t.patientName }}</template></span>
                  <span v-for="o in orderPills(t)" :key="o.k" class="ordbar" :class="[o.k, { done: o.done }]" :title="o.tip">{{ o.label }}{{ o.plain ? '' : o.done ? ' ✓ ตรวจแล้ว' : ' รอตรวจ' }}</span></span>
                <span class="chip" :class="STATUS[t.status]?.tone">{{ STATUS[t.status]?.label }}</span>
                                <button class="btn sm primary" :disabled="busy" title="หมอตรวจเสร็จแล้ว: ปิดห้องตรวจ แล้วคิวมาอยู่แท็บ รอส่งต่อ" @click="inRoomDone(t)">✓ เสร็จสิ้น</button>
              </li>
            </ul>
            <p v-if="!hold.inRoom.length" class="muted empty">ยังไม่มีคนไข้ในห้องตรวจ</p>
          </template>

          <template v-else-if="tab === 'hold' && showNurse">
            <ul class="q7 q7l hold7">
              <li v-for="t in hold.hold" :key="'h' + t.id" class="holdrow">
                <span class="tm"><b class="mono">{{ fmtTime(t.doneAt) }}</b><small>หมอเสร็จ</small></span>
                <span class="rail"><i :class="{ late: Date.now() - t.doneAt >= 15 * 60000 }"></i></span>
                <div class="card9">
                <span class="mono num">{{ t.number }}</span>
                <span class="who"><span class="muted">{{ t.patientName || (t.hn ? 'HN ' + t.hn : '') }}</span>
                  <span class="muted small mono hnvn">{{ t.patientName && t.hn ? 'HN ' + t.hn + ' · ' : (t.hn && !t.patientName ? '' : '') }}จาก {{ roomLabel(t.roomName) }}</span>
                  <span v-if="t.insName || t.doctorLabel" class="muted small hnvn">{{ t.insName ? '🪪 ' + t.insName : '' }}{{ t.insName && t.doctorLabel ? ' · ' : '' }}{{ t.doctorLabel ? '👨‍⚕️ ' + t.doctorLabel : '' }}</span></span>
                <span class="lanes">
                  <component :is="laneOf(t, L.k) ? 'button' : 'span'" v-for="L in LANES" :key="L.k" :type="laneOf(t, L.k) ? 'button' : undefined" class="lane" :class="[L.k, laneOf(t, L.k) ? (laneOf(t, L.k) === 'wait' ? 'on' : laneOf(t, L.k)) : 'off', { open: laneOpen[t.id + L.k] }]" :title="laneTip(t, L)" :aria-expanded="laneOf(t, L.k) ? !!laneOpen[t.id + L.k] : undefined" @click.stop="laneOf(t, L.k) && toggleLane(t, L.k)"><svg class="lane-ico" aria-hidden="true"><use :href="'#q-' + L.k" /></svg><template v-if="laneOf(t, L.k)"><span v-if="laneCodes(t, L.k).length" class="lane-grip" aria-hidden="true">⁝⁝</span><span v-else class="lane-t">{{ laneText(t, L.k) }}</span><span v-if="laneOpen[t.id + L.k] && laneCodes(t, L.k).length" class="lane-pop" @click.stop><b v-for="c in laneCodes(t, L.k)" :key="c">{{ c }}</b></span></template><svg v-if="laneOf(t, L.k) === 'ok'" class="lane-ok" aria-hidden="true"><use href="#q-check" /></svg></component>
                </span>
                <span class="acts">
                  <select class="input sel" :value="holdSel(t)" aria-label="ส่งต่อไป" @change="holdSet(t, $event.target.value)"><option v-for="c in HOLD_CHOICES" :key="c.key" :value="c.key">{{ c.label }}</option></select>
                  <button class="btn sm primary" :disabled="busy" @click="holdSend(t)">{{ holdBtn(t) }}</button>
                </span>
                              </div>
              </li>
            </ul>
            <p v-if="!hold.hold.length" class="muted empty">ไม่มีคิวที่รอส่งต่อ</p>
            <template v-if="features.drugCheck && hold.drug?.length">
              <div class="section-title">💊 รอตรวจว่ามียาไหม ({{ hold.drug.length }}) · ยังไม่ไปการเงิน</div>
              <ul>
                <li v-for="t in hold.drug" :key="'d' + t.id" class="holdrow">
                  <span class="mono num">{{ t.number }}</span>
                  <span class="who"><span class="muted">{{ t.patientName || '' }}<template v-if="t.hn"> · HN {{ t.hn }}</template> · <template v-if="t.drugKnown">💊 มียา · รอตรวจว่า save รับยาแล้วหรือยัง</template><template v-else-if="drugStuck(t)">ตรวจยาใน HIS ไม่ได้ · เลือกเอง</template><template v-else>กำลังตรวจรายการยาใน HIS…</template></span></span>
                  <button v-if="drugStuck(t)" class="btn sm" :disabled="busy" title="มียาที่คีย์ไว้: ส่งห้องยาจัดยาก่อน แล้วค่อยไปการเงิน" @click="drugIn(t, true)">💊 มียา</button>
                  <button v-if="drugStuck(t)" class="btn sm" :disabled="busy" title="ไม่มียา: ไปการเงินเลย ไม่ผ่านห้องยา" @click="drugIn(t, false)">🚫 ไม่มียา</button>
                </li>
              </ul>
            </template>
          </template>

          <template v-else-if="tab === 'prep' && deptId === 'PHA' && features.drugCheck">
            <ul>
              <li v-for="t in prepL" :key="'p' + t.id" class="holdrow">
                <span class="mono num">{{ t.number }}</span>
                <span class="who"><span class="muted">{{ t.patientName || '' }}<template v-if="t.hn"> · HN {{ t.hn }}</template> · มียาที่คีย์ไว้</span></span>
                <button class="btn sm primary" :disabled="busy" title="จัดยาเสร็จแล้ว: ส่งคิวไปการเงิน" @click="prepFinish(t)">✓ จัดยาเสร็จ → การเงิน</button>
              </li>
            </ul>
            <p v-if="!prepL.length" class="muted empty">ไม่มีคิวที่รอจัดยา</p>
          </template>

          <template v-else-if="tab === 'called'">
            <ul>
              <li v-for="t in calledList" :key="'c' + t.id">
                <span class="mono num">{{ t.number }}</span>
                <span class="who muted">{{ roomLabel(t.counter) }} · {{ fmtTime(t.at) }}<template v-if="t.patientName"> · {{ t.patientName }}</template></span>
                <span v-if="t.live" class="chip" :class="STATUS[t.status]?.tone">{{ STATUS[t.status]?.label }}</span>
                <button v-else-if="t.noDrugs" class="btn sm" :disabled="busy" title="กดไม่มียาผิด: ส่งคิวนี้ไปห้องยา" @click="addDrugs(t)">💊 เพิ่มห้องยา (มียา)</button>
                <template v-else-if="compact">
                  <select class="input sel" :value="rowRoom[t.id] || ''" @change="rowRoom[t.id] = $event.target.value"><option value="">— เลือกห้อง —</option><option v-for="o in roomOptions" :key="o.key" :value="o.key">{{ o.label }}</option></select>
                  <button v-if="rowRoom[t.id]" class="btn sm" :disabled="busy" @click="reopenIn(t)">↩ เรียก</button>
                </template>
                <button v-else class="btn sm" :disabled="busy || !counter" title="เรียกคิวนี้อีกครั้งที่ห้องนี้" @click="reopen({ id: t.id, number: t.number })">↩ เรียกอีกครั้ง</button>
              </li>
            </ul>
            <p v-if="!calledList.length" class="muted empty">ยังไม่มีคิวที่เรียกไปแล้ววันนี้</p>
          </template>

          <template v-else-if="tab === 'skipped'">
            <div class="find">
              <div class="section-title">เรียกคิวที่ข้ามไปแล้ว หรือหาจากเลขคิว</div>
              <input class="input" v-model="findNo" placeholder="พิมพ์เลขคิว เช่น A012" autocapitalize="characters" />
              <div v-if="findNo.trim() && !found.length" class="muted small">ไม่พบคิวที่เสร็จสิ้น/ข้ามไปของแผนกนี้วันนี้ (ถ้าคิวยังรออยู่ ให้เลือกจากแท็บรอเรียก)</div>
              <div v-for="t in found" :key="'f' + t.id" class="back-row">
                <span class="mono num">{{ t.number }}</span>
                <span class="muted">{{ t.status === 'skipped' ? 'ข้าม/ไม่มาตามเรียก' : 'เสร็จสิ้น' }} · {{ roomLabel(t.counter) }} · {{ fmtTime(t.doneAt || t.calledAt) }}</span>
                <template v-if="compact">
                  <select class="input sel" :value="rowRoom[t.id] || ''" @change="rowRoom[t.id] = $event.target.value"><option value="">— เลือกห้อง —</option><option v-for="o in roomOptions" :key="o.key" :value="o.key">{{ o.label }}</option></select>
                  <button v-if="rowRoom[t.id]" class="btn sm" :disabled="busy" @click="reopenIn(t); findNo = ''">↩ เรียก</button>
                </template>
                <button v-else class="btn sm" :disabled="busy || !counter" @click="reopen(t); findNo = ''">↩ เรียกที่ {{ roomLabel(counter) }}</button>
              </div>
            </div>
            <ul v-if="!findNo.trim()">
              <li v-for="t in missed" :key="'s' + t.id">
                <span class="mono num">{{ t.number }}</span>
                <span class="who muted">{{ roomLabel(t.counter) }} · {{ fmtTime(t.doneAt || t.calledAt) }}<template v-if="t.patientName"> · {{ t.patientName }}</template></span>
                <template v-if="compact">
                  <select class="input sel" :value="rowRoom[t.id] || ''" @change="rowRoom[t.id] = $event.target.value"><option value="">— เลือกห้อง —</option><option v-for="o in roomOptions" :key="o.key" :value="o.key">{{ o.label }}</option></select>
                  <button v-if="rowRoom[t.id]" class="btn sm" :disabled="busy" @click="reopenIn(t)">↩ เรียก</button>
                </template>
                <button v-else class="btn sm" :disabled="busy || !counter" @click="reopen(t)">↩ เรียกที่ {{ roomLabel(counter) }}</button>
              </li>
            </ul>
            <p v-if="!missed.length && !findNo.trim()" class="muted empty">ไม่มีคิวที่ข้าม</p>
          </template>

          <template v-else-if="tab === 'cancelled'">
            <ul>
              <li v-for="t in cancelled" :key="'x' + t.id">
                <span class="mono num">{{ t.number }}</span>
                <span class="who muted">ยกเลิกเมื่อ {{ fmtTime(t.doneAt) }}<template v-if="t.patientName"> · {{ t.patientName }}</template></span>
                <span v-if="t.replacedBy" class="chip warn" title="ออกเลขใหม่แทนแล้ว จึงกู้คืนไม่ได้">↪ แทนด้วย {{ t.replacedBy }}</span>
                <button v-else class="btn sm" :disabled="busy" title="กลับไปรอเรียก เลขเดิม ลำดับเดิม" @click="restore(t)">↩ กู้คืน</button>
              </li>
            </ul>
            <p v-if="!cancelled.length" class="muted empty">ไม่มีคิวที่ยกเลิกวันนี้</p>
          </template>

          <template v-else>
          <label v-if="hiddenWaiting || showAllWaiting" class="allq"><input type="checkbox" v-model="showAllWaiting" /> แสดงคิวที่ช่องนี้เรียกไม่ได้ด้วย (ชั้น/โซน/กลุ่มอื่น){{ showAllWaiting ? '' : ' · ซ่อนอยู่ ' + hiddenWaiting + ' คิว' }}</label>
          <p v-if="vnMissed && waitingAll.length" class="muted">ไม่พบ VN ที่ลงท้าย "{{ qWait.trim() }}" ในคิวที่รอ · ที่แสดงคือคิวที่เลขคิว/HN ตรงแทน</p>
          <transition-group name="fade" tag="ul" :class="{ many: waitingRows.length > 10, q7: true, q7l: features.orderBadge, q7c: compact }" :css="waitingRows.length <= 40">
            <li v-for="({ t, i }, k) in waitingRows" :key="t.id" :class="{ dim: (!compact && t.eligible === false) || prepHold(t), docfirst: !!docHead(k) }" :data-doc="docHead(k)" :title="prepHold(t) ? prepDoing(t) + ' · การเงินเรียกไม่ได้จนกว่าจะกดเสร็จสิ้น' : t.eligible === false ? 'ช่อง/ห้องนี้เรียกคิวนี้ไม่ได้ (คนละกลุ่ม/โซน หรือรอแพทย์ท่านอื่น)' : ''">
              <span class="tm"><b class="mono">{{ fmtTime(regOf(t)) }}</b><small>ลงทะเบียน</small></span>
              <span class="rail"><i :class="{ late: waitLate(t) }"></i></span>
              <div class="card9">
                <span class="mono num">{{ t.number }}</span>
                <span class="who">
                  <span v-if="prioLabel[t.priority]" class="chip warn">{{ prioLabel[t.priority] }}</span>
                  <span v-if="t.requestedDoctorName" class="chip">👨‍⚕️ {{ t.requestedDoctorName }}</span>
                  <span v-if="t.stationChange" class="chip warn" title="คิวเดิมถูกยกเลิกแล้ว ออกเลขใหม่แทน">↪ {{ t.stationChange.reason === 'ins' ? 'เปลี่ยนสิทธิ์' : 'เปลี่ยนสถานี' }} · เดิม {{ t.stationChange.fromNumber }}</span>
                  <span v-if="routeTags(t)" class="chip">{{ routeTags(t) }}</span>
                  <template v-else-if="hasRules">
                    <select class="input sel" :value="editRoute[t.id]?.group || ''" @change="chooseRoute(t, 'group', $event.target.value)"><option value="">กลุ่ม?</option><option v-for="g in groupChoices(t.zone || editRoute[t.id]?.zone)" :key="g.id" :value="g.id">{{ g.name }}</option></select>
                    <select class="input sel" :value="editRoute[t.id]?.zone || ''" @change="chooseRoute(t, 'zone', $event.target.value)"><option value="">โซน?</option><option v-for="z in examZones" :key="z.id" :value="z.id">{{ z.name }}</option></select>
                  </template>
                  <span class="muted">{{ t.patientName || 'รอ ' + waitMin(t) + ' นาที' }}</span>
                  <span v-if="t.orderFrom" class="chip" :title="'มีรายการสั่งใน HIS จากคิว ' + t.orderFrom.number">📥 จากคิว {{ t.orderFrom.number }}</span>
                  <span v-if="dept?.entry && t.hn" class="muted small mono hnvn">HN {{ t.hn }}<template v-if="t.vns?.length"> · VN {{ t.vns.join(', ') }}</template></span>
                  <span class="muted small mono wtl" :class="{ late: waitLate(t) }" :title="'รอมาแล้ว ' + waitHM(t) + ' (ชม:นาที)'">รอมา {{ waitHM(t) }}</span>
                <span v-if="t.insName" class="chip ins" title="สิทธิ์การรักษา">🪪 {{ t.insName }}</span>
                <span v-if="t.doctorLabel && !t.requestedDoctorName" class="chip doc" title="แพทย์ตามรายการใน HIS">👨‍⚕️ {{ t.doctorLabel }}</span>
                  <button v-if="(features.mergeVisits && t.sibs?.length) || (t.orderCodes && !features.orderBadge)" type="button" class="sibbtn" :class="{ on: sibPop.id === t.id }" title="ดูคิวอื่นของคนไข้คนนี้" aria-label="ดูคิวอื่นของคนไข้คนนี้" @click.stop="openSibs(t, $event)">⋯</button>
                  <span v-if="qWait.trim() && t.vns?.length" class="chip" :class="{ ok: vnMatches(qWait, t) }">VN {{ t.vns.join(', ') }}</span>
                  <span v-if="t.docAt && features.pharmacyReceive" class="chip ok" title="ห้องยารับเอกสารแล้ว">📄 {{ fmtTime(t.docAt) }}</span>
                  <span v-if="t.scrAt && !t.scrDoneAt && features.screening" class="chip warn" :title="'เรียกซักประวัติที่ ' + (t.scrLabel || t.scrCounter)">🩺 กำลังซักประวัติ</span>
                  <span v-else-if="t.scrDoneAt && features.screening" class="chip ok" title="ซักประวัติ / วัดความดันแล้ว">🩺 ✓</span>
                  <span v-if="prepHold(t)" class="chip warn" title="การเงินเรียกไม่ได้จนกว่าห้องยาจะกดเสร็จสิ้น">{{ prepDoing(t) }}</span>
                  <span v-else-if="t.prepAt && features.pharmacyPrep" class="chip" :class="t.prepState === 'ready' ? 'ok' : 'warn'" title="สถานะของห้องยา (แสดงบนจอ)">{{ PREP_LABEL[t.prepState] || '⏳ จัดยา' }}</span>
                  <span v-if="t.away" class="chip warn" title="HIS ส่งคนไข้ไปจุดอื่นแล้ว (เช่น การเงิน) โดยยังไม่ได้เรียกที่นี่ คิวนี้ไม่ถูกนับในเวลารอของคนอื่น แต่ยังเรียกได้ตามปกติ">ไปสถานี {{ t.away }} แล้ว</span>
                </span>
                <span v-if="features.orderBadge" class="lanes">
                  <component :is="laneOf(t, L.k) ? 'button' : 'span'" v-for="L in LANES" :key="L.k" :type="laneOf(t, L.k) ? 'button' : undefined" class="lane" :class="[L.k, laneOf(t, L.k) ? (laneOf(t, L.k) === 'wait' ? 'on' : laneOf(t, L.k)) : 'off', { open: laneOpen[t.id + L.k] }]" :title="laneTip(t, L)" :aria-expanded="laneOf(t, L.k) ? !!laneOpen[t.id + L.k] : undefined" @click.stop="laneOf(t, L.k) && toggleLane(t, L.k)"><svg class="lane-ico" aria-hidden="true"><use :href="'#q-' + L.k" /></svg><template v-if="laneOf(t, L.k)"><span v-if="laneCodes(t, L.k).length" class="lane-grip" aria-hidden="true">⁝⁝</span><span v-else class="lane-t">{{ laneText(t, L.k) }}</span><span v-if="laneOpen[t.id + L.k] && laneCodes(t, L.k).length" class="lane-pop" @click.stop><b v-for="c in laneCodes(t, L.k)" :key="c">{{ c }}</b></span></template><svg v-if="laneOf(t, L.k) === 'ok'" class="lane-ok" aria-hidden="true"><use href="#q-check" /></svg></component>
                </span>
                <span class="acts">
                <template v-if="compact">
                  <select class="input sel" :value="rowRoom[t.id] || ''" @change="rowRoom[t.id] = $event.target.value"><option value="">— เลือกห้อง —</option><option v-for="o in roomOptions" :key="o.key" :value="o.key">{{ o.label }}</option></select>
                  <button v-if="rowRoom[t.id]" class="btn sm" :disabled="busy || prepHold(t)" @click="callIn(t)">{{ 'callIn(t)'.startsWith('callIn') ? '📣 เรียก' : '↩ เรียก' }}</button>
                </template>
                <template v-else>
                <button class="btn sm" :disabled="busy || !counter || t.eligible === false || prepHold(t)" :title="t.eligible === false ? 'ช่องนี้เรียกไม่ได้ (คนละกลุ่ม/โซน หรือรอแพทย์ท่านอื่น)' : 'เรียกคิวนี้เลย (ข้ามลำดับ)'" @click="callNext(t)">📣 เรียก</button>
                <button v-if="canMerge(t)" class="btn sm" :disabled="busy || !counter || t.eligible === false || prepHold(t)" title="เรียกคิวนี้พร้อมกับคิวอื่นของผู้ป่วยรายเดียวกันที่รออยู่ที่นี่" @click="callNext(t, true)">📣 เรียกรวม</button>
                </template>
                <button v-if="deptId === 'PHA' && features.pharmacyPrep" class="btn sm" :class="{ ghost: t.prepAt }" :disabled="busy || isLocked(t)" :title="t.prepAt ? 'เอาออกจากรายการรอจัดเตรียมยา' : 'ให้คนไข้เห็นว่ากำลังรอจัดเตรียมยา'" @click="setPrep(t, !t.prepAt)">{{ t.prepAt ? '⏳ ✓' : '⏳' }}</button>
                <button class="btn ghost sm" title="ยกเลิกคิว" @click="cancelQueue(t)">✕</button>
                </span>
            
              </div>
            </li>
          </transition-group>
          <button v-if="moreRows" type="button" class="btn ghost more-rows" @click="rowLimit += ROW_STEP">แสดงเพิ่ม (อีก {{ moreRows }} คิว) · ค้นหาด้านบนเพื่อหาคิวที่ต้องการ</button>
          <p v-if="!waitingShown.length" class="muted empty">ไม่มีคิวรอ 🎉</p>
          <p v-else-if="!waitingAll.length" class="muted empty">ไม่พบ "{{ qWait }}" ในคิวที่รอ</p>

          <template v-if="otherServing.length">
            <div class="section-title" style="margin-top:20px">จุดบริการอื่นในแผนก</div>
            <ul>
              <li v-for="t in otherServing" :key="t.id">
                <span class="mono num">{{ t.number }}</span>
                <span class="who muted">{{ roomLabel(t.counter) }}</span>
                <span class="chip" :class="STATUS[t.status].tone">{{ STATUS[t.status].label }}</span>
                <button v-if="compact" class="btn sm" title="เปิดห้องนี้ เพื่อเรียกซ้ำ / เสร็จสิ้น / ข้าม" @click="openServing(t)">จัดการ</button>
              </li>
            </ul>
          </template>
          </template>
        </div>
      </section>
    </template>

    <div v-if="sibPop.id && (sibRows.length || (sibTicket?.orderCodes && !features.orderBadge))" class="sibpop" role="dialog" aria-label="รายการสั่งและคิวอื่นของคนไข้คนนี้" :style="{ ...(sibPop.up ? { bottom: sibPop.bottom + 'px' } : { top: sibPop.top + 'px' }), left: sibPop.left + 'px' }" @click.stop>
      <div v-for="(codes, k) in (features.orderBadge ? {} : (sibTicket?.orderCodes || {}))" :key="k" class="sibline"><span class="oi">{{ k === 'lab' ? '🧪' : '🦴' }}</span> <span class="mono">{{ codes.join(', ') }}</span></div>
      <div v-if="sibRows.length" class="muted small">คิวอื่นของคนไข้คนนี้</div>
      <div v-for="x in sibRows" :key="x.code" class="sibline"><span class="oi">{{ depts.find(d => d.id === x.departmentId)?.icon || '🧾' }}</span> <b class="mono">{{ x.number }}</b> {{ x.held ? 'รอพยาบาลส่งต่อ' : x.deptName + ' — ' + (STATUS_TH[x.status] || x.status) }}</div>
    </div>
    <transition name="fade"><div v-if="toast" class="toast">{{ toast }}</div></transition>
  </main>
</template>

<style scoped>
.account { display: flex; gap: 14px; align-items: center; justify-content: flex-end; font-size: 13px; margin-bottom: 8px; }
.link { background: none; border: 0; padding: 0; font: inherit; color: var(--accent); cursor: pointer; }
.sibbtn { flex: none; min-width: 32px; min-height: 28px; padding: 0 8px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: var(--muted); font: inherit; font-weight: 700; line-height: 1; cursor: pointer; }
.sibbtn.on, .sibbtn:hover { color: var(--accent); border-color: var(--accent); }
.sibpop { position: fixed; z-index: 40; width: 320px; max-width: calc(100vw - 16px); padding: 10px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--panel-solid, #fff); box-shadow: 0 10px 30px rgba(0, 0, 0, .25); display: flex; flex-direction: column; gap: 6px; }
.sibline { font-size: 14px; }
.sibline .oi { font-size: 16px; }
.holdpick { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.holdpick .chip { cursor: pointer; min-height: 36px; display: inline-flex; align-items: center; gap: 6px; }
.link:hover { text-decoration: underline; }
.login { max-width: 420px; width: 100%; margin: 0 auto; padding: 28px 32px; }
/* the sign-in page is one card in the middle of the window: it fits the window, no scroll bar */
.container:has(> .login) { padding-top: 32px; padding-bottom: 16px; }
/* the working page (queue lists, call panel) uses the width of the screen instead of the 1200px column of the other pages, so a wide monitor has no empty bands on the sides */
.container:has(> .layout) { max-width: min(1900px, 100%); }
.login h2 { margin-bottom: 6px; }
.login form { margin-top: 18px; }
.err { color: var(--danger); margin: 0; }
.rooms-pick { padding: 14px 16px; margin-bottom: 16px; }
.set-bar { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.set-now { font-size: 14px; }
.set-body { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
.rp-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
.rp-selects { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.rp-selects label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
.rp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 10px; }
.rp { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 12px 8px; font: inherit; color: var(--text); cursor: pointer; border-radius: 14px; border: 1px solid var(--line); background: rgba(255,255,255,.03); transition: transform .12s, border-color .15s; }
.rp:hover { transform: translateY(-2px); border-color: var(--line-strong); }
.rp.busy { border-color: color-mix(in srgb, var(--c) 55%, transparent); background: color-mix(in srgb, var(--c) 10%, transparent); }
.rp.sel { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent) inset, 0 8px 24px -10px var(--accent); }
.rp-name { font-size: 13px; color: var(--muted); }
.rp-num { font-size: 22px; font-weight: 700; }
.rp:not(.busy) .rp-num { font-size: 16px; font-weight: 500; color: var(--muted); }
.auto-note { font-size: 13px; margin: 6px 0 0; }
.back { margin-top: 16px; border-top: 1px dashed var(--line); padding-top: 12px; }
.back-row { display: flex; align-items: center; gap: 12px; padding: 6px 0; }
.back-row .num { font-size: 18px; min-width: 64px; }
.back-row .muted { flex: 1; font-size: 13px; }
.back.find .input { margin: 6px 0 8px; }
.small { font-size: 12.5px; margin: 6px 0 2px; }
.langs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 14px 0 8px; }
.seg { font: inherit; font-size: 14px; padding: 7px 14px; border-radius: 999px; border: 1px solid var(--line-strong); background: transparent; color: var(--muted); cursor: pointer; }
.seg.on { color: var(--on-accent, #04101c); background: var(--accent); border-color: transparent; font-weight: 600; }
.toolbar { display: flex; flex-wrap: wrap; gap: 16px; padding: 16px 18px; align-items: flex-end; margin-bottom: 16px; }
.toolbar label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); min-width: 220px; }
.room-badge { display: flex; flex-direction: column; gap: 2px; }
.room-badge b { font-size: 26px; }
.doc-pick { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); min-width: 240px; }
.pin-top { max-height: 45vh; overflow: auto; flex: none; padding-bottom: 4px; }
/* desktop: the page itself does not scroll; the top (pin-top) stays and only the lists scroll inside their panels */
@media (min-width: 861px) {
  .container:has(> .pin-top):has(> .layout) { height: calc(100vh - 68px); padding-top: 10px; padding-bottom: 8px; box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden; }
  .container:has(> .pin-top):has(> .layout) > .layout { flex: 1; min-height: 0; align-items: stretch; }
  .container:has(> .pin-top):has(> .layout) > .layout > .waiting, .container:has(> .pin-top):has(> .layout) > .layout > .current { position: static; max-height: none; height: 100%; overflow: auto; }
}
.wait-head { position: sticky; top: 0; z-index: 5; margin: calc(var(--wpy, 12px) * -1) calc(var(--wpx, 14px) * -1) 6px; padding: 10px var(--wpx, 14px) 4px; background: var(--panel-solid, #0f182b); border-radius: 12px 12px 0 0; } /* the header (scan box, strips, tabs) stays; only the list scrolls */
@media (max-width: 860px) { .wait-head { position: static; } }
.pha-head { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; }
.pha-stats { display: flex; flex-wrap: wrap; gap: 6px; }
.prep-strips { display: grid; gap: 6px; margin: 0 0 10px; padding: 8px 10px; border: 1px solid var(--line, rgba(255,255,255,.14)); border-radius: 10px; }
.prep-strip { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.prep-strip > b { min-width: 150px; }
.done-head { margin-top: 10px; padding: 4px 0; list-style: none; }
.done-head .link { font-weight: 600; }
.waiting li.dim { opacity: .45; }
.find { margin-bottom: 12px; }
.allq { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); margin: 0 0 10px; cursor: pointer; }
.stickhead { position: sticky; top: calc(var(--wpy, 20px) * -1); z-index: 25; margin: calc(var(--wpy, 20px) * -1) calc(var(--wpx, 20px) * -1) 8px; padding: var(--wpy, 20px) var(--wpx, 20px) 4px; background: var(--panel-solid, var(--panel, #fff)); }
.waiting { --wpx: 20px; --wpy: 20px; }
.tabs { display: flex; gap: 6px; margin-bottom: 8px; align-items: center; flex-wrap: nowrap; }
.tabs .tab { flex: 0 0 auto; padding: 6px 12px; font-size: 16px; white-space: nowrap; }
.tabs .tab .tl, .tabs .tab .tab-sub { display: none; }
.tabs .tab.on .tl { display: none; }
.tabs .qfind { flex: 1 1 220px; min-width: 120px; margin: 0; }
.tabs .q7legend { margin: 0 0 0 auto; flex: 0 0 auto; }
.q7head { margin-top: 2px; }
.tab { flex: 1; padding: 9px 10px; border-radius: 10px; border: 1px solid var(--line, rgba(255,255,255,.12)); background: transparent; color: var(--muted); font: inherit; font-weight: 600; cursor: pointer; }
.tab b { margin-left: 4px; color: var(--text, #fff); }
.tab.on { background: color-mix(in srgb, var(--accent) 16%, transparent); border-color: var(--accent); color: var(--text); }
.kbd { margin-left: auto; font-size: 13px; }
.kbd .mono { border: 1px solid var(--line-strong); border-radius: 6px; padding: 1px 6px; color: var(--text); }
.modebar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 10px; }
.rp-room { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); min-width: 260px; }
.layout.one { grid-template-columns: minmax(0, 720px); }
.next-up { text-align: center; margin: 6px 0 0; font-size: 16px; }
.next-up b { color: var(--text); font-size: 20px; }
.pick-first { padding: 18px; text-align: center; font-size: 17px; }
.layout { display: grid; grid-template-columns: 1.2fr 1fr; gap: 16px; align-items: start; }
.current { padding: 24px; border-top: 3px solid var(--c); display: flex; flex-direction: column; gap: 14px; }
.cur-num { font-size: clamp(72px, 10vw, 120px); font-weight: 700; line-height: 1; font-family: var(--display); color: var(--text); }
.cur-meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 14px; }
.patient { padding: 10px 14px; border-radius: 10px; background: rgba(255,255,255,.04); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
.journey { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; font-size: 13px; }
.journey li { padding: 3px 10px; border-radius: 999px; background: rgba(255,255,255,.04); color: var(--muted); }
.journey li.done { text-decoration: line-through; opacity: .6; }
.journey li.current { background: color-mix(in srgb, var(--c) 22%, transparent); color: var(--text); font-weight: 600; }
.route { display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 12px; border: 1px solid var(--c); background: color-mix(in srgb, var(--c) 8%, transparent); }
.route .opt { display: flex; align-items: center; gap: 10px; font-size: 17px; cursor: pointer; }
.route .opt input { width: 20px; height: 20px; }
.transfer { display: flex; gap: 8px; }
.transfer .input { flex: 1; }
.transfer .btn { flex: none; white-space: nowrap; }
.idle { padding: 40px 0; text-align: center; font-size: 18px; }
.call { width: 100%; margin-top: 6px; }
.waiting { padding: 20px; max-height: calc(100vh - 220px); overflow: auto; }
.waiting ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.waiting li { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 10px; background: rgba(255,255,255,.03); }
.idx { width: 22px; color: var(--muted); font-size: 13px; }
.num { font-size: 20px; font-weight: 600; min-width: 62px; }
.who { flex: 1; display: flex; gap: 8px; align-items: center; font-size: 14px; }
.sm { padding: 4px 10px; font-size: 13px; }
.empty { text-align: center; padding: 20px 0; }
@media (max-width: 860px) { .layout { grid-template-columns: 1fr; } .kbd { display: none; } }
.rt-pick { display: flex; gap: 10px; flex-wrap: wrap; margin: 8px 0; }
.rt-pick label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
.req { color: var(--danger); }
.sel { width: auto; padding: 2px 6px; font-size: 13px; }
.mini { position: fixed; inset: 0; z-index: 9999; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; cursor: pointer; user-select: none; background: linear-gradient(135deg, #0e7490, #4338ca); color: #fff; text-align: center; padding: 6px; }
.mini-n { font-size: 64px; font-weight: 800; line-height: 1; }
.mini-l { font-size: 15px; font-weight: 600; }
.mini-next { font-size: 15px; font-weight: 700; }
.mini.has .mini-n { animation: miniblink 1.1s steps(1, end) infinite; }
.mini.flash { animation: miniflash .6s steps(1, end) infinite; }
@keyframes miniblink { 0%, 55% { opacity: 1; } 56%, 100% { opacity: .15; } }
@keyframes miniflash { 0%, 50% { background: #dc2626; } 51%, 100% { background: #f59e0b; } }
.fold-bar { display: flex; justify-content: flex-end; align-items: center; gap: 14px; margin: -8px 0 10px; font-size: 14px; }
/* tighter, for a long queue: the call panel stays in view, the list takes the room and runs in two columns when it is long */
.account { margin-bottom: 2px; }
.modebar { margin: 0 0 6px; }
.toolbar { padding: 8px 12px; gap: 10px; margin-bottom: 10px; }
.toolbar label { min-width: 170px; gap: 3px; }
.layout { grid-template-columns: minmax(340px, 0.8fr) 1.6fr; gap: 12px; }
.current { padding: 14px 16px; gap: 8px; position: sticky; top: calc(64px + var(--pin-h, 0px)); }
.cur-num { font-size: clamp(56px, 7vw, 84px); }
.cur-meta { gap: 6px; font-size: 13px; }
.patient { padding: 6px 10px; }
.idle { padding: 14px 0; font-size: 16px; }
.langs { margin: 6px 0 4px; }
.seg { padding: 4px 11px; font-size: 13px; }
.waiting { padding: 12px 14px; max-height: calc(100vh - 130px); --wpx: 14px; --wpy: 12px; }
.tabs { margin-bottom: 8px; }
.tab { padding: 6px 8px; font-size: 14px; }
.qfind { margin-bottom: 8px; }
.waiting ul { gap: 4px; }
.waiting ul.many { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 4px 8px; }
.waiting li { gap: 8px; padding: 5px 10px; border-radius: 8px; }
.waiting li:hover { background: rgba(255,255,255,.07); }
.waiting ul > li:first-child { box-shadow: inset 3px 0 0 var(--accent); }
.idx { width: 20px; font-size: 12px; }
.num { font-size: 18px; min-width: 56px; }
.who { gap: 6px; font-size: 13px; min-width: 0; overflow: hidden; }
.who .chip { font-size: 11px; padding: 1px 7px; }
.who > .muted:not(.small) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.scr-panel { display: flex; flex-direction: column; gap: 10px; padding: 16px; margin-bottom: 12px; }
.drug-ask { display: flex; flex-direction: column; gap: 10px; margin: 12px 0; padding: 14px; border: 2px solid var(--c, #60a5fa); border-radius: 12px; background: color-mix(in srgb, var(--c, #60a5fa) 10%, transparent); }
.drug-btns { display: flex; gap: 10px; flex-wrap: wrap; }
.drug-btns .btn { flex: 1; min-width: 180px; }
.more-rows { width: 100%; margin-top: 8px; }
.scr-room { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-weight: 600; }
.scr-room .input { max-width: 260px; }
.scr-panel ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.scr-panel li { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 10px; border: 1px solid var(--line, rgba(255,255,255,.14)); border-radius: 10px; }
.scr-panel .who { flex: 1; min-width: 120px; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.pha-box { display: flex; flex-direction: column; gap: 6px; padding: 6px 10px; margin-bottom: 6px; border: 1px solid var(--line, rgba(255,255,255,.14)); border-radius: 12px; }
.pha-scan { display: flex; gap: 8px; flex-wrap: nowrap; align-items: center; }
.pha-scan .section-title { margin: 0; white-space: nowrap; font-size: 14px; }
.tab-sub { font-weight: 400; font-size: 12px; margin-left: 4px; white-space: nowrap; }
.pha-scan .input { flex: 1; min-width: 120px; padding-top: 5px; padding-bottom: 5px; }
.pha-got { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.sm { padding: 3px 9px; font-size: 12.5px; }
/* compact top: one line for the user / mode / shortcuts, the room choice in one thin row; both columns stay in view and the long list scrolls inside its own panel */
.topbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; margin: 0 0 6px; }
.topbar .modebar, .topbar .account { margin: 0; }
.topbar .kbd { margin-left: 0; }
.topbar .account { margin-left: auto; }
.rooms-pick { padding: 8px 12px; margin-bottom: 8px; }
.rooms-pick .rp-selects { margin-bottom: 0; gap: 8px 12px; align-items: center; }
.rooms-pick .rp-selects label { flex-direction: row; align-items: center; gap: 6px; }
.rooms-pick .rp-selects .input { padding-top: 4px; padding-bottom: 4px; }
.rooms-pick .rp-head { margin-bottom: 6px; }
.layout { align-items: start; }
.waiting { position: sticky; top: calc(64px + var(--pin-h, 0px)); max-height: calc(100vh - 84px - var(--pin-h, 0px)); }
.current { max-height: calc(100vh - 84px - var(--pin-h, 0px)); overflow: auto; }
.layout.solo { grid-template-columns: minmax(0, 1fr); }
.layout.solo .waiting { position: static; }
/* solo = the call panel is hidden (no room chosen yet): the list takes the whole width, not the narrow first column */
@media (max-width: 860px) { .waiting { position: static; max-height: none; } .current { max-height: none; } }
@media (max-width: 860px) { .layout { grid-template-columns: 1fr; } .current { position: static; } }
/* small screens (iPad upright, phones, a narrow window): one column, the top line folded behind ☰, nothing wider than the screen */
.waiting ul.many { grid-template-columns: repeat(auto-fill, minmax(min(440px, 100%), 1fr)); }
/* the hand-over (รอส่งต่อ) list: same look as the waiting list */
.waiting ul.q7.hold7 { --acts-w: 380px; }
.waiting ul.hold7 .acts .sel { width: 190px; flex: 0 1 190px; }
.q7head.hold7h { --acts-w: 380px; }
.q7head.hold7h .q7h > :nth-child(4) { padding-left: 76px; }
/* the waiting list: one row per patient. queue number | who (name, HN / VN) | three fixed lanes Lab, X-ray and drugs | wait time | room choice and buttons */
.waiting ul.many { grid-template-columns: repeat(auto-fill, minmax(min(760px, 100%), 1fr)); }
.waiting ul.q7l.many { grid-template-columns: 1fr; }
/* timeline (agenda): registration time on the left, a line with a dot (red = waiting too long), and one card per patient */
.waiting ul.q7 { --acts-w: 150px; }
.waiting ul.q7c, .q7head.q7c { --acts-w: 340px; }
.waiting ul.q7 > li { display: grid; grid-template-columns: 64px 18px minmax(0, 1fr); gap: 0 12px; align-items: stretch; padding: 0; background: transparent; border: 0; border-radius: 0; }
.waiting ul.q7 > li:hover { background: transparent; }
.waiting ul.q7 > li.docfirst::before { grid-column: 1 / -1; }
.waiting ul.q7 .tm { text-align: right; padding: 15px 0 0 6px; font-weight: 700; font-size: 15px; line-height: 1.15; }
.waiting ul.q7 .tm small { display: block; font-weight: 400; color: var(--muted); font-size: 11.5px; white-space: nowrap; }
.waiting ul.q7 .rail { position: relative; }
.waiting ul.q7 .rail::before { content: ''; position: absolute; left: 8px; top: 0; bottom: 0; width: 2px; background: var(--line-strong, rgba(127,127,127,.35)); }
.waiting ul.q7 .rail i { position: absolute; left: 2px; top: 19px; width: 14px; height: 14px; border-radius: 50%; background: var(--panel-solid, var(--panel)); border: 3px solid var(--accent); box-sizing: border-box; }
.waiting ul.q7 .rail i.late { border-color: var(--danger, #d93a3a); }
.waiting ul.q7 > li:first-child .rail::before { top: 19px; } .waiting ul.q7 > li:last-child .rail::before { bottom: calc(100% - 26px); }
.waiting ul.q7 .card9 { display: grid; grid-template-columns: 62px minmax(0, 1fr) var(--acts-w); align-items: center; gap: 4px 12px; margin: 5px 0; padding: 9px 14px; background: var(--panel-solid, var(--panel)); border: 1px solid var(--line, rgba(127,127,127,.28)); border-radius: 12px; }
.waiting ul.q7l .card9 { grid-template-columns: 62px minmax(0, 1fr) 228px var(--acts-w); }
.waiting ul.q7 .card9:hover { border-color: var(--accent); }
.waiting ul.q7 .card9 > .who { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; overflow: visible; min-width: 0; margin: 0; }
.waiting ul.q7 .card9 > .who > .muted:not(.small) { order: 2; flex: 1 0 100%; color: var(--text, inherit); font-weight: 600; font-size: 14.5px; white-space: normal; }
.waiting ul.q7 .card9 > .who .hnvn, .waiting ul.q7 .card9 > .who .wtl { order: 3; font-size: 12.5px; }
.waiting ul.q7 .card9 > .who .wtl { font-weight: 700; } .waiting ul.q7 .card9 > .who .wtl.late { color: var(--danger, #d93a3a); }
.waiting ul.q7 .card9 > .who .sibbtn { order: 4; }
.waiting ul.q7 .card9 .num { font-size: 21px; font-weight: 700; }
.waiting ul.q7 .acts { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.waiting ul.q7 .acts .sel { width: 190px; flex: 0 1 190px; min-width: 0; }
.waiting ul.q7 .acts .btn { flex: none; white-space: nowrap; }
.q7head { --acts-w: 150px; display: block; margin: 0 0 2px; padding-left: 121px; }
.q7h { display: grid; grid-template-columns: 62px minmax(0, 1fr) 228px var(--acts-w); gap: 4px 12px; padding: 0 0 2px; font-size: 12.5px; font-weight: 700; color: var(--muted); white-space: nowrap; }
.q7head.q7c .q7h > :nth-child(4) { padding-left: 98px; }
.q7h > span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; }
.q7hl { display: flex; gap: 6px; } .q7hl > span { width: 72px; text-align: center; }
/* the list answers to ITS OWN width, not the screen's: beside the call panel (a tablet, a narrow window) the cards stack (name on top, order lanes, then the room + buttons) so nothing is squeezed or overlaps */
.waiting { container-type: inline-size; container-name: wl; }
.lanes { display: flex; gap: 6px; width: 228px; }
.lane { position: relative; display: flex; align-items: center; justify-content: center; gap: 4px; width: 72px; height: 38px; padding: 0 6px; cursor: pointer; font: inherit; border-radius: 9px; --c: #1d6fd8; min-width: 0; }
.lane-t { font-size: 12px; font-weight: 700; line-height: 1.25; min-width: 0; display: flex; flex-wrap: wrap; gap: 0 7px; justify-content: center; text-align: center; }
.lane.xray { --c: #7a3fe0; } .lane.rx { --c: #c9740a; }
.lane-ico { flex: none; width: 19px; height: 19px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.lane.on { color: var(--c); border: 1.5px solid var(--c); background: color-mix(in srgb, var(--c) 13%, transparent); }
.lane.on.lab, .lane.on.xray { color: var(--text, #111); border: 1.5px solid var(--line-strong, rgba(127,127,127,.55)); background: var(--panel-solid, #fff); }
.lane.done { color: #3a2c00; border: 1.5px solid #c99a00; background: #f6c928; }
.lane.ok { color: #fff; border: 1.5px solid #147a41; background: #1f9d55; }
.lane.bad { color: #fff; border: 1.5px solid #b02525; background: #d93a3a; }
.q7legend { display: flex; gap: 14px; justify-content: flex-end; font-size: 12px; color: var(--muted); margin: 0 0 4px; }
.q7legend i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 4px; vertical-align: -1px; border: 1.5px solid var(--line-strong, #999); }
.chip.ins { white-space: nowrap; } .chip.doc { white-space: nowrap; }
.lane-grip { font-size: 14px; font-weight: 900; letter-spacing: -2px; line-height: 1; }
.lane-pop { position: absolute; z-index: 30; top: calc(100% + 4px); left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; gap: 3px; min-width: 100px; padding: 7px 10px; border-radius: 10px; background: var(--panel-solid, #fff); color: var(--text, #111); border: 1px solid var(--line-strong, rgba(127,127,127,.5)); box-shadow: 0 8px 24px rgba(0,0,0,.3); font-size: 13px; text-align: left; cursor: default; }
.lane-pop b { white-space: nowrap; }
.lane.off { color: var(--line-strong, rgba(127,127,127,.4)); border: 1.5px dashed var(--line-strong, rgba(127,127,127,.4)); opacity: .55; }
.lane-ok { position: absolute; right: -4px; top: -5px; width: 16px; height: 16px; padding: 2px; border-radius: 50%; background: #0f7a4f; color: #fff; fill: none; stroke: currentColor; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
:root[data-theme='dark'] .lane.on, .dark .lane.on { color: color-mix(in srgb, var(--c) 55%, #fff); }
:root[data-theme='dark'] .lane.on.lab, :root[data-theme='dark'] .lane.on.xray { color: var(--text, #eee); background: rgba(255,255,255,.07); }
.waiting li > .sel { flex: 0 1 190px; min-width: 0; }
.who > .muted { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.who .chip { flex: none; }
.waiting li > .btn { flex: none; white-space: nowrap; }
@media (min-width: 521px) { .waiting li > .who { min-width: 96px; } }
@media (max-width: 860px) {
  .container { padding: 10px 10px 40px; }
  .morebtn { display: block; margin: 0 0 6px auto; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: none; border: 1px solid var(--line); border-radius: 999px; padding: 3px 12px; font: inherit; font-size: 12.5px; color: var(--muted); cursor: pointer; }
  .topbar .account { margin-left: 0; flex-wrap: wrap; justify-content: flex-start; }
  .rooms-pick .rp-selects { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 6px 10px; }
  .rooms-pick .rp-selects label { flex-direction: column; align-items: stretch; gap: 2px; font-size: 12px; min-width: 0; }
  .rooms-pick .rp-selects .input { width: 100%; min-width: 0; }
  .rp-room { min-width: 0; }
  .toolbar label { min-width: 0; flex: 1 1 140px; }
  .room-badge b { font-size: 20px; }
  .current { padding: 12px; }
  .waiting { padding: 10px; --wpx: 10px; --wpy: 10px; }
  .actions .btn { flex: 1 1 auto; }
  .auto-note { display: none; }
  .back-row { flex-wrap: wrap; }
}
@media (max-width: 520px) {
  .container { padding: 6px 6px 32px; }
  .rooms-pick { padding: 8px; }
  .idx, .journey, .langs > .muted { display: none; }
  .cur-num { font-size: 60px; }
  .tab { padding: 6px 2px; font-size: 13px; }
  .num { min-width: 44px; font-size: 17px; }
  .waiting li { flex-wrap: wrap; gap: 6px; padding: 6px 8px; }
  .who { flex: 1 1 calc(100% - 60px); }
  .waiting li > .btn.ghost { order: 7; }
  /* "pick the room" rows: number, name and ✕ on the first line; the room list and its call button on the second */
  .waiting li > .sel { order: 5; flex: 1 1 calc(100% - 140px); padding: 5px 6px; }
  .waiting li > .sel + .btn { order: 6; }
  .allq { font-size: 12px; align-items: flex-start; }
}
.held { padding: 12px 16px; margin: 0 0 12px; }
.held-list { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.held-list li { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.wt { display: inline-flex; flex-direction: column; align-items: center; justify-content: center; min-width: 74px; padding: 3px 8px; border-radius: 8px; background: var(--input-bg, rgba(127,127,127,.12)); line-height: 1.15; flex: none; }
.wt b { font-size: 17px; font-weight: 700; }
.wt small { font-size: 10.5px; color: var(--muted); white-space: nowrap; }
.ordbars { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 2px; flex: none; }
.ordbar { display: inline-block; padding: 2px 7px; border-radius: 5px; border: 1.5px solid var(--oc); background: color-mix(in srgb, var(--oc) 14%, transparent); color: var(--oc); font-size: 11px; font-weight: 700; line-height: 1.3; white-space: nowrap; }
.ordbar.done { background: var(--oc); color: #fff; }
.ordbar.lab { --oc: #1d6fd8; }
.ordbar.xray { --oc: #7a3fe0; }
.ordbar.drug { --oc: #d9822b; }
:root[data-theme='dark'] .ordbar:not(.done), .dark .ordbar:not(.done) { color: color-mix(in srgb, var(--oc) 55%, #fff); }
.hnvn { flex: none; white-space: nowrap; }
.wt.late b { color: var(--danger, #e5484d); }
@media (max-width: 640px) { .wt { min-width: 62px; padding: 2px 6px; } .wt b { font-size: 15px; } }
.open-today { margin: 4px 0 8px; }
.ot-btn { display: flex; align-items: baseline; gap: 10px; width: 100%; padding: 8px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--input-bg, rgba(127,127,127,.08)); color: inherit; font: inherit; cursor: pointer; text-align: left; }
.ot-btn .ot-edit { margin-left: auto; color: var(--accent, #22d3ee); font-size: 13px; white-space: nowrap; }
.ot-pop { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; padding: 16px; background: rgba(0,0,0,.5); }
.ot-card { width: min(760px, 100%); max-height: calc(100vh - 32px); display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border-radius: 14px; background: var(--panel-solid, #0f182b); border: 1px solid var(--line); box-shadow: 0 20px 50px rgba(0,0,0,.45); }
.ot-scroll { overflow: auto; min-height: 0; }
.ot-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px 14px; flex-wrap: wrap; margin-bottom: 8px; }
.ot-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; }
.tgl { position: relative; display: flex; align-items: center; gap: 10px; padding: 8px 10px; min-height: 44px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel-solid, transparent); cursor: pointer; }
.tgl input { position: absolute; opacity: 0; inset: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; }
.tgl .knob { position: relative; flex: none; width: 40px; height: 22px; border-radius: 999px; background: var(--ok, #22c55e); transition: background .15s; }
.tgl .knob::after { content: ''; position: absolute; top: 2px; left: 20px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: left .15s; box-shadow: 0 1px 3px rgba(0,0,0,.35); }
.tgl.off .knob { background: var(--line-strong, #94a3b8); }
.tgl.off .knob::after { left: 2px; }
.tgl.off .tgl-name { color: var(--muted); }
.tgl input:focus-visible ~ .knob { outline: 2px solid var(--accent, #22d3ee); outline-offset: 2px; }
.tgl input:disabled ~ * { opacity: .55; }
.tgl-name { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tgl-state { font-size: 12px; color: var(--muted); }
@media (prefers-reduced-motion: reduce) { .tgl .knob, .tgl .knob::after { transition: none; } }
.seg-row { display: inline-flex; gap: 4px; padding: 3px; border-radius: 10px; background: var(--input-bg, rgba(127,127,127,.12)); margin-bottom: 8px; }
.seg-note { align-self: center; padding: 0 8px; }
.seg-row .seg { min-height: 34px; padding: 4px 12px; border-radius: 8px; font-size: 13px; }
.waiting li.docfirst { flex-wrap: wrap; margin-top: 12px; }
.waiting li.docfirst::before { content: attr(data-doc); flex: 0 0 100%; font-weight: 700; font-size: 14px; color: var(--accent, #22d3ee); padding-bottom: 2px; }
.set-extra { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; padding: 8px 0 10px; margin-bottom: 8px; border-bottom: 1px solid var(--line); }
section.set-extra { padding: 10px 14px; margin-bottom: 10px; border: 1px solid var(--line); border-radius: 12px; }
.set-extra .modebar, .set-extra .account, .set-extra .seg-row { margin: 0; }
.set-extra .kbd { margin-left: 0; }
.set-extra .account { margin-left: auto; }
.set-sort { align-items: center; }
/* the settings of the room picker in as few rows as possible: how to use, pickers, open rooms today, call language side by side */
.rooms-pick .set-body { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; margin-top: 8px; padding-top: 8px; }
.rooms-pick .set-body > * { margin: 0; }
.rooms-pick .set-body > .rp-head, .rooms-pick .set-body > template, .rooms-pick .set-body > p { flex-basis: 100%; }
.rooms-pick .set-extra { padding: 0; border: 0; }
.rooms-pick .rp-selects { gap: 8px 14px; align-items: center; }
.rooms-pick .rp-selects label { flex-direction: row; align-items: center; gap: 6px; }
.rooms-pick .rp-selects .input { padding-top: 4px; padding-bottom: 4px; }
.rooms-pick .open-today { margin: 0; }
.rooms-pick .ot-btn { width: auto; padding: 5px 10px; }
.rooms-pick .langs { margin: 0; }

/* iPad (portrait 768 / 820 and landscape 1024 / 1180): touch-sized controls, the search and the colour key on lines of their own when the row is narrow */
@media (max-width: 1280px) {
  .tabs { flex-wrap: wrap; }
  .tabs .q7legend { flex: 1 1 100%; order: 11; justify-content: flex-start; margin: 0; }
}
@media (max-width: 1100px), (pointer: coarse) {
  .tabs .tab { min-height: 44px; min-width: 56px; }
  .tabs .qfind { min-height: 44px; }
  .waiting ul.q7 .lane { height: 44px; }
  .waiting ul.q7 .acts .sel, .waiting ul.q7 .acts .btn, .waiting ul.hold7 .acts .sel, .waiting ul.hold7 .acts .btn { min-height: 44px; }
  .waiting ul.q7 .sibbtn { min-height: 36px; min-width: 40px; }
}

/* tablet / iPad (portrait and landscape): a slimmer top, one-line room header and a smaller call panel, so the queue gets the screen */
@media (max-width: 1280px) {
  .container { padding-left: 10px; padding-right: 10px; }
  .pin-top .topbar { padding: 4px 4px; margin: 0; gap: 8px; min-height: 0; flex-wrap: wrap; }
  .pin-top .topbar .kbd { display: none; }
  .pin-top .topbar .account { margin-left: auto; font-size: 12.5px; }
  .pin-top .topbar .set-sort .small { display: none; }
  .pin-top .toolbar { padding: 4px 10px; margin-bottom: 6px; gap: 8px; min-height: 0; }
  .pin-top .room-badge { flex-direction: row; align-items: baseline; gap: 8px; }
  .pin-top .room-badge .muted { font-size: 12.5px; }
  .pin-top .room-badge b { font-size: 19px; line-height: 1.2; }
  .pin-top .toolbar .btn.sm { padding: 5px 10px; min-height: 34px; }
  .layout { gap: 8px; }
  .current { padding: 10px 12px; gap: 6px; }
  .current .cur-num { font-size: clamp(40px, 6vw, 54px); line-height: 1; }
  .current h2, .current .section-title { font-size: 14.5px; margin: 0; }
  .current .cur-meta { font-size: 12.5px; gap: 4px 6px; }
  .current .patient { padding: 2px 6px; font-size: 13.5px; }
  .current .actions { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .current .actions .btn { min-width: 0; padding: 6px 4px; font-size: 13px; line-height: 1.2; min-height: 44px; white-space: normal; text-align: center; display: flex; align-items: center; justify-content: center; gap: 4px; }
  .waiting { padding: 8px 10px; --wpx: 10px; --wpy: 8px; }
  .stickhead .tabs { gap: 5px; }
  .stickhead .tabs .tab { padding: 4px 9px; min-height: 40px; }
  .stickhead .tabs .qfind { flex: 1 1 170px; order: 0; min-height: 40px; padding-top: 4px; padding-bottom: 4px; }
  .stickhead .tabs .q7legend { flex: 1 1 100%; order: 11; font-size: 11.5px; margin: 0; gap: 8px; }
  .waiting ul.q7 > li { margin: 0; }
  .waiting ul.q7 .card9 { margin: 3px 0; padding: 7px 10px; }
}

/* tablet v2: the room that is being served is a slim strip ACROSS the top (number | patient | buttons | next), the queue list takes the whole width below it */
@media (max-width: 1280px) {
  .pin-top { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding-bottom: 2px; }
  .pin-top > .topbar { flex: 0 1 auto; padding: 2px 0; }
  .pin-top > .toolbar { flex: 1 1 auto; margin: 0 0 2px; }
  .pin-top > :not(.topbar):not(.toolbar) { flex: 1 1 100%; }
  .container:has(> .pin-top):has(> .layout) > .layout, .layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); gap: 8px; }
  .container:has(> .pin-top):has(> .layout) > .layout > .current { position: static; height: auto; max-height: none; overflow: visible; }
  .current { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; grid-template-rows: auto auto; grid-template-areas: "num meta act call" "num pat act call"; align-items: center; gap: 2px 14px; padding: 8px 12px; }
  .current > .section-title, .current > .auto-note { display: none; }
  .current .cur-num { grid-area: num; font-size: 46px; margin: 0; }
  .current .cur-meta { grid-area: meta; }
  .current .patient { grid-area: pat; justify-self: start; padding: 0; }
  .current .actions { grid-area: act; grid-template-columns: repeat(3, auto); align-self: center; }
  .current .actions .btn { padding: 6px 12px; min-height: 44px; white-space: nowrap; }
  .current > .call { grid-area: call; align-self: stretch; min-width: 150px; margin: 0; }
  .current > .idle { grid-column: 1 / 4; grid-row: 1 / 3; }
  .current > .journey { grid-area: 3 / 1 / 4 / 3; margin: 0; padding: 0; }
  .current > .transfer { grid-area: 3 / 3 / 4 / 5; margin: 0; }
  .current > .drug-ask, .current > .route, .current > .langs { grid-column: 1 / -1; }
  .waiting { height: auto; }
}
@media (max-width: 1000px) {
  .pin-top > .topbar { display: contents; }
  .pin-top .set-sort { order: 1; }
  .pin-top > .toolbar { order: 2; }
  .pin-top .topbar .account { order: 3; margin-left: auto; max-width: 250px; flex-wrap: nowrap; gap: 8px; white-space: nowrap; font-size: 12px; }
  .pin-top .topbar .account > span { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .current > .journey { display: flex; flex-wrap: wrap; gap: 2px 8px; }
  .current { grid-template-columns: auto minmax(0, 1fr) minmax(0, 1fr) auto; grid-template-areas: "num meta meta call" "num pat pat call" "num jr jr call" "act act tr tr"; }
  .current .cur-num { font-size: 42px; }
  .current .actions { grid-template-columns: repeat(3, minmax(0, 1fr)); grid-area: act; }
  .current .actions .btn { padding: 6px 4px; white-space: normal; }
  .current > .journey { grid-area: jr; justify-self: start; flex-wrap: wrap; }
  .current > .transfer { grid-area: tr; }
  .current > .call { min-height: 0; min-width: 140px; }
  .current > .idle { grid-column: 1 / 4; grid-row: 1 / 3; }
}
@media (max-width: 600px) {
  .current { grid-template-columns: auto minmax(0, 1fr); grid-template-areas: "num meta" "num pat" "act act" "jr jr" "tr tr" "call call"; }
  .current > .call { min-height: 46px; }
}
/* the cards answer to the width of THEIR list: a locked-room list is one row from 680px, the pick-room / hand-over lists (more buttons) from 900px; below that the lane and button row goes under the name */
@container wl (max-width: 680px) { .waiting ul.q7:not(.q7c):not(.hold7) > li { grid-template-columns: 46px 14px minmax(0, 1fr); gap: 0 8px; } .waiting ul.q7:not(.q7c):not(.hold7) .card9 { grid-template-columns: 52px minmax(0, 1fr); } .waiting ul.q7:not(.q7c):not(.hold7) .lanes { grid-column: 2 / -1; width: auto; } .waiting ul.q7:not(.q7c):not(.hold7) .acts { grid-column: 1 / -1; } .waiting ul.q7:not(.q7c):not(.hold7) .acts .sel { flex: 1 1 auto; width: auto; } .q7head:not(.q7c):not(.hold7h) { display: none; } }
@container wl (min-width: 470px) and (max-width: 680px) { .waiting ul.q7:not(.q7c):not(.hold7) .card9 { grid-template-columns: 52px auto minmax(0, 1fr); } .waiting ul.q7:not(.q7c):not(.hold7) .card9 > .who { grid-column: 2 / -1; } .waiting ul.q7:not(.q7c):not(.hold7) .lanes { grid-column: 2; } .waiting ul.q7:not(.q7c):not(.hold7) .acts { grid-column: 3; justify-content: flex-end; } }
@container wl (max-width: 900px) { .waiting ul.q7c > li, .waiting ul.hold7 > li { grid-template-columns: 46px 14px minmax(0, 1fr); gap: 0 8px; } .waiting ul.q7c .card9, .waiting ul.hold7 .card9 { grid-template-columns: 52px minmax(0, 1fr); } .waiting ul.q7c .lanes, .waiting ul.hold7 .lanes { grid-column: 2 / -1; width: auto; } .waiting ul.q7c .acts, .waiting ul.hold7 .acts { grid-column: 1 / -1; } .waiting ul.q7c .acts .sel, .waiting ul.hold7 .acts .sel { flex: 1 1 auto; width: auto; } .q7head.q7c, .q7head.hold7h { display: none; } }
@container wl (min-width: 700px) and (max-width: 900px) { .waiting ul.q7c .card9, .waiting ul.hold7 .card9 { grid-template-columns: 52px auto minmax(0, 1fr); } .waiting ul.q7c .card9 > .who, .waiting ul.hold7 .card9 > .who { grid-column: 2 / -1; } .waiting ul.q7c .lanes, .waiting ul.hold7 .lanes { grid-column: 2; } .waiting ul.q7c .acts, .waiting ul.hold7 .acts { grid-column: 3; justify-content: flex-end; } }
@container wl (min-width: 900px) { .stickhead .tabs .q7legend { flex: 0 0 auto; order: 0; margin-left: auto; } .stickhead .tabs .qfind { flex: 1 1 220px; } }

/* ===== tablet type + layout system (iPad portrait / landscape) =====
   Roles (Thai needs >= 13px, 14px for anything read): num 24 / name 16 / meta 14 / label 13 / control 15 / title 20; spacing steps 4 · 8 · 12 · 16.
   Three bands, told apart at a glance: context (quiet) · now-serving (tinted, the one thing that acts) · queue (aligned rows). */
@media (max-width: 1280px) {
  .container { --t-label: 13px; --t-meta: 14px; --t-name: 16px; --t-ctl: 15px; --s1: 4px; --s2: 8px; --s3: 12px; --s4: 16px; -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility; font-variant-numeric: tabular-nums; }
  /* band 1: context */
  .pin-top { gap: var(--s2) var(--s3); padding-bottom: var(--s1); }
  .pin-top .set-sort .seg { font-size: var(--t-ctl); font-weight: 600; min-height: 38px; padding: 0 var(--s3); }
  .pin-top .toolbar { padding: var(--s1) var(--s3); min-height: 44px; align-items: center; }
  .pin-top .room-badge .muted { font-size: var(--t-meta); }
  .pin-top .room-badge b { font-size: 20px; font-weight: 700; line-height: 1.3; }
  .pin-top .toolbar .btn.sm { font-size: var(--t-meta); font-weight: 600; min-height: 36px; }
  .pin-top .topbar .account { font-size: var(--t-meta); color: var(--text); opacity: .8; }
  .pin-top .topbar .account .link { font-size: var(--t-meta); font-weight: 600; }
  /* band 2: now serving — tinted so it reads as the primary, working area */
  .current { gap: var(--s1) var(--s4); padding: var(--s3) var(--s4); background: color-mix(in srgb, var(--c, var(--accent)) 7%, var(--panel-solid, var(--panel))); border: 1px solid color-mix(in srgb, var(--c, var(--accent)) 38%, transparent); }
  .current .cur-num { font-size: 44px; font-weight: 700; letter-spacing: -.01em; }
  .current .cur-meta { font-size: var(--t-meta); gap: var(--s1) var(--s2); }
  .current .cur-meta .chip { font-size: var(--t-label); font-weight: 600; padding: 3px 10px; }
  .current .cur-meta .muted { font-size: var(--t-meta); }
  .current .patient { font-size: var(--t-name); font-weight: 600; line-height: 1.4; }
  .current .patient .mono { font-size: var(--t-meta); font-weight: 600; }
  .current .actions { gap: var(--s2); }
  .current .actions .btn { font-size: var(--t-ctl); font-weight: 600; min-height: 46px; border-radius: 10px; }
  .current > .call { font-size: 17px; font-weight: 700; min-height: 52px; border-radius: 12px; }
  .current > .journey { flex-wrap: nowrap; gap: var(--s2); }
  .current > .journey li { font-size: var(--t-label); font-weight: 600; white-space: nowrap; padding: 2px 10px; }
  .current > .transfer .input, .current > .transfer .btn { font-size: var(--t-ctl); min-height: 44px; }
  /* band 3: queue */
  .stickhead .tabs .tab { font-size: var(--t-ctl); font-weight: 600; }
  .stickhead .tabs .qfind { font-size: var(--t-ctl); }
  .stickhead .tabs .q7legend, .q7legend span { font-size: var(--t-label); color: var(--muted); font-weight: 500; }
  .q7head .q7h, .q7head .q7h span { font-size: var(--t-label); font-weight: 600; color: var(--muted); letter-spacing: 0; }
  .waiting ul.q7 .card9 { padding: var(--s2) var(--s3); min-height: 64px; gap: 2px var(--s3); border-radius: 12px; }
  .waiting ul.q7 .card9 .num { font-size: 24px; font-weight: 700; line-height: 1.2; }
  .waiting ul.q7 .card9 > .who { gap: 0 var(--s2); }
  .waiting ul.q7 .card9 > .who > .muted:not(.small) { font-size: var(--t-name); font-weight: 600; line-height: 1.4; }
  .waiting ul.q7 .card9 > .who .hnvn, .waiting ul.q7 .card9 > .who .wtl { font-size: var(--t-meta); line-height: 1.4; }
  .waiting ul.q7 .card9 > .who .hnvn { font-weight: 500; color: var(--muted); }
  .waiting ul.q7 .card9 > .who .chip { font-size: var(--t-label); font-weight: 600; padding: 2px 8px; }
  .waiting ul.q7 .tm b { font-size: var(--t-ctl); font-weight: 700; }
  .waiting ul.q7 .tm small { font-size: var(--t-label); font-weight: 500; }
  .waiting ul.q7 .lane { width: 60px; height: 44px; }
  .waiting ul.q7 .lanes { width: 192px; gap: 6px; }
  .waiting ul.q7l .card9 { grid-template-columns: 62px minmax(0, 1fr) 192px var(--acts-w); }
  .q7h { grid-template-columns: 62px minmax(0, 1fr) 192px var(--acts-w); }
  .q7hl > span { width: 60px; }
  .waiting ul.q7 .card9 > .who { flex-wrap: wrap; align-content: center; row-gap: 2px; }
  .waiting ul.q7 .card9 > .who > .muted:not(.small) { flex: 0 0 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .waiting ul.q7 .lane-t { font-size: var(--t-label); }
  .waiting ul.q7 .acts .btn, .waiting ul.q7 .acts .sel { font-size: var(--t-ctl); font-weight: 600; }
  .waiting ul.q7 .sibbtn { font-size: var(--t-label); }
}

/* tablet: serving strip polish — uniform route chips, one-line action buttons, account folded into the room row */
@media (max-width: 1000px) {
  .pin-top > .toolbar { flex: 1 1 0; min-width: 0; }
  .pin-top .topbar .account { order: 3; margin-left: 0; flex: 0 0 auto; max-width: 190px; }
  .pin-top .topbar .account > span { max-width: 110px; }
  .current > .journey { align-self: center; }
  .current > .journey li { display: inline-flex; align-items: center; height: 28px; padding: 0 12px; font-size: 13px; line-height: 1; border: 1px solid transparent; }
  .current > .journey li.current { border-color: color-mix(in srgb, var(--c, var(--accent)) 45%, transparent); }
  .current .actions .btn { white-space: nowrap; font-size: 14px; padding: 6px 8px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
  .current .actions { grid-template-columns: auto auto auto; justify-content: start; }
}

/* tablet portrait: serving panel on one 2-column grid — left = who + actions + route, right = call-next (tall) + transfer */
@media (min-width: 601px) and (max-width: 1000px) {
  .current { grid-template-columns: auto minmax(0, 1fr) 250px; grid-template-areas: "num meta call" "num pat call" "act act call" "jr jr tr"; gap: 6px 16px; align-items: center; }
  .current .actions { grid-template-columns: repeat(3, minmax(0, 1fr)); justify-content: stretch; width: 100%; }
  .current .actions .btn { min-height: 44px; }
  .current > .call { align-self: stretch; min-height: 0; height: 100%; flex-direction: column; gap: 4px; line-height: 1.3; }
  .current > .transfer { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; width: 100%; }
  .current > .transfer .input { min-width: 0; width: 100%; }
  .current > .journey { justify-self: start; }
}
</style>
