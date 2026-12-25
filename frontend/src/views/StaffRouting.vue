<script setup>
// The rules of the queue: four pages on one set of data (zones, patient groups, service areas and where each goes), saved together. What is being edited is kept while
// the person goes from one of the four to another; the call-out voice (page "voice") is saved on its own.
import SettingsFrame from '../components/SettingsFrame.vue'
import InsRules from '../components/InsRules.vue'
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { askConfirm } from '../confirm.js'
import { api, socket, staffKey, CHIMES, chime as playChime, setCustomChimes } from '../api.js'
import { appUrl } from '../config.js'
import { speakNumber, setVoiceSettings, stopVoice } from '../voice.js'
import { AREA_DEPTS, destinationGaps } from '../routingCheck.js'
import { checkSite } from '../settingsHealth.js'
import { notify } from '../toast.js'
import { keepDraft, wasStale } from '../unsaved.js'

const route = useRoute()
const sec = computed(() => route.params.sec)
const rightsSeen = ref(false)
watch(sec, (s) => { if (s === 'rights') rightsSeen.value = true }, { immediate: true })

const zones = ref([])
const groups = ref([])
const deptZone = ref({}) // exam department id -> zone id: the zone of a ticket made without one; that department's numbers are the zone's
const counterStation = ref({}) // the HIS stations of each room: not edited here, sent back as it was
const groupRoom = ref({}) // { GEN: { 'ห้องตรวจ 1': 'CSH' } }: the patient group of each room (set on the rooms page)
const roomZones = ref({}) // { GEN: { 'ห้องตรวจ 1': ['A', 'B'] } }: every zone a room serves; REG: the floor of each desk
const areas = ref({}) // { PHA: [{ id, name, floor, counters: [] }] }
const table = ref({}) // 'A|CSH' -> { FIN: areaId, PHA: areaId }   (group '' = any group)
const depts = ref([])
const regCounters = ref([]) // the desks of medical records: their names follow the name of their floor
const areaDept = ref('PHA')
const err = ref('')
const loaded = ref(false)
const authed = !!staffKey()
let rev // the stamp of what was loaded: the server refuses a save made on an older one

const isReg = (z) => z.kind === 'reg'
const examZones = computed(() => zones.value.filter(z => !isReg(z) && z.id))
const regZones = computed(() => zones.value.filter(isReg))
const examDepts = computed(() => depts.value.filter(d => d.id !== 'REG' && !AREA_DEPTS.includes(d.id)))
const entryDepts = computed(() => depts.value.filter(d => d.entry))
const areaTabs = computed(() => depts.value.filter(d => AREA_DEPTS.includes(d.id)))
const dept = computed(() => depts.value.find(d => d.id === areaDept.value))
const areaList = computed(() => areas.value[areaDept.value] || [])
const zonesOf = (id, c) => roomZones.value[id]?.[c] || []
const roomsOfZone = (z) => examDepts.value.flatMap(d => d.counters.filter(c => zonesOf(d.id, c).includes(z.id)).map(c => ({ d, c })))
const groupSummary = (g) => examDepts.value.map(d => [d.name, d.counters.filter(c => groupRoom.value[d.id]?.[c] === g.id).length]).filter(x => x[1]).map(x => `${x[0]} ${x[1]}`).join(' · ')
const groupsOf = (z) => (z.groups?.length ? groups.value.filter(g => z.groups.includes(g.id)) : groups.value.filter(g => g.id)) // [] = every group
const keyOf = (zone, group) => `${zone}|${group}`
const cell = (zone, group, deptId) => table.value[keyOf(zone, group)]?.[deptId] || ''
const setCell = (zone, group, deptId, v) => { (table.value[keyOf(zone, group)] ||= {})[deptId] = v }
const example = (z) => `${(z.prefix || '?').toUpperCase()}${'1'.padStart(Number(z.digits) || 3, '0')}`

