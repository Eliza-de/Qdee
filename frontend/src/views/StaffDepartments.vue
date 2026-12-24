<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, socket, staffKey, roomLabel, loadRoomNames } from '../api.js'
import RoomWordSelect from '../components/RoomWordSelect.vue'

// room names are picked from the words that have a recorded clip, so the call-out works with no internet and never meets an unknown word
const roomWords = ref([])
api.voiceWords().then(w => { roomWords.value = w }).catch(() => {})
const badRoomLines = (text) => text.split('\n').map(s => s.trim()).filter(Boolean).filter(l => !roomWords.value.some(w => l.replace(/\s*\d*$/, '').endsWith(w.th)))

// icons to pick from (all from older emoji sets, so every computer and phone can draw them; the box still takes any emoji typed in)
const ICONS = ['🩺', '🏥', '🧸', '🦷', '👁', '👂', '🦴', '📷', '🧪', '💉', '💊', '💳', '📝', '🧠', '❤', '🫁', '🤰', '👶', '🧓', '🚑', '🩹', '🌡', '🔬', '🧬', '♿', '🛏', '📋', '🧾']

const CORE = ['LAB', 'XRY', 'FIN', 'PHA', 'REG']
const AREA_DEPTS = ['FIN', 'PHA', 'LAB', 'XRY'] // grouped into service areas (floors), not into patient groups

// "by patient group": pick a group first, then add rooms to it (cash: 10 exam rooms + 3 procedure rooms = 13). A room belongs to one group.
const mode = ref('dept') // 'dept' | 'group' | 'zone'
const deptGroups = computed(() => [
  { title: 'ห้องตรวจ (ผู้ป่วยเริ่มที่นี่)', items: depts.value.filter(d => d.entry) },
  { title: 'บริการเสริม (ส่งต่อมา)', items: depts.value.filter(d => !d.entry && d.addon) },
  { title: 'อื่นๆ (การเงิน ห้องยา ฯลฯ)', items: depts.value.filter(d => !d.entry && !d.addon) }
].filter(g => g.items.length))
const ptab = ref('depts') // the page: 'depts' (the list and the editor) | 'feat' (the optional features)
const gsel = ref('') // the group of departments shown (the first one until another is chosen)
const curGroup = computed(() => deptGroups.value.find(g => g.title === gsel.value) || deptGroups.value[0])
const tab = ref('info') // the editor of a department: 'info' (name, colour, type) | 'rooms' (rooms, zones, floors)
const gid = ref('')
const addForm = ref({}) // department id -> { label, count, zone }
const roomDepts = computed(() => depts.value.filter(d => d.id !== 'REG' && !AREA_DEPTS.includes(d.id)))
const group = computed(() => routingCfg.value.groups.find(g => g.id === gid.value) || null)
const groupOf = (deptId, room) => routingCfg.value.counterGroup?.[deptId]?.[room] || ''
const roomsOf = (d, id) => d.counters.filter(c => groupOf(d.id, c) === id)
const unassigned = (d) => d.counters.filter(c => !groupOf(d.id, c))
const groupTotal = (id) => roomDepts.value.reduce((n, d) => n + roomsOf(d, id).length, 0)
const groupSummary = (id) => roomDepts.value.map(d => [d.name, roomsOf(d, id).length]).filter(x => x[1]).map(x => `${x[0]} ${x[1]}`).join(' · ')
const form = (d) => (addForm.value[d.id] ||= { label: '', count: 1, zone: '' })

// a new kind of room (a department: exam room, procedure room, treatment room, other rooms...) created from the group view, with its first rooms already in the group
const newType = ref({ name: '', kind: 'entry', count: 1, zone: '' })
const freeCode = () => { let n = 1; while (depts.value.some(d => d.id === 'RM' + n)) n++; return 'RM' + n }
const freeLetter = () => 'HJKMNQSTUVWYZEGDRX'.split('').find(c => !depts.value.some(d => d.prefix === c)) || 'Z'
function createType () {
  const t = newType.value
  const name = t.name.trim()
  if (!name) { notify('⚠ กรุณาใส่ชื่อประเภทห้อง เช่น ห้องตรวจ'); return }
  const n = Math.min(Math.max(Number(t.count) || 0, 1), 60)
  const names = Array.from({ length: n }, (_, i) => `${group.value?.name || ''} ${name} ${i + 1}`.trim())
  const id = freeCode()
  return groupAction(async () => {
    await api.saveDepartment(id, { name, prefix: freeLetter(), color: '#22d3ee', icon: t.kind === 'entry' ? '🩺' : '🛠', avgMinutes: 10, entry: t.kind === 'entry', addon: t.kind === 'addon', addonOrder: 20, counters: names })
    await patchRouting(cfg => {
      cfg.counterGroup[id] = Object.fromEntries(names.map(c => [c, gid.value]))
      if (t.zone) cfg.counterZone[id] = Object.fromEntries(names.map(c => [c, t.zone]))
    })
    newType.value = { name: '', kind: t.kind, count: 1, zone: '' }
  }, `สร้าง "${name}" พร้อม ${n} ห้องในกลุ่ม ${group.value?.name} แล้ว`)
}
const labelOf = (d) => form(d).label.trim() || d.name // what the rooms are called; the group's name goes in front of it, so every group counts 1, 2, 3 on its own
const roomName = (d, i) => `${group.value?.name || ''} ${labelOf(d)} ${i}`.trim()
function pickGroup (id) { gid.value = id; zid.value = '' }

// group -> zone -> rooms: the zones of the chosen group, and all of a zone's rooms in one list (exam / procedure... are only a tag on the room)
const zid = ref('')
const zonesOfGroup = computed(() => examZoneList.value.filter(z => z.id && (!z.groups?.length || z.groups.includes(gid.value))))
const zone = computed(() => zonesOfGroup.value.find(z => z.id === zid.value) || zonesOfGroup.value[0] || null)
const zoneOf = (deptId, room) => routingCfg.value.counterZone?.[deptId]?.[room] || ''
const groupRooms = (zoneId) => roomDepts.value.flatMap(d => roomsOf(d, gid.value).filter(c => zoneOf(d.id, c) === zoneId).map(c => ({ d, c })))
const zoneRooms = computed(() => (zone.value ? groupRooms(zone.value.id) : []))
const noZoneRooms = computed(() => groupRooms(''))
const freeRooms = computed(() => roomDepts.value.flatMap(d => unassigned(d).map(c => ({ d, c }))))
const zoneCount = (z) => groupRooms(z.id).length
const countBy = (list) => roomDepts.value.map(d => [d.name, list.filter(r => r.d.id === d.id).length]).filter(x => x[1]).map(x => `${x[0]} ${x[1]}`).join(' · ')
const addType = ref('') // department id of the kind of room to add
const addTo = ref({ label: '', count: 1, from: '' }) // from: the number of the first new room ('' = the next free one)
const startAt = (v) => Math.min(Math.max(Math.floor(Number(v)) || 1, 1), 999)
const kindOf = computed(() => roomDepts.value.find(d => d.id === addType.value) || roomDepts.value[0] || null)
const putInZone = (d, c) => groupAction(() => patchRouting(cfg => { cfg.counterZone[d.id] = { ...cfg.counterZone[d.id], [c]: zone.value.id } }), `ย้าย ${c} เข้า ${zone.value.name} แล้ว`)
const takeFreeRoom = (d, c) => groupAction(() => patchRouting(cfg => {
  cfg.counterGroup[d.id] = { ...cfg.counterGroup[d.id], [c]: gid.value }
  cfg.counterZone[d.id] = { ...cfg.counterZone[d.id], [c]: zone.value.id }
}), `ย้าย ${c} เข้า ${group.value?.name} ${zone.value.name} แล้ว`)
const leaveZone = (d, c) => groupAction(() => patchRouting(cfg => { delete cfg.counterZone[d.id]?.[c]; if (!Object.keys(cfg.counterZone[d.id] || {}).length) delete cfg.counterZone[d.id] }), `${c} ไม่มีโซนแล้ว (รับทุกโซน)`)
function addToZone () {
  const d = kindOf.value
  if (!d || !zone.value) return
  Object.assign(form(d), { label: addTo.value.label, count: addTo.value.count, from: addTo.value.from, zone: zone.value.id })
  return addRooms(d)
}

