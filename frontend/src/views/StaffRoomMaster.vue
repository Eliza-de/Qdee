<script setup>
// The room master: every room of every kind in one place.
//   exam rooms and history-taking points: tick the zones that use them (one room may serve several zones)
//   medical records: the floor of each desk
//   cashier, pharmacy, lab, x-ray and the rest: put each room in a group / floor (the same groups the destination table uses)
// and for today: which rooms are open and which doctor sits in which room. Room kinds can be added and removed here too.
import SettingsFrame from '../components/SettingsFrame.vue'
import RoomWordSelect from '../components/RoomWordSelect.vue'
import { ref, computed, onMounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, can, loadMe, loadRoomNames } from '../api.js'

const canMaster = computed(() => can('master.manage'))
const tab = ref('master')
let uidN = 0
const depts = ref([])
const cfg = ref({ zones: [], counterZone: {}, counterZones: {}, areas: {}, closed: {} })
const doctors = ref([])
const assigned = ref({})
const draft = ref({}) // department id -> { rooms: [{ uid, name, orig, zones, group }], groups: [{ id, name, floor }] }
const baseline = ref({})
const gen = ref({})
const single = ref({})
const busy = ref(false)
const words = ref([]) // the recorded room names (offline call-out): kinds and rooms are picked from these
api.voiceWords().then(w => { words.value = w }).catch(() => {})
const msg = ref('')
const err = ref('')
let msgTimer
const notify = (m) => { msg.value = m; clearTimeout(msgTimer); msgTimer = setTimeout(() => { msg.value = '' }, 4500) }

// what kind of choice a room kind has
const kindOf = (d) => (d.id === 'REG' ? 'floor' : d.entry || d.id === 'SCR' ? 'zone' : 'group')
const KIND_NOTE = { zone: 'เลือกตามโซน', floor: 'เลือกตามชั้น', group: 'เลือกตามกลุ่ม' }
const zonesOf = (deptId, c) => {
  const many = cfg.value.counterZones?.[deptId]?.[c]
  if (Array.isArray(many) && many.length) return [...many]
  const one = cfg.value.counterZone?.[deptId]?.[c]
  return one ? [one] : []
}
const zoneCols = (d) => cfg.value.zones.filter(z => z.kind !== 'reg')
const floorCols = () => cfg.value.zones.filter(z => z.kind === 'reg')
const jsonOf = (x) => JSON.stringify({ rooms: x.rooms.map(r => ({ n: r.name, o: r.orig, z: r.zones, g: r.groups })), groups: x.groups })

function buildDraft () {
  const out = {}
  for (const d of depts.value) {
    const areas = cfg.value.areas?.[d.id] || []
    out[d.id] = {
      rooms: d.counters.map(c => ({ uid: ++uidN, name: c, orig: c, zones: zonesOf(d.id, c), groups: areas.filter(a => a.counters.includes(c)).map(a => a.id) })),
      groups: areas.map(a => ({ id: a.id, name: a.name, floor: a.floor || '' }))
    }
  }
  draft.value = out
  baseline.value = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, jsonOf(v)]))
}
const dirty = (d) => !!draft.value[d.id] && jsonOf(draft.value[d.id]) !== baseline.value[d.id]
const anyDirty = computed(() => depts.value.some(dirty))