// ---- what is saved, and whether it differs from what was loaded
const full = (m) => Object.fromEntries(Object.entries(m).map(([d, o]) => [d, Object.fromEntries(Object.entries(o).filter(([, v]) => (Array.isArray(v) ? v.length : v)))]).filter(([, o]) => Object.keys(o).length))
const setup = computed(() => {
  const rooms = full(roomZones.value)
  return {
    zones: zones.value, groups: groups.value, departmentZone: Object.fromEntries(Object.entries(deptZone.value).filter(([, v]) => v)),
    counterZone: Object.fromEntries(Object.entries(rooms).map(([d, o]) => [d, Object.fromEntries(Object.entries(o).map(([c, l]) => [c, l[0]]))])), // the first zone of each room (what older pages read)
    counterZones: full(Object.fromEntries(Object.entries(rooms).map(([d, o]) => [d, Object.fromEntries(Object.entries(o).filter(([, l]) => l.length > 1))]))),
    counterGroup: full(groupRoom.value), counterStation: counterStation.value,
    areas: Object.fromEntries(Object.entries(areas.value).filter(([, l]) => l.length)),
    map: Object.entries(table.value).map(([k, to]) => { const [zone, group] = k.split('|'); return { zone, group, areas: Object.fromEntries(Object.entries(to).filter(([, v]) => v)) } }).filter(m => m.zone && Object.keys(m.areas).length),
    regCounters: regCounters.value
  }
})
const now = computed(() => JSON.stringify(setup.value))
const before = ref('')
const dirty = () => loaded.value && now.value !== before.value

// quiet = asked for by a change somewhere else: when the person has started to edit meanwhile, what they typed stays
async function load (quiet = false) {
  err.value = ''
  try {
    const [cfg, d] = await Promise.all([api.queueRouting(), api.departments()])
    if (quiet === true && dirty()) return
    const copy = (x) => JSON.parse(JSON.stringify(x || {}))
    rev = cfg.rev
    zones.value = cfg.zones.map(z => ({ ...z, groups: [...(z.groups || [])] }))
    groups.value = cfg.groups.map(g => ({ ...g }))
    deptZone.value = { ...cfg.departmentZone }
    roomZones.value = Object.fromEntries(Object.entries(cfg.counterZone || {}).map(([id, m]) => [id, Object.fromEntries(Object.entries(m).map(([c, z]) => [c, cfg.counterZones?.[id]?.[c]?.length ? [...cfg.counterZones[id][c]] : [z]]))]))
    groupRoom.value = copy(cfg.counterGroup)
    counterStation.value = copy(cfg.counterStation)
    areas.value = copy(cfg.areas)
    table.value = Object.fromEntries((cfg.map || []).map(m => [keyOf(m.zone, m.group), { ...m.areas }]))
    depts.value = d
    regCounters.value = [...(d.find(x => x.id === 'REG')?.counters || [])]
    if (!areaTabs.value.some(t => t.id === areaDept.value)) areaDept.value = areaTabs.value[0]?.id || areaDept.value
    before.value = now.value
    loaded.value = true
  } catch (e) { err.value = e.message }
}
async function save () {
  try {
    await api.saveQueueRouting({ ...setup.value, rev })
    await load()
    notify('บันทึกแล้ว ทุกเครื่องได้ค่าใหม่')
    checkSite(true)
    return true
  } catch (e) { if (!await wasStale(e, load)) notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'กติกาคิว', dirty, save, discard: load })
// somebody else saved: take it at once when nothing is being edited here (what is being edited is not touched; its save is then refused and explained)
const onChanged = () => { if (!dirty()) load(true) }
onMounted(() => { load(); loadVoice(); socket.on('departments:update', onChanged) })
onUnmounted(() => { socket.off('departments:update', onChanged); stopVoice() })

// ---- zones, and the floors of medical records (zones of their own, with no patient groups)
const addZone = () => zones.value.push({ id: '', name: '', prefix: '', digits: 3, groups: [], kind: '' })
const deskOf = (z) => regCounters.value.filter(c => zonesOf('REG', c).includes(z.id))
const toggleDeptZone = (d, z) => { deptZone.value = { ...deptZone.value, [d.id]: deptZone.value[d.id] === z.id ? '' : z.id } }
// renaming a floor renames its desks too ("ชั้น 2 จุดลงทะเบียน 1"), so their names keep starting with it
function renameFloor (z, value) {
  const next = String(value).trim()
  const old = z.name
  if (!next || next === old) return
  const name = (c) => (zonesOf('REG', c).includes(z.id) && c.startsWith(old + ' ') ? next + c.slice(old.length) : c)
  const moved = Object.fromEntries(Object.entries(roomZones.value.REG || {}).map(([c, l]) => [name(c), l]))
  regCounters.value = regCounters.value.map(name)
  roomZones.value.REG = moved
  z.name = next
}
// the first letters nobody uses (not another zone's, not a room-with-numbers department's; REG's own R is free)
const usedLetters = () => new Set([...zones.value.map(z => String(z.prefix || '').toUpperCase()), ...depts.value.filter(d => d.entry).map(d => String(d.prefix || '').toUpperCase())])
// the letter of a floor must differ from every other zone and from the exam departments' own letters
const letterClash = (z) => !!z.prefix && (zones.value.some(x => x !== z && String(x.prefix || '').toUpperCase() === z.prefix.toUpperCase()) || depts.value.some(d => d.entry && String(d.prefix || '').toUpperCase() === z.prefix.toUpperCase()))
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
async function removeZone (z) {
  if (z.id && (roomsOfZone(z).length || deskOf(z).length) && !await askConfirm(`ลบ${z.name || z.id}?\nห้องของโซนนี้ยังอยู่ แต่จะไม่มีโซน มีผลเมื่อกดบันทึก`)) return
  zones.value.splice(zones.value.indexOf(z), 1)
  for (const k of Object.keys(deptZone.value)) if (deptZone.value[k] === z.id) deptZone.value[k] = ''
  for (const m of Object.values(roomZones.value)) for (const c of Object.keys(m)) m[c] = m[c].filter(x => x !== z.id)
  for (const k of Object.keys(table.value)) if (k.startsWith(z.id + '|')) delete table.value[k]
}