// "by zone": pick a zone, see every room of it (any patient group) and add rooms straight to it. The new rooms have no patient group (they take every group)
// unless one is picked; they call only the tickets of this zone.
const zoneOnly = computed(() => examZoneList.value.find(z => z.id === zid.value) || examZoneList.value[0] || null)
const zoneAllRooms = (zoneId) => roomDepts.value.flatMap(d => d.counters.filter(c => zoneOf(d.id, c) === zoneId).map(c => ({ d, c })))
const zoneOnlyRooms = computed(() => (zoneOnly.value ? zoneAllRooms(zoneOnly.value.id) : []))
// rooms with no zone take every zone's queues and show up in every zone of their patient group: listed here so they can be put in this zone
const noZoneRooms2 = computed(() => roomDepts.value.flatMap(d => d.counters.filter(c => !zoneOf(d.id, c)).map(c => ({ d, c }))))
const putInZoneOnly = (r) => groupAction(() => patchRouting(cfg => { cfg.counterZone[r.d.id] = { ...cfg.counterZone[r.d.id], [r.c]: zoneOnly.value.id } }), `ย้าย ${roomLabel(r.c)} เข้า ${zoneOnly.value.name} แล้ว`)
const zoneDepts = computed(() => roomDepts.value.filter(d => zoneOnlyRooms.value.some(r => r.d.id === d.id))) // the rooms of a zone are listed under their department
const zoneOnlyAdd = ref({ label: '', count: 1, group: '', from: '' })
// the HIS stations tied to the zone (HIS stations page) and which room takes which: a station belongs to one room; rooms with none take what is left
const knownStations = ref([])
const zoneStations = computed(() => (zoneOnly.value ? knownStations.value.filter(s => !s.skip && s.zone === zoneOnly.value.id) : []))
const stationsOf = (r) => routingCfg.value.counterStation?.[r.d.id]?.[r.c] || []
const claimedBy = (code) => zoneOnlyRooms.value.find(r => stationsOf(r).includes(String(code).toUpperCase()))
const leftStations = computed(() => zoneStations.value.filter(s => !claimedBy(s.code)))
const toggleStation = (r, code) => {
  const stn = String(code).toUpperCase()
  const had = stationsOf(r).includes(stn)
  return groupAction(() => patchRouting(cfg => {
    cfg.counterStation ||= {}
    const list = (cfg.counterStation[r.d.id]?.[r.c] || []).filter(s => s !== stn) // a station may be taken by several rooms: only this room changes
    if (!had) list.push(stn)
    if (list.length) (cfg.counterStation[r.d.id] ||= {})[r.c] = list
    else if (cfg.counterStation[r.d.id]) { delete cfg.counterStation[r.d.id][r.c]; if (!Object.keys(cfg.counterStation[r.d.id]).length) delete cfg.counterStation[r.d.id] }
  }), had ? `เอาสถานี ${stn} ออกจาก ${roomLabel(r.c)} แล้ว` : `ให้ ${roomLabel(r.c)} รับสถานี ${stn} แล้ว`)
}
function addToZoneOnly () {
  const d = kindOf.value
  const z = zoneOnly.value
  if (!d || !z) return
  const n = Math.min(Math.max(Number(zoneOnlyAdd.value.count) || 0, 1), 60)
  const label = zoneOnlyAdd.value.label.trim() || d.name
  const taken = new Set(d.counters)
  const names = []
  // every zone counts from 1: the stored name starts with the zone ("Premium 1 ห้องตรวจ 1" keeps it unique in the department), the screens show "ห้องตรวจ 1"
  for (let i = startAt(zoneOnlyAdd.value.from); names.length < n && i < 1500; i++) { const name = `${z.name} ${label} ${i}`.trim(); if (!taken.has(name)) names.push(name) }
  const g = zoneOnlyAdd.value.group
  return groupAction(async () => {
    await api.saveDepartment(d.id, { ...d, counters: [...d.counters, ...names] })
    await patchRouting(cfg => {
      cfg.counterZone[d.id] = { ...cfg.counterZone[d.id], ...Object.fromEntries(names.map(c => [c, z.id])) }
      if (g) cfg.counterGroup[d.id] = { ...cfg.counterGroup[d.id], ...Object.fromEntries(names.map(c => [c, g])) }
    })
  }, `เพิ่ม ${names.length} ห้องให้ ${z.name} แล้ว`)
}

