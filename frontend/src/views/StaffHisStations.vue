<script setup>
// The HIS: when a queue is issued, and which zone (and kind of room) the queues of each HIS station go to. The printers of the stations are on the page บัตรพิมพ์ที่ไหน,
// the numbers by the patient's right on กลุ่มผู้ป่วยและสิทธิ์.
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, staffKey } from '../api.js'
import { todo } from '../settingsMenu.js'
import { notify } from '../toast.js'
import { keepDraft } from '../unsaved.js'

const TRIGGERS = [
  ['REG', 'ลงทะเบียน (REG)', 'เมื่อเปิด Visit'],
  ['NRS', 'ซักประวัติ (NRS)', 'เมื่อออก OPD record'],
  ['SMR', 'Smartregister (SMR)', 'เมื่อลงทะเบียนจาก SMARTHOSP']
]
const stations = ref([])
const zones = ref([])
const departments = ref([])
const enabled = ref(true)
const triggers = ref([])
const ticketPer = ref('visit')
const choice = ref({}) // station code -> zone id | '__skip' (no queue) | '__guide' (a guide slip only); no entry = not decided yet
const deptPick = ref({}) // station code -> department id ('' = the exam department of the zone, found by the server)
const groupKeep = ref({}) // the patient group a station was tied to in an older version: sent back as it was
const err = ref('')
const loading = ref(false)
const loaded = ref(false)
const authed = !!staffKey()

const examDepts = computed(() => departments.value.filter(d => d.entry && d.rooms))
const hasDept = (id) => !!id && departments.value.some(d => d.id === id)
const isZone = (v) => !!v && !String(v).startsWith('__')
// "@A" = zone A (the department is the zone's exam department), "" = no queue, "!guide" = a guide slip only
const map = computed(() => {
  const m = Object.fromEntries(Object.entries(choice.value).map(([code, v]) => [code, v === '__skip' ? '' : v === '__guide' ? '!guide' : `${deptPick.value[code] || ''}@${v}${groupKeep.value[code] ? '@' + groupKeep.value[code] : ''}`]))
  // a station saved earlier with a department only (no zone) is kept, or saving would silently drop it
  for (const s of stations.value) if (s.via === 'page' && hasDept(s.departmentId) && choice.value[s.code] === undefined && !s.skip) m[s.code] = `${s.departmentId}${s.zone || s.group ? '@' + (s.zone || '') : ''}${s.group ? '@' + s.group : ''}`
  return m
})
const now = computed(() => JSON.stringify(Object.entries(map.value).sort()))
const before = ref('')
const dirty = () => loaded.value && now.value !== before.value

async function load () {
  err.value = ''; loading.value = true
  try {
    const r = await api.hisStations()
    stations.value = r.stations
    zones.value = r.zones || []
    departments.value = r.departments || []
    enabled.value = r.enabled
    triggers.value = [...(r.triggers || ['NRS', 'REG'])]
    ticketPer.value = r.ticketPer || 'visit'
    deptPick.value = Object.fromEntries(r.stations.filter(s => hasDept(s.departmentId)).map(s => [s.code, s.departmentId])) // a department deleted since is dropped: the server would refuse the whole save
    groupKeep.value = Object.fromEntries(r.stations.filter(s => s.group).map(s => [s.code, s.group]))
    choice.value = Object.fromEntries(r.stations.filter(s => s.guide || s.skip || s.zone).map(s => [s.code, s.guide ? '__guide' : s.skip ? '__skip' : s.zone]))
    startWait(r.pendingAt, r.now)
    before.value = now.value
    loaded.value = true
  } catch (e) { err.value = e.message } finally { loading.value = false }
}
onMounted(() => { if (authed) load() })

// a saved mapping is used a minute later: counted down by the server's clock
const waitSec = ref(0)
let waitUntil = 0
let waitTimer = null
const tick = () => { waitSec.value = Math.max(0, Math.ceil((waitUntil - Date.now()) / 1000)); if (!waitSec.value) { clearInterval(waitTimer); waitTimer = null } }
function startWait (pendingAt, serverNow) {
  clearInterval(waitTimer); waitTimer = null
  waitUntil = pendingAt ? Date.now() + (pendingAt - serverNow) : 0
  tick()
  if (waitSec.value) waitTimer = setInterval(tick, 1000)
}
onUnmounted(() => clearInterval(waitTimer))