// ---- patient groups
const addGroup = () => groups.value.push({ id: '', name: '', color: '#38bdf8' })
const toggleZoneGroup = (z, id) => { const i = z.groups.indexOf(id); if (i < 0) z.groups.push(id); else z.groups.splice(i, 1) }
async function removeGroup (g) {
  if (g.id && !await askConfirm(`ลบกลุ่ม ${g.name || g.id}?\nห้องและโซนที่ใช้กลุ่มนี้จะรับทุกกลุ่มแทน มีผลเมื่อกดบันทึก`)) return
  groups.value.splice(groups.value.indexOf(g), 1)
  for (const rs of Object.values(groupRoom.value)) for (const c of Object.keys(rs)) if (rs[c] === g.id) delete rs[c]
  zones.value.forEach(z => { z.groups = z.groups.filter(x => x !== g.id) })
  for (const k of Object.keys(table.value)) if (k.endsWith('|' + g.id)) delete table.value[k]
}

// ---- service areas (a set of counters, usually a floor) and where each zone goes
const areasOf = (deptId) => areas.value[deptId] || []
function addArea () {
  const letter = areaDept.value.slice(0, 1)
  const list = (areas.value[areaDept.value] ||= [])
  let n = list.length + 1
  while (list.some(a => a.id === letter + n)) n++
  list.push({ id: letter + n, name: `${dept.value?.name || ''} ${n}`.trim(), floor: '', counters: [] })
}
async function removeArea (a) {
  if (a.counters.length && !await askConfirm(`ลบกลุ่มช่อง ${a.name}?\nช่องในกลุ่มยังอยู่ แต่จะไม่รับคิวที่มีปลายทาง มีผลเมื่อกดบันทึก`)) return
  areas.value[areaDept.value] = areaList.value.filter(x => x !== a)
  for (const c of Object.values(table.value)) if (c[areaDept.value] === a.id) delete c[areaDept.value]
}
const gaps = computed(() => destinationGaps({ zones: zones.value, groups: groups.value, areas: areas.value, goesTo: (z, g, d) => cell(z, g, d) || cell(z, '', d) }))
const gapOf = (z, deptId) => gaps.value.find(x => x.zone.id === z.id && x.dept === deptId)
const areaName = (deptId, id) => areasOf(deptId).find(a => a.id === id)?.name || ''
// a zone is one row; its patient groups get rows of their own when they go somewhere else (or when asked for)
const split = ref({})
const isSplit = (z) => split.value[z.id] ?? groupsOf(z).some(g => AREA_DEPTS.some(d => cell(z.id, g.id, d)))
const unusedCounters = computed(() => areaTabs.value.flatMap(d => areasOf(d.id).length ? d.counters.filter(c => !areasOf(d.id).some(a => a.counters.includes(c))).map(c => `${d.name}: ${c}`) : []))

