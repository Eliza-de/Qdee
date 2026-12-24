<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
const SECS = [{ id: 'zone', label: 'โซน' }, { id: 'reg', label: 'เวชระเบียน (ชั้น)' }, { id: 'group', label: 'กลุ่มผู้ป่วย' }, { id: 'area', label: 'กลุ่มช่อง' }, { id: 'dest', label: 'ปลายทาง' }, { id: 'voice', label: 'เสียงเรียกคิว' }, { id: 'check', label: '✓ ตรวจความครอบคลุม' }]
const sec = ref('zone')
import { ref, computed, onMounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, staffKey, CHIMES, chime as playChime, setCustomChimes } from '../api.js'
import { appUrl } from '../config.js'
import { speakNumber, setVoiceSettings, stopVoice } from '../voice.js'

// the departments whose counters are grouped into service areas (cashier, pharmacy, lab, x-ray)
const AREA_DEPTS = ['FIN', 'PHA', 'LAB', 'XRY']

const zones = ref([])
const groups = ref([])
const deptZone = ref({}) // exam department id -> zone id ('' = none): the zone of a ticket made without one
const counterStation = ref({}) // { GEN: { 'ห้องตรวจ 1': ['01'] } }: the HIS stations of each room (edited on the departments page)
const groupRoom = ref({}) // { GEN: { 'ห้องตรวจ 1': 'CSH' } }: the patient group of each room
const roomZone = ref({}) // { GEN: { 'ห้องตรวจ 1': 'A' } }: the zone of each room (the registration desks; the first zone of the others)
const roomZones = ref({}) // { GEN: { 'ห้องตรวจ 1': ['A', 'B'] } }: every zone a room serves (one room may serve several zones)
const areas = ref({}) // { PHA: [{ id, name, floor, counters: [] }] }
const table = ref({}) // 'A|CSH' -> { FIN: areaId, PHA: areaId }   (group '' = any group)
const depts = ref([])
const regDept = ref(null) // REG (medical records): its desks are edited here together with the floors
const regCounters = ref([])
let regBefore = ''
const areaDept = ref('PHA')
const busy = ref(false)
const err = ref('')
const toast = ref('')
const authed = !!staffKey()

const notify = (m) => { toast.value = m; setTimeout(() => (toast.value = ''), 3000) }
// every department that has rooms people are called into (exam, procedure, treatment, other rooms…): not the ones grouped as service areas
const examDepts = computed(() => depts.value.filter(d => d.id !== 'REG' && !AREA_DEPTS.includes(d.id)))
const areaTabs = computed(() => depts.value.filter(d => AREA_DEPTS.includes(d.id)))
const dept = computed(() => depts.value.find(d => d.id === areaDept.value))
const areaList = computed(() => (areas.value[areaDept.value] ||= []))
const rooms = (id) => (roomZone.value[id] ||= {})
const grooms = (id) => (groupRoom.value[id] ||= {})
// how many rooms of each department this group has: "ห้องตรวจ 22 · หัตถการ 5"
const groupSummary = (g) => examDepts.value.map(d => [d.name, d.counters.filter(c => grooms(d.id)[c] === g.id).length]).filter(x => x[1]).map(x => `${x[0]} ${x[1]}`).join(' · ')
const zonesOf = (id, c) => roomZones.value[id]?.[c] || []
const zoneSummary = (z) => examDepts.value.map(d => [d.name, d.counters.filter(c => zonesOf(d.id, c).includes(z.id)).length]).filter(x => x[1]).map(x => `${x[0]} ${x[1]}`).join(' · ')
// pick the rooms of a zone right on the zone's card; a room belongs to one zone, so one taken by another zone is shown as that zone's letter
// the rooms offered to a zone, all departments together (the room names already say exam / procedure): only the rooms of the zone's patient groups
// (a zone with no group takes any room). Each is { d, c } = department + room name.
const roomsForZone = (z) => examDepts.value.flatMap(d => d.counters
  .filter(c => !z.groups?.length || z.groups.includes(grooms(d.id)[c]))
  .map(c => ({ d, c })))
// every room ticked for the zone (whatever patient group the room has)
const roomsOfZone = (z) => examDepts.value.flatMap(d => d.counters.filter(c => zonesOf(d.id, c).includes(z.id)).map(c => ({ d, c })))
// a room is not tied to one zone: the same room can be ticked in every zone that uses it
// what is saved: the first zone of each room (what older pages read) and the full list of the rooms that serve more than one
function zonesToSave () {
  const counterZone = JSON.parse(JSON.stringify(roomZone.value))
  const counterZones = {}
  for (const [dId, m] of Object.entries(roomZones.value)) {
    counterZone[dId] = {}
    for (const [c, list] of Object.entries(m)) {
      if (!list.length) continue
      counterZone[dId][c] = list[0]
      if (list.length > 1) (counterZones[dId] ||= {})[c] = [...list]
    }
    if (!Object.keys(counterZone[dId]).length) delete counterZone[dId]
  }
  return { counterZone, counterZones }
}
const toggleRoom = (z, { d, c }) => {
  const m = (roomZones.value[d.id] ||= {})
  const list = m[c] || []
  m[c] = list.includes(z.id) ? list.filter(x => x !== z.id) : [...list, z.id]
}
const takeFreeRooms = (z) => roomsForZone(z).forEach(({ d, c }) => { if (!zonesOf(d.id, c).length) (roomZones.value[d.id] ||= {})[c] = [z.id] })
const toggleZoneGroup =(z, id) => { const i = z.groups.indexOf(id); if (i < 0) z.groups.push(id); else z.groups.splice(i, 1) }
// the groups a zone serves ([] = every group)
const groupsOf = (z) => (z.groups?.length ? groups.value.filter(g => z.groups.includes(g.id)) : groups.value.filter(g => g.id))
const keyOf = (zone, group) => `${zone}|${group}`
const cell = (zone, group) => (table.value[keyOf(zone, group)] ||= {})
const example = (z) => `${(z.prefix || '?').toUpperCase()}${'1'.padStart(Number(z.digits) || 3, '0')}`