// change this department's rooms and/or the group / zone of its rooms, then reload. `change(cfg)` edits a fresh copy of the shared setup.
async function groupAction (fn, message) {
  busy.value = true
  try {
    await fn()
    notify(message)
    await load()
  } catch (e) { notify('⚠ ' + e.message); await load() } finally { busy.value = false }
}
async function patchRouting (change) {
  const cfg = await api.queueRouting()
  change(cfg)
  await api.saveQueueRouting(cfg)
}
function addRooms (d) {
  const f = form(d)
  const n = Math.min(Math.max(Number(f.count) || 0, 1), 60)
  let next = startAt(f.from)
  const taken = new Set(d.counters)
  const names = []
  while (names.length < n) { const name = roomName(d, next++); if (!taken.has(name)) names.push(name) }
  return groupAction(async () => {
    await api.saveDepartment(d.id, { ...d, counters: [...d.counters, ...names] })
    await patchRouting(cfg => {
      cfg.counterGroup[d.id] = { ...cfg.counterGroup[d.id], ...Object.fromEntries(names.map(c => [c, gid.value])) }
      if (f.zone) cfg.counterZone[d.id] = { ...cfg.counterZone[d.id], ...Object.fromEntries(names.map(c => [c, f.zone])) }
    })
  }, `เพิ่ม ${n} ห้องให้กลุ่ม ${group.value?.name} แล้ว`)
}
const moveRoom = (d, c) => groupAction(() => patchRouting(cfg => { cfg.counterGroup[d.id] = { ...cfg.counterGroup[d.id], [c]: gid.value } }), `ย้าย ${c} เข้ากลุ่ม ${group.value?.name} แล้ว`)
const releaseRoom = (d, c) => groupAction(() => patchRouting(cfg => { delete cfg.counterGroup[d.id]?.[c]; if (!Object.keys(cfg.counterGroup[d.id] || {}).length) delete cfg.counterGroup[d.id] }), `${c} ไม่มีกลุ่มแล้ว (รับทุกกลุ่ม)`)
// number this group's rooms of the department 1..N again, in their present order, with the group's name in front ("เงินสด ห้องตรวจ 1")
async function renumber (d) {
  const mine = roomsOf(d, gid.value)
  if (!mine.length) return
  if (!await askConfirm(`เปลี่ยนชื่อห้องของกลุ่ม ${group.value.name} ใน ${d.name} เป็นเลข 1-${mine.length} ใหม่?\nควรทำตอนไม่มีคิวค้าง (ห้องที่กำลังเรียกอยู่จะหลุดจากห้อง และแพทย์ที่นั่งห้องไว้ต้องเลือกห้องใหม่)`)) return
  const base = labelOf(d)
  const rename = new Map(mine.map((c, i) => [c, `${group.value.name} ${base} ${i + 1}`]))
  const others = new Set(d.counters.filter(c => !rename.has(c)))
  if ([...rename.values()].some(n => others.has(n))) { notify('⚠ ชื่อใหม่ซ้ำกับห้องอื่นของแผนก เปลี่ยนชื่อนำหน้าห้องก่อน'); return }
  return groupAction(async () => {
    await api.saveDepartment(d.id, { ...d, counters: d.counters.map(c => rename.get(c) || c) })
    await patchRouting(cfg => {
      for (const key of ['counterGroup', 'counterZone']) {
        const m = cfg[key][d.id]
        if (m) cfg[key][d.id] = Object.fromEntries(Object.entries(m).map(([c, v]) => [rename.get(c) || c, v]))
      }
      for (const a of cfg.areas[d.id] || []) a.counters = a.counters.map(c => rename.get(c) || c)
    })
  }, `เรียงเลขห้องของกลุ่ม ${group.value.name} ใหม่แล้ว`)
}
// one room gets another name and / or number ("ห้องตรวจ 6" -> "ห้องหัตถการ 6"): it stays the same room (department, zone, group, stations, area), only what it is called changes.
// What stands in front of the name (the zone's / group's name, not shown on the screens) is kept.
const ren = ref(null) // { d, c, word, num }
function openRename (d, c) {
  const m = roomLabel(c).match(/^(.*?)\s*(\d+)$/)
  ren.value = { d, c, word: m ? m[1] : roomLabel(c), num: m ? m[2] : '' }
}
async function saveRename () {
  const { d, c, word, num } = ren.value
  const shown = roomLabel(c)
  const front = c.endsWith(shown) ? c.slice(0, c.length - shown.length) : ''
  const n = String(num ?? '').trim()
  const name = `${front}${String(word).trim()}${n ? ' ' + n : ''}`.trim()
  if (!String(word).trim()) { notify('⚠ เลือกชื่อห้องก่อน'); return }
  if (name === c) { ren.value = null; return }
  if (name.length > 40) { notify('⚠ ชื่อห้องยาวเกิน 40 ตัวอักษร'); return }
  if (d.counters.includes(name)) { notify(`⚠ มีห้อง "${roomLabel(name)}" อยู่แล้ว`); return }
  if (!await askConfirm(`เปลี่ยนชื่อ "${shown}" เป็น "${String(word).trim()}${n ? ' ' + n : ''}" ?
ควรทำตอนห้องนี้ไม่มีคิวค้าง (คิวที่กำลังเรียกอยู่จะหลุดจากห้อง และแพทย์ที่นั่งห้องนี้ต้องเลือกห้องใหม่)`)) return
  return groupAction(async () => {
    const cfg = await api.queueRouting() // read before the department is saved, so what the old name had (zone, group, stations) is carried over
    await api.saveDepartment(d.id, { ...d, counters: d.counters.map(x => (x === c ? name : x)) })
    for (const key of ['counterGroup', 'counterZone', 'counterStation']) {
      const m = cfg[key]?.[d.id]
      if (m) cfg[key][d.id] = Object.fromEntries(Object.entries(m).map(([k, v]) => [k === c ? name : k, v]))
    }
    for (const a of cfg.areas?.[d.id] || []) a.counters = a.counters.map(x => (x === c ? name : x))
    await api.saveQueueRouting(cfg)
    ren.value = null
  }, `เปลี่ยนชื่อห้องเป็น "${String(word).trim()}${n ? ' ' + n : ''}" แล้ว`)
}
async function deleteRoom (d, c) {
  if (d.counters.length <= 1) { notify('⚠ แผนกต้องมีอย่างน้อย 1 ห้อง'); return }
  if (!await askConfirm(`ลบห้อง ${c} ออกจากแผนก ${d.name}?`)) return
  return groupAction(async () => {
    await api.saveDepartment(d.id, { ...d, counters: d.counters.filter(x => x !== c) })
    await patchRouting(cfg => {
      delete cfg.counterGroup[d.id]?.[c]
      delete cfg.counterZone[d.id]?.[c]
      if (!Object.keys(cfg.counterGroup[d.id] || {}).length) delete cfg.counterGroup[d.id]
      if (!Object.keys(cfg.counterZone[d.id] || {}).length) delete cfg.counterZone[d.id]
      for (const a of cfg.areas[d.id] || []) a.counters = a.counters.filter(x => x !== c)
    })
  }, `ลบ ${c} แล้ว`)
}

const depts = ref([])
const draft = ref(null) // department being edited / created
const isNew = ref(false)
const roomsText = ref('') // one room per line
const gen = ref({ label: '', count: 10 })
const toast = ref('')
const busy = ref(false)
const authed = !!staffKey()

