<script setup>
// The monthly report of the stars patients gave after paying, per branch (online site: /track/report).
// Sign in: pick the branch, type its password (kept for this tab only, sessionStorage). "ทุกสาขา" = the head office password, every branch.
import { ref, computed, watch, onMounted } from 'vue'
import { api } from '../api.js'
import { applyTrackTheme } from '../trackTheme.js'

const KEY = 'qdeeReport'
const saved = (() => { try { return JSON.parse(sessionStorage.getItem(KEY) || '{}') } catch { return {} } })()
const key = ref(saved.key || '')
const branchIn = ref(saved.branch || '') // '' = every branch (head office)
const keyInput = ref('')
const login = ref({ all: false, branches: [] }) // who can sign in
const loginBranch = ref('')
async function loadBranches () {
  try {
    login.value = await api.reportBranches()
    if (!login.value.branches.some(b => b.code === loginBranch.value)) loginBranch.value = login.value.all ? '' : login.value.branches[0]?.code || ''
  } catch (e) { err.value = e.message }
}
const TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม']
const monthName = (m) => { const [y, mo] = m.split('-').map(Number); return `${TH_MONTHS[mo - 1]} ${y + 543}` }
const thisMonth = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7)
const months = Array.from({ length: 13 }, (_, i) => { const d = new Date(thisMonth + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - i); return d.toISOString().slice(0, 7) })
const month = ref(thisMonth)
const data = ref(null)
const err = ref('')
const busy = ref(false)
const pick = ref('') // the branch shown in detail

async function load () {
  if (!key.value) return
  busy.value = true; err.value = ''
  try {
    data.value = await api.ratingReport(month.value, branchIn.value, key.value)
    if (!data.value.branches.some(b => b.code === pick.value)) pick.value = data.value.branches[0]?.code || ''
  } catch (e) {
    err.value = e.message; data.value = null
    if (/รหัสผ่าน/.test(e.message)) { key.value = ''; try { sessionStorage.removeItem(KEY) } catch { /* */ } loadBranches() }
  } finally { busy.value = false }
}
function signIn () {
  key.value = keyInput.value.trim(); branchIn.value = loginBranch.value; keyInput.value = ''
  try { sessionStorage.setItem(KEY, JSON.stringify({ branch: branchIn.value, key: key.value })) } catch { /* this tab only */ }
  load()
}
function signOut () { key.value = ''; data.value = null; err.value = ''; try { sessionStorage.removeItem(KEY) } catch { /* */ } loadBranches() }
watch(month, load)
onMounted(() => { applyTrackTheme(); document.title = 'รายงานความพึงพอใจ · Qdee'; if (key.value) load(); else loadBranches() })

const branch = computed(() => data.value?.branches.find(b => b.code === pick.value) || null)
const total = computed(() => {
  const bs = data.value?.branches || []
  const n = bs.reduce((a, b) => a + b.count, 0)
  return { n, avg: n ? bs.reduce((a, b) => a + b.avg * b.count, 0) / n : 0, sat: n ? bs.reduce((a, b) => a + b.satisfied * b.count, 0) / n : 0 }
})
const fmt = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '-')
const delta = (now, before, d = 2) => (before ? (now - before >= 0 ? '+' : '') + (now - before).toFixed(d) : '')
const maxDist = computed(() => Math.max(1, ...(branch.value?.dist || [])))
const dayLabel = (d) => String(Number(d.slice(8)))
// what the numbers suggest, then the month's notes
const summary = computed(() => {
  const b = branch.value
  if (!b || !b.count) return []
  const out = []
  if (b.prev.count && b.avg - b.prev.avg <= -0.2) out.push({ tone: 'poor', title: 'คะแนนเฉลี่ยลดลงจากเดือนก่อน', text: `จาก ${fmt(b.prev.avg)} เหลือ ${fmt(b.avg)} ดาว` })
  if (b.satisfied < 80) out.push({ tone: 'poor', title: 'สัดส่วนผู้พึงพอใจต่ำกว่า 80%', text: `ผู้ให้ 4-5 ดาวมี ${fmt(b.satisfied, 1)}% ของผู้ตอบทั้งหมด` })
  const worst = b.byDay.filter(d => d.n >= 5).sort((x, y) => x.avg - y.avg)[0]
  if (worst && worst.avg <= b.avg - 0.5) out.push({ tone: 'poor', title: `วันที่คะแนนต่ำสุด: ${dayLabel(worst.date)} ${monthName(month.value)}`, text: `เฉลี่ย ${fmt(worst.avg)} ดาว จาก ${worst.n} คน ลองดูว่าวันนั้นคนมากหรือมีเหตุขัดข้องหรือไม่` })
  if (b.prev.count && b.avg - b.prev.avg >= 0.2) out.push({ tone: 'good', title: 'คะแนนดีขึ้นจากเดือนก่อน', text: `จาก ${fmt(b.prev.avg)} เป็น ${fmt(b.avg)} ดาว` })
  if (b.count < 30) out.push({ tone: 'note', title: 'จำนวนผู้ตอบยังน้อย', text: `มี ${b.count} คน ตัวเลขอาจยังไม่สะท้อนภาพรวม ลองชวนคนไข้ให้คะแนนหลังชำระเงิน` })
  return out
})

