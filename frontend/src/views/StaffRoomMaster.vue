<script setup>
// Two pages on the same rooms:
//   /staff/room-master        every room of every department: its name, and the zones and patient group (exam rooms), the floor (medical records) or the
//                             service areas (cashier, pharmacy, lab, x-ray) it works for. Saved with the bar below the page.
//   /staff/room-master/today  the daily work: which rooms are open and which doctor sits where. Used at once, with an undo.
import SettingsFrame from '../components/SettingsFrame.vue'
import RoomWordSelect from '../components/RoomWordSelect.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, can, loadMe, loadRoomNames, socket } from '../api.js'
import { notify } from '../toast.js'
import { keepDraft, wasStale } from '../unsaved.js'

const canMaster = computed(() => can('master.manage'))
const route = useRoute()
const router = useRouter()
const today = computed(() => route.params.sec === 'today')
let uidN = 0
const depts = ref([])
const cfg = ref({ zones: [], counterZone: {}, counterZones: {}, areas: {}, closed: {} })
const doctors = ref([])
const assigned = ref({})
const draft = ref({}) // department id -> { rooms: [{ uid, name, orig, zones, group }], groups: [{ id, name, floor }] }
const baseline = ref({})
const gen = ref({})
const single = ref({})
const words = ref([]) // the recorded room names (offline call-out): kinds and rooms are picked from these
api.voiceWords().then(w => { words.value = w }).catch(() => {})
const err = ref('')
const busy = ref(false)

// what kind of choice a room kind has
const kindOf = (d) => (d.id === 'REG' ? 'floor' : d.entry || d.id === 'SCR' ? 'zone' : 'group')
const zonesOf = (deptId, c) => {
  const many = cfg.value.counterZones?.[deptId]?.[c]
  if (Array.isArray(many) && many.length) return [...many]
  const one = cfg.value.counterZone?.[deptId]?.[c]
  return one ? [one] : []
}
const zoneCols = (d) => cfg.value.zones.filter(z => z.kind !== 'reg')
const floorCols = () => cfg.value.zones.filter(z => z.kind === 'reg')
const jsonOf = (x) => JSON.stringify({ rooms: x.rooms.map(r => ({ n: r.name, o: r.orig, z: r.zones, g: r.groups, p: r.pg, s: r.stn })), groups: x.groups })

function buildDraft () {
  const out = {}
  for (const d of depts.value) {
    const areas = cfg.value.areas?.[d.id] || []
    out[d.id] = {
      rooms: d.counters.map(c => ({ uid: ++uidN, name: c, orig: c, zones: zonesOf(d.id, c), groups: areas.filter(a => a.counters.includes(c)).map(a => a.id), pg: cfg.value.counterGroup?.[d.id]?.[c] || '', stn: [...(cfg.value.counterStation?.[d.id]?.[c] || [])] })),
      groups: areas.map(a => ({ id: a.id, name: a.name, floor: a.floor || '' }))
    }
  }
  draft.value = out
  baseline.value = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, jsonOf(v)]))
}
const dirty = (d) => !!draft.value[d.id] && jsonOf(draft.value[d.id]) !== baseline.value[d.id]
const anyDirty = computed(() => depts.value.some(dirty))