// service areas ("กลุ่มช่อง / ชั้น") of the department being edited: the counters that serve one floor or group. They are stored with the
// zone / destination setup (/staff/routing); this page edits only this department's part of it.
const routingCfg = ref({ zones: [], groups: [], departmentZone: {}, counterZone: {}, counterGroup: {}, areas: {}, map: [] })
const areas = ref([])
// the zone and the patient group of each room of this department (a room only calls tickets of its own zone / group), and the department's default zone
const roomZone = ref({})
const roomGroup = ref({})
const defaultZone = ref('')
// medical records (REG) has floors of its own (zones of kind 'reg'); every other room uses the ordinary zones
const examZoneList = computed(() => routingCfg.value.zones.filter(z => z.kind !== 'reg'))
const pendingFloors = ref([]) // floors made here that are created together with the desks when the department is saved
const removedFloors = ref([]) // saved floors deleted here (taken out of the setup when the department is saved)
const regZoneList = computed(() => [...routingCfg.value.zones.filter(z => z.kind === 'reg' && !removedFloors.value.includes(z.id)), ...pendingFloors.value])
const roomZoneList = computed(() => (draft.value?.id === 'REG' ? regZoneList.value : examZoneList.value))
const regNew = ref({ label: 'จุดลงทะเบียน', floor: '', prefix: '', count: 2 })
const regEdit = ref({}) // floor id -> { prefix, digits }: the letter and number of digits of that floor's queue numbers (saved with the department)
const regExample = (id) => `${(regEdit.value[id]?.prefix || '?').toUpperCase()}${'1'.padStart(Number(regEdit.value[id]?.digits) || 3, '0')}`
// a floor's letter must not be another floor's or another department's (A, B, C, L, X, P, F…): the numbers would clash. REG's own letter is free to use
const regClash = (id) => { const l = String(regEdit.value[id]?.prefix || '').toUpperCase(); return !!l && (Object.keys(regEdit.value).some(k => k !== id && String(regEdit.value[k].prefix || '').toUpperCase() === l) || depts.value.some(d => d.entry && String(d.prefix || '').toUpperCase() === l) || routingCfg.value.zones.some(z => z.kind !== 'reg' && String(z.prefix || '').toUpperCase() === l)) }
// add N desks to a floor: "ชั้น 2 จุดลงทะเบียน 1…" (the floor in front keeps the names apart; the screens show the floor on its own)
// the desks of a floor / the desks that belong to no floor yet
const deskOf = (z) => roomNames.value.filter(c => roomZone.value[c] === z.id)
const looseDesks = computed(() => roomNames.value.filter(c => !regZoneList.value.some(z => roomZone.value[c] === z.id)))
const floorName = (z) => regEdit.value[z.id]?.name ?? z.name
// the next desk name of a floor: "<floor> <label> <n>" (the floor in front keeps names apart; screens show the floor on its own)
function nextDesk (z, label) {
  const taken = new Set(roomNames.value)
  for (let k = 1; ; k++) { const name = `${floorName(z)} ${label} ${k}`; if (!taken.has(name)) return name }
}
const deskLabel = (z) => { const first = deskOf(z)[0]; return (first ? plain(first).replace(/\s*\d+$/, '') : '') || regNew.value.label.trim() || 'จุดลงทะเบียน' }
function addDesk (z) {
  const name = nextDesk(z, deskLabel(z))
  roomsText.value = [...roomNames.value, name].join(String.fromCharCode(10))
  roomZone.value[name] = z.id
}
function removeDesk (c) {
  roomsText.value = roomNames.value.filter(x => x !== c).join(String.fromCharCode(10))
  delete roomZone.value[c]
}
function removeFloor (z) {
  deskOf(z).forEach(removeDesk)
  if (pendingFloors.value.some(f => f.id === z.id)) pendingFloors.value = pendingFloors.value.filter(f => f.id !== z.id)
  else removedFloors.value.push(z.id)
  delete regEdit.value[z.id]
}
// renaming a floor renames its desks ("ชั้น 1 จุดลงทะเบียน 2" -> "ชั้น 1A จุดลงทะเบียน 2") so the names keep starting with the floor
function renameFloor (z, value) {
  const next = String(value).trim()
  const old = floorName(z)
  if (!next || next === old) { regEdit.value[z.id].name = old; return }
  const map = {}
  roomNames.value.forEach(c => { map[c] = roomZone.value[c] === z.id && c.startsWith(old + ' ') ? next + c.slice(old.length) : c })
  roomsText.value = roomNames.value.map(c => map[c]).join(String.fromCharCode(10))
  const zones = {}
  Object.entries(roomZone.value).forEach(([c, v]) => { zones[map[c] ?? c] = v })
  roomZone.value = zones
  regEdit.value[z.id].name = next
}
// "ชั้น 2, letter E, 3 desks" in one step: a floor (its own zone with its own letter) and its desks (typing the name of a floor that exists adds desks to it)
function addRegFloor () {
  const t = regNew.value.floor.trim()
  const name = /^\d+$/.test(t) ? `ชั้น ${t}` : t
  if (!name) { notify('⚠ กรุณาใส่ชื่อชั้น เช่น ชั้น 1'); return }
  let z = regZoneList.value.find(x => floorName(x) === name)
  if (!z) {
    const letter = String(regNew.value.prefix || '').trim().toUpperCase().slice(0, 1) || freeFloorLetter()
    if (!/^[A-Z]$/.test(letter)) { notify('⚠ อักษรเริ่มต้องเป็น A-Z หนึ่งตัว'); return }
    let k = 1
    while (routingCfg.value.zones.some(x => x.id === 'R' + k) || pendingFloors.value.some(x => x.id === 'R' + k)) k++
    z = { id: 'R' + k, name, prefix: letter, digits: 3, kind: 'reg', groups: [] }
    pendingFloors.value.push(z)
    regEdit.value[z.id] = { prefix: letter, digits: 3, name }
    if (regClash(z.id)) notify(`⚠ ตัวอักษร ${letter} ซ้ำ เปลี่ยนที่ช่อง "อักษรเริ่ม" ของชั้นก่อนบันทึก`)
  }
  const n = Math.min(Math.max(Number(regNew.value.count) || 1, 1), 60)
  const label = regNew.value.label.trim() || 'จุดลงทะเบียน'
  const names = []
  const taken = new Set(roomNames.value)
  for (let i = 1; names.length < n; i++) { const room = `${floorName(z)} ${label} ${i}`; if (!taken.has(room)) names.push(room) }
  roomsText.value = [...roomNames.value, ...names].join(String.fromCharCode(10))
  names.forEach(c => { roomZone.value[c] = z.id })
  regNew.value = { ...regNew.value, floor: '', prefix: '' }
}
// the first letter nobody uses (not another zone's, not another department's; REG's own R is free)
function freeFloorLetter () {
  const used = new Set([...routingCfg.value.zones.map(z => z.prefix), ...Object.values(regEdit.value).map(v => v.prefix), ...depts.value.filter(d => d.entry).map(d => d.prefix)].map(l => String(l || '').toUpperCase()))
  return [...'ABCDEFGHJKLMNPQRSTUVWXYZ'].find(l => !used.has(l)) || ''
}
let routingBefore = ''
const snapshotRouting = () => JSON.stringify([areas.value, roomZone.value, roomGroup.value, defaultZone.value, regEdit.value, pendingFloors.value, removedFloors.value])
const hasAreas = computed(() => ['FIN', 'PHA', 'LAB', 'XRY'].includes(draft.value?.id)) // these are grouped into service areas instead of per-room zone / group
function setAllRooms (map, value) { roomNames.value.forEach(c => { map[c] = value }) }
const roomNames = computed(() => roomsText.value.split(String.fromCharCode(10)).map(s => s.trim()).filter(Boolean))
function loadAreas (id) {
  const cfg = routingCfg.value
  areas.value = JSON.parse(JSON.stringify(cfg.areas?.[id] || []))
  roomZone.value = { ...(cfg.counterZone?.[id] || {}) }
  roomGroup.value = { ...(cfg.counterGroup?.[id] || {}) }
  defaultZone.value = cfg.departmentZone?.[id] || ''
  regEdit.value = Object.fromEntries((cfg.zones || []).filter(z => z.kind === 'reg').map(z => [z.id, { prefix: z.prefix, digits: z.digits, name: z.name }]))
  pendingFloors.value = []
  removedFloors.value = []
  routingBefore = snapshotRouting()
}
// the plain name of a room: without the floor / patient group its stored name starts with (the floors being edited count too)
const plain = (c) => {
  let t = String(c)
  const fl = areas.value.find(a => a.floor && t.startsWith(a.floor + ' '))?.floor
  if (fl) t = t.slice(fl.length + 1)
  const zn = (() => { const z = regZoneList.value.find(x => roomZone.value[c] === x.id); return z ? floorName(z) : '' })() // a medical-records desk: the floor is its zone
  if (!fl && zn && t.startsWith(zn + ' ')) t = t.slice(zn.length + 1)
  return roomLabel(t)
}
const assigned = (c) => areas.value.some(a => a.counters.includes(c))
const unassignedRooms = computed(() => roomNames.value.filter(c => !assigned(c)))
// rooms are managed inside the groups once there are groups: the plain text list would show the stored names
function removeCounter (c) {
  roomsText.value = roomNames.value.filter(x => x !== c).join(String.fromCharCode(10))
  areas.value.forEach(a => { a.counters = a.counters.filter(x => x !== c) })
}
// Change one room's name / number inside the editor (cashier, pharmacy, lab, X-ray, medical records): the same as "✎" on the exam rooms, kept in this form
// until 💾 บันทึก. What stands in front of the name (the floor) stays; its floor group, zone and patient group go with it.
const renL = ref(null) // { c, word, num }
function openRenameLocal (c) {
  const m = plain(c).match(/^(.*?)\s*(\d+)$/)
  renL.value = { c, word: m ? m[1] : plain(c), num: m ? m[2] : '' }
}
function applyRenameLocal () {
  const { c, word, num } = renL.value
  const w = String(word || '').trim()
  if (!w) { notify('⚠ เลือกชื่อห้องก่อน'); return }
  const shown = plain(c)
  const front = c.endsWith(shown) ? c.slice(0, c.length - shown.length) : ''
  const n = String(num ?? '').trim()
  const name = `${front}${w}${n ? ' ' + n : ''}`.trim()
  if (name === c) { renL.value = null; return }
  if (name.length > 40) { notify('⚠ ชื่อห้องยาวเกิน 40 ตัวอักษร'); return }
  if (roomNames.value.includes(name)) { notify(`⚠ มีห้อง "${plain(name)}" อยู่แล้ว`); return }
  roomsText.value = roomNames.value.map(x => (x === c ? name : x)).join(String.fromCharCode(10))
  areas.value.forEach(a => { a.counters = a.counters.map(x => (x === c ? name : x)) })
  for (const m of [roomZone.value, roomGroup.value]) if (c in m) { m[name] = m[c]; delete m[c] }
  renL.value = null
  notify(`เปลี่ยนเป็น "${plain(name)}" แล้ว กด 💾 บันทึก เพื่อใช้จริง`)
}
function addCounterTo (a) {
  const floor = a.floor || ''
  const base = a.counters.length ? plain(a.counters[0]).replace(/\s*\d+$/, '') : ''
  const label = base || 'ช่อง'
  const taken = new Set(roomNames.value)
  let i = a.counters.length + 1
  let name
  do { name = `${floor ? floor + ' ' : ''}${label} ${i++}` } while (taken.has(name))
  roomsText.value = [...roomNames.value, name].join(String.fromCharCode(10))
  a.counters.push(name)
}

