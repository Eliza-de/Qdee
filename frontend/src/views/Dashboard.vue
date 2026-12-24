<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { api, socket } from '../api.js'
import ScopePicker from '../components/ScopePicker.vue'

const s = ref(null)
const err = ref('')
let t
const bkk = (offsetDays = 0) => new Date(Date.now() + 7 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10)
const todayStr = bkk()
// "live" = today, updating by itself; a picked range is a fixed look at past (and today's) data
const live = ref(true)
const from = ref(todayStr)
const to = ref(todayStr)
const fromTime = ref('00:00')
const toTime = ref('23:59')
const busy = ref(false)
// 24-hour time pickers (a plain <input type=time> follows the PC's 12-hour setting)
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'))
const part = (r, i) => computed({ get: () => r.value.split(':')[i], set: v => { const a = r.value.split(':'); a[i] = v; r.value = a.join(':') } })
const fromH = part(fromTime, 0); const fromM = part(fromTime, 1)
const toH = part(toTime, 0); const toM = part(toTime, 1)
const quick = [
  { label: 'วันนี้ (สด)', f: () => todayStr, t: () => todayStr },
  { label: 'เมื่อวาน', f: () => bkk(-1), t: () => bkk(-1) },
  { label: '7 วัน', f: () => bkk(-6), t: () => todayStr },
  { label: '30 วัน', f: () => bkk(-29), t: () => todayStr },
  { label: 'เดือนนี้', f: () => todayStr.slice(0, 8) + '01', t: () => todayStr }
]
const group = ref('') // one patient group
const dept = ref('') // one kind of department (cashier, pharmacy ...)
const zone = ref('') // one zone, or one floor of medical records
const depts = ref([])
const routing = ref({ zones: [], groups: [] })
const scopeQ = () => ({ ...(group.value ? { group: group.value } : {}), ...(zone.value ? { zone: zone.value } : {}) })
const load = async () => {
  err.value = ''
  try {
    s.value = live.value ? await api.stats(scopeQ()) : await api.statsRange({ from: from.value, to: to.value, fromTime: fromTime.value, toTime: toTime.value, ...scopeQ() })
  } catch (e) { err.value = e.message }
}
// choosing one department narrows the department figures here (the group/zone are filtered by the server)
const byDept = computed(() => (s.value?.byDept || []).filter(d => !dept.value || d.id === dept.value))
const sum = (k) => byDept.value.reduce((a, d) => a + d[k], 0)
const total = computed(() => (dept.value ? sum('total') : s.value?.total))
const waiting = computed(() => (dept.value ? sum('waiting') : s.value?.waiting))
const done = computed(() => (dept.value ? sum('done') : s.value?.done))
async function apply () {
  busy.value = true
  live.value = from.value === todayStr && to.value === todayStr && fromTime.value === '00:00' && toTime.value === '23:59'
  await load(); busy.value = false
}
const printPage = () => window.print()
function pick (q) { from.value = q.f(); to.value = q.t(); fromTime.value = '00:00'; toTime.value = '23:59'; apply() }
const debounced = () => { if (!live.value) return; clearTimeout(t); t = setTimeout(load, 400) }
onMounted(() => {
  load(); socket.on('queue:update', debounced)
  api.queueRouting().then(c => { routing.value = { zones: c.zones || [], groups: c.groups || [] } }).catch(() => {})
  api.departments().then(d => { depts.value = d }).catch(() => {})
})
onUnmounted(() => socket.off('queue:update', debounced))

