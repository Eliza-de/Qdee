<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, socket, staffKey, can, loadMe } from '../api.js'
import { appUrl, serverUrl } from '../config.js'
import SlipEditor from '../components/SlipEditor.vue'

const org = ref({ th: '', en: '' }) // the hospital's name at the top of the slip (the preview shows it)
const view = ref({ printers: [], defaultPrinterId: null, routes: [], jobs: [] })
const defaultId = ref('')
const routes = ref([]) // editable copy
const form = ref({ id: '', name: '', location: '' })
const myIp = ref('')
// both lists show today only (a time without a date would make yesterday's rows look like today's)
const bkkDay = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' })
const isToday = (ms) => bkkDay(ms) === bkkDay(Date.now())
const hisToday = computed(() => (hisRouted.value.routed || []).filter(r => isToday(r.at)))
const jobsToday = computed(() => (view.value.jobs || []).filter(j => isToday(j.createdAt)).sort((a, b) => b.createdAt - a.createdAt))
const hisRouted = ref({ routed: [], routeIpError: null }) // the last tickets the HIS issued: which computer, which printer
const reprint = ref({ number: '', printerId: '' })
const toast = ref('')
const busy = ref(false)
const authed = !!staffKey()
const canManage = computed(() => can('master.manage')) // staff without it only get the reprint form
let timer
// the sections are tabs (as on กลุ่ม โซน และช่อง); staff without master.manage only get the reprint form
const pick = ref('') // the tab the person chose; until then the first one they may see (the sign-in may still be loading)
const tab = computed(() => pick.value || (canManage.value ? 'printers' : 'reprint'))
const TABS = computed(() => [
  ...(canManage.value ? [{ id: 'printers', label: 'เครื่องพิมพ์' }, { id: 'ip', label: 'เครื่องไหนพิมพ์ที่ไหน' }] : []),
  { id: 'reprint', label: 'พิมพ์ซ้ำ' },
  { id: 'his', label: `คิวจาก HIS วันนี้ (${hisToday.value.length})` },
  { id: 'jobs', label: `งานพิมพ์วันนี้ (${jobsToday.value.length})` }
])