async function load () {
  err.value = ''
  try {
    const [cfg, d] = await Promise.all([api.queueRouting(), api.departments()])
    zones.value = cfg.zones.map(z => ({ ...z, groups: [...(z.groups || [])] }))
    groups.value = cfg.groups.map(g => ({ ...g }))
    deptZone.value = { ...cfg.departmentZone }
    roomZone.value = JSON.parse(JSON.stringify(cfg.counterZone || {}))
    roomZones.value = {}
    for (const [dId, m] of Object.entries(cfg.counterZone || {})) {
      for (const [c, id] of Object.entries(m)) (roomZones.value[dId] ||= {})[c] = cfg.counterZones?.[dId]?.[c]?.length ? [...cfg.counterZones[dId][c]] : [id]
    }
    groupRoom.value = JSON.parse(JSON.stringify(cfg.counterGroup || {}))
    counterStation.value = JSON.parse(JSON.stringify(cfg.counterStation || {})) // not edited on this page: sent back as it was
    areas.value = JSON.parse(JSON.stringify(cfg.areas || {}))
    table.value = Object.fromEntries((cfg.map || []).map(m => [keyOf(m.zone, m.group), { ...m.areas }]))
    depts.value = d
    regDept.value = d.find(x => x.id === 'REG') || null
    regCounters.value = [...(regDept.value?.counters || [])]
    regBefore = JSON.stringify(regCounters.value)
    if (!areaTabs.value.some(t => t.id === areaDept.value)) areaDept.value = areaTabs.value[0]?.id || areaDept.value
  } catch (e) { err.value = e.message }
}
// ---- the call-out voice: the main one, and one of its own for a zone / a patient group (speed, tone, how many times)
const voice = ref({ chime: 1, rate: 1, pitch: 1, repeat: 1, zones: {}, groups: {}, areas: {} })
const voiceMsg = ref('')
const voiceBusy = ref(false)
async function loadVoice () { try { const v = await api.voiceSettings(); voice.value = { zones: {}, groups: {}, areas: {}, ...v }; setCustomChimes(v.customChimes) } catch { /* the defaults stay */ } }
const voiceRows = computed(() => [
  ...zones.value.filter(z => z.id).map(z => ({ kind: 'zones', id: z.id, label: z.name || z.id })),
  ...groups.value.filter(g => g.id).map(g => ({ kind: 'groups', id: g.id, label: 'กลุ่ม ' + (g.name || g.id) })),
  ...Object.entries(areas.value).flatMap(([d, list]) => (list || []).filter(a => a.id).map(a => ({ kind: 'areas', id: d + ':' + a.id, label: (depts.value.find(x => x.id === d)?.name || d) + ' · ' + (a.name || a.id) })))
])
const ownVoice = (row) => voice.value[row.kind][row.id]
function toggleVoice (row) {
  const m = voice.value[row.kind]
  if (m[row.id]) delete m[row.id]
  else m[row.id] = { rate: voice.value.rate, pitch: voice.value.pitch, repeat: voice.value.repeat }
}
async function pickChimeFile (e) {
  const f = e.target.files?.[0]
  e.target.value = ''
  if (!f) return
  voiceBusy.value = true
  try {
    const r = await api.uploadChime(f)
    voice.value.customChimes = r.customChimes; setCustomChimes(r.customChimes)
    voice.value.chime = r.added.id
    voiceMsg.value = `เพิ่มเสียง ${r.added.id} (${r.added.name}) แล้ว · กดบันทึกเสียงเรียกคิวเพื่อใช้กับทุกจอ`
    playChime(r.added.id)
  } catch (err) { voiceMsg.value = '⚠ ' + err.message } finally { voiceBusy.value = false; setTimeout(() => { voiceMsg.value = '' }, 7000) }
}
async function removeChimeFile (c) {
  if (!await askConfirm(`ลบเสียง ${c.id} · ${c.name}?`)) return
  try {
    const r = await api.deleteChime(c.id)
    voice.value.customChimes = r.customChimes; setCustomChimes(r.customChimes)
    if (voice.value.chime === c.id) voice.value.chime = 1
  } catch (err) { voiceMsg.value = '⚠ ' + err.message }
}
const testVoice = (v, lang = 'th') => { stopVoice(); setVoiceSettings({ ...v, chime: voice.value.chime }); speakNumber('A012', 'ห้องตรวจ 3', 'GEN', lang, 'General Medicine') }
async function saveVoice () {
  voiceBusy.value = true
  try { const saved = await api.saveVoiceSettings(voice.value); voice.value = { zones: {}, groups: {}, areas: {}, ...saved }; setCustomChimes(saved.customChimes); voiceMsg.value = 'บันทึกแล้ว ทุกจอใช้ค่านี้ทันที' } catch (e) { voiceMsg.value = '⚠ ' + e.message } finally { voiceBusy.value = false; setTimeout(() => { voiceMsg.value = '' }, 4000) }
}
onMounted(() => { load(); loadVoice() })