// quiet = asked for by a change somewhere else: when the person has started to edit meanwhile, what they typed stays
async function load (quiet = false) {
  err.value = ''
  try {
    const [d, r, doc, asg] = await Promise.all([api.departments(), api.queueRouting(), api.doctors().catch(() => []), api.assignments().catch(() => ({}))])
    if (quiet === true && anyDirty.value) return
    depts.value = d
    cfg.value = { zones: [], counterZone: {}, counterZones: {}, areas: {}, closed: {}, closedZone: {}, ...r }
    doctors.value = doc
    assigned.value = asg || {}
    buildDraft()
    for (const x of depts.value) { gen.value[x.id] ||= { base: x.entry || x.id === 'SCR' ? 'ห้องตรวจ' : x.name, from: 1, to: 5 }; single.value[x.id] ||= '' }
    loadRoomNames()
  } catch (e) { err.value = e.message }
}
// somebody else changed something: the daily part is always taken over; the rooms only when nothing is being edited here
async function refresh () {
  try {
    const [r, asg] = await Promise.all([api.queueRouting(), api.assignments()])
    assigned.value = asg || {}
    if (r.rev === cfg.value.rev) cfg.value = { ...cfg.value, closed: r.closed || {}, closedZone: r.closedZone || {}, closedAt: r.closedAt || {} }
    else await load(true)
  } catch { /* offline: the next change asks again */ }
}
onMounted(async () => {
  await loadMe()
  if (!canMaster.value && !today.value) router.replace('/staff/room-master/today')
  await load()
  socket.on('departments:update', refresh); socket.on('assignments:update', refresh)
})
onUnmounted(() => { socket.off('departments:update', refresh); socket.off('assignments:update', refresh) })

// ---- rooms ----
const rowsOf = (d) => draft.value[d.id]?.rooms || []
const has = (d, name) => rowsOf(d).some(r => r.name === name)
function addRun (d) {
  const g = gen.value[d.id]
  const base = String(g.base || '').trim()
  const from = Math.max(Number(g.from) || 1, 1)
  const to = Math.min(Math.max(Number(g.to) || from, from), from + 59)
  if (!base) { notify('⚠ ใส่ชื่อห้องก่อน เช่น ห้องตรวจ'); return }
  let n = 0
  for (let i = from; i <= to; i++) { const name = `${base} ${i}`; if (!has(d, name)) { rowsOf(d).push({ uid: ++uidN, name, orig: '', zones: [], groups: [], pg: '', stn: [] }); n++ } }
  notify(n ? `เพิ่ม ${n} ห้อง (ยังไม่บันทึก)` : 'มีห้องเหล่านี้อยู่แล้ว')
}
function addOne (d) {
  const name = String(single.value[d.id] || '').trim()
  if (!name) return
  if (has(d, name)) { notify('⚠ มีห้องชื่อนี้อยู่แล้ว'); return }
  rowsOf(d).push({ uid: ++uidN, name, orig: '', zones: [], groups: [], pg: '', stn: [] })
  single.value[d.id] = ''
}
const removeRoom = (d, r) => { draft.value[d.id].rooms = rowsOf(d).filter(x => x !== r) }
function toggle (r, zoneId) { const i = r.zones.indexOf(zoneId); if (i < 0) r.zones.push(zoneId); else r.zones.splice(i, 1) }
const colAll = (d, zoneId) => rowsOf(d).length > 0 && rowsOf(d).every(r => r.zones.includes(zoneId))
function toggleCol (d, zoneId) { const on = !colAll(d, zoneId); for (const r of rowsOf(d)) { const h = r.zones.includes(zoneId); if (on && !h) r.zones.push(zoneId); if (!on && h) r.zones.splice(r.zones.indexOf(zoneId), 1) } }
const gAll = (d, id) => rowsOf(d).length > 0 && rowsOf(d).every(r => r.groups.includes(id))
function toggleG (r, id) { const i = r.groups.indexOf(id); if (i < 0) r.groups.push(id); else r.groups.splice(i, 1) }
function toggleGCol (d, id) { const on = !gAll(d, id); for (const r of rowsOf(d)) { const h = r.groups.includes(id); if (on && !h) r.groups.push(id); if (!on && h) r.groups.splice(r.groups.indexOf(id), 1) } }
const dupNames = (d) => { const seen = new Set(); const dup = new Set(); for (const r of rowsOf(d)) { const n = r.name.trim(); if (seen.has(n)) dup.add(n); seen.add(n) } return dup }