const notify = (msg) => { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

function apply (v) {
  view.value = v
  defaultId.value = v.defaultPrinterId || ''
  zonePrinters.value = { ...(v.zonePrinters || {}) }
  if (!reprint.value.printerId) reprint.value.printerId = v.defaultPrinterId || v.printers[0]?.id || ''
}

const VIA = { location: 'ตาม Location ของเครื่องที่ผู้ใช้นั่ง (Agent)', user: 'ตามผู้ใช้ HIS ที่ผูกไว้ (ตู้ลงทะเบียน)', station: 'ตามหน่วยงาน (Station) ที่ผูกไว้', ip: 'ตามเครื่องที่ออก (IP)', zone: 'ตามโซน', forced: 'เครื่องที่กำหนดใน .env', main: 'เครื่องหลัก', none: 'ไม่พิมพ์ (ไม่มีเครื่อง)' }
async function loadRouted () { try { hisRouted.value = await api.hisRouting() } catch { /* shown only to staff who may see it */ } }
async function load (keepRoutes = false) {
  loadRouted()
  try {
    const v = await api.printing()
    view.value = v
    if (!keepRoutes) { apply(v); routes.value = v.routes.map(r => ({ ...r })) }
  } catch (e) { notify('⚠ ' + e.message) }
}

async function run (fn, msg) {
  busy.value = true
  try { apply(await fn()); routes.value = view.value.routes.map(r => ({ ...r })); if (msg) notify(msg) } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

const addPrinter = () => run(() => api.savePrinter(form.value.id.trim().toLowerCase(), form.value), 'บันทึกเครื่องพิมพ์แล้ว').then(() => (form.value = { id: '', name: '', location: '' }))
// (a new printer starts "by hand": choose its zone / group and switch on automatic on its own print page)
const setPaper = (p, w, h) => run(() => api.savePrinter(p.id, { ...p, paperW: Number(w) || 80, paperH: Number(h) || 0 }), 'บันทึกขนาดกระดาษแล้ว')
const PAPERS = [[50, 50], [58, 0], [80, 0], [80, 80]]
const paperText = (w, h) => `${w} x ${h ? h : 'ยาวตามเนื้อหา'} มม.`
const setCopiesReg = (p, copiesReg) => run(() => api.savePrinter(p.id, { ...p, copiesReg: Number(copiesReg) }), 'บันทึกจำนวนใบคิวลงทะเบียนแล้ว')
const setPerSheet = (p, n) => run(() => api.savePrinter(p.id, { ...p, perSheet: Number(n) }), 'บันทึกจำนวนใบต่อแผ่นแล้ว')
const setCopies = (p, copies) => run(() => api.savePrinter(p.id, { ...p, copies: Number(copies) }), 'บันทึกจำนวนใบแล้ว')
const saveSlip = (p, slip, paper) => run(() => api.savePrinter(p.id, { ...p, ...paper, slip }), 'บันทึกหน้าตาใบคิวแล้ว')
// the guide slip ("ใบนำทาง"): what the printer prints for a queue, and the guide's own layout / paper
const SLIP_MODES = [['queue', 'ใบคิวอย่างเดียว'], ['guide', 'ใบนำทางอย่างเดียว'], ['both', 'ใบนำทาง แล้วตามด้วยใบคิว']]
const setSlipMode = (p, slipMode) => run(() => api.savePrinter(p.id, { ...p, slipMode }), 'บันทึกการพิมพ์ใบนำทางแล้ว')
const setGuideOwn = (p, guideOwn) => run(() => api.savePrinter(p.id, { ...p, guideOwn }), guideOwn ? 'ตั้งให้ใบนำทางออกอีกเครื่องแล้ว' : 'ใบนำทางกลับไปออกเครื่องเดียวกับใบคิวแล้ว')
const saveGuide = (p, guide, paper) => run(() => api.savePrinter(p.id, { ...p, guide, guideW: paper.paperW, guideH: paper.paperH }), 'บันทึกหน้าตาใบนำทางแล้ว')
const saveGuideAll = (guide, paper) => run(async () => { let v; for (const p of view.value.printers) v = await api.savePrinter(p.id, { ...p, guide, guideW: paper.paperW, guideH: paper.paperH }); return v || view.value }, 'ใช้ใบนำทางแบบนี้กับทุกเครื่องพิมพ์แล้ว')
const saveSlipAll = (slip, paper) => run(async () => { let v; for (const p of view.value.printers) v = await api.savePrinter(p.id, { ...p, ...paper, slip }); return v || view.value }, 'ใช้แบบนี้กับทุกเครื่องพิมพ์แล้ว')
const toggle = (p) => run(() => api.savePrinter(p.id, { ...p, enabled: !p.enabled }))
const remove = async (p) => await askConfirm(`ลบเครื่องพิมพ์ "${p.name}"?`) && run(() => api.removePrinter(p.id), 'ลบแล้ว')
const zones = ref([]) // exam zones (A, B, C…): tickets issued from the HIS print at the printer set for their zone
const zonePrinters = ref({}) // zone id -> printer id ('' = the main printer)
// a zone's value: a printer id, or { queue, guide } when the guide slip has a printer of its own
const zoneQueue = (z) => { const v = zonePrinters.value[z.id]; return (typeof v === 'object' && v ? v.queue : v) || undefined }
const zoneGuide = (z) => { const v = zonePrinters.value[z.id]; return (typeof v === 'object' && v ? v.guide : '') || '' }
function setZonePrinter (z, kind, id) {
  const queue = kind === 'queue' ? id || '' : zoneQueue(z) || ''
  const guide = kind === 'guide' ? id || '' : zoneGuide(z)
  if (!queue && !guide) delete zonePrinters.value[z.id]
  else zonePrinters.value[z.id] = guide && guide !== queue ? { queue, guide } : queue
}
const saveRouting = () => run(() => api.saveRouting({ defaultPrinterId: defaultId.value, routes: routes.value, zonePrinters: zonePrinters.value }), 'บันทึกการกำหนดเส้นทางแล้ว')
const addRoute = (ip = '') => routes.value.push({ ip, printerId: defaultId.value || view.value.printers[0]?.id || '' })
const doReprint = () => run(() => api.reprint(reprint.value.number.trim().toUpperCase(), reprint.value.printerId), 'ส่งงานพิมพ์ซ้ำแล้ว').then(() => (reprint.value.number = ''))

const printerName = (id) => view.value.printers.find(p => p.id === id)?.name || id
const hms = (t) => (t ? new Date(t).toLocaleTimeString('th-TH', { hour12: false }) : '')
const STATUS = { pending: { label: 'รอพิมพ์', tone: 'muted' }, claimed: { label: 'กำลังพิมพ์', tone: 'accent' }, done: { label: 'พิมพ์แล้ว', tone: 'ok' }, failed: { label: 'ล้มเหลว', tone: 'warn' } }
const REASON = { new: 'บัตรใหม่', reprint: 'พิมพ์ซ้ำ' }

onMounted(async () => {
  loadMe()
  load()
  api.whoami().then(r => (myIp.value = r.ip)).catch(() => {})
  api.media().then(m => (org.value = { th: m.orgName || '', en: m.orgNameEn || '', logo: m.logoUrl ? serverUrl(m.logoUrl) : '' })).catch(() => {})
  api.queueRouting().then(r => (zones.value = r.zones.filter(z => z.kind !== 'reg' && z.id))).catch(() => {})
  socket.emit('staff:join', staffKey())
  socket.on('printing:update', () => load(true))
  timer = setInterval(() => load(true), 5000) // jobs created by the kiosk are not pushed to this page
})
onUnmounted(() => { clearInterval(timer); socket.off('printing:update') })
</script>

<template>
  <SettingsFrame>
    <template #lead>กำหนดว่าตู้กดบัตร (ตาม IP) พิมพ์ที่เครื่องพิมพ์ไหน แต่ละเครื่องพิมพ์ต้องมีเครื่องคอมพิวเตอร์ข้างเครื่องพิมพ์เปิดหน้าของมันทิ้งไว้</template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link>จึงจะแก้ไขได้</p>

    <nav class="stabs" role="tablist">
      <button v-for="t in TABS" :key="t.id" type="button" role="tab" :aria-selected="tab === t.id" :class="{ on: tab === t.id }" @click="pick = t.id">{{ t.label }}</button>
    </nav>

    <section v-show="tab === 'printers'" v-if="canManage" class="glass card">
      <div class="section-title">🖨 เครื่องพิมพ์</div>
      <p v-if="!view.printers.length" class="muted">ยังไม่มีเครื่องพิมพ์ — เพิ่มด้านล่าง</p>
      <ul class="printers">
        <li v-for="p in view.printers" :key="p.id" :class="{ off: !p.enabled }">
          <div class="phead">
          <span class="live-dot" :class="{ off: !p.online }" :title="p.online ? 'เครื่องข้างเครื่องพิมพ์เปิดหน้า agent อยู่' : 'ยังไม่มีเครื่องเปิดหน้า agent'"></span>
          <span class="info"><b>{{ p.name }}</b> <span class="muted">{{ p.location }}</span>
            <small class="mono muted">หน้า agent: /printer/{{ p.id }} · {{ p.online ? 'ออนไลน์' : 'ออฟไลน์' }}</small>
            <small v-if="p.agent" class="agentv" :class="p.agent.current ? 'ok' : 'old'">โปรแกรมพิมพ์ {{ p.agent.version ? 'เวอร์ชัน ' + p.agent.version : 'รุ่นเก่า (ก่อนมีเลขเวอร์ชัน)' }} · {{ p.agent.current ? 'ล่าสุดแล้ว' : 'ยังไม่อัปเดต' + (view.agentLatest ? ' (ล่าสุด ' + view.agentLatest + ')' : '') }}</small>
          </span>
          <div class="pact">
            <a :href="appUrl('printer', `/printer/${p.id}`)" class="btn ghost sm" target="_blank">เปิดหน้า agent</a>
            <button class="btn sm" :disabled="busy" @click="toggle(p)">{{ p.enabled ? 'ปิดใช้งาน' : 'เปิดใช้งาน' }}</button>
            <button class="btn ghost sm" :disabled="busy" title="ลบเครื่องพิมพ์" aria-label="ลบเครื่องพิมพ์" @click="remove(p)">🗑</button>
          </div>
          </div>
          <div class="pgrid">
          <label class="copies">ขนาดกระดาษคิว (กว้าง x สูง)
            <select class="input" :value="(p.paperW || 80) + 'x' + (p.paperH || 0)" :disabled="busy || !authed" @change="e => { const [w, h] = e.target.value.split('x'); setPaper(p, w, h) }">
              <option v-for="s in PAPERS" :key="s.join('x')" :value="s.join('x')">{{ paperText(s[0], s[1]) }}</option>
              <option v-if="!PAPERS.some(s => s[0] === (p.paperW || 80) && s[1] === (p.paperH || 0))" :value="(p.paperW || 80) + 'x' + (p.paperH || 0)">{{ paperText(p.paperW || 80, p.paperH || 0) }} (กำหนดเอง)</option>
            </select>
            <span class="custom"><input class="input num" type="number" min="30" max="300" :value="p.paperW || 80" :disabled="busy || !authed" @change="setPaper(p, $event.target.value, p.paperH)" /> x <input class="input num" type="number" min="0" max="600" :value="p.paperH || 0" title="0 = ยาวตามเนื้อหา" :disabled="busy || !authed" @change="setPaper(p, p.paperW, $event.target.value)" /> มม.</span>
          </label>
          <label class="copies">ใบคิวต่อกระดาษ 1 แผ่น
            <select class="input" :value="p.perSheet === 2 ? 2 : 1" :disabled="busy || !authed" @change="setPerSheet(p, $event.target.value)"><option :value="1">1 ใบ</option><option :value="2">2 ใบ (ซ้าย-ขวา หรือ บน-ล่าง)</option></select>
          </label>
          <label class="copies">ออกกี่ใบ/คิวห้องตรวจ
            <select class="input" :value="p.copies || 1" :disabled="busy || !authed" @change="setCopies(p, $event.target.value)"><option v-for="n in 5" :key="n" :value="n">{{ n }} ใบ</option></select>
          </label>
          <label class="copies">ออกกี่ใบ/คิวลงทะเบียน
            <select class="input" :value="p.copiesReg || 1" :disabled="busy || !authed" @change="setCopiesReg(p, $event.target.value)"><option v-for="n in 5" :key="n" :value="n">{{ n }} ใบ</option></select>
          </label>
          <label class="copies">พิมพ์อะไร
            <select class="input" :value="p.slipMode || 'queue'" :disabled="busy || !authed" title="ใบนำทางพิมพ์เฉพาะคิวที่มี HN (ออกจาก HIS) คิวจากตู้ที่ไม่มีข้อมูลผู้ป่วยได้ใบคิวอย่างเดียว" @change="setSlipMode(p, $event.target.value)"><option v-for="m in SLIP_MODES" :key="m[0]" :value="m[0]">{{ m[1] }}</option></select>
          </label>
          </div>
          <div v-if="(p.slipMode || 'queue') !== 'queue'" class="guideown">
            <label class="chk"><input type="checkbox" :checked="p.guideOwn" :disabled="busy || !authed" @change="setGuideOwn(p, $event.target.checked)" /> ใบนำทางออกอีกเครื่องปริ้น (ชื่อ <b class="mono">GUIDE</b> ในเครื่องคอมเดียวกัน) — ใช้เมื่อใบคิวกับใบนำทางเป็นคนละเครื่องหรือคนละขนาดกระดาษ</label>
            <small v-if="p.guideOwn" class="muted" :class="{ bad: !p.guideOnline }">{{ p.guideOnline ? '✓ โปรแกรมพิมพ์ของใบนำทางทำงานอยู่' : '⚠ ยังไม่พบโปรแกรมพิมพ์ของใบนำทาง — ที่เครื่องคอมต้องมีเครื่องปริ้นใน Windows ชื่อ GUIDE และเปิดโปรแกรมพิมพ์เวอร์ชันล่าสุด ใบนำทางจะรอจนกว่าจะพร้อม (ไม่ออกผิดเครื่อง)' }}</small>
          </div>
          <details v-if="(p.slipMode || 'queue') !== 'queue'" class="slipset">
            <summary>📄 ปรับหน้าตาใบนำทาง <span class="muted small">· {{ p.guide ? 'ตั้งไว้แล้ว' : 'ยังไม่ได้บันทึก (ใช้แบบของโรงพยาบาล)' }}</span></summary>
            <SlipEditor guide :printer="p" :busy="busy" :disabled="!authed" :org="org" @save="(s, pp) => saveGuide(p, s, pp)" @save-all="saveGuideAll" />
          </details>
          <details class="slipset">
            <summary>🧾 ปรับหน้าตาใบคิว (ตำแหน่ง ขนาดตัวอักษร คิวอาร์) <span v-if="p.slip?.on" class="muted small">· ใช้แบบที่ตั้งเอง</span></summary>
            <SlipEditor :printer="p" :busy="busy" :disabled="!authed" :org="org" @save="(s, pp) => saveSlip(p, s, pp)" @save-all="saveSlipAll" />
          </details>
        </li>
      </ul>
      <form class="add" @submit.prevent="addPrinter">
        <input class="input mono" v-model="form.id" placeholder="รหัส เช่น front" maxlength="20" required />
        <input class="input" v-model="form.name" placeholder="ชื่อเครื่องพิมพ์" required />
        <input class="input" v-model="form.location" placeholder="ที่ตั้ง (ไม่บังคับ)" />
        <button class="btn primary" :disabled="busy || !authed">+ เพิ่ม</button>
      </form>
    </section>

    <section v-show="tab === 'ip'" v-if="canManage" class="glass card">
      <div class="section-title">🔀 เครื่องไหน (ตาม IP) พิมพ์ที่ไหน</div>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">ใช้กับตู้กดบัตร และกับเครื่องลงทะเบียนใน HIS: คิวที่ออกจากการลงทะเบียนในเครื่องที่มี IP ตรงกับรายการด้านล่าง จะพิมพ์ที่เครื่องพิมพ์ของ IP นั้น (ถ้าไม่ตรงจะพิมพ์ตามโซน / เครื่องหลัก)</p></details>
      <label class="def">เครื่องพิมพ์หลัก (ใช้เมื่อ IP ไม่อยู่ในรายการด้านล่าง)
        <select class="input" v-model="defaultId">
          <option value="">— ไม่พิมพ์ —</option>
          <option v-for="p in view.printers" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </label>
      <div v-for="(r, i) in routes" :key="i" class="route">
        <input class="input mono" v-model="r.ip" placeholder="IP ตู้กดบัตร เช่น 192.168.1.50" />
        <span>→</span>
        <select class="input" v-model="r.printerId">
          <option v-for="p in view.printers" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button class="btn ghost sm" @click="routes.splice(i, 1)">✕</button>
      </div>
      <div v-if="zones.length" class="zoneprint">
        <div class="section-title">🏥 คิวจาก HIS พิมพ์ที่เครื่องไหน (แยกตามโซน)</div>
        <div v-for="z in zones" :key="z.id" class="route zrow">
          <b class="zname">{{ z.name || z.id }}</b>
          <label>ใบคิว →
            <select class="input" :value="zoneQueue(z)" @change="setZonePrinter(z, 'queue', $event.target.value)">
              <option value="">เครื่องพิมพ์หลัก{{ defaultId ? ' (' + printerName(defaultId) + ')' : ' (ยังไม่ได้ตั้ง)' }}</option>
              <option v-for="p in view.printers" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>
          <label>ใบนำทาง →
            <select class="input" :value="zoneGuide(z)" @change="setZonePrinter(z, 'guide', $event.target.value)">
              <option value="">เครื่องเดียวกับใบคิว (ตามที่ตั้งของเครื่อง)</option>
              <option v-for="p in view.printers" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>
        </div>
      </div>
      <div class="row">
        <button class="btn" :disabled="!view.printers.length" @click="addRoute()">+ เพิ่ม IP</button>
        <button v-if="myIp" class="btn" :disabled="!view.printers.length" @click="addRoute(myIp)">+ ใช้ IP เครื่องนี้ ({{ myIp }})</button>
        <button class="btn primary" :disabled="busy || !authed" @click="saveRouting">💾 บันทึก</button>
      </div>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">เปิดหน้านี้จากตู้กดบัตรแล้วกด "ใช้ IP เครื่องนี้" จะได้ IP ที่ถูกต้อง · เฉพาะบัตรที่กดจากตู้ (<span class="mono">/kiosk</span>) เท่านั้นที่พิมพ์ ผู้ป่วยรับคิวออนไลน์จากมือถือไม่พิมพ์</p></details>
    </section>

    <section v-show="tab === 'reprint'" class="glass card">
      <div class="section-title">🔁 พิมพ์ซ้ำ</div>
      <form class="add" @submit.prevent="doReprint">
        <input class="input mono" v-model="reprint.number" placeholder="หมายเลขคิว เช่น A012" style="text-transform:uppercase" required />
        <select class="input" v-model="reprint.printerId">
          <option v-for="p in view.printers" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button class="btn primary" :disabled="busy || !authed || !reprint.printerId">พิมพ์ซ้ำ</button>
      </form>
    </section>

    <section v-show="tab === 'his'" class="glass card">
      <div class="section-title">🏥 คิวจาก HIS วันนี้ — เครื่องไหนออก พิมพ์ที่ไหน <small class="muted">({{ hisToday.length }} คิว)</small></div>
      <p v-if="hisRouted.routeIpError" class="warn small">อ่าน IP เครื่องจาก HIS ไม่ได้: {{ hisRouted.routeIpError }}</p>
      <table>
        <thead><tr><th>เวลา</th><th>คิว</th><th>ออกจาก</th><th>Station</th><th>โซน</th><th>ผู้ใช้ HIS</th><th>IP เครื่องที่ออก</th><th>พิมพ์ที่</th><th>เลือกเพราะ</th></tr></thead>
        <tbody>
          <tr v-for="(r, i) in hisToday" :key="i">
            <td class="mono">{{ hms(r.at) }}</td>
            <td class="mono"><b>{{ r.number }}</b></td>
            <td>{{ r.trigger || '-' }}</td>
            <td class="mono">{{ r.station || '-' }}</td>
            <td>{{ r.zone || '-' }}</td>
            <td class="mono">{{ r.uid || '-' }}</td>
            <td class="mono"><span v-if="r.ip">{{ r.ip }}</span><span v-else class="muted">ไม่พบ IP</span></td>
            <td>{{ r.printerName || '-' }}</td>
            <td class="muted">{{ VIA[r.via] || r.via }}</td>
          </tr>
          <tr v-if="!hisToday.length"><td colspan="9" class="muted">วันนี้ยังไม่มีคิวจาก HIS (เก็บไว้ตั้งแต่เปิดเซิร์ฟเวอร์ครั้งล่าสุด)</td></tr>
        </tbody>
      </table>
      <details class="help"><summary>💡 วิธีใช้ / คำอธิบาย</summary><p class="muted hint">ถ้า "ไม่พบ IP": HIS ยังไม่มีเหตุการณ์ของผู้ทำรายการ หรือผู้ใช้คนนั้นไม่มี session ใน WskInf ก่อนเวลานั้น · ถ้ามี IP แต่ "เลือกเพราะ" ไม่ใช่ "ตามเครื่องที่ออก" แปลว่า IP นั้นยังไม่อยู่ในตาราง "เครื่องไหน (ตาม IP) พิมพ์ที่ไหน" ด้านบน</p></details>
    </section>

    <section v-show="tab === 'jobs'" class="glass card">
      <div class="section-title">📋 งานพิมพ์วันนี้ <small class="muted">({{ jobsToday.length }} งาน)</small></div>
      <table>
        <thead><tr><th>เวลา</th><th>คิว</th><th>เครื่องพิมพ์</th><th>ประเภท</th><th>สถานะ</th><th>หมายเหตุ</th></tr></thead>
        <tbody>
          <tr v-for="j in jobsToday" :key="j.id">
            <td class="mono">{{ hms(j.createdAt) }}</td>
            <td class="mono"><b>{{ j.number }}</b></td>
            <td>{{ printerName(j.printerId) }}</td>
            <td>{{ REASON[j.reason] || j.reason }}</td>
            <td><span class="chip" :class="STATUS[j.status]?.tone">{{ STATUS[j.status]?.label || j.status }}</span></td>
            <td class="muted">{{ j.error }}</td>
          </tr>
          <tr v-if="!jobsToday.length"><td colspan="6" class="muted">วันนี้ยังไม่มีงานพิมพ์</td></tr>
        </tbody>
      </table>
    </section>

    <transition name="fade"><div v-if="toast" class="toast">{{ toast }}</div></transition>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
/* tabs: one quiet row, the open one underlined in the accent (the same as กลุ่ม โซน และช่อง) */
.stabs { display: flex; gap: 2px; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 18px; }
.stabs button { font: inherit; font-size: 15px; background: none; border: 0; border-bottom: 3px solid transparent; margin-bottom: -1px; color: var(--muted); padding: 0 16px; min-height: 44px; cursor: pointer; }
.stabs button:hover { color: var(--text); }
.stabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.card { padding: 20px; margin-bottom: 16px; display: flex; flex-direction: column; gap: 12px; }
.card p { margin: 0; }
.printers { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.printers li { display: flex; flex-direction: column; gap: 14px; padding: 14px 16px; border-radius: 12px; border: 1px solid var(--line); background: var(--tint); }
.phead { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.pact { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.pgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px 16px; align-items: start; }
.pgrid .input { width: 100%; }
.printers li.off { opacity: .55; }
.slipset { border-top: 1px solid var(--line); padding-top: 10px; }
.slipset summary { cursor: pointer; font-size: 14px; }
.slipset[open] summary { margin-bottom: 10px; }
.info { flex: 1; display: flex; flex-direction: column; gap: 2px; min-width: 200px; }
.info small { font-size: 12px; }
.custom { display: flex; align-items: center; gap: 4px; }
.custom .num { width: 64px; }
.copies { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
.add { display: flex; gap: 8px; flex-wrap: wrap; }
.add .input { flex: 1; min-width: 150px; }
.def { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); max-width: 420px; }
.route { display: flex; gap: 8px; align-items: center; }
.route .input { flex: 1; }
.zoneprint { display: flex; flex-direction: column; gap: 8px; margin-top: 6px; }
.zname { min-width: 90px; }
.zrow { flex-wrap: wrap; }
.zrow label { display: flex; align-items: center; gap: 6px; flex: 1 1 260px; font-size: 13px; color: var(--muted); }
.row { display: flex; gap: 10px; flex-wrap: wrap; }
.hint { font-size: 13px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; color: var(--muted); font-weight: 500; padding: 8px 10px; border-bottom: 1px solid var(--line-strong); }
td { padding: 7px 10px; border-bottom: 1px solid var(--line); }
.help { margin-top: 4px; }
.help > summary { cursor: pointer; font-size: 13px; color: var(--muted); user-select: none; }
.help > .hint { margin-top: 6px; }
.agentv { display: block; font-size: 12.5px; margin-top: 2px; }
.agentv.ok { color: var(--ok, #15803d); }
.agentv.old { color: var(--warn, #b45309); font-weight: 600; }
.guideown { display: flex; flex-direction: column; gap: 4px; margin: 2px 0 6px; }
.guideown .bad { color: var(--warn, #f59e0b); }
</style>