async function load () {
  err.value = ''
  try {
    const [d, r, doc, asg] = await Promise.all([api.departments(), api.queueRouting(), api.doctors().catch(() => []), api.assignments().catch(() => ({}))])
    depts.value = d
    cfg.value = { zones: [], counterZone: {}, counterZones: {}, areas: {}, closed: {}, closedZone: {}, ...r }
    doctors.value = doc
    assigned.value = asg || {}
    buildDraft()
    for (const x of depts.value) { gen.value[x.id] ||= { base: x.entry || x.id === 'SCR' ? 'ห้องตรวจ' : x.name, from: 1, to: 5 }; single.value[x.id] ||= '' }
    loadRoomNames()
  } catch (e) { err.value = e.message }
}
onMounted(async () => { await loadMe(); tab.value = canMaster.value ? 'master' : 'today'; await load() })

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
  for (let i = from; i <= to; i++) { const name = `${base} ${i}`; if (!has(d, name)) { rowsOf(d).push({ uid: ++uidN, name, orig: '', zones: [], groups: [] }); n++ } }
  notify(n ? `เพิ่ม ${n} ห้อง (ยังไม่บันทึก)` : 'มีห้องเหล่านี้อยู่แล้ว')
}
function addOne (d) {
  const name = String(single.value[d.id] || '').trim()
  if (!name) return
  if (has(d, name)) { notify('⚠ มีห้องชื่อนี้อยู่แล้ว'); return }
  rowsOf(d).push({ uid: ++uidN, name, orig: '', zones: [], groups: [] })
  single.value[d.id] = ''
}
const removeRoom = (d, r) => { draft.value[d.id].rooms = rowsOf(d).filter(x => x !== r) }
function toggle (r, zoneId) { const i = r.zones.indexOf(zoneId); if (i < 0) r.zones.push(zoneId); else r.zones.splice(i, 1) }
const colAll = (d, zoneId) => rowsOf(d).length > 0 && rowsOf(d).every(r => r.zones.includes(zoneId))
function toggleCol (d, zoneId) { const on = !colAll(d, zoneId); for (const r of rowsOf(d)) { const h = r.zones.includes(zoneId); if (on && !h) r.zones.push(zoneId); if (!on && h) r.zones.splice(r.zones.indexOf(zoneId), 1) } }
const setFloor = (r, id) => { r.zones = id ? [id] : [] }
const allFloor = (d, id) => rowsOf(d).forEach(r => setFloor(r, id))
const gAll = (d, id) => rowsOf(d).length > 0 && rowsOf(d).every(r => r.groups.includes(id))
function toggleG (r, id) { const i = r.groups.indexOf(id); if (i < 0) r.groups.push(id); else r.groups.splice(i, 1) }
function toggleGCol (d, id) { const on = !gAll(d, id); for (const r of rowsOf(d)) { const h = r.groups.includes(id); if (on && !h) r.groups.push(id); if (!on && h) r.groups.splice(r.groups.indexOf(id), 1) } }
const dupNames = (d) => { const seen = new Set(); const dup = new Set(); for (const r of rowsOf(d)) { const n = r.name.trim(); if (seen.has(n)) dup.add(n); seen.add(n) } return dup }