// a CSV of the month for the report (Excel opens it in Thai: UTF-8 with BOM)
function downloadCsv () {
  const d = data.value
  if (!d) return
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const rows = [[`รายงานความพึงพอใจหลังชำระเงิน ${monthName(d.month)}`], [], ['รหัส', 'สาขา', 'ผู้ตอบ', 'เฉลี่ย (ดาว)', 'พึงพอใจ 4-5 ดาว (%)', '5 ดาว', '4 ดาว', '3 ดาว', '2 ดาว', '1 ดาว', 'เฉลี่ยเดือนก่อน']]
  for (const b of d.branches) rows.push([b.code, b.name, b.count, fmt(b.avg), fmt(b.satisfied, 1), b.dist[4], b.dist[3], b.dist[2], b.dist[1], b.dist[0], b.prev.count ? fmt(b.prev.avg) : ''])
  const blob = new Blob(['﻿' + rows.map(r => r.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = `qdee-ratings-${d.month}.csv`; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
const printPage = () => window.print()
</script>

<template>
  <main class="container rep">
    <header class="r-head">
      <div>
        <small class="muted">Qdee · คิวดี</small>
        <h1>รายงานความพึงพอใจหลังชำระเงิน</h1>
        <p v-if="data" class="muted">{{ monthName(data.month) }} · {{ data.scope === 'all' ? 'ทุกสาขา' : branch?.name }}</p>
      </div>
      <div v-if="key" class="r-tools">
        <select v-model="month" class="input" aria-label="เดือน">
          <option v-for="m in months" :key="m" :value="m">{{ monthName(m) }}</option>
        </select>
        <button class="btn" :disabled="!data" @click="downloadCsv">ดาวน์โหลด Excel (CSV)</button>
        <button class="btn" :disabled="!data" @click="printPage">พิมพ์ / PDF</button>
        <button class="btn ghost" @click="signOut">ออก</button>
      </div>
    </header>

    <section v-if="!key" class="glass r-login">
      <h2>เข้าดูรายงาน</h2>
      <p class="muted">เลือกสาขา แล้วใส่รหัสผ่านของสาขาที่ผู้ดูแลระบบให้ไว้</p>
      <form @submit.prevent="signIn">
        <label for="rep-branch">สาขา</label>
        <select id="rep-branch" v-model="loginBranch" class="input">
          <option v-if="login.all" value="">ทุกสาขา (สำนักงานใหญ่)</option>
          <option v-for="b in login.branches" :key="b.code" :value="b.code">{{ b.name }} ({{ b.code }})</option>
        </select>
        <label for="rep-key">รหัสผ่าน</label>
        <input id="rep-key" v-model="keyInput" class="input" type="password" autocomplete="current-password" />
        <button class="btn primary" :disabled="!keyInput.trim() || (!login.all && !login.branches.length)">เข้าดูรายงาน</button>
      </form>
      <p v-if="!login.all && !login.branches.length && !err" class="muted">ยังไม่ได้ตั้งรหัสผ่านสาขาบนเซิร์ฟเวอร์</p>
    </section>
    <p v-if="err" class="err">{{ err }}</p>
    <p v-if="busy && !data" class="muted">กำลังโหลด…</p>

    <template v-if="data">
      <!-- every branch side by side (head office) -->
      <section v-if="data.scope === 'all'" class="glass r-block">
        <div class="b-title"><h2>สรุปทุกสาขา</h2><span class="muted">ผู้ตอบ {{ total.n.toLocaleString() }} คน · เฉลี่ย {{ fmt(total.avg) }} ดาว · พึงพอใจ {{ fmt(total.sat, 1) }}%</span></div>
        <div class="tbl-wrap">
          <table class="tbl">
            <thead><tr><th>สาขา</th><th class="n">ผู้ตอบ</th><th class="n">เฉลี่ย</th><th class="n">เทียบเดือนก่อน</th><th class="n">พึงพอใจ 4-5 ดาว</th></tr></thead>
            <tbody>
              <tr v-for="b in data.branches" :key="b.code" :class="{ on: b.code === pick }" tabindex="0" @click="pick = b.code" @keydown.enter="pick = b.code">
                <td><b>{{ b.name }}</b> <small class="muted mono">{{ b.code }}</small></td>
                <td class="n mono">{{ b.count.toLocaleString() }}</td>
                <td class="n mono">{{ b.count ? fmt(b.avg) : '-' }}</td>
                <td class="n mono" :class="b.count && b.prev.count ? (b.avg >= b.prev.avg ? 'up' : 'down') : ''">{{ b.count && b.prev.count ? delta(b.avg, b.prev.avg) : '-' }}</td>
                <td class="n mono">{{ b.count ? fmt(b.satisfied, 1) + '%' : '-' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <small class="muted">กดที่สาขาเพื่อดูรายละเอียดด้านล่าง</small>
      </section>

      <template v-if="branch">
        <h2 class="b-name">{{ branch.name }}</h2>
        <p v-if="!branch.count" class="glass r-block muted">ยังไม่มีคะแนนในเดือนนี้</p>
        <template v-else>
          <section class="kpis">
            <div class="kpi glass"><small class="muted">ผู้ให้คะแนน</small><b class="mono">{{ branch.count.toLocaleString() }}</b><small class="muted">{{ branch.prev.count ? `เดือนก่อน ${branch.prev.count.toLocaleString()} คน` : 'คน' }}</small></div>
            <div class="kpi glass"><small class="muted">คะแนนเฉลี่ย</small><b class="mono">{{ fmt(branch.avg) }} <span class="unit">/ 5</span></b><small :class="branch.prev.count ? (branch.avg >= branch.prev.avg ? 'up' : 'down') : 'muted'">{{ branch.prev.count ? `${delta(branch.avg, branch.prev.avg)} จากเดือนก่อน` : 'ยังไม่มีเดือนก่อนให้เทียบ' }}</small></div>
            <div class="kpi glass"><small class="muted">พึงพอใจ (4-5 ดาว)</small><b class="mono">{{ fmt(branch.satisfied, 1) }}<span class="unit">%</span></b><small :class="branch.prev.count ? (branch.satisfied >= branch.prev.satisfied ? 'up' : 'down') : 'muted'">{{ branch.prev.count ? `${delta(branch.satisfied, branch.prev.satisfied, 1)} จุด จากเดือนก่อน` : '' }}</small></div>
          </section>

          <section v-if="summary.length" class="glass r-block">
            <h3>สรุปจากผลคะแนน</h3>
            <ul class="summary">
              <li v-for="(a, i) in summary" :key="i" :class="a.tone"><span class="a-mark" aria-hidden="true">{{ a.tone === 'good' ? '✓' : a.tone === 'poor' ? '!' : 'i' }}</span><div><b>{{ a.title }}</b><span>{{ a.text }}</span></div></li>
            </ul>
          </section>

          <section class="glass r-block">
            <h3>คะแนนแต่ละระดับ</h3>
            <ul class="dist">
              <li v-for="s in [5, 4, 3, 2, 1]" :key="s" :title="`${s} ดาว: ${branch.dist[s - 1]} คน`">
                <span class="d-lab">{{ s }} ★</span>
                <span class="d-track"><span class="d-bar" :style="{ width: (branch.dist[s - 1] * 100 / maxDist) + '%' }"></span></span>
                <span class="d-val mono">{{ branch.dist[s - 1] }} <small class="muted">({{ Math.round(branch.dist[s - 1] * 100 / branch.count) }}%)</small></span>
              </li>
            </ul>
          </section>

          <section class="glass r-block">
            <h3>รายวัน</h3>
            <div class="days" role="img" :aria-label="`คะแนนเฉลี่ยรายวัน ${branch.byDay.length} วัน`">
              <div v-for="d in branch.byDay" :key="d.date" class="day" :title="`${dayLabel(d.date)} ${monthName(month)}: เฉลี่ย ${fmt(d.avg)} ดาว จาก ${d.n} คน`">
                <small class="mono d-avg">{{ fmt(d.avg, 1) }}</small>
                <span class="d-col"><span :style="{ height: (d.avg * 20) + '%' }"></span></span>
                <small class="mono muted">{{ dayLabel(d.date) }}</small>
              </div>
            </div>
            <small class="muted">ความสูง = คะแนนเฉลี่ยของวันนั้น (เต็ม 5) ชี้ที่แท่งเพื่อดูจำนวนคน</small>
          </section>
        </template>
      </template>
    </template>
  </main>
</template>

<style scoped>
.rep { max-width: 1080px; padding-bottom: 48px; display: flex; flex-direction: column; gap: 16px; }
.r-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; padding-top: 12px; }
.r-head h1 { margin: 2px 0; font-size: clamp(22px, 4vw, 30px); }
.r-head p { margin: 0; }
.r-tools { display: flex; flex-wrap: wrap; gap: 8px; }
.r-tools select { width: auto; }
.r-login { padding: 20px; max-width: 480px; }
.r-login form { display: flex; flex-direction: column; gap: 6px; }
.r-login label { font-weight: 600; font-size: 14.5px; margin-top: 4px; }
.r-login .btn { margin-top: 8px; }
.r-block { padding: 18px; border-radius: 16px; display: flex; flex-direction: column; gap: 12px; }
.r-block h3, .r-block h2 { margin: 0; font-size: 17px; }
.b-title { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
.b-name { margin: 8px 0 0; font-size: 21px; }
.tbl-wrap { overflow-x: auto; }
.tbl { width: 100%; border-collapse: collapse; font-size: 15px; }
.tbl th { text-align: left; font-weight: 600; color: var(--muted); font-size: 13.5px; padding: 6px 10px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.tbl td { padding: 10px; border-bottom: 1px solid var(--line); }
.tbl .n { text-align: right; }
.tbl tbody tr { cursor: pointer; }
.tbl tbody tr:hover, .tbl tbody tr.on { background: color-mix(in srgb, var(--accent) 9%, transparent); }
.tbl tbody tr:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.up { color: var(--ok, #15803d); }
.down { color: #c2410c; }
.kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.kpi { padding: 16px; border-radius: 16px; display: flex; flex-direction: column; gap: 2px; }
.kpi b { font-size: 34px; line-height: 1.15; }
.kpi .unit { font-size: 16px; color: var(--muted); font-weight: 500; }
.summary { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.summary li { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; border-radius: 12px; background: var(--panel-solid); border: 1px solid var(--line); }
.summary li div { display: flex; flex-direction: column; gap: 2px; }
.summary li span:not(.a-mark) { color: var(--muted); font-size: 14.5px; }
.a-mark { flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 13px; font-weight: 700; color: #fff; background: var(--muted); margin-top: 1px; }
.summary .poor .a-mark { background: #c2410c; }
.summary .good .a-mark { background: #15803d; }
.dist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.dist li { display: grid; grid-template-columns: 44px 1fr 92px; align-items: center; gap: 8px; }
.d-lab { font-weight: 600; color: var(--text); }
.d-track { height: 14px; }
.d-bar { display: block; height: 100%; min-width: 2px; background: #f5a524; border-radius: 0 4px 4px 0; }
.d-val { text-align: right; font-size: 14px; }
.days { display: flex; gap: 4px; align-items: stretch; height: 150px; overflow-x: auto; }
.day { flex: 1 0 22px; display: flex; flex-direction: column; align-items: center; gap: 3px; }
.d-avg { font-size: 11px; color: var(--muted); }
.d-col { flex: 1; width: 100%; max-width: 22px; display: flex; align-items: flex-end; border-bottom: 1px solid var(--line-strong); }
.d-col span { display: block; width: 100%; background: var(--accent); border-radius: 4px 4px 0 0; }
.day small:last-child { font-size: 11px; }
@media (max-width: 760px) {
  .kpis { grid-template-columns: 1fr; }
  .kpi b { font-size: 28px; }
}
@media print {
  .r-tools, .r-login { display: none !important; }
  .rep { max-width: none; }
  .r-block, .kpi { break-inside: avoid; box-shadow: none; border: 1px solid #ccc; background: #fff !important; }
}
</style>
