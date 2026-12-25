<script setup>
// Three pages on the printers:
//   /staff/printers         the machines: is the program next to each one running, paper, how many slips (used at once)
//   /staff/printers/slips   what the slips look like (one printer at a time, with a preview)
//   /staff/printers/today   print a slip again, today's print jobs, and which printer today's HIS queues went to and why
// Which printer prints a queue is on a page of its own: StaffPrintRules.vue.
import SettingsFrame from '../components/SettingsFrame.vue'
import SlipEditor from '../components/SlipEditor.vue'
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { askConfirm } from '../confirm.js'
import { api, socket, staffKey, can, loadMe } from '../api.js'
import { appUrl, serverUrl } from '../config.js'
import { todo } from '../settingsMenu.js'
import { notify } from '../toast.js'

const route = useRoute()
const sec = computed(() => route.params.sec || 'machines')
const canManage = computed(() => can('master.manage'))
const org = ref({ th: '', en: '' }) // the hospital's name at the top of the slip (the preview shows it)
const view = ref({ printers: [], defaultPrinterId: null, routes: [], jobs: [] })
const loaded = ref(false)
const err = ref('')
const busy = ref(false)
const authed = !!staffKey()
let timer

function take (v) {
  view.value = v
  loaded.value = true
  todo.printers = v.printers.filter(p => p.enabled && !p.online).length
  if (!reprint.value.printerId) reprint.value.printerId = v.defaultPrinterId || v.printers[0]?.id || ''
  if (!v.printers.some(p => p.id === slipOf.value)) slipOf.value = v.printers[0]?.id || ''
}
async function load () {
  try { take(await api.printing()); err.value = '' } catch (e) { err.value = e.message }
  if (sec.value === 'today') loadRouted()
}
async function run (fn, msg, undo) {
  busy.value = true
  try { take(await fn()); if (msg) notify(msg, undo); return true } catch (e) { notify('⚠ ' + e.message); return false } finally { busy.value = false }
}

// ---- the machines
const form = ref({ id: '', name: '', location: '' })
const addPrinter = async () => { if (await run(() => api.savePrinter(form.value.id.trim().toLowerCase(), form.value), 'เพิ่มเครื่องพิมพ์แล้ว เปิดหน้าโปรแกรมที่เครื่องนั้นแล้วเลือกพิมพ์อัตโนมัติ')) form.value = { id: '', name: '', location: '' } }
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
const toggle = async (p) => {
  if (p.enabled && !await askConfirm(`ปิดใช้งาน ${p.name}?\nบัตรคิวจะไม่พิมพ์ที่เครื่องนี้ทันที จนกว่าจะเปิดใหม่`, { ok: 'ปิดใช้งาน', danger: true })) return
  run(() => api.savePrinter(p.id, { ...p, enabled: !p.enabled }), `${p.name}: ${p.enabled ? 'ปิด' : 'เปิด'}ใช้งานแล้ว`)
}
const remove = async (p) => await askConfirm(`ลบเครื่องพิมพ์ "${p.name}"?\nกติกาที่ใช้เครื่องนี้จะถูกเอาออกด้วย`) && run(() => api.removePrinter(p.id), 'ลบแล้ว')

// ---- the slips: one printer at a time; an editor that was opened stays, so what is being edited is kept when another printer is looked at
const slipOf = ref('')
const slipSeen = ref(new Set())
watch([slipOf, sec], () => { if (sec.value === 'slips' && slipOf.value) slipSeen.value = new Set([...slipSeen.value, slipOf.value]) }, { immediate: true })

// ---- today
const reprint = ref({ number: '', printerId: '' })
const doReprint = async () => { const n = reprint.value.number.trim().toUpperCase(); if (await run(() => api.reprint(n, reprint.value.printerId), `ส่ง ${n} ไปพิมพ์แล้ว`)) reprint.value.number = '' }
const bkkDay = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' }) // both lists show today only
const isToday = (ms) => bkkDay(ms) === bkkDay(Date.now())
const jobs = computed(() => (view.value.jobs || []).filter(j => isToday(j.createdAt)).sort((a, b) => b.createdAt - a.createdAt))
const failed = computed(() => jobs.value.filter(j => j.status === 'failed').length)
const routed = ref([]) // the last queues the HIS issued: which computer, which printer, and the rule that chose it
const routedNote = ref('')
const routedError = ref('')
const VIA = { location: 'ตาม Location ของเครื่องที่ผู้ใช้นั่ง (Agent)', user: 'ตามผู้ใช้ HIS ที่ผูกไว้ (ตู้ลงทะเบียน)', station: 'ตามหน่วยงาน (Station) ที่ผูกไว้', ip: 'ตามเครื่องที่ออก (IP)', zone: 'ตามโซน', forced: 'เครื่องที่กำหนดใน .env', main: 'เครื่องหลัก', none: 'ไม่พิมพ์ (ไม่มีเครื่อง)' }
async function loadRouted () { try { const r = await api.hisRouting(); routed.value = (r.routed || []).filter(x => isToday(x.at)); routedNote.value = r.routeIpError || ''; routedError.value = '' } catch (e) { routedError.value = e.message } }
watch(sec, (v) => { if (v === 'today') loadRouted() })
const printerName = (id) => view.value.printers.find(p => p.id === id)?.name || id
const hms = (t) => (t ? new Date(t).toLocaleTimeString('th-TH', { hour12: false }) : '')
const STATUS = { pending: { label: 'รอพิมพ์', tone: 'muted' }, claimed: { label: 'กำลังพิมพ์', tone: 'accent' }, done: { label: 'พิมพ์แล้ว', tone: 'ok' }, failed: { label: 'ล้มเหลว', tone: 'warn' } }
const REASON = { new: 'บัตรใหม่', reprint: 'พิมพ์ซ้ำ', guide: 'ใบนำทาง' }