// ---- the call-out voice: the main one, and one of its own for a zone / a patient group (speed, tone, how many times)
const voice = ref({ chime: 1, rate: 1, pitch: 1, repeat: 1, zones: {}, groups: {}, areas: {} })
const voiceBefore = ref('')
const voiceNow = computed(() => { const { customChimes, ...v } = voice.value; return JSON.stringify(v) })
const voiceBusy = ref(false)
function takeVoice (v) { voice.value = { zones: {}, groups: {}, areas: {}, ...v }; setCustomChimes(v.customChimes); voiceBefore.value = voiceNow.value }
async function loadVoice () { try { takeVoice(await api.voiceSettings()) } catch { /* the defaults stay */ } }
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
    notify(`เพิ่มเสียง ${r.added.id} (${r.added.name}) แล้ว กดบันทึกเพื่อใช้กับทุกจอ`)
    playChime(r.added.id)
  } catch (err) { notify('⚠ ' + err.message) } finally { voiceBusy.value = false }
}
async function removeChimeFile (c) {
  if (!await askConfirm(`ลบเสียง ${c.id} · ${c.name}?`)) return
  try {
    const r = await api.deleteChime(c.id)
    voice.value.customChimes = r.customChimes; setCustomChimes(r.customChimes)
    if (voice.value.chime === c.id) voice.value.chime = 1
  } catch (err) { notify('⚠ ' + err.message) }
}
const testVoice = (v, lang = 'th') => { stopVoice(); setVoiceSettings({ ...v, chime: voice.value.chime }); speakNumber('A012', 'ห้องตรวจ 3', 'GEN', lang, 'General Medicine') }
async function saveVoice () {
  try { takeVoice(await api.saveVoiceSettings(voice.value)); notify('บันทึกเสียงแล้ว ทุกจอใช้ค่านี้ทันที'); return true } catch (e) { notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'เสียงเรียกคิว', dirty: () => !!voiceBefore.value && voiceNow.value !== voiceBefore.value, save: saveVoice, discard: loadVoice })
</script>

