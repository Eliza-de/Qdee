<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted, watch } from 'vue'
import { api, STATUS, staffKey, canDept, loadMe, me, roomLabel, loadRoomNames } from '../api.js'
import ScopePicker from '../components/ScopePicker.vue'

const ROW_LIMIT = 500 // rows drawn on screen; the CSV has everything

const iso = (d) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' })
const todayStr = iso(new Date())
const daysAgo = (n) => iso(new Date(Date.now() - n * 86400000))

const from = ref(todayStr)
const to = ref(todayStr)
const fromTime = ref('00:00')
const toTime = ref('23:59')
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'))
const part = (r, i) => computed({ get: () => r.value.split(':')[i], set: v => { const a = r.value.split(':'); a[i] = v; r.value = a.join(':') } })
const fromH = part(fromTime, 0); const fromM = part(fromTime, 1)
const toH = part(toTime, 0); const toM = part(toTime, 1)
const dept = ref('')
const zone = ref('') // one zone, or one floor of medical records
const group = ref('') // one patient group
const routing = ref({ zones: [], groups: [] })
const onlyMine = computed(() => me.user?.role !== 'admin' && !!me.user?.deptIds?.length)
const depts = ref([])
const data = ref(null)
const rtab = ref('summary') // which part of the report is shown: summary | visits | detail | staff | pharmacy
const pha = ref(null) // the pharmacy's own report (shown when the department is the pharmacy)
const err = ref('')
const busy = ref(false)
const authed = !!staffKey()

const RANGES = [
  { label: 'วันนี้', from: () => todayStr },
  { label: '7 วัน', from: () => daysAgo(6) },
  { label: '30 วัน', from: () => daysAgo(29) },
  { label: 'เดือนนี้', from: () => todayStr.slice(0, 8) + '01' }
]

const filtersOpen = ref(true) // the filter folds into one line once a report is shown (more room on an iPad)
const scopeText = computed(() => `${from.value} ${fromTime.value} → ${to.value} ${toTime.value}`)
async function load () {
  err.value = ''
  busy.value = true
  pha.value = null
  try {
    data.value = await api.report(from.value, to.value, dept.value, fromTime.value, toTime.value, zone.value, group.value)
    if (dept.value === 'PHA') pha.value = await api.pharmacyReport(from.value, to.value)
    if (!tabs.value.some(t => t.id === rtab.value)) rtab.value = dept.value === 'PHA' && pha.value ? 'pharmacy' : 'summary'
    filtersOpen.value = false
  } catch (e) { err.value = e.message; data.value = null } finally { busy.value = false }
}
const tabs = computed(() => [
  { id: 'summary', label: '📊 สรุป' },
  ...(dept.value !== 'REG' && data.value?.visitTable ? [{ id: 'visits', label: '👤 รายผู้ป่วย' }] : []),
  { id: 'detail', label: dept.value === 'REG' ? '📋 เวชระเบียน' : '📋 ละเอียดตาม Step' },
  { id: 'staff', label: '🧑‍⚕️ เจ้าหน้าที่' },
  ...(pha.value ? [{ id: 'pharmacy', label: '💊 ห้องยา' }] : [])
])
function setRange (r) { from.value = r.from(); to.value = todayStr; load() }

onMounted(async () => { loadRoomNames(); api.queueRouting().then(c => { routing.value = { zones: c.zones || [], groups: c.groups || [] } }).catch(() => {}); depts.value = (await api.departments()); await loadMe(); depts.value = depts.value.filter(d => canDept(d.id)); if (authed) load() })

const hms = (t) => (t ? new Date(t).toLocaleTimeString('th-TH', { hour12: false }) : '')
const num = (v) => (v == null ? '' : v)
const PRIORITY = { emergency: 'เร่งด่วน', elderly: 'สูงอายุ/พิการ/ตั้งครรภ์/รถนั่ง', appointment: 'นัดหมาย', normal: 'ทั่วไป' }
const shown = computed(() => data.value?.rows.slice(0, ROW_LIMIT) || [])
const visitsShown = computed(() => data.value?.visitTable?.slice(0, ROW_LIMIT) || [])
const stepOf = (v, deptId) => v.steps.find(c => c.departmentId === deptId)