onMounted(() => {
  loadMe()
  load()
  api.media().then(m => (org.value = { th: m.orgName || '', en: m.orgNameEn || '', logo: m.logoUrl ? serverUrl(m.logoUrl) : '' })).catch(() => {})
  socket.emit('staff:join', staffKey())
  socket.on('printing:update', load)
  timer = setInterval(() => { if (!document.hidden) load() }, 5000) // jobs created by the kiosk are not pushed to this page
})
onUnmounted(() => { clearInterval(timer); socket.off('printing:update', load) })
</script>

<template>
  <SettingsFrame :effect="sec === 'slips' ? 'save' : 'now'">
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>

    <template v-if="sec === 'machines' && canManage">
      <p v-if="loaded && !view.printers.length" class="note">ยังไม่มีเครื่องพิมพ์ เพิ่มเครื่องแรกด้านล่าง</p>
      <section v-for="p in view.printers" :key="p.id" class="glass" :class="{ off: !p.enabled }">
        <div class="phead">
          <div class="info">
            <h2>{{ p.name }}</h2>
            <p><span class="chip" :class="!p.enabled ? '' : p.online ? 'ok' : 'warn'">{{ !p.enabled ? 'ปิดใช้งาน' : p.online ? 'พร้อมพิมพ์' : 'ออฟไลน์' }}</span> <span class="muted">{{ p.location }}</span></p>
            <p v-if="p.enabled && !p.online" class="fact">เปิดโปรแกรมพิมพ์ที่เครื่องคอมข้างเครื่องพิมพ์นี้ บัตรที่ค้างจะพิมพ์ต่อเอง</p>
            <p v-if="p.enabled && p.auto === false" class="fact">ตั้งไว้ไม่ให้พิมพ์เอง เปิดพิมพ์อัตโนมัติได้ที่ "เปิดหน้าโปรแกรม"</p>
            <p v-if="p.agent && !p.agent.current" class="fact">โปรแกรมพิมพ์{{ p.agent.version ? 'เวอร์ชัน ' + p.agent.version : 'รุ่นเก่า' }} ยังไม่อัปเดต{{ view.agentLatest ? ' ล่าสุด ' + view.agentLatest : '' }}</p>
          </div>
          <div class="acts">
            <a :href="appUrl('printer', `/printer/${p.id}`)" class="btn ghost sm" target="_blank" rel="noopener">เปิดหน้าโปรแกรม</a>
            <button type="button" class="btn sm" :disabled="busy" @click="toggle(p)">{{ p.enabled ? 'ปิดใช้งาน' : 'เปิดใช้งาน' }}</button>
            <button type="button" class="btn ghost sm" :disabled="busy" :aria-label="'ลบ ' + p.name" @click="remove(p)">ลบ</button>
          </div>
        </div>
        <details class="more">
          <summary>กระดาษและจำนวนใบ <span class="muted">{{ paperText(p.paperW || 80, p.paperH || 0) }} · ห้องตรวจ {{ p.copies || 1 }} ใบ · ลงทะเบียน {{ p.copiesReg || 1 }} ใบ</span></summary>
          <div class="pgrid">
          <label class="copies">ขนาดกระดาษคิว (กว้าง x สูง)
            <select class="input" :value="(p.paperW || 80) + 'x' + (p.paperH || 0)" :disabled="busy || !authed" @change="e => { const [w, h] = e.target.value.split('x'); setPaper(p, w, h) }">
              <option v-for="s in PAPERS" :key="s.join('x')" :value="s.join('x')">{{ paperText(s[0], s[1]) }}</option>
              <option v-if="!PAPERS.some(s => s[0] === (p.paperW || 80) && s[1] === (p.paperH || 0))" :value="(p.paperW || 80) + 'x' + (p.paperH || 0)">{{ paperText(p.paperW || 80, p.paperH || 0) }} (กำหนดเอง)</option>
            </select>
            <span class="custom"><input class="input num" type="number" min="30" max="300" aria-label="กว้าง (มม.)" :value="p.paperW || 80" :disabled="busy || !authed" @change="setPaper(p, $event.target.value, p.paperH)" /> x <input class="input num" type="number" min="0" max="600" :value="p.paperH || 0" aria-label="สูง (มม.) 0 คือยาวตามเนื้อหา" title="0 = ยาวตามเนื้อหา" :disabled="busy || !authed" @change="setPaper(p, p.paperW, $event.target.value)" /> มม.</span>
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
        </details>
      </section>
      <section v-if="loaded" class="glass">
        <h2>เพิ่มเครื่องพิมพ์</h2>
        <form class="add" @submit.prevent="addPrinter">
          <label>รหัส <input class="input mono" v-model="form.id" placeholder="เช่น front" maxlength="20" pattern="[A-Za-z0-9\-]+" title="a-z 0-9 และ -" required /></label>
          <label>ชื่อ <input class="input" v-model="form.name" placeholder="เช่น เคาน์เตอร์ ชั้น 1" required /></label>
          <label>ที่ตั้ง <input class="input" v-model="form.location" placeholder="ไม่บังคับ" /></label>
          <button class="btn" :disabled="busy || !authed">เพิ่มเครื่องพิมพ์</button>
        </form>
      </section>
    </template>

    <!-- the editors stay while another of the three pages is open: what is being edited is kept -->
    <div v-if="canManage && slipSeen.size" v-show="sec === 'slips'">
      <div class="pickp" role="group" aria-label="เครื่องพิมพ์"><button v-for="p in view.printers" :key="p.id" type="button" :aria-pressed="slipOf === p.id" @click="slipOf = p.id">{{ p.name }}</button></div>
      <template v-for="p in view.printers" :key="p.id">
        <div v-if="slipSeen.has(p.id)" v-show="slipOf === p.id">
          <section v-if="(p.slipMode || 'queue') !== 'guide'" class="glass slip">
            <h2>บัตรคิว</h2>
            <SlipEditor :printer="p" :busy="busy" :disabled="!authed" :org="org" :saver="(l, pp) => saveSlip(p, l, pp)" :saver-all="saveSlipAll" />
          </section>
          <section v-if="(p.slipMode || 'queue') !== 'queue'" class="glass slip">
            <h2>ใบนำทาง</h2>
            <SlipEditor guide :printer="p" :busy="busy" :disabled="!authed" :org="org" :saver="(l, pp) => saveGuide(p, l, pp)" :saver-all="saveGuideAll" />
          </section>
          <p v-else class="hint">เครื่องนี้พิมพ์บัตรคิวอย่างเดียว เปิดใบนำทางได้ที่หน้า <router-link to="/staff/printers">เครื่องพิมพ์</router-link> ช่อง "พิมพ์อะไร"</p>
        </div>
      </template>
    </div>
    <p v-if="sec === 'slips' && loaded && !view.printers.length" class="note">ยังไม่มีเครื่องพิมพ์ เพิ่มที่หน้า <router-link to="/staff/printers">เครื่องพิมพ์</router-link></p>

    <template v-if="sec === 'today'">
      <section class="glass">
        <h2>พิมพ์ซ้ำ</h2>
        <form class="add" @submit.prevent="doReprint">
          <label>หมายเลขคิว <input class="input mono up" v-model="reprint.number" placeholder="เช่น A012" required /></label>
          <label>พิมพ์ที่ <select class="input" v-model="reprint.printerId"><option v-for="p in view.printers" :key="p.id" :value="p.id">{{ p.name }}{{ p.online ? '' : ' (ออฟไลน์)' }}</option></select></label>
          <button class="btn primary" :disabled="busy || !authed || !reprint.printerId">พิมพ์ซ้ำ</button>
        </form>
      </section>
      <section class="glass">
        <h2>งานพิมพ์วันนี้ {{ jobs.length }} ใบ<span v-if="failed" class="bad"> พิมพ์ไม่ออก {{ failed }} ใบ</span></h2>
        <div v-if="jobs.length" class="scroll tall">
          <table>
            <thead><tr><th>เวลา</th><th>คิว</th><th>เครื่องพิมพ์</th><th>ประเภท</th><th>สถานะ</th></tr></thead>
            <tbody><tr v-for="j in jobs" :key="j.id"><td class="mono">{{ hms(j.createdAt) }}</td><td class="mono"><b>{{ j.number }}</b></td><td>{{ printerName(j.printerId) }}</td><td>{{ REASON[j.reason] || j.reason }}</td><td><span class="chip" :class="STATUS[j.status]?.tone">{{ STATUS[j.status]?.label || j.status }}</span> <span class="muted">{{ j.error }}</span></td></tr></tbody>
          </table>
        </div>
        <p v-else class="hint">วันนี้ยังไม่มีงานพิมพ์</p>
      </section>
      <section class="glass">
        <h2>คิวจาก HIS วันนี้พิมพ์ที่ไหน เพราะอะไร</h2>
        <p v-if="routedError" class="warn" role="alert">โหลดรายการไม่ได้: {{ routedError }}</p>
        <p v-if="routedNote" class="warn">อ่าน IP ของเครื่องจาก HIS ไม่ได้: {{ routedNote }}</p>
        <div v-if="routed.length" class="scroll tall">
          <table>
            <thead><tr><th>เวลา</th><th>คิว</th><th>ออกจาก</th><th>หน่วยงาน</th><th>โซน</th><th>ผู้ใช้ HIS</th><th>IP</th><th>พิมพ์ที่</th><th>เลือกเพราะ</th></tr></thead>
            <tbody><tr v-for="(r, i) in routed" :key="i"><td class="mono">{{ hms(r.at) }}</td><td class="mono"><b>{{ r.number }}</b></td><td>{{ r.trigger }}</td><td class="mono">{{ r.station }}</td><td>{{ r.zone }}</td><td class="mono">{{ r.uid }}</td><td class="mono">{{ r.ip || 'ไม่พบ' }}</td><td>{{ r.printerName || 'ไม่ได้พิมพ์' }}</td><td class="muted">{{ VIA[r.via] || r.via }}</td></tr></tbody>
          </table>
        </div>
        <p v-else-if="!routedError" class="hint">ยังไม่มีคิวจาก HIS ตั้งแต่เปิดเซิร์ฟเวอร์ครั้งล่าสุด</p>
        <p v-if="canManage" class="hint">พิมพ์ผิดเครื่อง แก้ที่หน้า <router-link to="/staff/print-rules">บัตรพิมพ์ที่ไหน</router-link></p>
      </section>
    </template>
  </SettingsFrame>