<template>
  <SettingsFrame effect="save">
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>

    <template v-if="sec === 'zones'">
      <section class="glass box">
        <h2>โซนของห้องตรวจ</h2>
        <div v-for="(z, i) in zones.filter(x => !isReg(x))" :key="i" class="area">
          <div class="line">
            <label class="fld w-code">รหัส <input class="input mono up" v-model="z.id" maxlength="4" /></label>
            <label class="fld w-name">ชื่อโซน <input class="input" v-model="z.name" placeholder="เช่น โซน A" /></label>
            <label class="fld w-code">ตัวอักษร <input class="input mono up" v-model="z.prefix" maxlength="1" /></label>
            <label class="fld w-code">จำนวนหลัก <select class="input" v-model.number="z.digits"><option v-for="n in 5" :key="n" :value="n">{{ n }}</option></select></label>
            <span class="ex mono">{{ example(z) }}</span>
            <button type="button" class="btn ghost sm" :aria-label="'ลบโซน ' + (z.name || z.id)" @click="removeZone(z)">ลบ</button>
          </div>
          <template v-if="z.id">
            <div class="pick">
              <span class="lbl">แผนกที่ใช้เลขของโซนนี้</span>
              <button v-for="d in entryDepts" :key="d.id" type="button" class="pill" :class="{ on: deptZone[d.id] === z.id }" :aria-pressed="deptZone[d.id] === z.id" @click="toggleDeptZone(d, z)">{{ d.name }}</button>
            </div>
            <p class="fact">รับกลุ่มผู้ป่วย: {{ groupsOf(z).map(g => g.name).join(' · ') }}{{ z.groups.length ? '' : ' (ทุกกลุ่ม)' }} <router-link to="/staff/routing/rights">แก้กลุ่ม</router-link></p>
            <p class="fact">ห้อง {{ roomsOfZone(z).length }}: {{ roomsOfZone(z).map(r => r.c).join(' · ') || 'ยังไม่มี' }} <router-link to="/staff/room-master">แก้ห้อง</router-link></p>
          </template>
        </div>
        <div><button type="button" class="btn sm" @click="addZone">เพิ่มโซน</button></div>
        <details class="help"><summary>คำอธิบาย</summary><p>จำนวนหลัก 3 ได้ A001 ส่วน 2 ได้ A01 เลขนับแยกโซนละชุดและเริ่มใหม่ทุกเที่ยงคืน ห้องที่ระบุโซนเรียกได้เฉพาะคิวของโซนนั้น คิวจาก HIS ได้โซนตามที่จับคู่ไว้ที่หน้า <router-link to="/staff/his-stations">HIS</router-link></p></details>
      </section>

      <section class="glass box">
        <h2>เวชระเบียนแต่ละชั้น</h2>
        <div v-for="z in regZones" :key="z.id" class="area">
          <div class="line">
            <label class="fld w-name">ชื่อชั้น <input class="input" :value="z.name" maxlength="20" @change="renameFloor(z, $event.target.value)" /></label>
            <label class="fld w-code">ตัวอักษร <input class="input mono up" v-model="z.prefix" maxlength="1" /></label>
            <label class="fld w-code">จำนวนหลัก <select class="input" v-model.number="z.digits"><option v-for="n in 5" :key="n" :value="n">{{ n }}</option></select></label>
            <span class="ex mono">{{ example(z) }}</span>
            <button type="button" class="btn ghost sm" :aria-label="'ลบ ' + z.name" @click="removeZone(z)">ลบ</button>
          </div>
          <p v-if="letterClash(z)" class="warn">ตัวอักษร {{ (z.prefix || '').toUpperCase() }} ซ้ำกับชั้นอื่นหรือห้องตรวจ เลือกตัวอื่น</p>
          <p class="fact">จุดลงทะเบียน {{ deskOf(z).length }}: {{ deskOf(z).join(' · ') || 'ยังไม่มี' }} <router-link to="/staff/room-master">แก้จุดลงทะเบียน</router-link></p>
          <p class="fact">ตู้กดบัตรของชั้นนี้ <a :href="kioskLink(z)" target="_blank" rel="noopener" class="mono">{{ kioskLink(z) }}</a></p>
        </div>
        <form class="line" @submit.prevent="addRegFloor">
          <label class="fld w-name">เพิ่มชั้น <input class="input" v-model="regNew.floor" maxlength="14" placeholder="เช่น ชั้น 2" /></label>
          <label class="fld w-code">ตัวอักษร <input class="input mono up" v-model="regNew.prefix" maxlength="1" placeholder="เลือกให้" /></label>
          <button class="btn sm">เพิ่มชั้น</button>
        </form>
        <details class="help"><summary>คำอธิบาย</summary><p>คิวของแต่ละชั้นนับแยกกัน ตู้กดบัตรของชั้นไหนได้เลขของชั้นนั้น เปลี่ยนชื่อชั้นแล้วชื่อจุดลงทะเบียนเปลี่ยนตามให้</p></details>
      </section>
    </template>

    <template v-else-if="sec === 'rights'">
      <section class="glass box">
        <h2>กลุ่มผู้ป่วย</h2>
        <div v-for="(g, i) in groups" :key="i" class="area">
          <div class="line">
            <label class="fld">สี <input class="input color" type="color" v-model="g.color" /></label>
            <label class="fld w-code">รหัส <input class="input mono up" v-model="g.id" maxlength="5" /></label>
            <label class="fld w-name">ชื่อกลุ่ม <input class="input" v-model="g.name" placeholder="เช่น ประกันสังคม" /></label>
            <button type="button" class="btn ghost sm" :aria-label="'ลบกลุ่ม ' + (g.name || g.id)" @click="removeGroup(g)">ลบ</button>
          </div>
          <template v-if="g.id">
            <div class="pick">
              <span class="lbl">โซนที่รับกลุ่มนี้</span>
              <button v-for="z in examZones" :key="z.id" type="button" class="pill" :class="{ on: z.groups.includes(g.id) }" :aria-pressed="z.groups.includes(g.id)" @click="toggleZoneGroup(z, g.id)">{{ z.name || z.id }}</button>
            </div>
            <p class="fact">ห้องที่รับเฉพาะกลุ่มนี้: {{ groupSummary(g) || 'ไม่มี' }} <router-link to="/staff/room-master">แก้ห้อง</router-link></p>
          </template>
        </div>
        <div><button type="button" class="btn sm" @click="addGroup">เพิ่มกลุ่ม</button></div>
        <details class="help"><summary>คำอธิบาย</summary><p>โซนที่ไม่ผูกกลุ่มเลยรับทุกกลุ่ม กลุ่มหนึ่งผูกได้หลายโซน ห้องที่ระบุกลุ่มเรียกได้เฉพาะคิวของกลุ่มนั้น</p></details>
      </section>
    </template>

    <template v-else-if="sec === 'dest'">
      <section class="glass box">
        <h2>ผู้ป่วยแต่ละโซนไปที่ไหน</h2>
        <p v-if="gaps.length" class="state bad">เหลือ {{ gaps.length }} ช่องที่ยังไม่มีปลายทาง ผู้ป่วยในช่องนี้จะไม่ถูกเรียกจากช่องที่จัดกลุ่มไว้</p>
        <p v-else-if="areaTabs.some(d => areasOf(d.id).length)" class="state ok">ทุกโซนมีปลายทางครบ</p>
        <div class="scroll">
          <table>
            <thead><tr><th scope="col">ผู้ป่วยจาก</th><th v-for="d in areaTabs" :key="d.id" scope="col">{{ d.name }}</th></tr></thead>
            <tbody v-for="z in examZones" :key="z.id">
              <tr>
                <th scope="row">{{ z.name || z.id }}<button v-if="groupsOf(z).length > 1" type="button" class="link" :aria-expanded="isSplit(z)" @click="split[z.id] = !isSplit(z)">{{ isSplit(z) ? 'ซ่อนกลุ่ม' : 'แยกตามกลุ่ม' }}</button></th>
                <td v-for="d in areaTabs" :key="d.id">
                  <select v-if="areasOf(d.id).length" class="input" :class="{ miss: gapOf(z, d.id) && !cell(z.id, '', d.id) }" :aria-label="`${d.name} ของ ${z.name || z.id}`" :value="cell(z.id, '', d.id)" @change="setCell(z.id, '', d.id, $event.target.value)">
                    <option value="">ยังไม่กำหนด</option>
                    <option v-for="a in areasOf(d.id)" :key="a.id" :value="a.id">{{ a.name }}</option>
                  </select>
                  <span v-else class="muted">ทุกช่องรับได้</span>
                </td>
              </tr>
              <template v-if="isSplit(z)">
                <tr v-for="g in groupsOf(z)" :key="g.id" class="sub">
                  <th scope="row">{{ g.name || g.id }}</th>
                  <td v-for="d in areaTabs" :key="d.id">
                    <select v-if="areasOf(d.id).length" class="input" :class="{ inh: !cell(z.id, g.id, d.id) && cell(z.id, '', d.id), miss: !cell(z.id, g.id, d.id) && !cell(z.id, '', d.id) }" :aria-label="`${d.name} ของ ${z.name || z.id} กลุ่ม ${g.name || g.id}`" :value="cell(z.id, g.id, d.id)" @change="setCell(z.id, g.id, d.id, $event.target.value)">
                      <option value="">{{ cell(z.id, '', d.id) ? 'ตามโซน: ' + areaName(d.id, cell(z.id, '', d.id)) : 'ยังไม่กำหนด' }}</option>
                      <option v-for="a in areasOf(d.id)" :key="a.id" :value="a.id">{{ a.name }}</option>
                    </select>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
        <p v-if="!examZones.length" class="muted">ยังไม่มีโซน เพิ่มที่หน้า <router-link to="/staff/routing/zones">โซนและเลขคิว</router-link></p>
      </section>

      <section class="glass box">
        <h2>กลุ่มช่องหรือชั้นที่เป็นปลายทาง</h2>
        <div class="pick" role="group" aria-label="แผนก">
          <button v-for="d in areaTabs" :key="d.id" type="button" class="pill" :class="{ on: areaDept === d.id }" :aria-pressed="areaDept === d.id" @click="areaDept = d.id">{{ d.name }} {{ areasOf(d.id).length || '' }}</button>
        </div>
        <div v-for="a in areaList" :key="a.id" class="area">
          <div class="line">
            <label class="fld w-name">ชื่อ <input class="input" v-model="a.name" placeholder="เช่น ห้องยา ชั้น 1" /></label>
            <label class="fld">ชั้น <input class="input" v-model="a.floor" maxlength="20" placeholder="เช่น ชั้น 1" /></label>
            <button type="button" class="btn ghost sm" :aria-label="'ลบกลุ่มช่อง ' + a.name" @click="removeArea(a)">ลบ</button>
          </div>
          <p class="fact">ช่อง {{ a.counters.length }}: {{ a.counters.join(' · ') || 'ยังไม่มี' }} <router-link to="/staff/room-master">เลือกช่อง</router-link></p>
        </div>
        <p v-if="!areaList.length" class="muted">{{ dept?.name }}ยังไม่แบ่งกลุ่ม ทุกช่องเรียกผู้ป่วยได้ทุกโซน แบ่งเมื่อมีหลายชั้นหรือหลายจุด</p>
        <div><button type="button" class="btn sm" @click="addArea">เพิ่มกลุ่มช่อง</button></div>
        <p v-if="unusedCounters.length" class="state bad">ช่องที่ยังไม่อยู่ในกลุ่มใด จะเรียกได้เฉพาะคิวที่ไม่มีปลายทาง: {{ unusedCounters.join(' · ') }}</p>
      </section>
    </template>

    <section v-else-if="sec === 'voice'" class="glass box">
      <div class="area">
        <h2>ค่าหลัก ใช้กับทุกโซนและกลุ่มที่ไม่ได้ตั้งเอง</h2>
        <div class="vrow"><span>เสียงก่อนเรียก</span>
          <select class="input" aria-label="เสียงก่อนเรียก" v-model.number="voice.chime" @change="playChime(voice.chime)"><option :value="0">ปิด (ไม่มีเสียงนำ)</option><option v-for="c in CHIMES" :key="c.id" :value="c.id">{{ c.id }} · {{ c.name }}</option><option v-for="c in voice.customChimes || []" :key="c.id" :value="c.id">{{ c.id }} · {{ c.name }} (ของโรงพยาบาล)</option></select>
          <button type="button" class="btn sm" :disabled="!voice.chime" @click="playChime(voice.chime)">ฟัง</button>
        </div>
        <details class="help"><summary>เพิ่มเสียงของโรงพยาบาลเอง (เป็นเสียงที่ 11, 12, 13 …)</summary>
          <div class="chimefiles">
            <div class="line">
              <label class="btn sm">อัปโหลดไฟล์เสียง<input type="file" accept=".wav,.mp3,.ogg,.m4a,audio/wav,audio/mpeg,audio/ogg,audio/mp4" hidden @change="pickChimeFile" /></label>
              <span class="muted small">รับเฉพาะ <b>.wav · .mp3 · .ogg · .m4a</b> ขนาดไม่เกิน 1 MB ต่อไฟล์ (แนะนำสั้นกว่า 5 วินาที) · เพิ่มได้สูงสุด 20 เสียง</span>
            </div>
            <div v-for="c in voice.customChimes || []" :key="c.id" class="line"><span class="chip">{{ c.id }} · {{ c.name }}.{{ c.ext }} ({{ Math.max(Math.round(c.size / 1024), 1) }} KB)</span><button type="button" class="btn sm" @click="playChime(c.id)">ฟัง</button><button type="button" class="btn ghost sm" @click="removeChimeFile(c)">ลบ</button></div>
            <p class="muted hint">เสียง 1–10 ฝังอยู่ในโปรแกรมเป็นมาตรฐาน ไม่ต้องอัปโหลด · เสียงที่อัปโหลดเก็บในโฟลเดอร์ของเซิร์ฟเวอร์ ทุกจอใช้ได้ · อัปโหลดแล้วต้องกดบันทึกเสียงเรียกคิวด้วยจึงจะใช้จริง</p>
          </div>
        </details>
        <label class="vrow"><span>ความเร็ว</span><input type="range" min="0.7" max="1.5" step="0.05" v-model.number="voice.rate" @change="testVoice(voice)" /><b class="mono">{{ voice.rate.toFixed(2) }}×</b></label>
        <label class="vrow"><span>โทนเสียง</span><input type="range" min="0.8" max="1.25" step="0.01" v-model.number="voice.pitch" @change="testVoice(voice)" /><b class="mono">{{ voice.pitch.toFixed(2) }}×</b></label>
        <div class="vrow"><span>เรียกกี่รอบ</span><span><button v-for="n in [1, 2, 3]" :key="n" type="button" class="pill" :class="{ on: voice.repeat === n }" :aria-pressed="voice.repeat === n" @click="voice.repeat = n">{{ n }} รอบ</button></span><span><button type="button" class="btn sm" @click="testVoice(voice)">ฟังไทย (TH)</button> <button type="button" class="btn sm" @click="testVoice(voice, 'en')">ฟังอังกฤษ (EN)</button></span></div>
      </div>
      <div v-for="row in voiceRows" :key="row.kind + row.id" class="area">
        <div class="line">
          <label class="mini"><input type="checkbox" :checked="!!ownVoice(row)" @change="toggleVoice(row)" /> <b>{{ row.label }}</b> ตั้งเสียงเอง</label>
          <span v-if="!ownVoice(row)" class="muted small">ใช้ค่าหลัก</span>
        </div>
        <template v-if="ownVoice(row)">
          <label class="vrow"><span>ความเร็ว</span><input type="range" min="0.7" max="1.5" step="0.05" v-model.number="ownVoice(row).rate" @change="testVoice(ownVoice(row))" /><b class="mono">{{ ownVoice(row).rate.toFixed(2) }}×</b></label>
          <label class="vrow"><span>โทนเสียง</span><input type="range" min="0.8" max="1.25" step="0.01" v-model.number="ownVoice(row).pitch" @change="testVoice(ownVoice(row))" /><b class="mono">{{ ownVoice(row).pitch.toFixed(2) }}×</b></label>
          <div class="vrow"><span>เรียกกี่รอบ</span><span><button v-for="n in [1, 2, 3]" :key="n" type="button" class="pill" :class="{ on: ownVoice(row).repeat === n }" :aria-pressed="ownVoice(row).repeat === n" @click="ownVoice(row).repeat = n">{{ n }} รอบ</button></span><span><button type="button" class="btn sm" @click="testVoice(ownVoice(row))">ฟังไทย (TH)</button> <button type="button" class="btn sm" @click="testVoice(ownVoice(row), 'en')">ฟังอังกฤษ (EN)</button></span></div>
        </template>
      </div>
      <details class="help"><summary>วิธีใช้ / คำอธิบาย</summary><p class="muted hint">โทนเสียง: น้อยกว่า 1 = ทุ้มลง · มากกว่า 1 = แหลมขึ้น (ความเร็วไม่เปลี่ยนโทน) · คิวที่เรียกจะใช้เสียงของโซนก่อน ถ้าโซนนั้นไม่ได้ตั้งเอง ใช้ของกลุ่มผู้ป่วย (ห้องของการเงิน ห้องยา แล็บ เอกซเรย์ ใช้ของกลุ่มช่อง/ชั้นของห้องก่อน) ถ้าไม่ได้ตั้งทั้งสอง ใช้ค่าหลัก · เลื่อนแถบความเร็วหรือโทนเสียงแล้วปล่อย ระบบเล่นเสียงตัวอย่างใหม่ให้ฟังทันที · บันทึกแยกจากปุ่ม 💾 บันทึกด้านบน และมีผลกับทุกจอเรียกคิวทันที</p></details>
    </section>
    <!-- made when its page is first opened, then kept: what is being edited there is not lost on the way to another page of these rules -->
    <InsRules v-if="rightsSeen" v-show="sec === 'rights'" />
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); margin: 0; }
.box { display: flex; flex-direction: column; gap: 14px; }
h2 { margin: 0; font-size: 17px; line-height: 1.4; }
/* each zone / group / floor: a tinted block, its fields on one line, its facts under it */
.area { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border-radius: 12px; background: var(--tint); }
.line { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.fld { display: grid; gap: 4px; font-size: 13.5px; color: var(--muted); }
.fld .input { color: var(--text); }
.w-code { width: 92px; } .w-code .input { width: 100%; text-align: center; }
.w-name { flex: 1 1 220px; }
.up { text-transform: uppercase; } .up::placeholder { text-transform: none; }
.color { width: 56px; height: 44px; padding: 3px; }
.ex { align-self: center; min-width: 84px; padding-top: 18px; text-align: center; font-size: 20px; color: var(--accent); }
.pick { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.lbl { min-width: 150px; font-size: 14px; }
.fact { margin: 0; font-size: 14px; line-height: 1.6; color: var(--muted); }
.pill { min-height: 38px; padding: 4px 14px; border: 1.5px solid var(--line-strong); border-radius: 999px; background: var(--btn-bg); color: var(--text); font: inherit; font-size: 14px; cursor: pointer; }
.pill:hover { border-color: var(--accent); }
.pill.on { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 600; }
.state { margin: 0; font-weight: 600; } .state.bad { color: var(--danger); } .state.ok { color: var(--ok); }
table { width: 100%; border-collapse: collapse; }
thead th { padding: 6px 10px; text-align: left; font-size: 13.5px; font-weight: 600; color: var(--muted); white-space: nowrap; }
tbody { border-top: 1px solid var(--line); }
tbody th { padding: 9px 10px; text-align: left; font-weight: 600; white-space: nowrap; }
td { padding: 7px 10px; min-width: 178px; } td .input { width: 100%; }
.sub th { padding-left: 28px; font-weight: 400; }
.link { display: block; min-height: 28px; padding: 0; border: 0; background: none; color: var(--link); font: inherit; font-size: 13.5px; font-weight: 400; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.input.miss { border-color: var(--danger) !important; color: var(--danger); } .input.miss option { color: var(--text); }
.input.inh { border-style: dashed !important; color: var(--muted); }
.help > summary { width: max-content; max-width: 100%; min-height: 28px; font-size: 14px; color: var(--muted); cursor: pointer; }
.help p, .hint { margin: 6px 0 0; max-width: 72ch; font-size: 14px; line-height: 1.65; color: var(--muted); }
.mini { display: flex; gap: 8px; align-items: center; font-size: 14px; } .small { font-size: 13.5px; }
.chip { padding: 3px 10px; font-size: 13.5px; border-radius: 8px; }
/* the voice sliders line up in three columns: name, slider, value / buttons */
.vrow { display: grid; grid-template-columns: 96px minmax(0, 1fr) auto; gap: 14px; align-items: center; margin: 2px 0; max-width: 780px; }
.vrow input[type=range] { width: 100%; min-width: 0; accent-color: var(--accent); }
.vrow .pill { margin: 0 6px 4px 0; }
.chimefiles { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; }
.vrow .input { min-width: 0; width: 100%; } .chimefiles .btn { white-space: normal; }
@media (max-width: 600px) { .vrow { grid-template-columns: minmax(0, 1fr); gap: 6px; } .vrow .btn { margin-bottom: 6px; } .area .mini { flex-wrap: wrap; } .ex { padding-top: 0; } .lbl { width: 100%; } }
</style>