// "ชั้น 1, 2 ช่อง" in one step: makes the counters (named after the floor, so two floors can both have a "ช่อง 1") and the group holding them
const areaGen = ref({ label: '', floor: '', count: 2 })
// a floor typed as just "2" is "ชั้น 2"
const normFloor = (f) => { const t = String(f).trim(); return /^\d+$/.test(t) ? `ชั้น ${t}` : t }
function addAreaWithCounters () {
  const floor = normFloor(areaGen.value.floor)
  if (!floor) { notify('⚠ กรุณาใส่ชั้น เช่น ชั้น 1'); return }
  const n = Math.min(Math.max(Number(areaGen.value.count) || 0, 1), 60)
  const label = areaGen.value.label.trim() || 'ช่อง'
  const taken = new Set(roomNames.value)
  const names = []
  let i = 1
  while (names.length < n) { const name = `${floor} ${label} ${i++}`; if (!taken.has(name)) names.push(name) } // the floor starts the stored name, so two floors can both have a "1"
  roomsText.value = [...roomNames.value, ...names].join(String.fromCharCode(10))
  const letter = (draft.value.id || 'X').slice(0, 1)
  let k = areas.value.length + 1
  while (areas.value.some(a => a.id === letter + k)) k++
  areas.value.push({ id: letter + k, name: `${draft.value.name || 'กลุ่มช่อง'} ${floor}`, floor, counters: names })
  areaGen.value = { label: areaGen.value.label, floor: '', count: areaGen.value.count }
}

function addArea () {
  const letter = (draft.value.id || 'X').slice(0, 1)
  let n = areas.value.length + 1
  while (areas.value.some(a => a.id === letter + n)) n++
  areas.value.push({ id: letter + n, name: `${draft.value.name || 'กลุ่มช่อง'} ${n}`, floor: '', counters: [] })
}
const takenElsewhere = (a, c) => areas.value.some(x => x !== a && x.counters.includes(c))
function toggleCounter (a, c) { const i = a.counters.indexOf(c); if (i < 0) a.counters.push(c); else a.counters.splice(i, 1) }
// write this department's part of the shared setup (areas, room zones / groups, default zone) - a fresh copy first, so nothing saved elsewhere is overwritten
async function saveAreas (id, counters) {
  if (snapshotRouting() === routingBefore) return
  const cfg = await api.queueRouting()
  const keepRooms = (m) => Object.fromEntries(Object.entries(m).filter(([c, v]) => v && counters.includes(c)))
  const counterZone = { ...cfg.counterZone, [id]: keepRooms(roomZone.value) }
  const counterGroup = { ...cfg.counterGroup, [id]: keepRooms(roomGroup.value) }
  if (!Object.keys(counterZone[id]).length) delete counterZone[id]
  if (!Object.keys(counterGroup[id]).length) delete counterGroup[id]
  const departmentZone = { ...cfg.departmentZone, [id]: defaultZone.value }
  if (!defaultZone.value) delete departmentZone[id]
  const mine = areas.value.map(a => ({ ...a, counters: a.counters.filter(c => counters.includes(c)) })).filter(a => a.counters.length)
  const keep = new Set(mine.map(a => a.id))
  const map = cfg.map.map(m => { const to = { ...m.areas }; if (to[id] && !keep.has(to[id])) delete to[id]; return { ...m, areas: to } }).filter(m => Object.keys(m.areas).length)
  const all = { ...cfg.areas, [id]: mine }
  if (!mine.length) delete all[id]
  // the letters of the medical-records floors are edited with REG's desks
  const withNew = id === 'REG' ? [...cfg.zones.filter(z => !removedFloors.value.includes(z.id)), ...pendingFloors.value.filter(f => !cfg.zones.some(z => z.id === f.id))] : cfg.zones
  const zones = id === 'REG' ? withNew.map(z => (z.kind === 'reg' && regEdit.value[z.id] ? { ...z, name: regEdit.value[z.id].name || z.name, prefix: String(regEdit.value[z.id].prefix || z.prefix).toUpperCase().slice(0, 1), digits: Number(regEdit.value[z.id].digits) || z.digits } : z)) : cfg.zones
  await api.saveQueueRouting({ ...cfg, zones, areas: all, map, counterZone, counterGroup, departmentZone })
}