</template>

<style scoped>
.warn, .bad { color: var(--danger); } .chip.warn { color: var(--warn); }
h2 { margin: 0 0 10px; font-size: 17px; line-height: 1.4; }
.off > :not(.phead) { opacity: .6; }
.phead { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; } .info { flex: 1 1 260px; } .info h2 { margin-bottom: 4px; } .info p { margin: 0; } .fact { margin-top: 6px !important; font-size: 14px; color: var(--muted); }
.acts { display: flex; flex-wrap: wrap; gap: 8px; }
.more { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line); } .more > summary { min-height: 30px; cursor: pointer; font-weight: 600; font-size: 14.5px; } .more > summary .muted { font-weight: 400; margin-left: 6px; }
.pgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px 16px; align-items: start; margin-top: 10px; } .pgrid .input { width: 100%; }
.copies { display: flex; flex-direction: column; gap: 6px; font-size: 13.5px; color: var(--muted); } .copies .input { color: var(--text); }
.custom { display: flex; align-items: center; gap: 6px; } .custom .num { width: 84px; }
.guideown { display: flex; flex-direction: column; gap: 4px; margin-top: 12px; font-size: 14.5px; } .guideown .bad { color: var(--warn); }
.pickp { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; } .pickp button { min-height: 42px; padding: 0 14px; border: 1.5px solid var(--line-strong); border-radius: 10px; background: var(--panel-solid); color: var(--text); font: inherit; font-size: 14.5px; cursor: pointer; } .pickp button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 600; }
.slip { padding: 18px 20px; margin-bottom: 16px; border-radius: 14px; }
.add { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; } .add label { display: grid; gap: 4px; flex: 1 1 180px; font-size: 13.5px; color: var(--muted); } .add .input { width: 100%; min-width: 0; color: var(--text); } .up { text-transform: uppercase; } .up::placeholder { text-transform: none; }
.tall { max-height: 52vh; overflow-y: auto; } table { width: 100%; border-collapse: collapse; } th { position: sticky; top: 0; padding: 7px 10px; background: var(--panel-solid); text-align: left; font-size: 13.5px; font-weight: 600; color: var(--muted); white-space: nowrap; } td { padding: 7px 10px; border-top: 1px solid var(--line); white-space: nowrap; }
.hint { margin: 10px 0 0; font-size: 14px; color: var(--muted); }
</style>