const addZone = () => zones.value.push({ id: '', name: '', prefix: '', digits: 3, groups: [], kind: '' })
// medical records (REG): its own zones, one per floor, with their own letters and no patient groups
const isReg = (z) => z.kind === 'reg'
const regZones = computed(() => zones.value.filter(isReg))
const examZones = computed(() => zones.value.filter(z => !isReg(z) && z.id))
// the desks of a floor / the desks that have no floor yet (they take every ticket)
const deskRooms = () => rooms('REG')
const deskOf = (z) => regCounters.value.filter(c => zonesOf('REG', c).includes(z.id))
const looseDesks = computed(() => regCounters.value.filter(c => !regZones.value.some(z => deskRooms()[c] === z.id)))
// the stored name of a desk starts with its floor ("ชั้น 2 จุดลงทะเบียน 1"): screens show the floor and the plain name
const plainDesk = (z, c) => (c.startsWith(z.name + ' ') ? c.slice(z.name.length + 1) : c)
const regLabel = ref('จุดลงทะเบียน')
function nextDesk (z, label) {
  const taken = new Set(regCounters.value)
  for (let k = 1; ; k++) { const name = `${z.name} ${label} ${k}`; if (!taken.has(name)) return name }
}
const labelOfFloor = (z) => { const first = deskOf(z)[0]; return (first ? plainDesk(z, first).replace(/\s*\d+$/, '') : '') || regLabel.value.trim() || 'จุดลงทะเบียน' }
function addDesk (z) { const name = nextDesk(z, labelOfFloor(z)); regCounters.value.push(name); deskRooms()[name] = z.id }
function removeDesk (c) { regCounters.value = regCounters.value.filter(x => x !== c); delete deskRooms()[c] }
function removeRegFloor (z) { removeZone(zones.value.indexOf(z)) }
// renaming a floor renames its desks too, so their names keep starting with it
function renameFloor (z, value) {
  const next = String(value).trim()
  const old = z.name
  if (!next || next === old) return
  const map = {}
  regCounters.value.forEach(c => { map[c] = deskRooms()[c] === z.id && c.startsWith(old + ' ') ? next + c.slice(old.length) : c })
  regCounters.value = regCounters.value.map(c => map[c])
  const moved = {}
  Object.entries(deskRooms()).forEach(([c, v]) => { moved[map[c] ?? c] = v })
  roomZone.value.REG = moved
  z.name = next
}
// the first letters nobody uses (not another zone's, not a room-with-numbers department's; REG's own R is free)
const usedLetters = () => new Set([...zones.value.map(z => String(z.prefix || '').toUpperCase()), ...depts.value.filter(d => d.entry).map(d => String(d.prefix || '').toUpperCase())])
// the letter of a floor must differ from every other zone and from the exam departments' own letters
const letterClash = (z) => !!z.prefix && (zones.value.some(x => x !== z && String(x.prefix || '').toUpperCase() === z.prefix.toUpperCase()) || depts.value.some(d => d.entry && String(d.prefix || '').toUpperCase() === z.prefix.toUpperCase()))
// desks whose names already start with a floor ("ชั้น 2 จุดลงทะเบียน 1") but that belong to no floor yet: made into floors with one click
const floorsInNames = computed(() => {
  const found = new Map()
  looseDesks.value.forEach(c => { const m = c.match(/^(ชั้น\s*\S+)\s+\S/); if (m) found.set(m[1], [...(found.get(m[1]) || []), c]) })
  return [...found]
})
function makeFloorsFromNames () {
  for (const [name, desks] of floorsInNames.value) {
    let z = regZones.value.find(x => x.name === name)
    if (!z) {
      const letter = [...'ABCDEFGHJKLMNPQRSTUVWXYZ'].find(l => !usedLetters().has(l)) || ''
      let k = 1
      while (zones.value.some(x => x.id === 'R' + k)) k++
      zones.value.push({ id: 'R' + k, name, prefix: letter, digits: 3, groups: [], kind: 'reg' })
      z = zones.value[zones.value.length - 1]
    }
    desks.forEach(c => { deskRooms()[c] = z.id })
  }
  notify('สร้างชั้นจากชื่อช่องแล้ว ตรวจอักษรของแต่ละชั้นแล้วกดบันทึก')
}
const regNew = ref({ floor: '', prefix: '', count: 2 })
// "ชั้น 2, letter S, 3 desks" in one step: the floor (its own zone and letter) and its desks; the name of a floor that exists adds desks to it
function addRegFloor () {
  const t = regNew.value.floor.trim()
  const name = /^\d+$/.test(t) ? `ชั้น ${t}` : t
  if (!name) { notify('⚠ กรุณาใส่ชื่อชั้น เช่น ชั้น 1'); return }
  let z = regZones.value.find(x => x.name === name)
  if (!z) {
    const letter = String(regNew.value.prefix || '').trim().toUpperCase().slice(0, 1) || [...'ABCDEFGHJKLMNPQRSTUVWXYZ'].find(l => !usedLetters().has(l)) || ''
    if (!/^[A-Z]$/.test(letter)) { notify('⚠ อักษรเริ่มต้องเป็น A-Z หนึ่งตัว'); return }
    let k = 1
    while (zones.value.some(x => x.id === 'R' + k)) k++
    zones.value.push({ id: 'R' + k, name, prefix: letter, digits: 3, groups: [], kind: 'reg' })
    z = zones.value[zones.value.length - 1]
    if (letterClash(z)) notify(`⚠ ตัวอักษร ${letter} ซ้ำ เปลี่ยนที่ช่อง "อักษร" ของชั้นก่อนบันทึก`)
  }
  regNew.value = { floor: '', prefix: '', count: 0 }
}
const kioskLink = (z) => appUrl('kiosk', `/kiosk?zone=${z.id}`)
const addGroup = () => groups.value.push({ id: '', name: '', color: '#38bdf8' })
function removeZone (i) {
  const id = zones.value[i].id
  zones.value.splice(i, 1)
  for (const k of Object.keys(deptZone.value)) if (deptZone.value[k] === id) deptZone.value[k] = ''
  for (const rooms of Object.values(roomZone.value)) for (const c of Object.keys(rooms)) if (rooms[c] === id) rooms[c] = ''
  for (const m of Object.values(roomZones.value)) for (const c of Object.keys(m)) m[c] = m[c].filter(x => x !== id)
  for (const k of Object.keys(table.value)) if (k.startsWith(id + '|')) delete table.value[k]
}
function removeGroup (i) {
  const id = groups.value[i].id
  groups.value.splice(i, 1)
  for (const rs of Object.values(groupRoom.value)) for (const c of Object.keys(rs)) if (rs[c] === id) rs[c] = ''
  zones.value.forEach(z => { z.groups = z.groups.filter(g => g !== id) })
  for (const k of Object.keys(table.value)) if (k.endsWith('|' + id)) delete table.value[k]
}