async function save () {
  const body = { rooms: {}, renames: [], zones: {}, areas: {}, patientGroups: {}, stations: {}, rev: cfg.value.rev }
  for (const d of depts.value.filter(dirty)) {
    const rows = rowsOf(d).map(r => ({ ...r, name: r.name.trim() })).filter(r => r.name)
    if (!rows.length) { notify(`⚠ ${d.name} ต้องมีห้องอย่างน้อย 1 ห้อง`); return false }
    if (dupNames(d).size) { notify(`⚠ ${d.name} มีชื่อห้องซ้ำ: ${[...dupNames(d)].join(', ')}`); return false }
    body.rooms[d.id] = rows.map(r => r.name)
    for (const r of rows) if (r.orig && r.orig !== r.name) body.renames.push({ d: d.id, from: r.orig, to: r.name })
    if (kindOf(d) === 'zone') {
      body.patientGroups[d.id] = Object.fromEntries(rows.map(r => [r.name, r.pg]))
      body.stations[d.id] = Object.fromEntries(rows.map(r => [r.name, r.stn]))
    }
    if (kindOf(d) !== 'group') body.zones[d.id] = Object.fromEntries(rows.map(r => [r.name, r.zones]))
    else {
      body.areas[d.id] = draft.value[d.id].groups.map(g => ({ id: g.id, name: g.name, floor: g.floor, rooms: rows.filter(r => r.groups.includes(g.id)).map(r => r.name) }))
    }
  }
  busy.value = true
  try { await api.saveRooms(body); await load(); notify('บันทึกแล้ว ทุกเครื่องได้ค่าใหม่'); return true } catch (e) { if (!await wasStale(e, load)) notify('⚠ ' + e.message); return false } finally { busy.value = false }
}
keepDraft({ name: 'ห้องและจุดบริการ', dirty: () => anyDirty.value, save, discard: buildDraft })

// ---- the HIS stations of each room: only asked of the HIS when somebody opens that part
const stations = ref(null) // null = not asked yet
const stationsError = ref('')
async function loadStations () { if (stations.value) return; try { stations.value = (await api.hisStations()).stations.filter(s => !s.skip && s.zone); stationsError.value = '' } catch (e) { stationsError.value = e.message } }
// what a room can be given: the stations of its zones (a room of every zone: all of them), and whatever it already has
const stationsFor = (r) => { const known = (stations.value || []).filter(s => !r.zones.length || r.zones.includes(s.zone)); return [...known, ...r.stn.filter(c => !known.some(s => s.code.toUpperCase() === c)).map(c => ({ code: c, name: stations.value?.find(s => s.code.toUpperCase() === c)?.name || '' }))] }
const toggleStation = (r, code) => { const c = String(code).toUpperCase(); r.stn = r.stn.includes(c) ? r.stn.filter(x => x !== c) : [...r.stn, c] }
const withStations = (d) => rowsOf(d).filter(r => r.stn.length).length
const freeStations = (d) => (stations.value || []).filter(s => !rowsOf(d).some(r => r.stn.includes(s.code.toUpperCase())))

// ---- the department being shown (the first one until another is chosen) ----
const kindSel = ref('')
const curDept = computed(() => depts.value.find(d => d.id === kindSel.value) || depts.value[0])

