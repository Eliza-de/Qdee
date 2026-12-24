<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import QRCode from 'qrcode'
import { api, socket } from '../api.js'
import { appUrl, serverUrl } from '../config.js'

// Registration kiosk: the patient taps once and gets a registration number (a queue of its own, apart from the exam rooms).
// Which exam room and doctor come later, from the registration in the hospital system.
const REG = 'REG'
const reg = ref(null)
const priorities = ref({})
const media = ref({ orgName: '', orgNameEn: '', logoUrl: null })
const ticket = ref(null)
const qr = ref('')
const busy = ref(false)
const ready = ref(true) // the printer of this kiosk is ready (no number is issued otherwise)
const notReady = ref('')
const printing = ref(false) // the slip of the ticket on screen is still being printed: the next ticket (and "done") wait for it
const err = ref('')
const now = ref(new Date())
let resetTimer, clock

const load = async () => { reg.value = (await api.departments()).find(d => d.id === REG) || null }
// medical records on every floor: each floor has its own zone (own letter); a kiosk is opened for one floor with /kiosk?zone=<code>, or the patient picks the floor
const floors = ref([])
// this kiosk remembers its floor and its lock on this device: opened again, it is the same floor; locked = the floor cannot be changed until it is unlocked
const PREFS_KEY = 'kioskPrefs'
const readPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') } catch { return {} } }
const prefs0 = readPrefs()
const locked = ref(!!prefs0.locked && !!prefs0.zone)
const zoneId = ref((locked.value ? prefs0.zone : new URLSearchParams(location.search).get('zone')?.toUpperCase() || prefs0.zone) || '')
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ zone: zoneId.value, locked: locked.value })) } catch { /* the choice just is not remembered */ } }
function toggleLock () { if (!locked.value && !zoneId.value && floors.value.length) return; locked.value = !locked.value; savePrefs() }
const floor = computed(() => floors.value.find(z => z.id === zoneId.value) || null)
const needFloor = computed(() => floors.value.length > 0 && !floor.value)
const waitingHere = computed(() => (floor.value ? reg.value?.waitingByZone?.[floor.value.id] || 0 : reg.value?.waiting || 0))
function pickFloor (z) { if (locked.value) return; zoneId.value = z.id; savePrefs(); try { history.replaceState(null, '', `${location.pathname}?zone=${z.id}`) } catch { /* the address stays as it is */ } }
function otherFloor () { if (locked.value) return; zoneId.value = ''; savePrefs(); try { history.replaceState(null, '', location.pathname) } catch { /* the address stays as it is */ } }
const loadFloors = async () => { try { floors.value = (await api.queueRouting()).zones.filter(z => z.kind === 'reg') } catch { floors.value = [] } }
const PRIO_EN = { elderly: 'Senior / Disabled / Pregnant / Wheelchair', appointment: 'Appointment' }
const others = computed(() => Object.entries(priorities.value).filter(([k]) => !['normal', 'emergency'].includes(k)))

async function checkReady () {
  try { const r = await api.kioskReady(zoneId.value); ready.value = r.ready; notReady.value = r.reason || '' } catch { /* the server cannot be reached: the tap itself reports it */ }
}
let readyTimer
onMounted(async () => {
  checkReady(); readyTimer = setInterval(checkReady, 4000)
  load()
  loadFloors()
  api.media().then(m => { media.value = { orgName: m.orgName || '', orgNameEn: m.orgNameEn || '', logoUrl: serverUrl(m.logoUrl) } }).catch(() => {})
  priorities.value = await api.priorities()
  socket.on('queue:update', load)
  socket.on('departments:update', load)
  socket.on('departments:update', loadFloors)
  clock = setInterval(() => (now.value = new Date()), 1000)
})
onUnmounted(() => { clearInterval(readyTimer); socket.off('queue:update', load); socket.off('departments:update', load); socket.off('departments:update', loadFloors); clearInterval(clock); clearTimeout(resetTimer) })