async function save () {
  const empty = !Object.keys(map.value).length
  if (empty && stations.value.some(s => s.via === 'page') && !await askConfirm('ล้างการจับคู่ทุกหน่วยงาน?\nระบบจะไม่ออกคิวจาก HIS เลย')) return false
  try {
    const r = await api.saveHisStations(map.value, undefined, undefined, empty)
    startWait(r.pendingAt, r.now)
    notify(r.pendingAt ? `บันทึกแล้ว การจับคู่ใช้จริงใน ${waitSec.value} วินาที` : 'บันทึกแล้ว')
    before.value = now.value
    return true
  } catch (e) { notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'การจับคู่หน่วยงาน HIS', dirty, save, discard: load })

// when a queue is issued, and how many a patient gets: used at once for the next registration (queues already issued stay as they are)
const busy = ref(false)
async function setTriggers (next, undone = false) {
  const was = [...triggers.value]
  busy.value = true
  try { triggers.value = (await api.saveHisTriggers(next)).triggers; notify('บันทึกจุดออกคิวแล้ว มีผลทันที', undone ? null : () => setTriggers(was, true)) } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
async function pickTrigger (code, box) {
  const next = box.checked ? [...new Set([...triggers.value, code])] : triggers.value.filter(x => x !== code)
  if (next.length) await setTriggers(next)
  else notify('⚠ ต้องเลือกอย่างน้อย 1 จุด')
  box.checked = triggers.value.includes(code) // refused or failed: the box shows what is really in use
}
async function setTicketPer (per, undone = false) {
  const was = ticketPer.value
  busy.value = true
  try { ticketPer.value = (await api.saveHisTicketPer(per)).per; notify(per === 'hn' ? 'บันทึกแล้ว ผู้ป่วยหนึ่งคนได้คิวเดียวต่อวัน มีผลทันที' : 'บันทึกแล้ว ออกคิวตาม Visit มีผลทันที', undone || was === 'department' ? null : () => setTicketPer(was, true)) } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

// ---- the table
const q = ref('')
const view = ref('unset')
const unset = computed(() => stations.value.filter(s => choice.value[s.code] === undefined))
const VIEWS = computed(() => [['unset', 'ยังไม่จับคู่', unset.value.length], ['today', 'มีผู้ป่วยวันนี้', stations.value.filter(s => s.today > 0).length], ['all', 'ทั้งหมด', stations.value.length]])
const listed = ref(new Set()) // what the list was made of: a station that gets its zone stays where it is until the list is chosen again
const relist = () => { listed.value = new Set((view.value === 'unset' ? unset.value : view.value === 'today' ? stations.value.filter(s => s.today > 0) : stations.value).map(s => s.code)) }
watch([view, stations], relist)
watch(loaded, () => { if (!unset.value.length) view.value = 'all'; relist() })
const shown = computed(() => { const t = q.value.trim().toLowerCase(); return stations.value.filter(s => (t ? (s.code + ' ' + s.name).toLowerCase().includes(t) : listed.value.has(s.code))) })
const setChoice = (code, v) => { const c = { ...choice.value }; if (v) c[code] = v; else delete c[code]; choice.value = c }
const bulk = ref('')
function applyBulk () { for (const s of shown.value) setChoice(s.code, bulk.value); notify(`ตั้ง ${shown.value.length} หน่วยงานแล้ว ยังไม่บันทึก`); bulk.value = '' }
watch(() => unset.value.filter(s => s.today > 0).length, (n) => { todo.his = n })
</script>

<template>
  <SettingsFrame>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>
    <p v-if="loaded && !enabled" class="note">การออกคิวจาก HIS ยังปิดอยู่ สิ่งที่บันทึกตรงนี้จะใช้เมื่อผู้ดูแลเปิด HIS_QUEUE_ENABLED ในไฟล์ .env ของเซิร์ฟเวอร์</p>
    <p v-if="waitSec" class="note" role="status">การจับคู่ที่บันทึกไว้จะใช้จริงใน <b class="mono">{{ waitSec }}</b> วินาที แก้แล้วบันทึกใหม่ได้ คิวที่ยังรอของหน่วยงานที่เปลี่ยนโซนจะถูกยกเลิกและออกเลขใหม่</p>
    <p v-if="loading && !loaded" class="muted">กำลังโหลดรายชื่อจาก HIS</p>

    <template v-if="loaded">
      <section class="glass opts">
        <fieldset>
          <legend>ออกคิวเมื่อ <span class="now">มีผลทันที</span></legend>
          <label v-for="t in TRIGGERS" :key="t[0]"><input type="checkbox" :checked="triggers.includes(t[0])" :disabled="busy" @change="pickTrigger(t[0], $event.target)" /><span><b>{{ t[1] }}</b><small>{{ t[2] }}</small></span></label>
          <small>เลือกได้หลายจุด จุดไหนมาก่อนออกคิวก่อน และไม่ออกซ้ำ</small>
        </fieldset>
        <fieldset>
          <legend>ผู้ป่วยหนึ่งคนได้กี่คิว <span class="now">มีผลทันที</span></legend>
          <label><input type="radio" name="per" :checked="ticketPer === 'visit'" :disabled="busy" @change="setTicketPer('visit')" /><span><b>หนึ่งคิวต่อ Visit</b><small>เปิด 2 VN ได้ 2 คิว</small></span></label>
          <label><input type="radio" name="per" :checked="ticketPer === 'hn'" :disabled="busy" @change="setTicketPer('hn')" /><span><b>หนึ่งคิวต่อวัน</b><small>เปิด Visit เพิ่มในวันเดียวกันใช้คิวเดิม แม้ตรวจเสร็จแล้ว</small></span></label>
          <small v-if="ticketPer === 'department'" class="warn">ตอนนี้ตั้งในไฟล์ .env ให้แยกคิวตามแผนก เลือกด้านบนเพื่อเปลี่ยน</small>
        </fieldset>
      </section>

      <section class="glass">
        <h2>หน่วยงานไหนไปโซนไหน <span class="later">มีผลเมื่อกดบันทึก</span></h2>
        <p v-if="!zones.length" class="warn">ยังไม่มีโซน เพิ่มที่หน้า <router-link to="/staff/routing/zones">โซนและเลขคิว</router-link> ก่อน</p>
        <div class="tools">
          <div class="views" role="group" aria-label="แสดงหน่วยงาน"><button v-for="v in VIEWS" :key="v[0]" type="button" :aria-pressed="view === v[0] && !q" @click="view = v[0]; q = ''; relist()">{{ v[1] }} <span class="mono">{{ v[2] }}</span></button></div>
          <input class="input" type="search" v-model="q" placeholder="ค้นหารหัสหรือชื่อหน่วยงาน" aria-label="ค้นหาหน่วยงาน" />
          <form class="bulk" @submit.prevent="applyBulk"><select class="input" v-model="bulk" aria-label="ตั้งทุกหน่วยงานที่แสดงเป็น"><option value="">ตั้งที่แสดงทั้งหมดเป็น…</option><option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }}</option><option value="__skip">ไม่ออกคิว</option><option value="__guide">ใบนำทางอย่างเดียว</option></select><button class="btn sm" :disabled="!bulk || !shown.length">ใช้กับ {{ shown.length }} หน่วยงาน</button></form>
        </div>
        <div class="scroll">
          <table>
            <thead><tr><th>หน่วยงานใน HIS</th><th class="r">วันนี้</th><th>ไปโซน</th><th v-if="examDepts.length > 1">ประเภทห้อง</th></tr></thead>
            <tbody>
              <tr v-for="s in shown" :key="s.code">
                <th scope="row"><span class="mono muted">{{ s.code }}</span> {{ s.name || 'ไม่มีชื่อ' }}</th>
                <td class="mono r">{{ s.today || '' }}</td>
                <td><select class="input" :class="{ miss: choice[s.code] === undefined && s.today > 0 }" :aria-label="'โซนของ ' + (s.name || s.code)" :value="choice[s.code] || ''" @change="setChoice(s.code, $event.target.value)"><option value="">ยังไม่จับคู่</option><option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }} ({{ z.example }})</option><option value="__skip">ไม่ออกคิว</option><option value="__guide">ใบนำทางอย่างเดียว</option></select></td>
                <td v-if="examDepts.length > 1"><select v-if="isZone(choice[s.code])" class="input" :aria-label="'ประเภทห้องของ ' + (s.name || s.code)" :value="deptPick[s.code] || ''" @change="deptPick = { ...deptPick, [s.code]: $event.target.value }"><option value="">ห้องตรวจของโซน</option><option v-for="d in examDepts" :key="d.id" :value="d.id">{{ d.name }}</option></select></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="!shown.length" class="muted">{{ q ? 'ไม่พบหน่วยงานที่ค้นหา' : view === 'unset' ? 'จับคู่ครบทุกหน่วยงานแล้ว' : 'ยังไม่มีผู้ป่วยวันนี้' }}</p>
        <details class="help"><summary>คำอธิบาย</summary><p>ผู้ป่วยที่ลงทะเบียนที่หน่วยงานนั้นได้คิวในโซนที่เลือก หน่วยงานที่ยังไม่จับคู่จะยังไม่ออกคิว และออกให้ทันทีเมื่อจับคู่ ประเภทห้องใช้เมื่อหน่วยงานเป็นของห้องหัตถการหรือแผนกอื่น เลือกเครื่องพิมพ์ของแต่ละหน่วยงานที่หน้า <router-link to="/staff/print-rules">บัตรพิมพ์ที่ไหน</router-link></p></details>
      </section>
    </template>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