// ---- today ----
const isClosed = (d, c) => !!cfg.value.closed?.[d.id]?.includes(c)
// a doctor with no department works in every department (the same rule as the server's)
const doctorsFor = (d) => doctors.value.filter(x => x.active !== false && (!x.deptIds?.length || x.deptIds.includes(d.id)))
const bkkDay = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' })
// a room stays closed on the following days until somebody opens it: said when it was not closed today
const closedSince = (d, c) => { const at = cfg.value.closedAt?.[d.id]?.[c]; return at && bkkDay(at) !== bkkDay(Date.now()) ? new Date(at).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok' }) : '' }
const roomZones = (d, c) => zonesOf(d.id, c).map(id => cfg.value.zones.find(z => z.id === id)).filter(Boolean)
const zoneOpen = (d, c, z) => !isClosed(d, c) && !cfg.value.closedZone?.[d.id]?.[z.id]?.includes(c)
async function setOpen (d, c, open, zone = null, undone = false) {
  try {
    const r = await api.setRoomOpen(d.id, c, open, zone?.id || '')
    cfg.value = { ...cfg.value, closed: r.closed || {}, closedZone: r.closedZone || {}, closedAt: r.closedAt || {} }
    notify(`${c}${zone ? ' · ' + zone.name : ''}: ${open ? 'เปิด' : 'ปิด'}แล้ว`, undone ? null : () => setOpen(d, c, !open, zone, true))
  } catch (e) { notify('⚠ ' + e.message) }
}
// a doctor sits in one room: choosing a doctor who is in another room moves them, and the undo moves them back
const roomOfDoctor = (id) => { for (const [dep, m] of Object.entries(assigned.value)) for (const [c, x] of Object.entries(m || {})) if (x === id) return { dep, c }; return null }
async function setDoctor (d, c, doctorId) {
  const was = assigned.value[d.id]?.[c] || ''
  const from = doctorId ? roomOfDoctor(doctorId) : null
  const name = doctors.value.find(x => x.id === doctorId)?.name
  try {
    assigned.value = await api.assignDoctor(d.id, c, doctorId || null)
    notify(name ? `${c}: ${name}${from ? ` ย้ายมาจาก ${from.c}` : ''}` : `${c}: ไม่มีแพทย์`, async () => {
      try {
        assigned.value = await api.assignDoctor(d.id, c, was || null)
        if (from) assigned.value = await api.assignDoctor(from.dep, from.c, doctorId)
      } catch (e) { notify('⚠ ' + e.message) }
    })
  } catch (e) { notify('⚠ ' + e.message) }
}
const openCount = (d) => d.counters.filter(c => !isClosed(d, c)).length
</script>

<template>
  <SettingsFrame :effect="today ? 'now' : 'save'">
    <p v-if="err" class="warn" role="alert">{{ err }}</p>

    <div class="deps" role="group" aria-label="แผนก">
      <button v-for="d in depts" :key="d.id" type="button" :aria-pressed="curDept?.id === d.id" @click="kindSel = d.id">{{ d.name }} <span class="cnt">{{ today ? `${openCount(d)}/${d.counters.length}` : rowsOf(d).length }}</span><i v-if="!today && dirty(d)" class="dot"><span class="vh">ยังไม่บันทึก</span></i></button>
    </div>

    <section v-if="today && curDept" class="glass">
      <h2>{{ curDept.name }} เปิด {{ openCount(curDept) }} จาก {{ curDept.counters.length }} ห้อง</h2>
      <div class="scroll">
        <table>
          <thead><tr><th>ห้อง</th><th>สถานะ</th><th v-if="doctorsFor(curDept).length && curDept.entry">แพทย์วันนี้</th></tr></thead>
          <tbody>
            <tr v-for="c in curDept.counters" :key="c">
              <th scope="row">{{ c }}<span v-if="isClosed(curDept, c) && closedSince(curDept, c)" class="tag">ปิดค้างตั้งแต่ {{ closedSince(curDept, c) }}</span></th>
              <td>
                <span class="seg" role="group" :aria-label="'สถานะ ' + c"><button type="button" :aria-pressed="!isClosed(curDept, c)" @click="isClosed(curDept, c) && setOpen(curDept, c, true)">เปิด</button><button type="button" class="off" :aria-pressed="isClosed(curDept, c)" @click="!isClosed(curDept, c) && setOpen(curDept, c, false)">ปิด</button></span>
                <span v-if="!isClosed(curDept, c) && roomZones(curDept, c).length > 1" class="zs" role="group" :aria-label="'โซนที่เปิดของ ' + c"><label v-for="z in roomZones(curDept, c)" :key="z.id"><input type="checkbox" :checked="zoneOpen(curDept, c, z)" @change="setOpen(curDept, c, $event.target.checked, z)" /> {{ z.name }}</label></span>
              </td>
              <td v-if="doctorsFor(curDept).length && curDept.entry">
                <select class="input" :aria-label="'แพทย์ของ ' + c" :value="assigned[curDept.id]?.[c] || ''" :disabled="isClosed(curDept, c)" @change="setDoctor(curDept, c, $event.target.value)">
                  <option value="">ไม่มีแพทย์</option>
                  <option v-for="x in doctorsFor(curDept)" :key="x.id" :value="x.id">{{ x.name }}</option>
                </select>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="hint">ห้องที่ปิดไม่ขึ้นให้เรียกคิว และปิดต่อไปทุกวันจนกว่าจะเปิด ส่วนแพทย์ที่เลือกใช้เฉพาะวันนี้<template v-if="curDept.entry && !doctorsFor(curDept).length"> ยังไม่มีแพทย์ของแผนกนี้<template v-if="canMaster"> <router-link to="/staff/doctors">เพิ่มแพทย์</router-link></template></template></p>
    </section>

    <template v-else-if="canMaster && curDept">
      <section v-for="d in [curDept]" :key="d.id" class="glass">
        <h2>{{ d.name }} {{ rowsOf(d).length }} ห้อง</h2>
        <p v-if="kindOf(d) === 'zone' && !zoneCols(d).length" class="hint">ยังไม่มีโซน เพิ่มที่หน้า <router-link to="/staff/routing/zones">โซนและเลขคิว</router-link> แล้วกลับมาติ๊กห้อง</p>
        <p v-if="kindOf(d) === 'floor' && !floorCols().length" class="hint">ยังไม่ได้แบ่งชั้น ทุกจุดรับทุกคิว แบ่งชั้นที่หน้า <router-link to="/staff/routing/zones">โซนและเลขคิว</router-link></p>
        <p v-if="kindOf(d) === 'group' && !draft[d.id]?.groups.length" class="hint">ยังไม่แบ่งกลุ่มช่อง ทุกช่องรับทุกคิว แบ่งที่หน้า <router-link to="/staff/routing/dest">ปลายทางหลังตรวจ</router-link></p>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>ชื่อห้อง</th>
                <template v-if="kindOf(d) !== 'group'"><th v-for="z in kindOf(d) === 'zone' ? zoneCols(d) : floorCols()" :key="z.id" class="zc"><label><input type="checkbox" :checked="colAll(d, z.id)" :aria-label="'ทุกห้องอยู่ใน ' + z.name" @change="toggleCol(d, z.id)" /> {{ z.name }}</label></th></template>
                <template v-else><th v-for="g in draft[d.id]?.groups || []" :key="g.id" class="zc"><label><input type="checkbox" :checked="gAll(d, g.id)" :aria-label="'ทุกห้องอยู่ใน ' + g.name" @change="toggleGCol(d, g.id)" /> {{ g.name }}</label></th></template>
                <th v-if="kindOf(d) === 'zone' && cfg.groups?.length">กลุ่มผู้ป่วย</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rowsOf(d)" :key="r.uid" :class="{ dup: dupNames(d).has(r.name.trim()) }">
                <td><input class="input name" v-model="r.name" :aria-label="'ชื่อห้อง ' + (r.orig || r.name)" /></td>
                <template v-if="kindOf(d) !== 'group'"><td v-for="z in kindOf(d) === 'zone' ? zoneCols(d) : floorCols()" :key="z.id" class="zc"><label class="hit"><input type="checkbox" :checked="r.zones.includes(z.id)" :aria-label="`${r.name} อยู่ใน ${z.name}`" @change="toggle(r, z.id)" /></label></td></template>
                <template v-else><td v-for="g in draft[d.id]?.groups || []" :key="g.id" class="zc"><label class="hit"><input type="checkbox" :checked="r.groups.includes(g.id)" :aria-label="`${r.name} อยู่ใน ${g.name}`" @change="toggleG(r, g.id)" /></label></td></template>
                <td v-if="kindOf(d) === 'zone' && cfg.groups?.length"><select class="input pg" v-model="r.pg" :aria-label="'กลุ่มผู้ป่วยของ ' + r.name"><option value="">ทุกกลุ่ม</option><option v-for="g in cfg.groups" :key="g.id" :value="g.id">{{ g.name }}</option></select></td>
                <td class="x"><button type="button" class="btn ghost sm" :aria-label="'ลบ ' + r.name" @click="removeRoom(d, r)">ลบ</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="!rowsOf(d).length" class="hint">ยังไม่มีห้อง เพิ่มด้านล่าง</p>

        <form v-if="gen[d.id]" class="add" @submit.prevent="addRun(d)">
          <div class="fld">เพิ่มห้องเป็นชุด<RoomWordSelect v-if="words.length" v-model="gen[d.id].base" :words="words" placeholder="ชื่อห้อง" /><input v-else class="input" v-model="gen[d.id].base" aria-label="ชื่อห้องที่เพิ่ม" /></div>
          <label class="fld num">จากเลข<input class="input" type="number" min="1" v-model.number="gen[d.id].from" /></label>
          <label class="fld num">ถึงเลข<input class="input" type="number" min="1" v-model.number="gen[d.id].to" /></label>
          <button class="btn sm">เพิ่มเป็นชุด</button>
        </form>
        <form class="add" @submit.prevent="addOne(d)"><label class="fld">เพิ่มห้องเดียว<input class="input" v-model="single[d.id]" placeholder="เช่น ห้องหัตถการ" /></label><button class="btn sm" :disabled="!single[d.id]?.trim()">เพิ่มห้อง</button></form>
        <details class="help"><summary>คำอธิบาย</summary><p>ห้องที่ไม่ติ๊กโซนเลยเรียกได้ทุกโซน ห้องที่ติ๊กหลายโซนเรียกคิวของทุกโซนที่ติ๊ก ห้องที่เลือกกลุ่มผู้ป่วยเรียกได้เฉพาะกลุ่มนั้น ช่องการเงิน ห้องยา แล็บ เอกซเรย์ ที่ไม่อยู่ในกลุ่มใดจะรับเฉพาะคิวที่ไม่มีปลายทาง เปลี่ยนชื่อหรือลบห้องแล้วการตั้งค่าอื่นของห้องนั้นเปลี่ยนตามให้ เพิ่มหรือลบแผนกที่หน้า <router-link to="/staff/departments">แผนก</router-link></p></details>
      </section>
      <details v-if="kindOf(curDept) === 'zone' && curDept.id !== 'SCR'" :key="'stn-' + curDept.id" class="glass stnbox" @toggle="$event.target.open && loadStations()">
        <summary>หน่วยงาน HIS ของแต่ละห้อง <span>{{ withStations(curDept) ? `ตั้งไว้ ${withStations(curDept)} ห้อง` : 'ทุกห้องรับทุกหน่วยงานของโซน' }}</span></summary>
        <p class="hint">เลือกเมื่อต้องการให้ห้องเรียกเฉพาะคิวจากบางหน่วยงาน ห้องที่ไม่เลือกจะรับหน่วยงานที่เหลือจากห้องอื่น</p>
        <p v-if="stationsError" class="warn">อ่านรายชื่อหน่วยงานจาก HIS ไม่ได้: {{ stationsError }}</p>
        <p v-else-if="stations && !stations.length" class="hint">ยังไม่มีหน่วยงานที่จับคู่กับโซน ทำที่หน้า <router-link to="/staff/his-stations">HIS</router-link></p>
        <div v-for="r in rowsOf(curDept)" :key="r.uid" class="stn" role="group" :aria-label="'หน่วยงานของ ' + r.name"><b>{{ r.name }}</b><span><button v-for="s in stationsFor(r)" :key="s.code" type="button" class="pill" :aria-pressed="r.stn.includes(s.code.toUpperCase())" @click="toggleStation(r, s.code)">{{ s.code }} {{ s.name }}</button><i v-if="!r.stn.length">รับที่เหลือ</i></span></div>
        <p v-if="withStations(curDept) && withStations(curDept) === rowsOf(curDept).length && freeStations(curDept).length" class="warn">ทุกห้องเลือกแล้ว แต่ยังไม่มีห้องไหนรับ {{ freeStations(curDept).map(s => s.name || s.code).join(' · ') }} คิวจากหน่วยงานนี้จะไม่มีห้องเรียก</p>
      </details>
    </template>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
h2 { margin: 0 0 10px; font-size: 17px; line-height: 1.4; }
.deps { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.deps button { position: relative; min-height: 42px; padding: 0 14px; border: 1.5px solid var(--line-strong); border-radius: 10px; background: var(--panel-solid); color: var(--text); font: inherit; font-size: 14.5px; cursor: pointer; }
.deps button:hover { background: var(--tint); } .deps button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 600; }
.cnt { margin-left: 4px; font-variant-numeric: tabular-nums; }
.dot { position: absolute; top: -4px; right: -4px; width: 12px; height: 12px; border-radius: 50%; background: var(--warn); border: 2px solid var(--panel-solid); }
.vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
table { width: 100%; border-collapse: collapse; }
thead th { padding: 6px 10px; text-align: left; font-size: 13.5px; font-weight: 600; color: var(--muted); white-space: nowrap; } thead label { display: inline-flex; gap: 6px; align-items: center; min-height: 32px; cursor: pointer; }
tbody tr { border-top: 1px solid var(--line); } tbody th { padding: 8px 10px; text-align: left; font-weight: 600; } td { padding: 6px 10px; }
td > .input { width: 100%; min-width: 170px; } td > .name { min-width: 190px; } td > .pg { min-width: 150px; }
.zc { text-align: center; } .hit { display: inline-grid; place-items: center; width: 40px; height: 40px; cursor: pointer; } input[type=checkbox] { width: 18px; height: 18px; }
.x { width: 70px; text-align: right; } tr.dup td { background: color-mix(in srgb, var(--danger) 12%, transparent); }
.tag { display: inline-block; margin-left: 10px; padding: 2px 9px; border-radius: 6px; background: var(--tint); color: var(--warn); font-size: 13px; white-space: nowrap; }
.seg { display: inline-flex; border: 1.5px solid var(--line-strong); border-radius: 9px; overflow: hidden; vertical-align: middle; } .seg button { min-height: 38px; padding: 0 16px; border: 0; background: none; color: var(--text); font: inherit; font-size: 14.5px; cursor: pointer; } .seg button + button { border-left: 1.5px solid var(--line-strong); }
.seg button[aria-pressed="true"] { background: var(--ok); color: var(--panel-solid); font-weight: 600; } .seg .off[aria-pressed="true"] { background: var(--muted); } .seg button:focus-visible { outline-offset: -3px; }
.zs { display: inline-flex; flex-wrap: wrap; gap: 4px 14px; margin-left: 14px; vertical-align: middle; font-size: 14px; } .zs label { display: inline-flex; gap: 6px; align-items: center; min-height: 36px; cursor: pointer; }
.stnbox summary { cursor: pointer; font-size: 16px; font-weight: 600; } .stnbox summary span { margin-left: 8px; font-size: 14px; font-weight: 400; color: var(--muted); }
.stn { display: grid; grid-template-columns: 170px 1fr; gap: 10px; align-items: center; padding: 8px 0; border-top: 1px solid var(--line); } .stn b { font-weight: 600; } .stn span { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; } .stn i { font-style: normal; font-size: 14px; color: var(--muted); }
.pill { min-height: 36px; padding: 3px 13px; border: 1.5px solid var(--line-strong); border-radius: 999px; background: var(--btn-bg); color: var(--text); font: inherit; font-size: 14px; cursor: pointer; } .pill:hover { border-color: var(--accent); } .pill[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 600; }
.hint, .help p { margin: 12px 0 0; max-width: 74ch; color: var(--muted); font-size: 14px; line-height: 1.65; } .help { margin-top: 12px; } .help > summary { width: max-content; max-width: 100%; min-height: 28px; font-size: 14px; color: var(--muted); cursor: pointer; } .help p { margin-top: 6px; }
.add { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-top: 14px; } .fld { display: grid; gap: 4px; min-width: 200px; font-size: 13.5px; color: var(--muted); } .fld.num { min-width: 0; width: 90px; } .fld .input { width: 100%; color: var(--text); }
@media (max-width: 700px) { .stn { grid-template-columns: 1fr; gap: 4px; } .zs { margin: 6px 0 0; } .tag { margin: 4px 0 0; display: block; width: max-content; } td > .input { min-width: 150px; } }
</style>