// one tap = one number (the button stays locked until the ticket is on screen, so a second tap cannot make a second number)
async function take (priority = 'normal') {
  if (busy.value || ticket.value || !reg.value || needFloor.value || !ready.value) return
  busy.value = true
  err.value = ''
  try {
    ticket.value = await api.createTicket({ departmentId: REG, priority, source: 'kiosk', ...(floor.value ? { zone: floor.value.id } : {}) })
    const hosp = (await api.hospital().catch(() => ({ code: '' }))).code // the hospital code in the link: the online site tells hospitals apart by it
    qr.value = await QRCode.toDataURL(appUrl('patient', `/track/${hosp ? hosp + '/' : ''}${ticket.value.code}`), { margin: 1, width: 240, color: { dark: '#04101c', light: '#ffffff' } })
    clearTimeout(resetTimer)
    resetTimer = setTimeout(reset, 20000) // back to the start screen by itself
    watchPrint(ticket.value.print?.jobId)
  } catch (e) { err.value = e.message || 'ออกบัตรคิวไม่สำเร็จ กรุณาลองใหม่หรือติดต่อเจ้าหน้าที่' } finally { busy.value = false }
}
// follow the print job until the paper is out (or 25 s, so a broken printer cannot lock the kiosk), then leave the ticket on screen a few seconds more
async function watchPrint (jobId) {
  if (!jobId) return
  printing.value = true
  const until = Date.now() + 25000
  while (Date.now() < until && ticket.value) {
    try { const s = await api.printJob(jobId); if (s.status === 'done' || s.status === 'failed') break } catch { break }
    await new Promise(r => setTimeout(r, 500))
  }
  printing.value = false
  if (ticket.value) { clearTimeout(resetTimer); resetTimer = setTimeout(reset, 4000) }
}
function reset () { if (printing.value) return; ticket.value = null; qr.value = ''; err.value = '' }
function printTicket () { window.print() }
</script>