.note { padding: 12px 16px; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--panel-solid); }
h2 { margin: 0 0 12px; font-size: 17px; line-height: 1.4; }
.now, .later { margin-left: 8px; padding: 3px 9px; border-radius: 6px; background: var(--tint); color: var(--ok); font-size: 13.5px; font-weight: 600; white-space: nowrap; } .later { color: var(--muted); }
.opts { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 18px 32px; }
fieldset { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; border: 0; min-width: 0; } legend { padding: 0; margin-bottom: 6px; font-size: 17px; font-weight: 600; }
fieldset label { display: flex; gap: 10px; align-items: flex-start; min-height: 44px; cursor: pointer; } fieldset input { width: 18px; height: 18px; margin: 4px 0 0; flex: none; }
small { display: block; color: var(--muted); font-size: 13.5px; line-height: 1.5; } small.warn { color: var(--danger); } b { font-weight: 600; }
.tools { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; margin-bottom: 10px; } .tools > .input { flex: 1 1 200px; min-width: 0; } .bulk { display: flex; flex-wrap: wrap; gap: 8px; } .bulk .input { width: auto; max-width: 100%; }
.views { display: flex; border: 1.5px solid var(--line-strong); border-radius: 10px; overflow: hidden; } .views button { min-height: 42px; padding: 0 14px; border: 0; background: none; color: var(--text); font: inherit; font-size: 14.5px; white-space: nowrap; cursor: pointer; } .views button + button { border-left: 1.5px solid var(--line-strong); } .views button:hover { background: var(--tint); } .views button[aria-pressed="true"] { background: var(--text); color: var(--panel-solid); font-weight: 600; } .views button:focus-visible { outline-offset: -3px; }
table { width: 100%; border-collapse: collapse; } thead th { padding: 6px 10px; text-align: left; font-size: 13.5px; font-weight: 600; color: var(--muted); white-space: nowrap; } tbody th { padding: 7px 10px; text-align: left; font-weight: 500; min-width: 190px; } td { padding: 7px 10px; } tbody tr { border-top: 1px solid var(--line); } .r { text-align: right; } td .input { width: 100%; min-width: 180px; }
.input.miss { border-color: var(--warn) !important; }
.help { margin-top: 10px; } .help > summary { width: max-content; max-width: 100%; min-height: 28px; font-size: 14px; color: var(--muted); cursor: pointer; } .help p { margin: 6px 0 0; max-width: 72ch; font-size: 14px; line-height: 1.65; color: var(--muted); }
@media (max-width: 600px) { .views { flex-wrap: wrap; width: 100%; } .views button { flex: 1; } .bulk, .bulk .input { width: 100%; } }
</style>