function addArea () {
  const letter = areaDept.value.slice(0, 1)
  let n = areaList.value.length + 1
  while (areaList.value.some(a => a.id === letter + n)) n++
  areaList.value.push({ id: letter + n, name: `${dept.value?.name || ''} ${n}`.trim(), floor: '', counters: [] })
}
function removeArea (a) {
  areas.value[areaDept.value] = areaList.value.filter(x => x !== a)
  for (const c of Object.values(table.value)) if (c[areaDept.value] === a.id) delete c[areaDept.value]
}
const takenElsewhere = (a, counter) => areaList.value.some(x => x !== a && x.counters.includes(counter))
function toggleCounter (a, counter) {
  const i = a.counters.indexOf(counter)
  if (i < 0) a.counters.push(counter); else a.counters.splice(i, 1)
}
const optionsOf = (deptId) => areas.value[deptId] || []

// where a zone x group goes: its own row, else the zone's "any group" row
const resolved = (zone, group, deptId) => cell(zone, group)[deptId] || cell(zone, '')[deptId] || ''
const holes = computed(() => areaTabs.value.filter(d => optionsOf(d.id).length).flatMap(d => examZones.value.flatMap(z =>
  groupsOf(z).filter(g => g.id && !resolved(z.id, g.id, d.id)).map(g => ({ dept: d.name, zone: z.name || z.id, group: g.name || g.id })))))
const unusedCounters = computed(() => areaTabs.value.flatMap(d => optionsOf(d.id).length ? d.counters.filter(c => !optionsOf(d.id).some(a => a.counters.includes(c))).map(c => `${d.name}: ${c}`) : []))