const PHA_ROWS_SHOWN = computed(() => pha.value?.rows.slice(0, ROW_LIMIT) || [])
function downloadPharmacyCsv () {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const head = ['วันที่', 'คิว', 'HN', 'ชื่อ', 'ส่งมาห้องยา', 'รับเอกสาร', 'ผู้รับเอกสาร', 'จัดเตรียมยาเสร็จ', 'ผู้จัดเตรียมยา', 'จัดยายากเสร็จ', 'ผู้จัดยายาก', 'จัดยาเสร็จ', 'ผู้กดจัดยาเสร็จ', 'เรียกรับยา', 'ผู้เรียก', 'รับเอกสาร→จัดเตรียมยา (นาที)', 'รับเอกสาร→จัดยายาก (นาที)', 'รับเอกสาร→จัดยาเสร็จ (นาที)', 'จัดยาเสร็จ→เรียกรับยา (นาที)', 'รับเอกสาร→เรียกรับยา (นาที)']
  const lines = pha.value.rows.map(r => [r.date, r.number, r.hn, r.patientName, hms(r.sentAt), hms(r.docAt), r.receivedBy, hms(r.prepDoneAt), r.prepBy, hms(r.hardDoneAt), r.hardBy, hms(r.readyAt), r.readyBy, hms(r.calledAt), r.calledBy, r.docToPrepMinutes, r.docToHardMinutes, r.docToReadyMinutes, r.readyToCalledMinutes, r.docToCalledMinutes].map(cell).join(','))
  const blob = new Blob(['\ufeff' + [head.map(cell).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `pharmacy_${from.value}_${to.value}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}

// Excel-friendly CSV of the one-line-per-patient table
function downloadVisitCsv () {
  const cols = data.value.visitSummary.columns
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const head = ['วันที่', 'คิว', 'กลุ่ม', 'โซน', 'HN', 'ชื่อ', 'ลงทะเบียน', ...cols.flatMap(c => [c.name + ' เรียก', c.name + ' ห่างจากขั้นก่อน (นาที)']), 'ลงทะเบียน→ห้องยา (นาที)']
  const lines = data.value.visitTable.map(v => [v.date, v.number, v.groupName, v.zoneName, v.hn, v.patientName, hms(v.createdAt), ...cols.flatMap(c => { const s = stepOf(v, c.id); return [hms(s?.calledAt), num(s?.gapMinutes)] }), num(v.toPharmacyMinutes)].map(cell).join(','))
  const avg = ['เฉลี่ย', '', '', '', '', '', '', ...cols.flatMap(c => ['', c.avgGapMinutes]), data.value.visitSummary.avgToPharmacyMinutes].map(cell).join(',')
  const blob = new Blob(['﻿' + [head.map(cell).join(','), ...lines, avg].join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `visits_${from.value}_${to.value}${group.value ? '_' + group.value : ''}${dept.value ? '_' + dept.value : ''}${zone.value ? '_' + zone.value : ''}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}

// Excel-friendly CSV (UTF-8 with BOM so Thai text opens correctly)
function downloadCsv () {
  const head = ['วันที่', 'หมายเลขคิว', 'Step', 'แผนก', 'ชั้น/โซน', 'จุดบริการ', 'แพทย์', 'ผู้เรียก (ผู้ใช้)', 'ผู้ปิดงาน (ผู้ใช้)', 'ผลปิดงาน', 'สถานะ', 'ประเภท', 'HN', 'ชื่อ', 'เข้าคิว', 'เรียก', 'เสร็จ', 'รอ (นาที)', 'บริการ (นาที)']
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const lines = data.value.rows.map(r => [
    r.date, r.number, r.stepIndex + 1, r.departmentName, r.zoneName, r.counter, r.doctorName, r.calledBy, r.closedBy, r.closedAction, STATUS[r.status]?.label || r.status, PRIORITY[r.priority] || r.priority,
    r.hn, r.patientName, hms(r.createdAt), hms(r.calledAt), hms(r.doneAt), r.waitMinutes, r.serviceMinutes
  ].map(cell).join(','))
  const blob = new Blob(['﻿' + [head.map(cell).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `report_${from.value}_${to.value}${dept.value ? '_' + dept.value : ''}${zone.value ? '_' + zone.value : ''}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}
</script>

<template>
  <SettingsFrame>
    <template #lead>รายการคิวทุก Step ตามช่วงวันที่และแผนก พร้อมเวลารอ เวลาบริการ และเวลารวมตั้งแต่รับบัตรจนรับยา (ข้อมูลย้อนหลังเริ่มเก็บตั้งแต่เปิดใช้ส่วนนี้)</template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link> (รายงานมีชื่อและ HN ผู้ป่วย)</p>

    <section v-if="data && !filtersOpen" class="filters-line glass">
      <span class="fl-text"><b>{{ scopeText }}</b><span class="muted"> · {{ dept === 'ALL' || !dept ? 'ทุกแผนก' : (depts.find(d => d.id === dept)?.name || dept) }}</span></span>
      <button class="btn sm" @click="filtersOpen = true">✎ เปลี่ยนช่วง / ตัวกรอง</button>
      <button class="btn sm primary" :disabled="busy || !authed" @click="load">↻ โหลดใหม่</button>
    </section>
    <section v-show="!data || filtersOpen" class="filters glass">
      <div class="quick">
        <span class="muted">เลือกเร็ว</span>
        <button v-for="r in RANGES" :key="r.label" class="btn ghost sm" :disabled="busy || !authed" @click="setRange(r)">{{ r.label }}</button>
      </div>
      <div class="fields">
        <label class="f">ตั้งแต่วันที่<input class="input" type="date" v-model="from" :max="to" /></label>
        <label class="f">เวลา (24 ชม.)
          <span class="t24"><select class="input" v-model="fromH"><option v-for="h in HOURS" :key="h">{{ h }}</option></select>:<select class="input" v-model="fromM"><option v-for="m in MINUTES" :key="m">{{ m }}</option></select> น.</span>
        </label>
        <label class="f">ถึงวันที่<input class="input" type="date" v-model="to" :min="from" /></label>
        <label class="f">เวลา (24 ชม.)
          <span class="t24"><select class="input" v-model="toH"><option v-for="h in HOURS" :key="h">{{ h }}</option></select>:<select class="input" v-model="toM"><option v-for="m in MINUTES" :key="m">{{ m }}</option></select> น.</span>
        </label>
        <ScopePicker class="grow" v-model:group="group" v-model:dept="dept" v-model:zone="zone" :depts="depts" :routing="routing" />
        <button class="btn primary go" :disabled="busy || !authed" @click="load">แสดงรายงาน</button>
      </div>
    </section>
    <p v-if="err" class="warn">⚠ {{ err }}</p>

    <template v-if="data">
      <section class="tiles">
        <div class="tile glass"><small class="muted">ผู้ป่วย (เลขคิว)</small><b class="mono">{{ data.summary.visits }}</b><small class="muted">รับยาครบ {{ data.summary.completedVisits }}</small></div>
        <div class="tile glass"><small class="muted">รายการคิวทุก Step</small><b class="mono">{{ data.summary.total }}</b><small class="muted">เสร็จ {{ data.summary.done }} · ข้าม {{ data.summary.skipped }} · ยกเลิก {{ data.summary.cancelled }}</small></div>
        <div class="tile glass"><small class="muted">รอเฉลี่ย / นานสุด</small><b class="mono">{{ data.summary.avgWaitMinutes }} <small>นาที</small></b><small class="muted">นานสุด {{ data.summary.maxWaitMinutes }} นาที</small></div>
        <div class="tile glass"><small class="muted">บริการเฉลี่ย</small><b class="mono">{{ data.summary.avgServiceMinutes }} <small>นาที</small></b><small class="muted">ต่อ Step</small></div>
        <div class="tile glass"><small class="muted">เวลารวมเฉลี่ย</small><b class="mono">{{ data.summary.avgVisitMinutes }} <small>นาที</small></b><small class="muted">รับบัตร → รับยา</small></div>
      </section>

      <nav class="rtabs" role="tablist">
        <button v-for="t in tabs" :key="t.id" type="button" class="rtab" :class="{ on: rtab === t.id }" role="tab" @click="rtab = t.id">{{ t.label }}</button>
      </nav>

      <section v-if="pha && rtab === 'pharmacy'" class="glass block pha-rep">
        <div class="bar">
          <div class="section-title">💊 รายงานห้องยา · {{ pha.summary.visits }} ราย (จัดยาเสร็จ {{ pha.summary.ready }} · ยังไม่เสร็จ {{ pha.summary.notReady }})</div>
          <button class="btn" :disabled="!pha.rows.length" @click="downloadPharmacyCsv">⬇ ดาวน์โหลด CSV</button>
        </div>
        <p class="muted unit">เวลาที่ห้องยากดบนหน้าเจ้าหน้าที่: รับเอกสาร (ยิง QR / HN) → 💊 จัดเตรียมยา → 🔴 จัดยายาก → ✅ จัดยาเสร็จ → เรียกรับยา · หน่วยนาที เก็บเฉพาะรายที่กดเวลาไว้ ตั้งแต่เริ่มใช้รุ่นนี้</p>
        <section class="tiles">
          <div class="tile glass"><small class="muted">รับเอกสาร → จัดเตรียมยา</small><b class="mono">{{ pha.summary.docToPrep.avg }} <small>นาที</small></b><small class="muted">นานสุด {{ pha.summary.docToPrep.max }} · {{ pha.summary.docToPrep.count }} ราย</small></div>
          <div class="tile glass"><small class="muted">รับเอกสาร → จัดยายาก</small><b class="mono">{{ pha.summary.docToHard.avg }} <small>นาที</small></b><small class="muted">นานสุด {{ pha.summary.docToHard.max }} · {{ pha.summary.docToHard.count }} ราย</small></div>
          <div class="tile glass"><small class="muted">รับเอกสาร → จัดยาเสร็จ</small><b class="mono">{{ pha.summary.docToReady.avg }} <small>นาที</small></b><small class="muted">นานสุด {{ pha.summary.docToReady.max }} · {{ pha.summary.docToReady.count }} ราย</small></div>
          <div class="tile glass"><small class="muted">จัดยาเสร็จ → เรียกรับยา</small><b class="mono">{{ pha.summary.readyToCalled.avg }} <small>นาที</small></b><small class="muted">นานสุด {{ pha.summary.readyToCalled.max }} · {{ pha.summary.readyToCalled.count }} ราย</small></div>
        </section>
        <div class="scroll">
          <table>
            <thead><tr><th>วันที่</th><th>คิว</th><th>HN</th><th>รับเอกสาร</th><th>จัดเตรียมยา</th><th>จัดยายาก</th><th>จัดยาเสร็จ</th><th>เรียกรับยา</th><th>รับ→เตรียม</th><th>รับ→ยาก</th><th>รับ→เสร็จ</th><th>เสร็จ→เรียก</th></tr></thead>
            <tbody>
              <tr v-for="r in PHA_ROWS_SHOWN" :key="r.date + r.number + r.hn">
                <td class="mono">{{ r.date }}</td><td class="mono">{{ r.number }}</td><td class="mono">{{ r.hn }}</td>
                <td class="mono">{{ hms(r.docAt) }}<small v-if="r.receivedBy" class="by">{{ r.receivedBy }}</small></td>
                <td class="mono">{{ hms(r.prepDoneAt) }}<small v-if="r.prepBy" class="by">{{ r.prepBy }}</small></td>
                <td class="mono">{{ hms(r.hardDoneAt) }}<small v-if="r.hardBy" class="by">{{ r.hardBy }}</small></td>
                <td class="mono">{{ hms(r.readyAt) }}<small v-if="r.readyBy" class="by">{{ r.readyBy }}</small></td>
                <td class="mono">{{ hms(r.calledAt) }}<small v-if="r.calledBy" class="by">{{ r.calledBy }}</small></td>
                <td class="mono">{{ num(r.docToPrepMinutes) }}</td><td class="mono">{{ num(r.docToHardMinutes) }}</td><td class="mono">{{ num(r.docToReadyMinutes) }}</td><td class="mono">{{ num(r.readyToCalledMinutes) }}</td>
              </tr>
              <tr v-if="!pha.rows.length"><td colspan="12" class="muted">ยังไม่มีรายที่ห้องยากดเวลาไว้ในช่วงนี้</td></tr>
            </tbody>
          </table>
        </div>
        <p v-if="pha.rows.length > ROW_LIMIT" class="muted unit">แสดง {{ ROW_LIMIT }} รายแรก ไฟล์ CSV มีครบทุกราย</p>
      </section>

      <section v-if="rtab === 'summary'" class="two">
        <div class="glass block">
          <div class="section-title">รายแผนก</div>
          <table>
            <thead><tr><th>แผนก</th><th>รวม</th><th>เสร็จ</th><th>ข้าม</th><th>รอเฉลี่ย</th><th>บริการเฉลี่ย</th></tr></thead>
            <tbody>
              <tr v-for="d in data.byDept" :key="d.id"><td>{{ d.name }}</td><td class="mono">{{ d.total }}</td><td class="mono">{{ d.done }}</td><td class="mono">{{ d.skipped }}</td><td class="mono">{{ d.avgWaitMinutes }}</td><td class="mono">{{ d.avgServiceMinutes }}</td></tr>
              <tr v-if="!data.byDept.length"><td colspan="6" class="muted">ไม่มีข้อมูลในช่วงนี้</td></tr>
            </tbody>
          </table>
        </div>
        <div v-if="data.byZone.some(z => z.id)" class="glass block">
          <div class="section-title">{{ dept === 'REG' ? 'รายชั้น' : 'รายโซน' }}</div>
          <table>
            <thead><tr><th>{{ dept === 'REG' ? 'ชั้น' : 'โซน' }}</th><th>รวม</th><th>เสร็จ</th><th>ข้าม</th><th>รอเฉลี่ย</th><th>บริการเฉลี่ย</th></tr></thead>
            <tbody>
              <tr v-for="z in data.byZone" :key="z.id"><td>{{ z.name }}<small v-if="z.prefix" class="muted"> ({{ z.prefix }})</small></td><td class="mono">{{ z.total }}</td><td class="mono">{{ z.done }}</td><td class="mono">{{ z.skipped }}</td><td class="mono">{{ z.avgWaitMinutes }}</td><td class="mono">{{ z.avgServiceMinutes }}</td></tr>
            </tbody>
          </table>
        </div>
        <div class="glass block">
          <div class="section-title">รายวัน</div>
          <table>
            <thead><tr><th>วันที่</th><th>รวม</th><th>เสร็จ</th><th>ข้าม</th><th>รอเฉลี่ย</th></tr></thead>
            <tbody>
              <tr v-for="d in data.byDay" :key="d.date"><td class="mono">{{ d.date }}</td><td class="mono">{{ d.total }}</td><td class="mono">{{ d.done }}</td><td class="mono">{{ d.skipped }}</td><td class="mono">{{ d.avgWaitMinutes }}</td></tr>
              <tr v-if="!data.byDay.length"><td colspan="5" class="muted">ไม่มีข้อมูลในช่วงนี้</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-if="dept !== 'REG' && data.visitTable && rtab === 'visits'" class="glass block">
        <div class="bar">
          <div class="section-title">รายการคิวต่อผู้ป่วย · {{ data.visitTable.length }} ราย<template v-if="data.visitTable.length > ROW_LIMIT"> (แสดง {{ ROW_LIMIT }} รายแรก)</template></div>
          <button class="btn" :disabled="!data.visitTable.length" @click="downloadVisitCsv">⬇ ดาวน์โหลด CSV</button>
        </div>
        <div class="scroll">
          <table class="visit">
            <thead>
              <tr>
                <th rowspan="2">วันที่</th><th rowspan="2">คิว</th><th rowspan="2">กลุ่ม · โซน</th><th rowspan="2">HN / ชื่อ</th><th rowspan="2">ลงทะเบียน</th>
                <th v-for="c in data.visitSummary.columns" :key="c.id" colspan="2" class="grp">{{ c.name }}</th>
                <th rowspan="2" class="tot">ลงทะเบียน → ห้องยา<br /><small>(นาที)</small></th>
              </tr>
              <tr><template v-for="c in data.visitSummary.columns" :key="c.id"><th class="sub">เรียก</th><th class="sub">ห่างจากขั้นก่อน (นาที)</th></template></tr>
            </thead>
            <tbody>
              <tr v-for="(v, i) in visitsShown" :key="i">
                <td class="mono">{{ v.date }}</td>
                <td class="mono"><b>{{ v.number }}</b></td>
                <td>{{ [v.groupName, v.zoneName].filter(Boolean).join(' · ') }}</td>
                <td>{{ [v.hn, v.patientName].filter(Boolean).join(' ') }}</td>
                <td class="mono">{{ hms(v.createdAt) }}</td>
                <template v-for="c in data.visitSummary.columns" :key="c.id">
                  <td class="mono"><template v-if="stepOf(v, c.id)?.calledAt"><small class="room">{{ roomLabel(stepOf(v, c.id).counter) }}</small> {{ hms(stepOf(v, c.id).calledAt) }}</template></td>
                  <td class="mono gap">{{ num(stepOf(v, c.id)?.gapMinutes) }}</td>
                </template>
                <td class="mono tot"><b>{{ num(v.toPharmacyMinutes) }}</b></td>
              </tr>
              <tr v-if="!data.visitTable.length"><td :colspan="6 + data.visitSummary.columns.length * 2" class="muted">ไม่มีข้อมูลในช่วงนี้</td></tr>
            </tbody>
            <tfoot v-if="data.visitTable.length">
              <tr class="avg">
                <td colspan="5">เฉลี่ย (นาที)</td>
                <template v-for="c in data.visitSummary.columns" :key="c.id"><td class="mono muted">{{ c.count }} ราย</td><td class="mono gap"><b>{{ c.avgGapMinutes }}</b></td></template>
                <td class="mono tot"><b>{{ data.visitSummary.avgToPharmacyMinutes }}</b><br /><small class="muted">{{ data.visitSummary.withPharmacy }} ราย</small></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p class="muted unit">"เรียก" = เวลาที่แผนกนั้นเรียกคิว · "ห่างจากขั้นก่อน" = นาทีจากเวลาที่เรียกขั้นก่อนหน้า (ห้องตรวจ: นับจากลงทะเบียน) · "ลงทะเบียน → ห้องยา" = ตั้งแต่ลงทะเบียนจนห้องยาเรียก · ช่องว่าง = ยังไม่ถึงขั้นนั้นหรือไม่มีในเส้นทาง</p>
      </section>

      <section v-if="dept === 'REG' && rtab === 'detail'" class="glass block">
        <div class="bar">
          <div class="section-title">เวชระเบียน · {{ data.rows.length }} คิว<template v-if="data.rows.length > ROW_LIMIT"> (แสดง {{ ROW_LIMIT }} แถวแรก)</template></div>
          <button class="btn" :disabled="!data.rows.length" @click="downloadCsv">⬇ ดาวน์โหลด CSV</button>
        </div>
        <div class="scroll">
          <table>
            <thead><tr><th>วันที่</th><th>คิว</th><th>ชั้น</th><th>ช่อง</th><th>กดคิวเวลา</th><th>เรียกเวลา</th><th>ใช้เวลารอ (นาที)</th><th>ผู้เรียก</th><th>ผู้ปิดงาน</th><th>สถานะ</th></tr></thead>
            <tbody>
              <tr v-for="(r, i) in shown" :key="i">
                <td class="mono">{{ r.date }}</td><td class="mono"><b>{{ r.number }}</b></td><td>{{ r.zoneName }}</td><td>{{ roomLabel(r.counter) }}</td>
                <td class="mono">{{ hms(r.createdAt) }}</td><td class="mono">{{ hms(r.calledAt) }}</td><td class="mono"><b>{{ num(r.waitMinutes) }}</b></td>
                <td>{{ r.calledBy }}</td><td>{{ r.closedBy }}</td>
                <td><span class="chip" :class="STATUS[r.status]?.tone">{{ STATUS[r.status]?.label || r.status }}</span></td>
              </tr>
              <tr v-if="!data.rows.length"><td colspan="10" class="muted">ไม่มีข้อมูลในช่วงนี้</td></tr>
            </tbody>
            <tfoot v-if="data.rows.length"><tr class="avg"><td colspan="6">เฉลี่ยต่อคิว</td><td class="mono"><b>{{ data.summary.avgWaitMinutes }}</b></td><td class="muted">นานสุด {{ data.summary.maxWaitMinutes }} นาที</td></tr></tfoot>
          </table>
        </div>
        <p class="muted unit">กดคิวเวลา = เวลาที่ผู้ป่วยกดบัตรคิว · ใช้เวลารอ = จากกดคิวจนถูกเรียก</p>
      </section>

      <section v-if="dept !== 'REG' && rtab === 'detail'" class="glass block">
        <div class="bar">
          <div class="section-title">ข้อมูลละเอียดแยกตาม Step (ไว้ตรวจสอบ) · {{ data.rows.length }} แถว<template v-if="data.rows.length > ROW_LIMIT"> (แสดง {{ ROW_LIMIT }} แถวแรก)</template></div>
          <button class="btn" :disabled="!data.rows.length" @click="downloadCsv">⬇ ดาวน์โหลด CSV{{ data.truncated ? ' (20,000 แถวแรก)' : '' }}</button>
        </div>
        <div class="scroll">
          <table>
            <thead><tr><th>วันที่</th><th>คิว</th><th>Step</th><th>แผนก</th><th>จุดบริการ</th><th>แพทย์</th><th>ผู้เรียก</th><th>ผู้ปิดงาน</th><th>สถานะ</th><th>HN / ชื่อ</th><th>เข้าคิว</th><th>เรียก</th><th>เสร็จ</th><th>รอ</th><th>บริการ</th></tr></thead>
            <tbody>
              <tr v-for="(r, i) in shown" :key="i">
                <td class="mono">{{ r.date }}</td>
                <td class="mono"><b>{{ r.number }}</b></td>
                <td class="mono">{{ r.stepIndex + 1 }}</td>
                <td>{{ r.departmentName }}</td>
                <td>{{ roomLabel(r.counter) }}</td>
                <td>{{ r.doctorName }}</td>
                <td>{{ r.calledBy }}</td>
                <td>{{ r.closedBy }}<small v-if="r.closedAction" class="muted"> · {{ r.closedAction }}</small></td>
                <td><span class="chip" :class="STATUS[r.status]?.tone">{{ STATUS[r.status]?.label || r.status }}</span></td>
                <td>{{ [r.hn, r.patientName].filter(Boolean).join(' ') }}</td>
                <td class="mono">{{ hms(r.createdAt) }}</td>
                <td class="mono">{{ hms(r.calledAt) }}</td>
                <td class="mono">{{ hms(r.doneAt) }}</td>
                <td class="mono">{{ num(r.waitMinutes) }}</td>
                <td class="mono">{{ num(r.serviceMinutes) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="muted unit">เวลารอ/บริการเป็นนาที · รอ = เข้าคิวของ Step นั้นจนถูกเรียก · บริการ = ถูกเรียกจนกดเสร็จสิ้น</p>
      </section>
      <section v-if="rtab === 'staff'" class="glass block">
        <div class="section-title">🧑‍⚕️ การทำงานของเจ้าหน้าที่ (ตามชื่อที่ล็อกอิน) · {{ (data.byUser || []).length }} คน</div>
        <p class="muted unit">นับจากปุ่มที่เจ้าหน้าที่กดบนหน้าเรียกคิว เริ่มเก็บตั้งแต่ใช้รุ่นนี้ ช่วงก่อนหน้านั้นจะไม่มีชื่อ</p>
        <div class="scroll">
          <table>
            <thead><tr><th>ผู้ใช้</th><th>เรียกคิว</th><th>เสร็จสิ้น / ส่งต่อ</th><th>ข้าม</th><th>ยกเลิก</th><th>ห้องยา</th><th>ซักประวัติ</th><th>อื่นๆ</th><th>รวม</th></tr></thead>
            <tbody>
              <tr v-for="u in data.byUser || []" :key="u.user">
                <td><b class="mono">{{ u.user }}</b><small v-if="u.name && u.name !== u.user" class="muted"> {{ u.name }}</small></td>
                <td class="mono">{{ u.calls }}</td><td class="mono">{{ u.finished }}</td><td class="mono">{{ u.skipped }}</td><td class="mono">{{ u.cancelled }}</td><td class="mono">{{ u.pharmacy }}</td><td class="mono">{{ u.screening }}</td><td class="mono">{{ u.other }}</td><td class="mono"><b>{{ u.total }}</b></td>
              </tr>
              <tr v-if="!(data.byUser || []).length"><td colspan="9" class="muted">ยังไม่มีข้อมูลการทำงานของเจ้าหน้าที่ในช่วงนี้</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </SettingsFrame>
</template>

<style scoped>
.t24 { display: inline-flex; align-items: center; gap: 4px; }
.t24 select { width: auto; padding-left: 8px; padding-right: 8px; }
.warn { color: var(--danger); }
.filters { display: grid; gap: 10px; padding: 12px 14px; margin-bottom: 12px; }
.filters-line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 14px; margin-bottom: 12px; }
.fl-text { flex: 1 1 240px; min-width: 0; }
.quick { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.fields { display: flex; flex-wrap: wrap; gap: 10px 12px; align-items: flex-end; }
.f { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--muted); }
.f.grow { flex: 1 1 200px; }
.f .input { height: 40px; box-sizing: border-box; }
.go { height: 40px; margin-left: auto; padding: 0 22px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin-bottom: 10px; }
.rtabs { display: flex; flex-wrap: nowrap; gap: 2px; margin: 2px 0 10px; border-bottom: 1px solid var(--line-strong); overflow-x: auto; scrollbar-width: none; }
.rtabs::-webkit-scrollbar { display: none; }
.rtab { background: none; border: 0; border-bottom: 3px solid transparent; color: var(--muted); font: inherit; font-size: 15px; padding: 9px 14px; cursor: pointer; white-space: nowrap; min-height: 44px; }
.rtab:hover { color: var(--text, inherit); }
.rtab.on { color: var(--accent); border-bottom-color: var(--accent); font-weight: 600; }
.by { display: block; font-family: inherit; font-size: 11.5px; color: var(--muted); }
.tile { padding: 9px 12px; display: flex; flex-direction: column; gap: 2px; }
.tile b { font-size: 22px; line-height: 1.1; }
.tile b small { font-size: 14px; color: var(--muted); }
.tile small { font-size: 12.5px; }
.two { display: grid; grid-template-columns: 1.4fr 1fr; gap: 12px; margin-bottom: 12px; align-items: start; }
.block { padding: 12px 14px; margin-bottom: 12px; }
.two .block { margin-bottom: 0; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
.scroll { overflow: auto; max-height: calc(100vh - 300px); min-height: 220px; -webkit-overflow-scrolling: touch; }
table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
th { text-align: left; color: var(--muted); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line-strong); position: sticky; top: 0; background: var(--panel-solid); white-space: nowrap; }
td { padding: 5px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.unit { font-size: 12.5px; margin: 10px 0 0; }
.visit .room { color: var(--accent); }
.visit th.grp { text-align: center; border-left: 1px solid var(--line-strong); }
.visit th.sub { font-size: 12px; text-align: center; top: 38px; }
.visit td.gap { color: var(--muted); border-right: 1px solid var(--line); }
.visit .tot { background: rgba(34, 211, 238, .06); }
tfoot td { position: sticky; bottom: 0; background: var(--panel-solid); border-top: 2px solid var(--line-strong); }
/* iPad (portrait or landscape) and narrower: one column, the first column of a wide table stays in view while it is swiped sideways, touch targets 40px */
@media (max-width: 1100px) { .two { grid-template-columns: 1fr; } .scroll td:first-child, .scroll th:first-child { position: sticky; left: 0; background: var(--panel-solid); z-index: 1; } .scroll th:first-child { z-index: 2; } .f .input, .go { min-height: 40px; } }
@media (max-width: 700px) { .go { margin-left: 0; width: 100%; } .tile b { font-size: 20px; } }
</style>