// Excel-friendly CSV (UTF-8 with BOM so Thai text opens correctly): figures only, no patient details
function downloadCsv () {
  const d = s.value
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const line = (...a) => a.map(cell).join(',')
  const out = [
    line('แดชบอร์ดคิว', d.date), line('ช่วงเวลา', live.value ? 'ตลอดวัน (สด)' : `${from.value} ${fromTime.value} ถึง ${to.value} ${toTime.value}`),
    ...(d.scope ? [line('แผนก', d.scope.join(' / '))] : []), '',
    line('ผู้รับบริการทั้งหมด', total.value), line('กำลังรอ/ค้าง', waiting.value), line('กำลังให้บริการ', serving.value), line('เสร็จสิ้น', done.value), line('เวลารอเฉลี่ย (นาที)', avgWait.value), '',
    line('แผนก', 'ทั้งหมด', 'รอ/ค้าง', 'ให้บริการ', 'เสร็จ', 'ข้าม', 'รอเฉลี่ย (นาที)', 'บริการเฉลี่ย (นาที)'),
    ...byDept.value.map(x => line(x.name, x.total, x.waiting, x.serving, x.done, x.skipped, x.avgWaitMinutes, x.avgServiceMinutes)), '',
    line('ชั่วโมง', 'จำนวนคิว'), ...d.hourly.map(h => line(`${String(h.hour).padStart(2, '0')}:00`, h.count)),
    ...(d.byDay?.length ? ['', line('วันที่', 'ทั้งหมด', 'เสร็จ', 'รอเฉลี่ย (นาที)'), ...d.byDay.map(x => line(x.date, x.total, x.done, x.avgWaitMinutes))] : [])
  ]
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['\ufeff' + out.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  a.download = `dashboard_${from.value}_${to.value}.csv`
  a.click(); URL.revokeObjectURL(a.href)
}

const hours = computed(() => s.value ? s.value.hourly.slice(6, 21) : [])
const maxHour = computed(() => Math.max(1, ...hours.value.map(h => h.count)))
const maxDept = computed(() => Math.max(1, ...(byDept.value.map(d => d.total) || [1])))
const avgWait = computed(() => {
  const d = byDept.value.filter(x => x.total)
  return d.length ? (d.reduce((a, x) => a + x.avgWaitMinutes, 0) / d.length).toFixed(1) : '0'
})
const serving = computed(() => sum('serving'))
</script>

<template>
  <main class="container" v-if="s">
    <div class="title-row">
      <h1>แดชบอร์ดคิววันนี้<small v-if="s.scope" class="muted"> · {{ s.scope.join(', ') }}</small></h1>
      <span class="chip accent mono"><span class="live-dot"></span>{{ s.date }}</span>
      <span class="printonly muted">{{ live ? 'ตลอดวัน' : `${fromTime} – ${toTime} น.` }} · พิมพ์เมื่อ {{ new Date().toLocaleString('th-TH', { hour12: false }) }}</span>
    </div>

    <section class="glass range noprint">
      <div class="quick"><button v-for="q in quick" :key="q.label" class="btn ghost sm" @click="pick(q)">{{ q.label }}</button></div>
      <div class="pickers">
        <label>ตั้งแต่ <input class="input" type="date" v-model="from" :max="to" /> <span class="t24"><select class="input" v-model="fromH"><option v-for="h in HOURS" :key="h">{{ h }}</option></select>:<select class="input" v-model="fromM"><option v-for="m in MINUTES" :key="m">{{ m }}</option></select> น.</span></label>
        <label>ถึง <input class="input" type="date" v-model="to" :min="from" :max="todayStr" /> <span class="t24"><select class="input" v-model="toH"><option v-for="h in HOURS" :key="h">{{ h }}</option></select>:<select class="input" v-model="toM"><option v-for="m in MINUTES" :key="m">{{ m }}</option></select> น.</span></label>
        <button class="btn" :disabled="busy" @click="apply">แสดง</button>
        <button class="btn ghost" @click="downloadCsv">⬇ Export CSV</button>
        <button class="btn ghost" @click="printPage">🖨 พิมพ์ / PDF</button>
      </div>
      <ScopePicker v-model:group="group" v-model:dept="dept" v-model:zone="zone" :depts="depts" :routing="routing" @change="load" />
      <p v-if="err" class="warn">{{ err }}</p>
    </section>

    <section class="kpis">
      <div class="kpi glass"><small>ผู้รับบริการทั้งหมด</small><b class="mono">{{ total }}</b></div>
      <div class="kpi glass"><small>กำลังรอ</small><b class="mono" style="color:var(--warn)">{{ waiting }}</b></div>
      <div class="kpi glass"><small>กำลังให้บริการ</small><b class="mono" style="color:var(--accent)">{{ serving }}</b></div>
      <div class="kpi glass"><small>เสร็จสิ้น</small><b class="mono" style="color:var(--ok)">{{ done }}</b></div>
      <div class="kpi glass"><small>เวลารอเฉลี่ย</small><b class="mono">{{ avgWait }}<small> นาที</small></b></div>
    </section>

    <!-- registration is a queue of its own: kept apart from the exam-room figures above -->
    <section v-if="s.registration" class="reg glass">
      <span class="reg-title">📝 คิวลงทะเบียน <small class="muted">(แยกจากคิวห้องตรวจ)</small></span>
      <span><small class="muted">ทั้งหมด</small> <b class="mono">{{ s.registration.total }}</b></span>
      <span><small class="muted">รออยู่/ค้าง</small> <b class="mono" style="color:var(--warn)">{{ s.registration.waiting }}</b></span>
      <span><small class="muted">เสร็จสิ้น</small> <b class="mono" style="color:var(--ok)">{{ s.registration.done }}</b></span>
      <span><small class="muted">รอเฉลี่ย</small> <b class="mono">{{ s.registration.avgWaitMinutes }}</b> <small class="muted">นาที</small></span>
    </section>

    <section class="two">
      <div class="glass panel">
        <div class="section-title">จำนวนคิวตามช่วงเวลา (06:00–20:00)</div>
        <div class="hist">
          <div v-for="h in hours" :key="h.hour" class="col">
            <span class="val mono">{{ h.count || '' }}</span>
            <div class="bar" :style="{ height: (h.count / maxHour * 100) + '%' }"></div>
            <span class="lbl mono">{{ String(h.hour).padStart(2, '0') }}</span>
          </div>
        </div>
      </div>

      <div class="glass panel">
        <div class="section-title">ผู้รับบริการรายแผนก</div>
        <div class="hbars">
          <div v-for="d in byDept" :key="d.id" class="hrow">
            <span class="hname">{{ d.name }}</span>
            <div class="htrack"><div class="hfill" :style="{ width: (d.total / maxDept * 100) + '%', background: d.color }"></div></div>
            <span class="mono">{{ d.total }}</span>
          </div>
        </div>
      </div>
    </section>

    <section class="glass panel">
      <div class="section-title">รายละเอียดแต่ละแผนก</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>แผนก</th><th>ทั้งหมด</th><th>รอ</th><th>ให้บริการ</th><th>เสร็จ</th><th>ข้าม</th><th>รอเฉลี่ย (นาที)</th><th>บริการเฉลี่ย (นาที)</th></tr></thead>
          <tbody>
            <tr v-for="d in byDept" :key="d.id">
              <td><span class="sw" :style="{ background: d.color }"></span>{{ d.name }}</td>
              <td class="mono">{{ d.total }}</td><td class="mono">{{ d.waiting }}</td><td class="mono">{{ d.serving }}</td>
              <td class="mono">{{ d.done }}</td><td class="mono">{{ d.skipped }}</td>
              <td class="mono">{{ d.avgWaitMinutes }}</td><td class="mono">{{ d.avgServiceMinutes }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>
</template>

<style scoped>
.t24 { display: inline-flex; align-items: center; gap: 4px; }
.t24 select { width: auto; padding-left: 8px; padding-right: 8px; }
.reg { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 28px; padding: 14px 18px; margin-bottom: 16px; }
.reg-title { font-weight: 600; }
.reg b { font-size: 22px; }
.range { padding: 14px 16px; margin-bottom: 16px; display: grid; gap: 10px; }
.quick, .pickers { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.pickers label { display: flex; gap: 6px; align-items: center; color: var(--muted); font-size: 14px; }
.warn { color: var(--warn); margin: 0; }
@media print { .noprint { display: none !important; } }
.title-row { display: flex; align-items: center; gap: 14px; margin: 8px 0 20px; flex-wrap: wrap; }
.title-row h1 { font-size: 28px; }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 16px; }
.kpi { padding: 18px 20px; display: flex; flex-direction: column; gap: 4px; }
.kpi small { color: var(--muted); }
.kpi b { font-size: 38px; line-height: 1.1; }
.kpi b small { font-size: 15px; }
.two { display: grid; grid-template-columns: 1.3fr 1fr; gap: 16px; margin-bottom: 16px; }
.panel { padding: 20px; }
.hist { display: flex; align-items: flex-end; gap: 6px; height: 220px; }
.col { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; height: 100%; gap: 4px; }
.bar { width: 100%; min-height: 2px; border-radius: 6px 6px 2px 2px; background: var(--accent); transition: height .6s; }
.val { font-size: 11px; color: var(--muted); }
.lbl { font-size: 11px; color: var(--muted); }
.hbars { display: flex; flex-direction: column; gap: 12px; }
.hrow { display: grid; grid-template-columns: 150px 1fr 36px; align-items: center; gap: 10px; font-size: 14px; }
.hname { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.htrack { height: 10px; border-radius: 6px; background: rgba(255,255,255,.05); overflow: hidden; }
.hfill { height: 100%; border-radius: 6px; transition: width .6s; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { padding: 10px 12px; text-align: right; border-bottom: 1px solid var(--line); white-space: nowrap; }
th:first-child, td:first-child { text-align: left; }
th { color: var(--muted); font-weight: 500; font-size: 13px; }
.sw { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 8px; }
@media (max-width: 860px) { .two { grid-template-columns: 1fr; } .hrow { grid-template-columns: 110px 1fr 30px; } }
</style>

<style>
.printonly { display: none; }
@media print {
  @page { size: A4 landscape; margin: 9mm; }
  :root { --text: #111; --muted: #555; --line: #ccc; --accent: #0e7490; --accent-2: #0e7490; --ok: #15803d; --warn: #b45309; }
  html, body { background: #fff !important; color: #111 !important; }
  body::before, body::after { display: none !important; }
  .topbar { display: none !important; }
  .container { max-width: none !important; padding: 0 !important; margin: 0 !important; }
  .glass { background: #fff !important; border: 1px solid #ccc !important; box-shadow: none !important; backdrop-filter: none !important; }
  .printonly { display: inline !important; }
  .title-row { margin: 0 0 6px !important; }
  .title-row h1 { font-size: 20px !important; }
  .kpis { grid-template-columns: repeat(5, 1fr) !important; gap: 6px !important; margin-bottom: 8px !important; }
  .kpi { padding: 8px 10px !important; }
  .kpi b { font-size: 24px !important; color: #111 !important; }
  .two { grid-template-columns: 1.3fr 1fr !important; gap: 8px !important; margin-bottom: 8px !important; }
  .panel { padding: 10px !important; break-inside: avoid; }
  .hist { height: 120px !important; }
  .bar { background: #0e7490 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .hfill, .sw { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .hrow { grid-template-columns: 120px 1fr 30px !important; gap: 6px !important; font-size: 11px !important; }
  table { font-size: 11px !important; }
  th, td { padding: 4px 8px !important; }
  .table-wrap { overflow: visible !important; }
  tr { break-inside: avoid; }
}
</style>
