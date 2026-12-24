<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, socket, staffKey } from '../api.js'
import { appUrl } from '../config.js'
import { LAYOUTS, normalizeLayout } from '../displayLayouts.js'
import { THEMES, normalizeTheme, customTheme, cleanColors } from '../displayThemes.js'
import LayoutThumb from '../components/LayoutThumb.vue'
import DisplayPicker from '../components/DisplayPicker.vue'

// Each TV has a code (e.g. "finance"). Open /display/<code> on that TV and it shows what is saved here.
const ETABS = [{ id: 'basic', label: '① ชื่อและรหัสจอ' }, { id: 'content', label: '② จอนี้แสดงอะไร' }, { id: 'look', label: '③ รูปแบบและสี' }]
const FONT_SIZES = [{ v: null, label: 'ตามที่จอตั้งเอง' }, { v: 0.85, label: 'เล็ก' }, { v: 1, label: 'ปกติ' }, { v: 1.25, label: 'ใหญ่' }, { v: 1.5, label: 'ใหญ่มาก' }, { v: 1.8, label: 'ใหญ่สุด' }]
const etab = ref('basic')
const screens = ref([])
const depts = ref([])
const routing = ref({ groups: [], zones: [] })
const draft = ref(null)
const isNew = ref(false)
const toast = ref('')
const busy = ref(false)
const authed = !!staffKey()

const notify = (msg) => { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }
const deptName = (id) => depts.value.find(d => d.id === id)
const layoutName = (id) => LAYOUTS.find(l => l.id === normalizeLayout(id)).name
const link = (id) => appUrl('display', `/display/${id}`)
const kioskCommand = (id) => `display-kiosk.bat ${id}`

const deptOpts = computed(() => depts.value.map(d => ({ id: d.id, label: `${d.icon || ''} ${d.name}`.trim() })))
const presetIds = (p) => p.entry ? depts.value.filter(d => d.entry).map(d => d.id) : p.ids.filter(id => depts.value.some(d => d.id === id)) // only departments that exist
const PRESETS = [
  { label: 'การเงิน + ห้องยา', ids: ['FIN', 'PHA'] },
  { label: 'ห้องตรวจ', entry: true, ids: [] },
  { label: 'เจาะเลือด + เอกซเรย์', ids: ['LAB', 'XRY'] }
]

async function load () {
  const [s, d, r] = await Promise.all([api.displays(), api.departments(), api.queueRouting().catch(() => ({ groups: [], zones: [] }))])
  screens.value = s
  depts.value = d
  routing.value = r
}
onMounted(() => { load(); socket.on('displays:update', load); socket.on('departments:update', load) })
onUnmounted(() => { socket.off('displays:update', load); socket.off('departments:update', load) })

const nextCode = computed(() => { let i = 1; while (screens.value.some(s => s.id === `screen${i}`)) i++; return `screen${i}` })

// the staff's own text sizes of a screen, in percent: the queue numbers being called, the room names, the "waiting N" count (null = the TV keeps its own)
const SIZE_PARTS = [['call', 'เลขคิวที่เรียก'], ['room', 'ชื่อห้อง'], ['wait', 'จำนวนที่รอ'], ['board', 'ตารางห้องด้านล่าง']]
const COLOR_PARTS = [['bg', 'พื้นหลัง'], ['accent', 'สีหลัก'], ['accent2', 'สีรอง']] // the "เลือกสีเอง" theme
function setSize (k, v) { draft.value.sizes = { call: 100, room: 100, wait: 100, board: 100, ...(draft.value.sizes || {}), [k]: v === '' ? 100 : Number(v) } }
function create () { etab.value = 'basic'; isNew.value = true; draft.value = { id: nextCode.value, name: '', depts: [], groups: [], zones: [], areas: [], layout: 'classic', theme: 'dark', colors: null, fontScale: null, videoVol: null, sizes: null } }
function edit (s) { etab.value = 'basic'; isNew.value = false; draft.value = { id: s.id, name: s.name || '', depts: [...s.depts], groups: [...(s.groups || [])], zones: [...(s.zones || [])], areas: [...(s.areas || [])], layout: normalizeLayout(s.layout), theme: normalizeTheme(s.theme), colors: s.colors ? cleanColors(s.colors) : null, fontScale: s.fontScale ?? null, videoVol: s.videoVol ?? null, sizes: s.sizes ? { call: s.sizes.call, room: s.sizes.room, wait: s.sizes.wait, board: s.sizes.board ?? 100 } : null } }