<template>
  <main class="kiosk">
    <header class="k-head">
      <h1 class="k-title">ลงทะเบียน<template v-if="floor"> · {{ floor.name }}</template><small class="en-h">Registration</small></h1>
      <div class="org">
        <span class="org-logo">
          <img v-if="media.logoUrl" :src="media.logoUrl" alt="" />
          <svg v-else viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path fill="currentColor" d="M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z"/></svg>
        </span>
        <span class="org-name"><b>{{ media.orgName || 'Qdee' }}</b><small v-if="media.orgNameEn">{{ media.orgNameEn }}</small></span>
      </div>
      <div class="head-r">
        <button v-if="floors.length && floor && !locked && !ticket" type="button" class="ctl" title="เปลี่ยนชั้นของตู้นี้" @click="otherFloor">🔄 เปลี่ยนชั้น</button>
        <button v-if="!needFloor" type="button" class="ctl" :class="{ on: locked }" :title="locked ? 'ล็อกอยู่ — กดเพื่อปลดล็อก (จึงจะเปลี่ยนชั้นได้)' : 'ล็อกชั้นของตู้นี้ (จำค่าไว้)'" @click="toggleLock">{{ locked ? '🔒 ล็อกอยู่' : '🔓 ล็อก' }}</button>
        <div class="clock mono">{{ now.toLocaleTimeString('th-TH') }}</div>
      </div>
    </header>

    <transition name="fade" mode="out-in">
      <section v-if="!ticket && needFloor" key="floor" class="start">
        <p class="floor-q"><b>คุณอยู่ที่ชั้นไหน?</b><span class="en-s">Which floor are you on?</span></p>
        <div class="floors">
          <button v-for="z in floors" :key="z.id" class="floor-btn" @click="pickFloor(z)">{{ z.name }}<small class="mono">{{ z.prefix }}</small></button>
        </div>
      </section>
      <section v-else-if="!ticket" key="start" class="start">
        <p v-if="!ready" class="notready">⚠ {{ notReady }}<span class="en-s">The ticket printer is not ready. Please ask the staff.</span></p>
        <button class="tap" :disabled="busy || !reg || !ready" @click="take('normal')">
          <span class="ring"><span class="ring2"></span><span class="hand">👆</span></span>
          <b>{{ busy ? 'กำลังออกบัตรคิว…' : 'แตะเพื่อรับบัตรคิวลงทะเบียน' }}<span class="en-b">{{ busy ? 'Printing your queue ticket…' : 'Tap to get your registration queue number' }}</span></b>
          <small>{{ busy ? 'กรุณารอสักครู่ ไม่ต้องกดซ้ำ' : 'กดที่นี่เลย' }}<span class="en-s">{{ busy ? 'Please wait, do not tap again' : 'Tap here' }}</span></small>
        </button>
        <p v-if="reg" class="wait"><span>ผู้รอลงทะเบียนขณะนี้<template v-if="floor"> ({{ floor.name }})</template><span class="en-s">Waiting for registration</span></span><b class="mono">{{ waitingHere }}</b><span>คิว<span class="en-s">queues</span></span></p>
        <p v-else class="warn">ระบบลงทะเบียนยังไม่พร้อม กรุณาติดต่อเจ้าหน้าที่<span class="en-s">Registration is not ready. Please ask the staff.</span></p>
        <div v-if="others.length" class="special">
          <span class="muted">สิทธิ์พิเศษ<span class="en-s">Priority</span></span>
          <button v-for="[key, p] in others" :key="key" class="chip-btn" :disabled="busy || !reg || !ready" @click="take(key)">
            {{ { elderly: '♿', appointment: '📅' }[key] || '🎫' }} {{ p.label }}<span v-if="PRIO_EN[key]" class="en-s">{{ PRIO_EN[key] }}</span>
          </button>
        </div>
        <p v-if="err" class="warn">⚠ {{ err }}</p>
      </section>

      <section v-else key="ticket" class="ticket-wrap">
        <div class="ticket" id="print-ticket" :style="{ '--c': ticket.color }">
          <div class="t-top">
            <span class="mono">{{ ((media.orgNameEn || media.orgName) || 'QDEE HOSPITAL').toUpperCase() }}</span>
            <span class="mono">{{ new Date(ticket.createdAt).toLocaleString('th-TH') }}</span>
          </div>
          <div class="t-dept">คิวลงทะเบียน<template v-if="floor"> · {{ floor.name }}</template><small class="t-en">Registration queue</small></div>
          <div class="t-num mono">{{ ticket.number }}</div>
          <div class="t-meta">
            <div><small>คิวก่อนหน้า / Queue ahead</small><b class="mono">{{ ticket.position - 1 }}</b></div>
            <div><small>เวลารอโดยประมาณ / Est. wait</small><b class="mono">~{{ ticket.estimatedWaitMinutes }} นาที / min</b></div>
          </div>
          <p class="t-note">กรุณารอเรียกหมายเลขที่จุดลงทะเบียน<small class="t-en">Please wait for your number to be called at the registration point</small></p>
          <div class="t-qr">
            <img :src="qr" alt="QR ติดตามคิว" />
            <div>
              <b>สแกนเพื่อติดตามคิวบนมือถือ</b>
              <p class="t-en2">Scan to follow your queue on your phone</p>
              <p>รหัสติดตาม / Code <span class="mono code">{{ ticket.code }}</span></p>
            </div>
          </div>
        </div>
        <p v-if="ticket.print" class="printing" :class="{ warn: !ticket.print.online }">
          {{ ticket.print.online ? '🖨 กำลังพิมพ์บัตรคิวที่ ' + ticket.print.printerName : '⚠ เครื่องพิมพ์ ' + ticket.print.printerName + ' ไม่ตอบสนอง กรุณาติดต่อเจ้าหน้าที่ หรือสแกน QR ด้านบน' }}
        </p>
        <div class="t-actions">
          <button class="btn big" @click="printTicket">{{ ticket.print ? '🖨 พิมพ์ที่หน้าจอนี้' : '🖨 พิมพ์บัตรคิว' }}</button>
          <button class="btn primary big" :disabled="printing" @click="reset">{{ printing ? 'กำลังพิมพ์… รอสักครู่' : 'เสร็จสิ้น' }}</button>
        </div>
      </section>
    </transition>
  </main>
</template>