async function save () {
  const body = { rooms: {}, renames: [], zones: {}, areas: {} }
  for (const d of depts.value.filter(dirty)) {
    const rows = rowsOf(d).map(r => ({ ...r, name: r.name.trim() })).filter(r => r.name)
    if (!rows.length) { notify(`⚠ ${d.name} ต้องมีห้องอย่างน้อย 1 ห้อง`); return }
    if (dupNames(d).size) { notify(`⚠ ${d.name} มีชื่อห้องซ้ำ: ${[...dupNames(d)].join(', ')}`); return }
    body.rooms[d.id] = rows.map(r => r.name)
    for (const r of rows) if (r.orig && r.orig !== r.name) body.renames.push({ d: d.id, from: r.orig, to: r.name })
    if (kindOf(d) !== 'group') body.zones[d.id] = Object.fromEntries(rows.map(r => [r.name, r.zones]))
    else {
      body.areas[d.id] = draft.value[d.id].groups.map(g => ({ id: g.id, name: g.name, floor: g.floor, rooms: rows.filter(r => r.groups.includes(g.id)).map(r => r.name) }))
    }
  }
  busy.value = true
  try { await api.saveRooms(body); notify('บันทึกแล้ว'); await load() } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

// ---- room kinds (departments) ----
const kindSel = ref('') // the room type being shown (the first one until another is chosen)
const curDept = computed(() => depts.value.find(d => d.id === kindSel.value) || depts.value[0])
const kindForm = ref({ open: false, name: '', zoneKind: true })
async function addKind () {
  const f = kindForm.value
  const name = f.name.trim()
  if (!name) { notify('⚠ ใส่ชื่อประเภทห้องก่อน'); return }
  const used = new Set([...depts.value.map(d => d.prefix), ...cfg.value.zones.map(z => z.prefix)])
  const prefix = 'ABCDEFGHJKLMNPQRSTUVWXYZ'.split('').find(c => !used.has(c)) || 'Z'
  const id = 'R' + Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'X')
  busy.value = true
  try {
    await api.saveDepartment(id, { name, prefix, color: '#38bdf8', icon: f.zoneKind ? '🩺' : '🏥', counters: [`${name} 1`], entry: f.zoneKind, addon: false, avgMinutes: 5 })
    kindForm.value = { open: false, name: '', zoneKind: true }
    notify(`เพิ่มประเภท ${name} แล้ว`)
    await load()
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
async function removeKind (d) {
  if (!await askConfirm(`ลบประเภทห้อง "${d.name}" พร้อมห้องทั้งหมด?`)) return
  busy.value = true
  try { await api.removeDepartment(d.id); notify(`ลบ ${d.name} แล้ว`); await load() } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

// ---- today ----
const isClosed = (d, c) => !!cfg.value.closed?.[d.id]?.includes(c)
// closed only in some zones (set on the call page): the zones are named next to the switch
const closedZonesOf = (d, c) => Object.entries(cfg.value.closedZone?.[d.id] || {}).filter(([, list]) => list.includes(c)).map(([z]) => z.startsWith('@') ? (cfg.value.areas?.[d.id]?.find(x => x.id === z.slice(1))?.name || z) : (cfg.value.zones.find(x => x.id === z)?.name || z))
const doctorsFor = (d) => doctors.value.filter(x => x.active !== false && x.deptIds?.includes(d.id))
async function setOpen (d, c, open) {
  try { const r = await api.setRoomOpen(d.id, c, open); cfg.value = { ...cfg.value, closed: r.closed || {}, closedZone: r.closedZone || {} }; notify(`${c}: ${open ? 'เปิด' : 'ปิด'}แล้ว`) } catch (e) { notify('⚠ ' + e.message) }
}
async function setDoctor (d, c, doctorId) {
  try { assigned.value = await api.assignDoctor(d.id, c, doctorId || null); notify(doctorId ? `กำหนดแพทย์ให้ ${c} แล้ว` : `เอาแพทย์ออกจาก ${c} แล้ว`) } catch (e) { notify('⚠ ' + e.message) }
}
const openCount = (d) => d.counters.filter(c => !isClosed(d, c)).length
</script>

<template>
  <SettingsFrame>
    <template #lead>ตั้งห้องและจุดบริการทั้งหมดที่เดียว ห้องตรวจและจุดซักประวัติเลือกตามโซน เวชระเบียนเลือกตามชั้น ส่วนการเงิน ห้องยา แล็บ เอกซเรย์ และอื่นๆ เลือกตามกลุ่ม แล้วตั้งว่าวันนี้ห้องไหนเปิด และแพทย์อยู่ห้องไหน</template>
    <template #actions>
      <button v-if="tab === 'master' && canMaster" class="btn primary" :disabled="busy || !anyDirty" @click="save">💾 บันทึก{{ anyDirty ? ' (มีการแก้ไข)' : '' }}</button>
      <button v-if="tab === 'master' && anyDirty" class="btn ghost" :disabled="busy" @click="buildDraft">↩ ยกเลิกที่แก้</button>
    </template>

    <p v-if="err" class="warn">⚠ {{ err }}</p>
    <p v-if="msg" class="toast">{{ msg }}</p>

    <nav class="rtabs" role="tablist">
      <button v-if="canMaster" type="button" class="rtab" :class="{ on: tab === 'master' }" role="tab" @click="tab = 'master'">🏥 มาสเตอร์ห้อง</button>
      <button type="button" class="rtab" :class="{ on: tab === 'today' }" role="tab" @click="tab = 'today'">📅 วันนี้ เปิดห้อง / แพทย์</button>
    </nav>

    <div class="ktabs" role="tablist" aria-label="ประเภทห้อง">
      <button v-for="d in depts" :key="d.id" type="button" role="tab" :aria-selected="curDept?.id === d.id" :class="{ on: curDept?.id === d.id }" @click="kindSel = d.id">
        {{ d.icon }} {{ d.name }}<span class="cnt">{{ tab === 'master' && canMaster ? rowsOf(d).length : d.counters.length }}</span><i v-if="tab === 'master' && canMaster && dirty(d)" class="dot" title="ยังไม่บันทึก"></i>
      </button>
      <button v-if="tab === 'master' && canMaster" type="button" class="kadd" @click="kindForm.open = !kindForm.open">{{ kindForm.open ? '✕ ปิด' : '+ เพิ่มประเภทห้อง' }}</button>
    </div>

    <template v-if="tab === 'master' && canMaster">
      <section v-if="kindForm.open" class="glass block kinds">
        <div class="gen">
          <RoomWordSelect v-if="words.length" v-model="kindForm.name" :words="words" placeholder="ค้นหาชื่อประเภทห้อง…" />
          <input v-else class="input base" v-model="kindForm.name" placeholder="ชื่อประเภท เช่น ห้องฟื้นฟู" @keydown.enter.prevent="addKind" />
          <label class="sw"><input type="radio" :value="true" v-model="kindForm.zoneKind" /> ห้องตรวจ / หัตถการ (เลือกตามโซน)</label>
          <label class="sw"><input type="radio" :value="false" v-model="kindForm.zoneKind" /> บริการอื่น (เลือกตามกลุ่ม)</label>
          <button class="btn primary sm" :disabled="busy" @click="addKind">เพิ่ม</button>
        </div>
      </section>

      <p v-if="!cfg.zones.length" class="muted">ยังไม่มีโซน ตั้งโซนที่หน้า "กลุ่ม โซน และช่อง" ก่อน แล้วกลับมาติ๊กห้องของแต่ละโซนที่นี่</p>
      <section v-for="d in depts" v-show="d.id === curDept?.id" :key="d.id" class="glass block">
        <div class="bar">
          <div class="section-title">{{ d.icon }} {{ d.name }} <span class="muted small">· {{ KIND_NOTE[kindOf(d)] }} · {{ rowsOf(d).length }} ห้อง<template v-if="dirty(d)"> · <b class="chg">ยังไม่บันทึก</b></template></span></div>
          <div class="gen">
            <RoomWordSelect v-if="words.length" v-model="gen[d.id].base" :words="words" placeholder="ค้นหาชื่อห้อง…" />
            <input v-else class="input base" v-model="gen[d.id].base" placeholder="ชื่อห้อง เช่น ห้องตรวจ" />
            <input class="input num" type="number" min="1" v-model.number="gen[d.id].from" title="ตั้งแต่เลข" />
            <span class="muted">ถึง</span>
            <input class="input num" type="number" min="1" v-model.number="gen[d.id].to" title="ถึงเลข" />
            <button class="btn sm" @click="addRun(d)">+ เพิ่มเป็นชุด</button>
            <button v-if="d.id !== 'REG' && d.id !== 'SCR'" class="btn ghost sm" title="ลบประเภทห้องนี้" :disabled="busy" @click="removeKind(d)">🗑</button>
          </div>
        </div>

        <p v-if="kindOf(d) === 'group' && !draft[d.id].groups.length" class="muted unit">ยังไม่มีกลุ่มของ{{ d.name }} สร้างกลุ่ม/ชั้นที่หน้า <router-link to="/staff/routing">กลุ่ม โซน และช่อง</router-link> (แท็บ 3) แล้วกลับมาติ๊กห้องที่นี่</p>

        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>ชื่อห้อง / จุดบริการ</th>
                <template v-if="kindOf(d) === 'zone'"><th v-for="z in zoneCols(d)" :key="z.id" class="zc"><label :title="'ติ๊กทุกห้องของ ' + z.name"><input type="checkbox" :checked="colAll(d, z.id)" @change="toggleCol(d, z.id)" /> {{ z.name }}</label></th></template>
                <template v-else-if="kindOf(d) === 'floor'"><th v-for="z in floorCols()" :key="z.id" class="zc"><label :title="'ติ๊กทุกจุดเป็น ' + z.name"><input type="checkbox" :checked="colAll(d, z.id)" @change="toggleCol(d, z.id)" /> {{ z.name }}</label></th></template>
                <template v-else><th v-for="g in draft[d.id].groups" :key="g.id" class="zc"><label :title="'ติ๊กทุกห้องเข้ากลุ่ม ' + g.name"><input type="checkbox" :checked="gAll(d, g.id)" @change="toggleGCol(d, g.id)" /> {{ g.name }}<small v-if="g.floor" class="muted"> · {{ g.floor }}</small></label></th></template>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in draft[d.id].rooms" :key="r.uid" :class="{ dup: dupNames(d).has(r.name.trim()) }">
                <td><input class="input name" v-model="r.name" /></td>
                <template v-if="kindOf(d) === 'zone'"><td v-for="z in zoneCols(d)" :key="z.id" class="zc"><input type="checkbox" :checked="r.zones.includes(z.id)" @change="toggle(r, z.id)" /></td></template>
                <template v-else-if="kindOf(d) === 'floor'"><td v-for="z in floorCols()" :key="z.id" class="zc"><input type="checkbox" :checked="r.zones.includes(z.id)" @change="toggle(r, z.id)" /></td></template>
                <template v-else><td v-for="g in draft[d.id].groups" :key="g.id" class="zc"><input type="checkbox" :checked="r.groups.includes(g.id)" @change="toggleG(r, g.id)" /></td></template>
                <td class="x"><button class="btn ghost sm" title="เอาห้องนี้ออก" @click="removeRoom(d, r)">✕</button></td>
              </tr>
              <tr v-if="!rowsOf(d).length"><td :colspan="3 + zoneCols(d).length + floorCols().length + draft[d.id].groups.length" class="muted">ยังไม่มีห้อง ใช้ "เพิ่มเป็นชุด" ด้านบน</td></tr>
            </tbody>
          </table>
        </div>
        <p v-if="kindOf(d) === 'floor' && !floorCols().length" class="muted unit">ยังไม่มีชั้นของเวชระเบียน สร้างที่หน้า "กลุ่ม โซน และช่อง" แท็บเวชระเบียนแต่ละชั้น แล้วกลับมาเลือกชั้นที่นี่</p>
        <div class="one"><input class="input" v-model="single[d.id]" placeholder="เพิ่มห้องเดียว (พิมพ์ชื่อแล้วกด Enter)" @keydown.enter.prevent="addOne(d)" /><button class="btn sm" @click="addOne(d)">+ เพิ่ม</button></div>
      </section>
      <p class="muted unit">ชื่อ สี ไอคอน และเส้นทางของแต่ละประเภท แก้ที่หน้า "แผนกและห้อง"</p>
      <p class="muted unit">ห้องตรวจ / ซักประวัติที่ไม่ติ๊กโซนไหนเลย = เรียกได้ทุกโซน · ห้องที่ติ๊กหลายโซน = เรียกคิวของทุกโซนที่ติ๊ก · จุดลงทะเบียนติ๊กได้หลายชั้น · ห้องบริการติ๊กได้หลายกลุ่ม · ห้องที่ไม่อยู่ในกลุ่มใด จะรับคิวที่ไม่ได้ถูกส่งไปกลุ่มไหน · เปลี่ยนชื่อห้อง ระบบย้ายการตั้งค่าของห้องนั้นให้ · ลบห้อง ระบบเอาออกจากการตั้งค่าอื่นให้</p>
    </template>

    <template v-else>
      <section v-for="d in depts" v-show="d.id === curDept?.id" :key="d.id" class="glass block">
        <div class="bar"><div class="section-title">{{ d.icon }} {{ d.name }} <span class="muted small">· เปิด {{ openCount(d) }} / {{ d.counters.length }} ห้อง</span></div></div>
        <table>
          <thead><tr><th>ห้อง / จุดบริการ</th><th>วันนี้</th><th v-if="doctorsFor(d).length">แพทย์ประจำห้อง</th></tr></thead>
          <tbody>
            <tr v-for="c in d.counters" :key="c" :class="{ off: isClosed(d, c) }">
              <td>{{ c }}</td>
              <td><label class="sw"><input type="checkbox" role="switch" :checked="!isClosed(d, c)" @change="setOpen(d, c, $event.target.checked)" /><span class="knob" aria-hidden="true"></span><span class="sw-state">{{ isClosed(d, c) ? 'ปิด' : 'เปิด' }}</span></label><small v-if="!isClosed(d, c) && closedZonesOf(d, c).length" class="muted" :title="'ปิดอยู่เฉพาะ: ' + closedZonesOf(d, c).join(', ')">ปิดบางโซน: {{ closedZonesOf(d, c).join(', ') }}</small></td>
              <td v-if="doctorsFor(d).length">
                <select class="input" :value="assigned[d.id]?.[c] || ''" :disabled="isClosed(d, c)" @change="setDoctor(d, c, $event.target.value)">
                  <option value="">— ไม่มีแพทย์ —</option>
                  <option v-for="x in doctorsFor(d)" :key="x.id" :value="x.id">{{ x.name }}</option>
                </select>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
      <p class="muted unit">ห้องที่ปิด ไม่ขึ้นให้เรียกคิว และไม่นับเป็นที่รอ ค่าที่ตั้งไว้คงอยู่ข้ามวัน เปลี่ยนเฉพาะห้องที่ต่างจากเมื่อวาน · แพทย์ที่กำหนดไว้ใช้เฉพาะวันนี้</p>
    </template>
  </SettingsFrame>
</template>

<style scoped>
.block { padding: 16px 18px; margin-bottom: 14px; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.gen { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gen .base { width: 190px; }
.gen .num { width: 74px; }
.mini { width: auto; padding: 2px 6px; margin-left: 6px; font-weight: 400; }
.one { display: flex; gap: 8px; margin-top: 10px; max-width: 420px; }
.one .input { flex: 1; }
.scroll { overflow: auto; max-height: 55vh; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; color: var(--muted); font-weight: 500; padding: 8px 10px; border-bottom: 1px solid var(--line-strong); position: sticky; top: 0; background: var(--panel-solid); }
td { padding: 5px 10px; border-bottom: 1px solid var(--line); }
.zc { text-align: center; white-space: nowrap; }
.x { width: 48px; text-align: right; }
.name { min-width: 200px; }
tr.dup td { background: rgba(244, 63, 94, .12); }
tr.off td { opacity: .55; }
.sw { position: relative; display: inline-flex; align-items: center; gap: 8px; cursor: pointer; min-height: 32px; }
.sw input { position: absolute; opacity: 0; inset: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; }
.sw .knob { position: relative; flex: none; width: 40px; height: 22px; border-radius: 999px; background: var(--ok, #22c55e); transition: background .15s; }
.sw .knob::after { content: ''; position: absolute; top: 2px; left: 20px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: left .15s; box-shadow: 0 1px 3px rgba(0,0,0,.35); }
.sw input:not(:checked) ~ .knob { background: var(--line-strong, #94a3b8); }
.sw input:not(:checked) ~ .knob::after { left: 2px; }
.sw input:focus-visible ~ .knob { outline: 2px solid var(--accent, #22d3ee); outline-offset: 2px; }
.sw-state { font-size: 13px; min-width: 2.2em; }
@media (prefers-reduced-motion: reduce) { .sw .knob, .sw .knob::after { transition: none; } }
.chg { color: var(--accent); }
.toast { position: fixed; right: 20px; bottom: 20px; z-index: 50; max-width: min(420px, 90vw); margin: 0; padding: 10px 14px; border-radius: 10px; background: var(--panel-solid); border: 1px solid var(--line-strong); box-shadow: 0 8px 24px rgba(0, 0, 0, .35); pointer-events: none; }
.unit { font-size: 12.5px; }
.rtabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 14px; border-bottom: 1px solid var(--line-strong); }
.rtab { background: none; border: 0; border-bottom: 3px solid transparent; color: var(--muted); font: inherit; font-size: 15px; padding: 10px 16px; cursor: pointer; }
.ktabs { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 0 0 14px; }
.ktabs button { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding: 0 14px; border-radius: 99px; border: 1px solid var(--line); background: var(--panel-solid, #fff); color: var(--text); font: inherit; font-size: 14.5px; cursor: pointer; }
.ktabs button:hover { background: var(--tint); }
.ktabs button.on { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 600; }
.ktabs .cnt { font-size: 12.5px; opacity: .75; }
.ktabs .dot { width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; }
.ktabs .kadd { margin-left: auto; border-style: dashed; color: var(--accent); }
.rtab.on { color: var(--accent); border-bottom-color: var(--accent); font-weight: 600; }
</style>