const toggleOf = (key, id) => { const l = draft.value[key]; const i = l.indexOf(id); if (i >= 0) l.splice(i, 1); else l.push(id) }
const nameOf = (list, id) => list.find(x => x.id === id)?.name || id

function toggle (id) {
  const i = draft.value.depts.indexOf(id)
  if (i >= 0) draft.value.depts.splice(i, 1)
  else draft.value.depts.push(id)
}

async function save () {
  busy.value = true
  try {
    const id = draft.value.id.trim().toLowerCase()
    if (isNew.value && screens.value.some(s => s.id === id)) throw new Error(`รหัสจอ "${id}" มีอยู่แล้ว`)
    await api.saveDisplay(id, { name: draft.value.name, depts: draft.value.depts, groups: draft.value.groups, zones: draft.value.zones, areas: draft.value.areas, layout: draft.value.layout, theme: draft.value.theme, colors: draft.value.theme === 'custom' ? cleanColors(draft.value.colors) : null, fontScale: draft.value.fontScale, videoVol: draft.value.videoVol, sizes: draft.value.sizes })
    draft.value = null
    await load()
    notify('บันทึกแล้ว — จอที่เปิดรหัสนี้อยู่เปลี่ยนตามทันที')
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

async function remove () {
  if (!await askConfirm(`ลบจอ "${draft.value.name || draft.value.id}"? (จอที่เปิดรหัสนี้อยู่จะกลับไปแสดงทุกแผนก)`)) return
  busy.value = true
  try { await api.removeDisplay(draft.value.id); draft.value = null; await load(); notify('ลบแล้ว') } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

const copy = (text) => navigator.clipboard?.writeText(text).then(() => notify('คัดลอกแล้ว'), () => notify(text))
</script>

<template>
  <SettingsFrame>
    <template #lead>ตั้งว่าทีวีแต่ละเครื่องแสดงแผนกอะไร เช่น จอที่ 1 = การเงิน + ห้องยา, จอที่ 2 = ห้องตรวจ แต่ละจอมี "รหัสจอ" เปิดลิงก์ของรหัสนั้นบนทีวี ค่าที่บันทึกเก็บที่ server เปลี่ยนเครื่อง ล้างเบราว์เซอร์ หรือรีเฟรช ก็ยังได้ค่าเดิม</template>
    <template #actions>
      <button class="btn primary" :disabled="!authed" @click="create">+ เพิ่มจอ</button>
    </template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link>จึงจะบันทึกได้</p>

    <section v-if="draft" class="glass card editor">
      <div class="section-title">{{ isNew ? 'เพิ่มจอใหม่' : 'แก้ไขจอ ' + draft.id }}</div>
      <nav class="stabs">
        <button v-for="t in ETABS" :key="t.id" type="button" :class="{ on: etab === t.id }" @click="etab = t.id">{{ t.label }}</button>
      </nav>
      <div v-show="etab === 'basic'" class="grid">
        <label>รหัสจอ <small class="muted">(a-z 0-9 - ไม่เกิน 30 ตัว ใช้ในลิงก์ /display/รหัส)</small>
          <input class="input mono" v-model="draft.id" :disabled="!isNew" maxlength="30" autocapitalize="off" />
        </label>
        <label>ชื่อจอ <small class="muted">(แสดงมุมซ้ายบนของจอ ไม่บังคับ)</small>
          <input class="input" v-model="draft.name" maxlength="40" placeholder="เช่น จอการเงิน" />
        </label>
      </div>
      <div v-show="etab === 'content'">
        <div class="muted pick">จอนี้แสดงอะไร <small>(เลือกกลุ่ม → เลือกชนิด → ติ๊กอันที่ต้องการ ติ๊กได้หลายชนิดรวมกัน · ไม่ติ๊กเลย = แสดงทุกอย่าง)</small></div>
        <DisplayPicker :depts="depts" :routing="routing" v-model:selected="draft.depts" v-model:zones="draft.zones" v-model:areas="draft.areas" />
      </div>
      <div v-show="etab === 'look'">
        <div class="muted pick">รูปแบบหน้าจอ <small>(เปลี่ยนแล้วจอที่เปิดอยู่เปลี่ยนตามทันทีหลังบันทึก)</small></div>
        <div class="pickrow">
          <select class="input" v-model="draft.layout">
            <option v-for="l in LAYOUTS" :key="l.id" :value="l.id">{{ l.name }}</option>
          </select>
          <div class="thumbbox"><LayoutThumb :layout="draft.layout" /></div>
          <small class="muted">{{ LAYOUTS.find(l => l.id === draft.layout)?.desc }}</small>
        </div>
      </div>
      <div v-show="etab === 'look'">
        <div class="muted pick">โทนสี</div>
        <div class="pickrow">
          <select class="input" v-model="draft.theme">
            <option v-for="t in THEMES" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
          <span class="sw3"><i v-for="c in (draft.theme === 'custom' ? customTheme(draft.colors).swatch : (THEMES.find(t => t.id === draft.theme)?.swatch || []))" :key="c" :style="{ background: c }"></i></span>
        </div>
        <div v-if="draft.theme === 'custom'" class="pickrow colors">
          <label v-for="c in COLOR_PARTS" :key="c[0]">{{ c[1] }} <input type="color" :value="cleanColors(draft.colors)[c[0]]" @input="draft.colors = { ...cleanColors(draft.colors), [c[0]]: $event.target.value }" /></label>
          <small class="muted">พื้นหลังสีเข้ม = ตัวหนังสือขาว · พื้นหลังสีอ่อน = ตัวหนังสือดำ</small>
        </div>
      </div>
      <div v-show="etab === 'look'">
        <div class="muted pick">ขนาดตัวเลขคิว <small>(ตั้งที่นี่ จอทุกเครื่องของรหัสนี้เปลี่ยนตามทันที ไม่ต้องไปปรับที่จอ)</small></div>
        <div class="pickrow">
          <select class="input" v-model="draft.fontScale">
            <option v-for="f in FONT_SIZES" :key="String(f.v)" :value="f.v">{{ f.label }}</option>
          </select>
        </div>
        <div class="muted pick" style="margin-top: 14px">ปรับขนาดเองทีละส่วน (%) <small>{{ draft.sizes ? '100 = ตามขนาดที่เลือกด้านบน · ใส่ได้ 50–400' : 'ตามที่จอตั้งเอง' }}</small></div>
        <div class="pickrow sizerow">
          <label v-for="f in SIZE_PARTS" :key="f[0]">{{ f[1] }} <input class="input" type="number" min="50" max="400" step="10" :value="draft.sizes?.[f[0]] ?? 100" @input="setSize(f[0], $event.target.value)" /></label>
          <button type="button" class="btn sm ghost" @click="draft.sizes = null">ให้จอตั้งเอง</button>
        </div>
        <div class="muted pick" style="margin-top: 14px">เสียงวีดีโอโฆษณา: {{ draft.videoVol === null ? 'ตามที่จอตั้งเอง' : draft.videoVol + '%' }}</div>
        <div class="pickrow">
          <input type="range" min="0" max="100" step="5" :value="draft.videoVol ?? 60" @input="draft.videoVol = Number($event.target.value)" />
          <button type="button" class="btn sm ghost" @click="draft.videoVol = null">ให้จอตั้งเอง</button>
          <small class="muted">0% = ปิดเสียงวีดีโอ · เสียงประกาศเรียกคิวไม่เกี่ยวกับตัวนี้</small>
        </div>
      </div>
      <div class="row savebar">
        <button class="btn primary" :disabled="busy || !authed" @click="save">💾 บันทึก</button>
        <button class="btn ghost" @click="draft = null">ยกเลิก</button>
        <button v-if="!isNew" class="btn danger" :disabled="busy" @click="remove">🗑 ลบจอ</button>
      </div>
    </section>

    <section v-if="!screens.length && !draft" class="glass card empty">
      <p>ยังไม่มีจอที่บันทึกไว้ — กด <b>"+ เพิ่มจอ"</b> เพื่อสร้างจอแรก (จอที่ยังไม่ได้บันทึก จะแสดงทุกแผนก)</p>
    </section>

    <section v-for="s in screens" :key="s.id" class="glass card screen" :class="{ on: draft?.id === s.id && !isNew }">
      <div class="top">
        <div>
          <b class="title">📺 {{ s.name || s.id }}</b>
          <span class="mono code">/display/{{ s.id }}</span>
        </div>
        <div class="row">
          <a :href="link(s.id)" target="_blank" class="btn sm">เปิดจอ ↗</a>
          <button class="btn sm" @click="copy(link(s.id))">คัดลอกลิงก์</button>
          <button class="btn sm" :disabled="!authed" @click="edit(s)">แก้ไข</button>
        </div>
      </div>
      <div class="chips">
        <template v-if="s.depts.length">
          <span v-for="id in s.depts" :key="id" class="chip" :style="{ borderColor: deptName(id)?.color }">{{ deptName(id)?.icon }} {{ deptName(id)?.name || id }}</span>
        </template>
        <span v-else class="muted">ทุกแผนก</span>
        <span v-for="id in s.groups || []" :key="'g' + id" class="chip">👥 {{ nameOf(routing.groups, id) }}</span>
        <span v-for="id in s.zones || []" :key="'z' + id" class="chip">📍 {{ nameOf(routing.zones, id) }}</span>
        <span v-for="id in s.areas || []" :key="'a' + id" class="chip">🏢 {{ (routing.areas?.[id.split(':')[0]] || []).find(a => a.id === id.split(':')[1])?.name || id }}</span>
        <span class="chip look">🖼 {{ layoutName(s.layout) }}</span>
      </div>
      <details class="help"><summary>วิธีเปิดบนทีวี (Chrome เต็มจอ)</summary><div class="muted how">เครื่องทีวีที่ใช้ Chrome โหมดเต็มจอ: <span class="mono">{{ kioskCommand(s.id) }}</span> <button class="link" @click="copy(kioskCommand(s.id))">คัดลอก</button></div></details>
    </section>

    <transition name="fade"><div v-if="toast" class="toast">{{ toast }}</div></transition>
  </SettingsFrame>
</template>

<style scoped>
.deptrow { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; max-width: 720px; }
.deptrow .mp { flex: 1; min-width: 240px; }
.row { display: flex; gap: 10px; flex-wrap: wrap; }
.warn { color: var(--danger); }
.card { padding: 18px 20px; margin-bottom: 14px; display: flex; flex-direction: column; gap: 12px; }
.card p { margin: 0; }
.empty { text-align: center; }
.screen.on { border-color: var(--accent); }
.top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.title { font-size: 20px; }
.code { margin-left: 12px; color: var(--muted); font-size: 13px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip { border: 1px solid var(--line-strong); }
.chip.look { border-style: dashed; color: var(--muted); }
.looks { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; }
.look-card { font: inherit; color: var(--text); text-align: left; display: flex; flex-direction: column; gap: 6px; padding: 10px; border-radius: 14px; border: 1px solid var(--line-strong); background: rgba(255,255,255,.03); cursor: pointer; }
.look-card small { font-size: 12px; line-height: 1.35; }
.look-card:hover { border-color: var(--accent); }
.look-card.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 16%, transparent); }
.how { font-size: 12.5px; }
.link { background: none; border: 0; padding: 0; margin-left: 8px; font: inherit; color: var(--accent); cursor: pointer; }
.editor { border-top: 3px solid var(--accent); }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.grid label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
.pick { font-size: 13px; margin-bottom: 8px; }
.presets { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
.chip-btn { font: inherit; font-size: 15px; padding: 7px 14px; border-radius: 999px; border: 1px solid var(--line-strong); background: rgba(255,255,255,.04); color: var(--text); cursor: pointer; }
.chip-btn.on { background: color-mix(in srgb, var(--accent) 25%, transparent); border-color: var(--accent); }
.pickrow { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }
.pickrow .input { min-width: 280px; }
.thumbbox { width: 150px; }
.themes { display: flex; flex-wrap: wrap; gap: 10px; }
.theme-card { display: inline-flex; align-items: center; gap: 10px; padding: 8px 14px; border-radius: 12px; border: 1px solid var(--line); background: var(--tint); color: var(--text); font: inherit; cursor: pointer; }
.theme-card.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent) inset; }
.sw3 { display: inline-flex; border-radius: 6px; overflow: hidden; border: 1px solid var(--line-strong); }
.sw3 i { width: 14px; height: 18px; display: block; }
.stabs { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--line, rgba(255,255,255,.12)); margin: 0 0 4px; }
.stabs button { font: inherit; background: none; border: 0; border-bottom: 3px solid transparent; color: var(--muted); padding: 8px 14px; cursor: pointer; }
.stabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.help { margin-top: 2px; }
.help > summary { cursor: pointer; font-size: 13px; color: var(--muted); user-select: none; }
.help > p, .help > div { margin-top: 6px; }
.savebar { position: sticky; bottom: 0; z-index: 5; padding: 10px 0 4px; background: var(--panel-solid, var(--bg, #0b1220)); border-top: 1px solid var(--line, rgba(255,255,255,.12)); }
.sizerow { align-items: flex-end; flex-wrap: wrap; }
.sizerow label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
.sizerow .input { width: 96px; }
.colors { gap: 14px; margin-top: 8px; align-items: center; }
.colors label { display: inline-flex; align-items: center; gap: 6px; }
.colors input[type=color] { width: 44px; height: 30px; padding: 0; border: 1px solid var(--line-strong); border-radius: 6px; background: none; cursor: pointer; }
</style>