const load = async () => {
  loadRoomNames()
  ;[depts.value, routingCfg.value] = await Promise.all([api.departments(), api.queueRouting().catch(() => routingCfg.value)])
  if (!routingCfg.value.groups.some(g => g.id === gid.value)) gid.value = routingCfg.value.groups[0]?.id || ''
  api.hisStations().then(r => { knownStations.value = r.stations || [] }).catch(() => {}) // the stations tied to a zone (for the rooms' stations): the page works without HIS
}
// ---- optional parts (each branch switches on what it uses); saved with the save button
const FEATURE_LIST = [
  { key: 'screening', icon: '🩺', name: 'เรียกซักประวัติ / วัดความดัน ก่อนเข้าห้องตรวจ', note: 'มีจุดซักประวัติเรียกคนไข้ที่ยังรอห้องตรวจ เลขคิวห้องตรวจไม่เปลี่ยน แสดงบนจอ เสียงเรียก และมือถือคนไข้' },
  { key: 'cashierDrugAsk', icon: '💊', name: 'การเงิน: ถามว่าผู้ป่วยมียาไหมตอนกดเสร็จสิ้น', note: 'ถ้าไม่มียา คิวจบที่การเงิน ไม่ต้องไปห้องยา' },
  { key: 'pharmacyReceive', icon: '📄', name: 'ห้องยา: ยิง QR / HN บันทึกเวลารับเอกสาร', note: 'ช่องยิงบาร์โค้ดที่หน้าห้องยา และเวลาที่รับเอกสารบนมือถือคนไข้' },
  { key: 'pharmacyPrep', icon: '⏳', name: 'ห้องยา: เลือกคิวที่กำลังรอจัดเตรียมยา', note: 'ปุ่ม ⏳ ที่ห้องยา แถบ "คิวที่รอจัดเตรียมยา" บนจอ และข้อความบนมือถือคนไข้' },
  { key: 'hisOrderLab', icon: '🧪', name: 'Lab: ถ้า HIS มีรายการสั่ง Lab ให้ผู้ป่วยไปต่อที่ห้อง Lab เอง', note: 'อ่านจาก OdrInf (OdrTrnDep = LAB, แสดงอยู่, ไม่ถูกลบ, ไม่ถูกยกเลิก) ทุก 10 วินาที แล้วเพิ่มขั้นตอน Lab ให้คิวนั้นก่อนการเงิน' },
  { key: 'hisOrderXray', icon: '🦴', name: 'X-ray: ถ้า HIS มีรายการสั่ง X-ray ให้ผู้ป่วยไปต่อที่ห้อง X-ray เอง', note: 'อ่านจาก OdrInf (OdrTrnDep = XRAY, แสดงอยู่, ไม่ถูกลบ, ไม่ถูกยกเลิก) แล้วเพิ่มขั้นตอน X-ray ให้คิวนั้นก่อนการเงิน' },
  { key: 'nurseHold', icon: '🧑‍⚕️', name: 'หมอกดเสร็จแล้วให้รอพยาบาลส่งต่อ (ไม่ไปการเงินเอง)', note: 'คิวไปรอที่แท็บ "รอส่งต่อ" ของหน้าห้องตรวจ พยาบาลเลือกว่าไป Lab / X-ray / การเงิน แล้วกดส่งต่อ' },
  { key: 'drugCheck', icon: '💊', name: 'ตรวจว่ามียาไหมก่อนไปการเงิน (ให้โปรแกรมอื่นตรวจ)', note: 'พยาบาลกดเสร็จสิ้น/ส่งต่อแล้วคิวรอโปรแกรมอื่นตรวจว่ามีการคีย์ยาใน HIS ไหม (ผ่าน SQL สคริปต์ 024 จับด้วย HN) มียา: ห้องยาจัดยา → การเงิน → กลับห้องยาจ่ายยา · ไม่มียา: ไปการเงินเลย จบที่การเงิน ต้องเปิดข้อก่อนหน้าด้วย ถ้าปิดจะไปการเงินเลยแบบเดิม' },
  { key: 'drugCheckSql', icon: '🔗', name: 'ตรวจยา: ให้โปรแกรมอื่นยืนยันผ่าน SQL อัตโนมัติ', note: 'ใช้คู่กับข้อบน ปิด = ไม่ใช้โปรแกรมอื่น พยาบาลกด "มียา" / "ไม่มียา" เองที่หน้ารอส่งต่อ (flow มียา/ไม่มียายังเหมือนเดิม)' },
  { key: 'drugAuto', icon: '🔎', name: 'ตรวจยา: ให้ Qdee เช็กรายการยาใน HIS เอง (OdrInf, OdrTrnDep = PHA)', note: 'ใช้คู่กับ "ตรวจว่ามียาไหม" พยาบาลกดส่งต่อแล้ว Qdee ดูรายการยาของคนไข้ใน HIS เอง ไม่มียา: ไปการเงินเลย · มียา: เข้าขั้นห้องยา (ถ้าเปิดข้อโปรแกรมอื่นผ่าน SQL จะรอโปรแกรมนั้นยืนยันก่อน) อ่านไม่ได้ = รอแบบเดิม' },
  { key: 'sendWarn', icon: '⚠️', name: 'เตือนก่อนส่งต่อ: ถ้า Lab / X-ray ยังไม่ได้ตรวจ (ยังไม่ save รับ)', note: 'ก่อนพยาบาลกดเสร็จสิ้น/ส่งต่อไปห้องยา/การเงิน ถ้าคนไข้ยังมี Lab หรือ X-ray ที่ยังไม่ได้เรียกตรวจ จะขึ้นหน้าต่างเตือน พยาบาลกดยืนยันส่งต่อได้ถ้าต้องการ' },
  { key: 'mergeVisits', icon: '🧾', name: 'การเงิน/ห้องยา: ผู้ป่วยมีหลายคิว แสดงว่าแต่ละคิวถึงไหน และเรียกรวมทีเดียวได้', note: 'จับคู่ด้วย HN; ปุ่ม "เรียกรวม" เรียกทุกคิวของผู้ป่วยที่รออยู่ที่แผนกเดียวกัน และจบพร้อมกัน' },
  { key: 'orderBadge', icon: '🔬', name: 'หน้าเจ้าหน้าที่: แสดงว่ามี Lab / X-ray / ยา ไหม และตรวจแล้วหรือยัง', note: 'ป้าย 🧪 🦴 ข้างชื่อผู้ป่วย: สีอ่อน = รอตรวจ, สีทึบ = เรียกที่ห้อง Lab / X-ray แล้ว · ป้าย 💊 มียา = มีรายการยาใน HIS (ต้องต่อ HIS และเปิดสวิตช์นี้)' },
  { key: 'manualIssue', icon: '➕', name: 'ปุ่ม "ออกคิวเอง" ที่จุดพิมพ์ (ค้นหา HN / VN จาก HIS แล้วพิมพ์บัตรทันที)', note: 'สำหรับเคสนัดที่ไม่มีใบลงทะเบียนส่งมาออกคิว' }
]
const feat = ref({ cashierDrugAsk: true, hisOrderLab: false, hisOrderXray: false, nurseHold: false, drugCheck: false, drugCheckSql: true, drugAuto: true, sendWarn: false, mergeVisits: false, orderBadge: false, screening: false, pharmacyReceive: true, pharmacyPrep: true, manualIssue: true, screenOffZones: [] })
const featErr = ref('')
async function loadFeat () { try { feat.value = await api.features(); featSaved.value = JSON.parse(JSON.stringify(feat.value)) } catch { /* the defaults stay */ } }
// ticks only change the draft; the save button sends all of them at once and every open page / machine takes them without a reload
const featSaved = ref(null)
const featDirty = computed(() => !!featSaved.value && JSON.stringify(feat.value) !== JSON.stringify(featSaved.value))
async function seedDemo () {
  featErr.value = ''
  try { const r = await api.demoSeed(); await loadFeat(); notify(`สร้างคิวทดสอบแล้ว ${r.made.map(m => m.number).join(', ')} ที่ ${r.department}`) } catch (e) { featErr.value = '⚠ ' + e.message }
}
const setFeat = (patch) => { featErr.value = ''; feat.value = { ...feat.value, ...patch } }
async function saveFeat () {
  featErr.value = ''
  try { feat.value = await api.saveFeatures(feat.value); featSaved.value = JSON.parse(JSON.stringify(feat.value)); notify('บันทึกแล้ว ทุกเครื่องที่เปิดอยู่อัปเดตเอง ไม่ต้องรีเฟรช') } catch (e) { featErr.value = '⚠ ' + e.message }
}
const resetFeat = () => { feat.value = JSON.parse(JSON.stringify(featSaved.value)) }
const zoneUsesScreening = (id) => !feat.value.screenOffZones.includes(id)
const toggleScreenZone = (id) => setFeat({ screenOffZones: zoneUsesScreening(id) ? [...feat.value.screenOffZones, id] : feat.value.screenOffZones.filter(z => z !== id) })
onMounted(() => { load(); loadFeat(); socket.on('departments:update', load) })
onUnmounted(() => socket.off('departments:update', load))

function notify (msg) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

function edit (d) {
  renL.value = null
  tab.value = 'info'
  isNew.value = false
  draft.value = { ...d }
  roomsText.value = d.counters.join('\n')
  gen.value = { label: d.counters[0]?.replace(/\s*\d+$/, '') || '', count: d.counters.length }
  loadAreas(d.id)
}

function create () {
  tab.value = 'info'
  isNew.value = true
  draft.value = { id: '', prefix: '', name: '', nameEn: '', color: '#22d3ee', icon: '🏥', avgMinutes: 5, digits: 3, entry: false, addon: false, addonOrder: 50 }
  roomsText.value = ''
  gen.value = { label: 'ห้อง', count: 2 }
  areas.value = []
  roomZone.value = {}
  roomGroup.value = {}
  defaultZone.value = ''
  routingBefore = snapshotRouting()
}

// "ห้องตรวจ" + 12 -> ห้องตรวจ 1 … ห้องตรวจ 12
function generate () {
  const n = Math.min(Math.max(Number(gen.value.count) || 0, 1), 60)
  roomsText.value = Array.from({ length: n }, (_, i) => `${gen.value.label.trim()} ${i + 1}`.trim()).join('\n')
}