<style scoped>
.floor-q { text-align: center; font-size: clamp(26px, 3.4vw, 44px); margin: 0 0 24px; display: flex; flex-direction: column; gap: 6px; }
.floors { display: flex; flex-wrap: wrap; gap: 18px; justify-content: center; }
.floor-btn { min-width: 180px; padding: 26px 30px; border-radius: 22px; border: 2px solid var(--line-strong); background: var(--panel); color: inherit; font: inherit; font-size: clamp(24px, 3vw, 40px); font-weight: 700; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 6px; }
.floor-btn:hover { border-color: var(--accent); background: var(--tint); }
.floor-btn small { font-size: 18px; color: var(--muted); }
.kiosk { --pad: clamp(16px, 4vw, 56px); min-height: 100vh; padding: 0 var(--pad) 40px; display: flex; flex-direction: column; gap: 28px;
  background: linear-gradient(to bottom, color-mix(in srgb, var(--accent) 9%, var(--bg)), var(--bg) 55%); }
/* the header: a band in the hospital colour, like the top bar of the other pages */
.k-head { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 16px; margin: 0 calc(-1 * var(--pad)); padding: 22px var(--pad) 26px;
  background: var(--accent); color: var(--on-accent); border-radius: 0 0 28px 28px; }
.k-head .clock, .k-head .ctl { color: var(--on-accent); }
.k-title { margin: 0; justify-self: start; }
.head-r { justify-self: end; }
/* the hospital in the middle of the band: its logo on a white plate, then its name */
.org { display: flex; align-items: center; gap: 16px; min-width: 0; }
.org-logo { flex: none; display: grid; place-items: center; height: 72px; min-width: 72px; padding: 8px; border-radius: 18px; background: #ffffff; color: var(--accent); box-shadow: 0 8px 24px -12px rgba(0, 0, 0, .35); }
.org-logo img { height: 56px; max-width: 200px; object-fit: contain; }
.org-name { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.org-name b { font-family: var(--display); font-size: clamp(24px, 2.8vw, 38px); line-height: 1.15; }
.org-name small { font-size: clamp(14px, 1.4vw, 18px); opacity: .85; }
@media (max-width: 900px) {
  .k-head { grid-template-columns: 1fr auto; }
  .org { grid-column: 1 / -1; grid-row: 1; justify-content: center; }
}
.k-head .ctl { border-color: color-mix(in srgb, var(--on-accent) 45%, transparent); opacity: .6; }
.k-head .ctl:hover, .k-head .ctl.on { opacity: 1; color: var(--on-accent); border-color: var(--on-accent); }
.k-head h1 { font-size: clamp(28px, 4vw, 46px); }
.notready { margin: 0 0 14px; padding: 12px 18px; border-radius: 14px; background: rgba(248, 113, 113, .16); border: 1px solid var(--danger); color: var(--danger); font-size: 20px; font-weight: 600; text-align: center; max-width: 780px; }
.head-r { display: flex; align-items: center; gap: 14px; }
.ctl { background: none; border: 1px solid var(--line); color: var(--muted); border-radius: 10px; padding: 6px 12px; font-size: 14px; cursor: pointer; opacity: .45; }
.ctl:hover, .ctl.on { opacity: 1; }
.ctl.on { color: var(--accent); border-color: var(--accent); }
.clock { font-family: var(--display); font-weight: 700; font-size: clamp(24px, 3vw, 38px); color: var(--text); }

.start { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 26px; text-align: center; }
/* the one thing to press: the strongest block on the screen */
.tap { position: relative; width: min(680px, 100%); display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 44px 28px 38px; font: inherit; color: var(--on-accent); cursor: pointer;
  border-radius: 28px; border: 0; background: var(--accent); box-shadow: 0 26px 60px -26px color-mix(in srgb, var(--accent) 80%, transparent); transition: transform .15s, filter .2s; }
.tap:hover:not(:disabled) { filter: brightness(1.06); }
.tap .en-b, .tap small { color: var(--on-accent); opacity: .85; }
.tap:active:not(:disabled) { transform: scale(.985); }
.tap:disabled { opacity: .7; cursor: wait; }
.tap b { font-family: var(--display); font-size: clamp(28px, 3.8vw, 44px); }
.tap small { font-size: 20px; }
.ring { position: relative; width: 140px; height: 140px; display: grid; place-items: center; border-radius: 50%; background: var(--on-accent); }
.ring2 { position: absolute; inset: -14px; border-radius: 50%; border: 3px solid var(--on-accent); opacity: 0; animation: ping 2s ease-out infinite; }
.hand { font-size: 70px; animation: tapmove 1.6s ease-in-out infinite; }
@keyframes ping { 0% { transform: scale(.8); opacity: .8; } 100% { transform: scale(1.35); opacity: 0; } }
@keyframes tapmove { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(8px); } }
@media (prefers-reduced-motion: reduce) { .ring2, .hand { animation: none; } }
.wait { margin: 0; display: flex; align-items: center; gap: 14px; padding: 10px 24px; border-radius: 999px; background: var(--panel); border: 1px solid var(--line); font-size: 19px; color: var(--muted); text-align: left; }
.wait b { color: var(--accent); font-size: 40px; line-height: 1; }
.wait .en-s { font-size: .72em; }
.special { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 10px; }
.chip-btn { font: inherit; font-size: 18px; min-height: 60px; padding: 10px 24px; border-radius: 999px; border: 2px solid var(--accent); background: var(--panel); color: var(--text); font-weight: 600; cursor: pointer; }
.chip-btn .en-s { font-weight: 400; color: var(--muted); }
.chip-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 10%, var(--panel)); }
.warn { color: var(--warn, #fbbf24); font-size: 18px; margin: 0; }
.en-line { display: block; font-size: .72em; opacity: .75; font-weight: 400; line-height: 1.25; }
.en-h { display: block; font-size: .5em; font-weight: 500; opacity: .8; letter-spacing: .04em; }
.en-b { display: block; font-size: .62em; font-weight: 500; color: var(--muted); margin-top: 4px; }
.en-s { display: block; font-size: .78em; opacity: .8; font-weight: 400; }
.t-en { display: block; font-size: .68em; font-weight: 400; color: #5b6b85; margin-top: 2px; }
.t-en2 { font-weight: 500; }

.ticket-wrap { display: flex; flex-direction: column; align-items: center; gap: 24px; }
.ticket {
  width: min(460px, 100%); background: #f8fbff; color: #04101c; border-radius: 22px; padding: 26px;
  box-shadow: 0 30px 80px -20px color-mix(in srgb, var(--c) 60%, transparent);
  border-top: 8px solid var(--c); animation: drop .5s cubic-bezier(.2,1.4,.4,1);
}
@keyframes drop { from { transform: translateY(-30px) scale(.95); opacity: 0; } }
.t-top { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; color: #5b6b85; }
.t-dept { margin-top: 18px; font-size: 22px; font-weight: 600; text-align: center; }
.t-num { font-size: 96px; font-weight: 700; text-align: center; line-height: 1.05; letter-spacing: .02em; }
.t-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 14px 0 8px; }
.t-meta div { background: #eef3fb; border-radius: 12px; padding: 10px 14px; display: flex; flex-direction: column; }
.t-meta small { color: #5b6b85; }
.t-meta b { font-size: 22px; }
.t-note { text-align: center; margin: 8px 0 14px; font-size: 16px; color: #1d2b44; font-weight: 600; }
.t-qr { display: flex; gap: 16px; align-items: center; border-top: 2px dashed #cdd7e8; padding-top: 18px; }
.t-qr img { width: 110px; height: 110px; border-radius: 10px; }
.t-qr p { margin: 4px 0 0; font-size: 13.5px; color: #5b6b85; }
.code { background: #04101c; color: #fff; padding: 2px 8px; border-radius: 6px; letter-spacing: .1em; }
.printing { margin: 0; font-size: 18px; text-align: center; color: var(--accent); }
.printing.warn { color: var(--warn, #fbbf24); }
.t-actions { display: flex; gap: 14px; flex-wrap: wrap; justify-content: center; }
@media print {
  .kiosk > *:not(.ticket-wrap), .t-actions { display: none !important; }
  .ticket { box-shadow: none; }
}
</style>