async function save () {
  busy.value = true
  try {
    const map = Object.entries(table.value).map(([k, to]) => {
      const [zone, group] = k.split('|')
      return { zone, group, areas: Object.fromEntries(Object.entries(to).filter(([, v]) => v)) }
    }).filter(m => m.zone && Object.keys(m.areas).length)
    const body = {
      zones: zones.value, groups: groups.value, departmentZone: deptZone.value, counterZone: zonesToSave().counterZone, counterZones: zonesToSave().counterZones, counterGroup: groupRoom.value, counterStation: counterStation.value,
      areas: Object.fromEntries(Object.entries(areas.value).filter(([, l]) => l.length)), map
    }
    if (regDept.value && JSON.stringify(regCounters.value) !== regBefore) await api.saveDepartment('REG', { ...regDept.value, counters: regCounters.value })
    const saved = await api.saveQueueRouting(body)
    notify('บันทึกแล้ว')
    await load()
    zones.value = saved.zones.map(z => ({ ...z, groups: [...(z.groups || [])] }))
    groups.value = saved.groups.map(g => ({ ...g }))
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
</script>

<template>
  <SettingsFrame>
    <template #lead>โซนมีตัวอักษรและจำนวนหลักของเลขคิวเอง แผนกตรวจที่อยู่ในโซนจะออกเลขของโซนนั้น แล้วตารางสุดท้ายกำหนดว่า "โซนนี้ + กลุ่มนี้" ไปการเงิน/ห้องยากลุ่มช่องไหน ช่องที่อยู่นอกกลุ่มช่องจะไม่เรียกคิวที่ถูกกำหนดปลายทางไว้</template>
    <template #actions>
      <button class="btn primary" :disabled="busy || !authed" @click="save">💾 บันทึก</button>
    </template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link>จึงจะบันทึกได้</p>
    <p v-if="err" class="warn">{{ err }}</p>

    <nav class="stabs">
      <button v-for="t in SECS" :key="t.id" type="button" :class="{ on: sec === t.id }" @click="sec = t.id">{{ t.label }}<span v-if="t.id === 'check' && (holes.length || unusedCounters.length)" class="badge">{{ holes.length + (unusedCounters.length ? 1 : 0) }}</span></button>
    </nav>

    <section v-show="sec === 'zone'" class="glass box">
      <div class="section-title">โซน</div>
      <div v-for="(z, i) in zones" v-show="!isReg(z)" :key="i" class="area">
        <div class="line">
          <input class="input code mono" v-model="z.id" maxlength="4" placeholder="รหัส" style="text-transform:uppercase" />
          <input class="input" v-model="z.name" placeholder="ชื่อโซน เช่น โซน A" />
          <label class="mini">อักษร <input class="input code mono" v-model="z.prefix" maxlength="1" style="text-transform:uppercase" /></label>
          <label class="mini">จำนวนหลัก
            <select class="input" v-model.number="z.digits"><option v-for="n in 5" :key="n" :value="n">{{ n }}</option></select>
          </label>
          <span class="ex mono">{{ example(z) }}</span>
          <button class="btn ghost sm" title="ลบโซน" @click="removeZone(i)">✕</button>
        </div>
        <template v-if="z.id">
          <div class="muted small">กลุ่มผู้ป่วยของโซนนี้ — {{ groups.filter(g => g.id && z.groups.includes(g.id)).map(g => g.name).join(' · ') || 'ทุกกลุ่ม' }} · ผูกกลุ่มกับโซนที่การ์ดของกลุ่มด้านล่าง</div>
          <div class="pick">
            <span class="muted small">ห้องของโซนนี้ {{ roomsOfZone(z).length }}:</span>
            <span v-for="r in roomsOfZone(z)" :key="r.d.id + '|' + r.c" class="chip" :title="r.d.name">{{ r.c }}</span>
            <span v-if="!roomsOfZone(z).length" class="muted small">ยังไม่มีห้อง</span>
            <router-link to="/staff/room-master" class="small">เลือกห้องที่หน้า ห้องและจุดบริการ</router-link>
          </div>
        </template>
      </div>
      <button class="btn sm" @click="addZone">+ เพิ่มโซน</button>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">จำนวนหลัก 3 = A001, 2 = A01, 1 = A1, 4 = A0001 · เลขนับแยกโซนละชุด รีเซ็ตทุกเที่ยงคืน · ห้องที่ระบุโซนเรียกได้เฉพาะคิวของโซนนั้น คิวที่ไม่รู้โซนเรียกได้จากทุกห้อง · คิวจาก HIS ได้โซนที่หน้า "จับคู่หน่วยงาน HIS"</p></details>
    </section>

    <section v-show="sec === 'reg'" class="glass box">
      <div class="section-title">เวชระเบียนแต่ละชั้น — {{ regZones.length }} ชั้น</div>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint" style="margin-top:0">แต่ละชั้นของเวชระเบียนตั้งได้อิสระ: <b>ตัวอักษรเริ่มคิว</b> จำนวนหลัก และ<b>จำนวนช่องบริการ</b>ของตัวเอง (ชั้น 1 มี 2 ช่อง ชั้น 2 มี 3 ช่อง ฯลฯ) คิวของแต่ละชั้นรันแยกกัน ตู้กดบัตรของชั้นไหนก็ได้เลขของชั้นนั้น และช่องของชั้นไหนเรียกได้เฉพาะคิวชั้นนั้น (ห้ามใช้ตัวอักษรซ้ำกัน และห้ามซ้ำตัวอักษรของห้องตรวจ เช่น A B C) แล้วกดบันทึกด้านบน</p></details>
      <div v-for="z in regZones" :key="zones.indexOf(z)" class="area">
        <div class="line">
          <input class="input" :value="z.name" maxlength="20" placeholder="ชื่อชั้น เช่น ชั้น 1" @change="renameFloor(z, $event.target.value)" />
          <label class="mini">อักษรเริ่มคิว <input class="input code mono" v-model="z.prefix" maxlength="1" style="text-transform:uppercase" /></label>
          <label class="mini">จำนวนหลัก
            <select class="input" v-model.number="z.digits"><option v-for="n in 5" :key="n" :value="n">{{ n }}</option></select>
          </label>
          <span class="ex mono">{{ example(z) }}</span>
          <button class="btn ghost sm" title="ลบชั้นนี้พร้อมช่องของชั้น" @click="removeRegFloor(z)">✕</button>
        </div>
        <div v-if="letterClash(z)" class="warn small">ตัวอักษร {{ (z.prefix || '').toUpperCase() }} ซ้ำกับชั้นอื่นหรือห้องตรวจ เลือกตัวอื่น</div>
        <div class="pick">
          <span class="muted small">จุดลงทะเบียนของชั้นนี้ {{ deskOf(z).length }} จุด:</span>
          <span v-for="c in deskOf(z)" :key="c" class="chip">{{ c }}</span>
          <span v-if="!deskOf(z).length" class="muted small">ยังไม่มีจุด</span>
          <router-link to="/staff/room-master" class="small">ติ๊กจุดลงทะเบียนที่หน้า ห้องและจุดบริการ</router-link>
        </div>
        <div v-if="z.id" class="muted small">ตู้กดบัตรชั้นนี้: <a :href="kioskLink(z)" target="_blank" rel="noopener" class="mono">{{ kioskLink(z) }}</a></div>
      </div>
      <div class="line" style="margin-top:8px">
        <input class="input" list="regfloors" v-model="regNew.floor" maxlength="14" placeholder="ชื่อชั้น เช่น ชั้น 1" @keydown.enter.prevent="addRegFloor" />
        <input class="input code mono" v-model="regNew.prefix" maxlength="1" placeholder="อักษร" style="text-transform:uppercase;width:84px" title="ตัวอักษรเริ่มคิวของชั้นนี้ (เว้นว่าง = ระบบเลือกให้)" />
        <button class="btn primary sm" @click="addRegFloor">+ เพิ่มชั้น</button>
      </div>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">พิมพ์ชื่อชั้นที่มีอยู่แล้วเพื่อเพิ่มช่องให้ชั้นนั้น · เปลี่ยนชื่อชั้นแล้วชื่อช่องเปลี่ยนตามให้</p></details>
    </section>

    <section v-show="sec === 'group'" class="glass box">
      <div class="section-title">กลุ่มผู้ป่วย</div>
      <div v-for="(g, i) in groups" :key="i" class="area">
        <div class="line">
          <input class="input color" type="color" v-model="g.color" />
          <input class="input code mono" v-model="g.id" maxlength="5" placeholder="รหัส" style="text-transform:uppercase" />
          <input class="input" v-model="g.name" placeholder="ชื่อกลุ่ม เช่น ประกันสังคม" />
          <button class="btn ghost sm" title="ลบ" @click="removeGroup(i)">✕</button>
        </div>
        <template v-if="g.id">
          <div class="pick">
            <span class="muted lbl">โซนของกลุ่มนี้</span>
            <button v-for="z in examZones" :key="z.id" type="button" class="pill" :class="{ on: z.groups.includes(g.id) }" @click="toggleZoneGroup(z, g.id)">{{ z.name || z.id }}</button>
            <span v-if="!examZones.some(z => z.groups.includes(g.id))" class="muted small">ยังไม่ผูกโซน</span>
          </div>
          <div class="muted small">ห้องของกลุ่มนี้ — {{ groupSummary(g) || 'ยังไม่มีห้อง' }} · เลือกกลุ่มของแต่ละห้องที่หน้า <router-link to="/staff/departments">ตั้งค่าแผนกและห้อง</router-link></div>
        </template>
      </div>
      <button class="btn sm" @click="addGroup">+ เพิ่มกลุ่ม</button>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">กลุ่มผู้ป่วยผูกกับโซนได้หลายโซน (เช่น ปกส. ทั้ง 3 โซน) · ที่หน้าเรียกคิวและหน้าจอ เลือกกลุ่ม = แสดงทุกโซนของกลุ่มนั้น เลือกโซน = แสดงเฉพาะโซนนั้น · ห้องที่ระบุกลุ่มจะเรียกได้เฉพาะคิวของกลุ่มนั้น</p></details>
    </section>

    <section v-show="sec === 'area'" class="glass box">
      <div class="section-title">กลุ่มช่อง / ชั้น ของการเงิน ห้องยา แล็บ และเอกซเรย์</div>
      <div class="tabs">
        <button v-for="d in areaTabs" :key="d.id" class="btn" :class="{ primary: areaDept === d.id }" @click="areaDept = d.id">{{ d.icon }} {{ d.name }}</button>
      </div>
      <div v-for="a in areaList" :key="a.id" class="area">
        <div class="line">
          <input class="input" v-model="a.name" placeholder="ชื่อกลุ่มช่อง เช่น ห้องยา ชั้น 1" />
          <input class="input floor" v-model="a.floor" maxlength="20" placeholder="ชั้น เช่น ชั้น 1" />
          <button class="btn ghost sm" title="ลบกลุ่มช่อง" @click="removeArea(a)">✕</button>
        </div>
        <div class="pick">
          <span class="muted small">ห้อง/ช่อง {{ a.counters.length }}:</span>
          <span v-for="c in a.counters" :key="c" class="chip">{{ c }}</span>
          <span v-if="!a.counters.length" class="muted small">ยังไม่มีห้อง</span>
          <router-link to="/staff/room-master" class="small">เลือกห้องที่หน้า ห้องและจุดบริการ</router-link>
        </div>
      </div>
      <button class="btn sm" @click="addArea">+ เพิ่มกลุ่มช่อง</button>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">ยังไม่สร้างกลุ่มช่องเลย = ทุกช่องของแผนกนั้นรับทุกคิวเหมือนเดิม · จำนวนช่องเพิ่ม/ลด/เปลี่ยนชื่อที่หน้า "ตั้งค่าแผนกและห้อง"</p></details>
    </section>

    <section v-show="sec === 'voice'" class="glass box">
      <div class="section-title">เสียงเรียกคิว — โทนและความเร็วของแต่ละโซน / กลุ่ม / กลุ่มช่อง</div>
      <div class="area">
        <div class="line"><b>ค่าหลัก (ใช้กับทุกโซน/กลุ่มที่ไม่ได้ตั้งเอง)</b></div>
        <div class="vrow"><span>เสียงก่อนเรียก</span>
          <select class="input" v-model.number="voice.chime" @change="playChime(voice.chime)"><option :value="0">ปิด (ไม่มีเสียงนำ)</option><option v-for="c in CHIMES" :key="c.id" :value="c.id">{{ c.id }} · {{ c.name }}</option><option v-for="c in voice.customChimes || []" :key="c.id" :value="c.id">{{ c.id }} · {{ c.name }} (ของโรงพยาบาล)</option></select>
          <button type="button" class="btn sm" :disabled="!voice.chime" @click="playChime(voice.chime)">▶ ฟัง</button>
        </div>
        <details class="help"><summary>🎵 เพิ่มเสียงของโรงพยาบาลเอง (เป็นเสียงที่ 11, 12, 13 …)</summary>
          <div class="chimefiles">
            <div class="line">
              <label class="btn sm">⬆ อัปโหลดไฟล์เสียง<input type="file" accept=".wav,.mp3,.ogg,.m4a,audio/wav,audio/mpeg,audio/ogg,audio/mp4" hidden @change="pickChimeFile" /></label>
              <span class="muted small">รับเฉพาะ <b>.wav · .mp3 · .ogg · .m4a</b> ขนาดไม่เกิน 1 MB ต่อไฟล์ (แนะนำสั้นกว่า 5 วินาที) · เพิ่มได้สูงสุด 20 เสียง</span>
            </div>
            <div v-for="c in voice.customChimes || []" :key="c.id" class="line"><span class="chip">{{ c.id }} · {{ c.name }}.{{ c.ext }} ({{ Math.max(Math.round(c.size / 1024), 1) }} KB)</span><button type="button" class="btn sm" @click="playChime(c.id)">▶ ฟัง</button><button type="button" class="btn ghost sm" @click="removeChimeFile(c)">🗑 ลบ</button></div>
            <p class="muted hint">เสียง 1–10 ฝังอยู่ในโปรแกรมเป็นมาตรฐาน ไม่ต้องอัปโหลด · เสียงที่อัปโหลดเก็บในโฟลเดอร์ของเซิร์ฟเวอร์ ทุกจอใช้ได้ · อัปโหลดแล้วต้องกดบันทึกเสียงเรียกคิวด้วยจึงจะใช้จริง</p>
          </div>
        </details>
        <label class="vrow"><span>ความเร็ว</span><input type="range" min="0.7" max="1.5" step="0.05" v-model.number="voice.rate" @change="testVoice(voice)" /><b class="mono">{{ voice.rate.toFixed(2) }}×</b></label>
        <label class="vrow"><span>โทนเสียง</span><input type="range" min="0.8" max="1.25" step="0.01" v-model.number="voice.pitch" @change="testVoice(voice)" /><b class="mono">{{ voice.pitch.toFixed(2) }}×</b></label>
        <div class="vrow"><span>เรียกกี่รอบ</span><span><button v-for="n in [1, 2, 3]" :key="n" type="button" class="pill" :class="{ on: voice.repeat === n }" @click="voice.repeat = n">{{ n }} รอบ</button></span><span><button type="button" class="btn sm" @click="testVoice(voice)">🔊 ฟังไทย (TH)</button> <button type="button" class="btn sm" @click="testVoice(voice, 'en')">🔊 ฟังอังกฤษ (EN)</button></span></div>
      </div>
      <div v-for="row in voiceRows" :key="row.kind + row.id" class="area">
        <div class="line">
          <label class="mini"><input type="checkbox" :checked="!!ownVoice(row)" @change="toggleVoice(row)" /> <b>{{ row.label }}</b> ตั้งเสียงเอง</label>
          <span v-if="!ownVoice(row)" class="muted small">ใช้ค่าหลัก</span>
        </div>
        <template v-if="ownVoice(row)">
          <label class="vrow"><span>ความเร็ว</span><input type="range" min="0.7" max="1.5" step="0.05" v-model.number="ownVoice(row).rate" @change="testVoice(ownVoice(row))" /><b class="mono">{{ ownVoice(row).rate.toFixed(2) }}×</b></label>
          <label class="vrow"><span>โทนเสียง</span><input type="range" min="0.8" max="1.25" step="0.01" v-model.number="ownVoice(row).pitch" @change="testVoice(ownVoice(row))" /><b class="mono">{{ ownVoice(row).pitch.toFixed(2) }}×</b></label>
          <div class="vrow"><span>เรียกกี่รอบ</span><span><button v-for="n in [1, 2, 3]" :key="n" type="button" class="pill" :class="{ on: ownVoice(row).repeat === n }" @click="ownVoice(row).repeat = n">{{ n }} รอบ</button></span><span><button type="button" class="btn sm" @click="testVoice(ownVoice(row))">🔊 ฟังไทย (TH)</button> <button type="button" class="btn sm" @click="testVoice(ownVoice(row), 'en')">🔊 ฟังอังกฤษ (EN)</button></span></div>
        </template>
      </div>
      <div class="line"><button class="btn primary" :disabled="voiceBusy || !authed" @click="saveVoice">💾 บันทึกเสียงเรียกคิว</button><span v-if="voiceMsg" class="muted">{{ voiceMsg }}</span></div>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">โทนเสียง: น้อยกว่า 1 = ทุ้มลง · มากกว่า 1 = แหลมขึ้น (ความเร็วไม่เปลี่ยนโทน) · คิวที่เรียกจะใช้เสียงของโซนก่อน ถ้าโซนนั้นไม่ได้ตั้งเอง ใช้ของกลุ่มผู้ป่วย (ห้องของการเงิน ห้องยา แล็บ เอกซเรย์ ใช้ของกลุ่มช่อง/ชั้นของห้องก่อน) ถ้าไม่ได้ตั้งทั้งสอง ใช้ค่าหลัก · เลื่อนแถบความเร็วหรือโทนเสียงแล้วปล่อย ระบบเล่นเสียงตัวอย่างใหม่ให้ฟังทันที · บันทึกแยกจากปุ่ม 💾 บันทึกด้านบน และมีผลกับทุกจอเรียกคิวทันที</p></details>
    </section>

    <section v-show="sec === 'dest'" class="glass box">
      <div class="section-title">ปลายทาง: โซน + กลุ่มผู้ป่วย ไปที่ไหน</div>
      <div class="map" :style="{ '--n': areaTabs.length }">
        <div class="mrow mhead"><span>โซน / กลุ่ม</span><span v-for="d in areaTabs" :key="d.id">{{ d.icon }} {{ d.name }}</span></div>
        <template v-for="z in examZones" :key="z.id">
          <div v-for="g in [{ id: '', name: 'ทุกกลุ่ม (ใช้เมื่อไม่มีแถวของกลุ่มนั้น)' }, ...groupsOf(z)]" :key="z.id + g.id" class="mrow" :class="{ any: !g.id }">
            <span><b>{{ z.name || z.id }}</b> · {{ g.name || g.id }}</span>
            <select v-for="d in areaTabs" :key="d.id" class="input" v-model="cell(z.id, g.id)[d.id]" :disabled="!optionsOf(d.id).length">
              <option value="">{{ g.id ? '— ตามแถวทุกกลุ่ม —' : '— ไม่กำหนด —' }}</option>
              <option v-for="a in optionsOf(d.id)" :key="a.id" :value="a.id">{{ a.name }}</option>
            </select>
          </div>
        </template>
      </div>
    </section>

    <section v-show="sec === 'check'" class="glass box" :class="{ bad: holes.length || unusedCounters.length }">
      <div class="section-title">ตรวจความครอบคลุม</div>
      <p v-if="!holes.length" class="ok">✓ ทุกโซนและทุกกลุ่มมีปลายทางครบ</p>
      <template v-else>
        <p class="warn">⚠ คิวเหล่านี้ยังไม่มีปลายทาง (ช่องที่อยู่ในกลุ่มช่องจะไม่เรียกให้):</p>
        <ul class="holes"><li v-for="(h, i) in holes" :key="i">{{ h.dept }} — {{ h.zone }} · {{ h.group }}</li></ul>
      </template>
      <template v-if="unusedCounters.length">
        <p class="warn">⚠ ช่องที่ยังไม่อยู่ในกลุ่มช่องใด (จะเรียกได้เฉพาะคิวที่ไม่มีปลายทาง):</p>
        <p class="muted">{{ unusedCounters.join(' · ') }}</p>
      </template>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">ตรวจจากข้อมูลที่แก้อยู่บนหน้านี้ ยังไม่ต้องบันทึกก็ดูได้</p></details>
    </section>

    <transition name="fade"><div v-if="toast" class="toast">{{ toast }}</div></transition>
  </SettingsFrame>
</template>

<style scoped>
/* tabs: one quiet row, the open one underlined in the accent */
.stabs { display: flex; gap: 2px; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 18px; }
.stabs button { font: inherit; font-size: 15px; background: none; border: 0; border-bottom: 3px solid transparent; margin-bottom: -1px; color: var(--muted); padding: 10px 16px; cursor: pointer; }
.stabs button:hover { color: var(--text); }
.stabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.badge { margin-left: 6px; background: var(--danger); color: #fff; border-radius: 999px; font-size: 11px; padding: 1px 7px; }
.help { margin-top: 6px; }
.help > summary { cursor: pointer; font-size: 13px; color: var(--muted); user-select: none; }
.help > .hint { margin-top: 6px; max-width: 70ch; line-height: 1.6; }
.row { display: flex; gap: 10px; }
.warn { color: var(--danger); margin: 0; }
.ok { color: var(--ok, #4ade80); margin: 0; }
/* one section = one panel; the cards inside are flat rows divided by space, not boxes inside a box */
.box { padding: 20px 22px; display: flex; flex-direction: column; gap: 14px; margin-bottom: 16px; }
.box > .section-title { font-size: 18px; font-weight: 600; margin: 0 0 2px; }
.line { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.line > .input:not(.code):not(.floor) { flex: 1; min-width: 180px; }
.line .code { width: 80px; text-align: center; }
.line .color { width: 48px; padding: 2px; height: 40px; }
.floor { width: 150px; }
.mini { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); }
.mini .input { width: auto; }
.mini .code { width: 56px; }
.ex { font-size: 20px; min-width: 80px; text-align: center; color: var(--accent); }
.deptzone { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
.deptzone label { display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
.roomz { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px; }
.roomz .mini { justify-content: space-between; }
.lbl { width: 70px; font-size: 13px; }
.dname { min-width: 130px; font-size: 13px; }
.def { margin-left: auto; }
.small { font-size: 12.5px; }
.tabs { display: flex; gap: 8px; flex-wrap: wrap; }
/* each zone / group / floor: a tinted row, its fields on one line, its facts under a thin rule */
.area { background: var(--tint); border-radius: 12px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.area > .line:first-child { padding-bottom: 10px; border-bottom: 1px solid var(--line); }
.pick { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.pick > a { margin-left: 4px; }
.pill { font: inherit; font-size: 14px; color: var(--text); background: var(--btn-bg); border: 1px solid var(--line-strong); border-radius: 999px; padding: 4px 14px; cursor: pointer; }
.pill:hover { border-color: var(--accent); }
.pill.on { background: color-mix(in srgb, var(--accent) 22%, transparent); border-color: var(--accent); font-weight: 600; }
.pill:disabled { opacity: .35; cursor: not-allowed; }
/* a room shown (not pressed): quiet, no button look */
.chip { font-size: 13.5px; color: var(--text); background: var(--panel-solid); border: 1px solid var(--line); border-radius: 8px; padding: 3px 10px; }
.map { display: flex; flex-direction: column; gap: 6px; overflow-x: auto; }
.mrow { display: grid; grid-template-columns: minmax(220px, 1.4fr) repeat(var(--n, 2), minmax(170px, 1fr)); gap: 8px; align-items: center; min-width: 900px; }
.mrow.any { margin-top: 10px; }
.mhead { color: var(--muted); font-size: 13px; }
.bad { border: 1px solid var(--danger); }
.holes { margin: 0; padding-left: 20px; }
.hint { font-size: 13px; margin: 0; }
/* the voice sliders line up in three columns: name, slider, value / buttons */
.vrow { display: grid; grid-template-columns: 96px minmax(160px, 1fr) minmax(88px, auto); gap: 14px; align-items: center; margin: 2px 0; max-width: 780px; }
.vrow input[type=range] { width: 100%; accent-color: var(--accent); }
.vrow .pill { margin-right: 6px; }
.chimefiles { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; }
.chimefiles .chip { text-decoration: none; }
</style>