async function save () {
  busy.value = true
  try {
    const counters = roomsText.value.split('\n').map(s => s.trim()).filter(Boolean)
    if (!counters.length) counters.push(`${String(draft.value?.name || 'ห้อง').trim()} 1`) // a new department starts with one room: the rooms are set on the room master page
    const bad = badRoomLines(roomsText.value)
    if (bad.length && roomWords.value.length) { notify('⚠ ชื่อห้องที่ไม่มีเสียงอัดไว้ (เรียกคิวแบบออฟไลน์ไม่ได้): ' + bad.join(', ') + ' — ใช้ชื่อจากรายการเท่านั้น'); busy.value = false; return }
    const d = draft.value
    if (!String(d.prefix || '').trim()) d.prefix = freeLetter() // not typed: the system picks a free letter
    await api.saveDepartment(d.id, { ...d, counters })
    try { await saveAreas(String(d.id).toUpperCase(), counters) } catch (e) { notify('แผนกบันทึกแล้ว แต่กลุ่มช่องบันทึกไม่ได้: ' + e.message); await load(); return }
    notify('บันทึกแล้ว')
    draft.value = null
    await load()
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

async function remove () {
  if (!await askConfirm(`ลบแผนก ${draft.value.name}?`)) return
  busy.value = true
  try { await api.removeDepartment(draft.value.id); draft.value = null; await load(); notify('ลบแล้ว') } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
</script>

<template>
  <SettingsFrame>
    <template #lead>แก้ชื่อ จำนวนห้อง สี และประเภทของแต่ละแผนก มีผลทันทีกับตู้กดบัตร จอเรียกคิว และหน้าเจ้าหน้าที่ (คิวที่รออยู่ไม่หาย)</template>
    <template #actions>
      <button class="btn primary" :disabled="!authed" @click="ptab = 'depts'; create()">+ เพิ่มแผนก</button>
    </template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link>จึงจะบันทึกได้</p>

    <nav class="ptabs" role="tablist">
      <button type="button" role="tab" :aria-selected="ptab === 'depts'" :class="{ on: ptab === 'depts' }" @click="ptab = 'depts'">แผนกและห้อง <span class="cnt">{{ depts.length }}</span></button>
      <button type="button" role="tab" :aria-selected="ptab === 'feat'" :class="{ on: ptab === 'feat' }" @click="ptab = 'feat'">ฟีเจอร์เสริม<i v-if="featDirty" class="dot" title="ยังไม่บันทึก"></i></button>
    </nav>

    <section v-show="ptab === 'feat'" class="feat glass">
      <div class="section-title">⚙ ฟีเจอร์เสริม — สาขาไหนใช้อะไรก็ติ๊กเปิด ไม่ใช้ก็ปิด แล้วกดบันทึก</div>
      <label v-for="f in FEATURE_LIST" :key="f.key" class="feat-row">
        <input type="checkbox" :checked="feat[f.key]" :disabled="!authed" @change="setFeat({ [f.key]: $event.target.checked })" />
        <span><b>{{ f.icon }} {{ f.name }}</b><small class="muted">{{ f.note }}</small></span>
      </label>
      <div v-if="feat.screening" class="feat-zones">
        <span class="muted small">โซนที่ต้องซักประวัติ (เอาติ๊กออกในโซนที่ไม่ต้องเรียก):</span>
        <label v-for="z in examZoneList" :key="z.id" class="chk"><input type="checkbox" :checked="zoneUsesScreening(z.id)" :disabled="!authed" @change="toggleScreenZone(z.id)" /> {{ z.name }}</label>
        <span v-if="!examZoneList.length" class="muted small">ยังไม่ได้ตั้งโซน (ทุกคิวจะถูกเรียกซักประวัติได้)</span>
        <p class="muted small">จุดซักประวัติอยู่ในแผนก "ซักประวัติ / วัดความดัน" ด้านล่าง ตั้งชื่อ เลขห้อง และโซนของจุดได้เหมือนห้องตรวจ</p>
      </div>
      <p v-if="featErr" class="warn">{{ featErr }}</p>
      <div v-if="feat.demoSeed" class="feat-demo">
        <button class="btn" :disabled="!authed" @click="seedDemo">🧪 สร้างคิวทดสอบ 6 คิว (A, B มี Lab+X-ray · C, D ไม่มี · E มี 2 คิว)</button>
        <span class="muted small">เฉพาะเครื่องทดสอบ · เปิดฟีเจอร์ที่เกี่ยวข้องให้ด้วย · ไม่เชื่อมต่อ HIS</span>
      </div>
      <div class="feat-save">
        <button class="btn primary" :disabled="!authed || !featDirty" @click="saveFeat">💾 บันทึกและส่งให้ทุกเครื่อง</button>
        <button v-if="featDirty" class="btn ghost" @click="resetFeat">↩ ยกเลิกที่แก้</button>
        <span v-if="featDirty" class="muted small">มีการแก้ไขที่ยังไม่ได้บันทึก</span>
      </div>
    </section>

    <template v-if="mode === 'dept'">
    <div v-show="ptab === 'depts'" class="gtabs" role="tablist" aria-label="กลุ่มแผนก">
      <button v-for="g in deptGroups" :key="g.title" type="button" role="tab" :aria-selected="curGroup?.title === g.title" :class="{ on: curGroup?.title === g.title }" @click="gsel = g.title">{{ g.title }}<span class="cnt">{{ g.items.length }}</span></button>
    </div>
    <template v-for="g in deptGroups" :key="g.title">
    <section v-show="ptab === 'depts' && g.title === curGroup?.title" class="list">
      <button v-for="d in g.items" :key="d.id" class="dept glass" :class="{ on: draft?.id === d.id && !isNew }" :style="{ '--c': d.color }" @click="edit(d)">
        <span class="ico">{{ d.icon }}</span>
        <span class="info">
          <b>{{ d.name }}</b>
          <span class="muted">{{ d.id }} · เลข {{ d.prefix }}xxx · {{ d.counters.length }} จุดบริการ</span>
        </span>
        <span class="tags">
          <span v-if="d.entry" class="chip">ห้องตรวจ</span>
          <span v-if="d.addon" class="chip">บริการเสริม</span>
        </span>
      </button>
    </section>
    </template>
    </template>

    <section v-if="ptab === 'depts' && mode === 'dept' && draft" class="editor glass" :style="{ '--c': draft.color }">
      <div class="section-title">{{ isNew ? 'เพิ่มแผนกใหม่' : 'แก้ไข ' + draft.name }}</div>
      <div v-show="tab === 'info'" class="pane">
      <div class="grid2">
        <label>รหัสแผนก <small class="muted">(A-Z 0-9, 2–5 ตัว)</small>
          <input class="input mono" v-model="draft.id" :disabled="!isNew" placeholder="เช่น PHY" />
        </label>
        <label>ชื่อแผนก
          <input class="input" v-model="draft.name" placeholder="เช่น กายภาพบำบัด" />
        </label>
        <label>ชื่ออังกฤษ
          <input class="input" v-model="draft.nameEn" placeholder="Physiotherapy" />
        </label>
        <label>สี
          <input class="input color" type="color" v-model="draft.color" />
        </label>
        <label>ไอคอน (emoji)
          <input class="input" v-model="draft.icon" maxlength="4" />
          <span class="icons"><button v-for="i in ICONS" :key="i" type="button" class="icon-pick" :class="{ on: draft.icon === i }" @click="draft.icon = i">{{ i }}</button></span>
        </label>
        <label>เวลาบริการเฉลี่ย (นาที) <small class="muted">ใช้ประมาณเวลารอก่อนมีข้อมูลจริง</small>
          <input class="input" type="number" min="1" max="120" v-model.number="draft.avgMinutes" />
        </label>
      </div>

      <div class="checks">
        <label class="opt"><input type="checkbox" v-model="draft.entry" /> ห้องตรวจ — ผู้ป่วยกดบัตรคิวที่ตู้ได้ แล้วไปการเงิน → ห้องยาต่อ</label>
        <label class="opt"><input type="checkbox" v-model="draft.addon" /> บริการเสริม — ห้องตรวจเลือกส่งผู้ป่วยมาได้ (เช่น เจาะเลือด เอกซเรย์)</label>
        <label v-if="draft.addon" class="opt">ลำดับในเส้นทาง <input class="input num" type="number" min="1" v-model.number="draft.addonOrder" /> <small class="muted">เลขน้อยไปก่อน</small></label>
      </div>
      </div>

      <p v-if="!isNew" class="muted hint">ห้องและจุดบริการของแผนกนี้ ตั้งที่หน้า <router-link to="/staff/room-master">ห้องและจุดบริการ</router-link> ({{ roomNames.length }} ห้อง)</p>

      <div class="actions">
        <button class="btn primary" :disabled="busy || !authed" @click="save">💾 บันทึก</button>
        <button class="btn ghost" @click="draft = null">ยกเลิก</button>
        <button v-if="!isNew && !CORE.includes(draft.id)" class="btn danger" :disabled="busy" @click="remove">🗑 ลบแผนก</button>
        <span v-if="!isNew && CORE.includes(draft.id)" class="muted">แผนกหลักของระบบ ลบไม่ได้</span>
      </div>
    </section>

    <transition name="fade"><div v-if="toast" class="toast">{{ toast }}</div></transition>
  </SettingsFrame>
</template>

<style scoped>
.row { display: flex; gap: 10px; }
.warn { color: var(--danger); }
.list { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 10px; margin-bottom: 18px; }
.dept { display: flex; align-items: center; gap: 12px; padding: 14px 16px; border-left: 3px solid var(--c); font: inherit; color: var(--text); text-align: left; cursor: pointer; }
.dept.on, .dept:hover { background: color-mix(in srgb, var(--c) 12%, transparent); }
.ico { font-size: 28px; }
.icons { display: flex; flex-wrap: wrap; gap: 4px; }
.icon-pick { font-size: 20px; width: 36px; height: 36px; border-radius: 8px; border: 1px solid var(--border, rgba(127, 127, 127, 0.4)); background: transparent; cursor: pointer; }
.icon-pick.on { outline: 2px solid var(--c, #22d3ee); }
.info { flex: 1; display: flex; flex-direction: column; gap: 2px; }
.info .muted { font-size: 13px; }
.tags { display: flex; flex-direction: column; gap: 4px; align-items: flex-end; }
.editor { padding: 22px; border-top: 3px solid var(--c); display: flex; flex-direction: column; gap: 16px; }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.grid2 label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
.color { padding: 2px; height: 42px; }
.checks { display: flex; flex-direction: column; gap: 8px; }
.opt { display: flex; align-items: center; gap: 10px; font-size: 15px; cursor: pointer; }
.opt input[type=checkbox] { width: 18px; height: 18px; }
.num { width: 90px; }
.gen { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.gen .input:first-child { flex: 1; min-width: 160px; }
textarea.input { width: 100%; resize: vertical; }
.hint { font-size: 13px; margin: 6px 0 0; }
.modes { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
.modes .btn small { margin-left: 6px; }
.gview { display: flex; flex-direction: column; gap: 12px; margin-bottom: 18px; }
.summary { padding: 12px 16px; }
.gcards { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 12px; }
.gcard { padding: 14px 16px; border-left: 3px solid var(--c); display: flex; flex-direction: column; gap: 10px; }
.gc-head { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; }
.add { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.add .input { width: auto; min-width: 90px; flex: 1; }
.add .num { flex: 0 0 76px; min-width: 70px; }
.pill .x { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0 2px; font: inherit; }
.pill .x:hover { color: var(--danger); }
.pill .pn { cursor: pointer; }
.pill.add { border-style: dashed; }
.roomgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 8px; margin-top: 8px; }
.roomrow { display: grid; grid-template-columns: 1fr 1fr auto; gap: 6px; align-items: center; }
.roomrow b { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mini { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted); }
.mini .input { width: auto; }
.area { border: 1px solid var(--line, rgba(255,255,255,.12)); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 8px; margin-bottom: 8px; }
.floor { width: 150px; }
.pick { display: flex; flex-wrap: wrap; gap: 6px; }
.pill { font: inherit; font-size: 14px; color: var(--text); background: transparent; border: 1px solid var(--line, rgba(255,255,255,.2)); border-radius: 999px; padding: 4px 12px; cursor: pointer; }
.pill.on { background: color-mix(in srgb, var(--accent, #38bdf8) 28%, transparent); border-color: var(--accent, #38bdf8); font-weight: 600; }
.pill:disabled { opacity: .35; cursor: not-allowed; }
.pill.off { opacity: .45; }
.stnbox { margin-top: 12px; display: grid; gap: 6px; }
.stnbox .rname { min-width: 110px; font-size: 14px; }
.ptabs { display: flex; gap: 2px; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 16px; }
.ptabs button { font: inherit; font-size: 15px; background: none; border: 0; border-bottom: 3px solid transparent; margin-bottom: -1px; color: var(--muted); padding: 0 16px; min-height: 44px; cursor: pointer; }
.ptabs button:hover { color: var(--text); }
.ptabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.ptabs .dot { display: inline-block; width: 8px; height: 8px; margin-left: 6px; border-radius: 50%; background: #f59e0b; }
.cnt { margin-left: 6px; font-size: 12.5px; opacity: .7; }
.gtabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 12px; }
.gtabs button { display: inline-flex; align-items: center; min-height: 40px; padding: 0 14px; border-radius: 99px; border: 1px solid var(--line); background: var(--panel-solid, #fff); color: var(--text); font: inherit; font-size: 14.5px; cursor: pointer; }
.gtabs button:hover { background: var(--tint); }
.gtabs button.on { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 600; }
.gtitle { margin: 6px 0 8px; font-size: 14px; color: var(--muted); font-weight: 600; letter-spacing: .02em; }
.gtitle small { margin-left: 6px; }
.tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--line, rgba(255,255,255,.12)); }
.tabs button { font: inherit; background: none; border: 0; border-bottom: 3px solid transparent; color: var(--muted); padding: 8px 14px; cursor: pointer; }
.tabs button.on { color: var(--text); border-bottom-color: var(--c, var(--accent)); font-weight: 600; }
.tabs small { margin-left: 4px; opacity: .7; }
.pane { display: flex; flex-direction: column; gap: 16px; }
.rooms { border: 1px solid var(--line, rgba(255,255,255,.12)); border-radius: 12px; padding: 14px; }
.rooms > .section-title { margin-bottom: 10px; }
.feat { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; margin-bottom: 14px; }
.feat-row { display: flex; gap: 10px; align-items: flex-start; cursor: pointer; }
.feat-row input { margin-top: 4px; width: 18px; height: 18px; flex: none; }
.feat-row span { display: flex; flex-direction: column; gap: 2px; }
.feat-zones { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding-top: 6px; border-top: 1px dashed var(--line, rgba(255,255,255,.2)); }
.feat-zones p { flex-basis: 100%; margin: 0; }
.feat .chk { display: inline-flex; gap: 6px; align-items: center; }
.adv-row { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); margin-top: 8px; }
.help { margin-top: 8px; }
.help > summary { cursor: pointer; font-size: 13px; color: var(--muted); user-select: none; }
.help > .hint { margin-top: 6px; }
.actions { position: sticky; bottom: 0; padding: 12px 0 4px; background: var(--panel-solid, var(--bg, #0b1220)); border-top: 1px solid var(--line, rgba(255,255,255,.12)); }
.actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.renbox { margin: 8px 0; padding: 8px 10px; border: 1px dashed var(--line-strong, #345); border-radius: 10px; }
.numl { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted); white-space: nowrap; }
.feat-save { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 8px; }
.feat-demo { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 10px; padding: 10px 12px; border: 1px dashed var(--line); border-radius: 10px; }
</style>
