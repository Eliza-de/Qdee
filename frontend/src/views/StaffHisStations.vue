<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
const TABS = [{ id: 'map', label: '① จุดออกคิว + จับคู่สถานี' }, { id: 'rooms', label: '② ประเภทห้อง' }, { id: 'ins', label: '③ สิทธิ์ผู้ป่วย' }, { id: 'print', label: '④ จุดพิมพ์' }]
const tab = ref('map')
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, staffKey, can, loadMe } from '../api.js'

const stations = ref([])
const zones = ref([])
const enabled = ref(false)
const triggers = ref(['NRS', 'REG']) // where a queue is issued from: REG = the visit is opened, NRS = the OPD record is made
// the choice as check boxes: any of REG / NRS / SMR (whichever comes first issues it), at least one
async function pickTriggers (code, on) {
  const next = on ? [...new Set([...triggers.value, code])] : triggers.value.filter(x => x !== code)
  if (!next.length) { notify('⚠ ต้องเลือกอย่างน้อย 1 จุด'); return }
  busy.value = true
  try { triggers.value = (await api.saveHisTriggers(next)).triggers; notify('บันทึกจุดออกคิวแล้ว มีผลทันที') } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
// one queue per visit (VN) or per HN for the day
const ticketPer = ref('visit')
async function pickTicketPer (per) {
  busy.value = true
  try { ticketPer.value = (await api.saveHisTicketPer(per)).per; notify(per === 'hn' ? 'บันทึกแล้ว: HN เดียวออกคิวเดียวต่อวัน มีผลทันที' : 'บันทึกแล้ว: ออกคิวตาม Visit มีผลทันที') } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
// code -> zone id | '__skip' (do not issue a queue) | '__guide' (no queue, a guide slip only) | undefined (not set yet)
const choice = ref({})
const departments = ref([]) // the departments a station can feed (exam rooms, procedure rooms ...)
const deptPick = ref({}) // station code -> department id ('' = the exam department of the zone, found by itself)
const groupKeep = ref({}) // the patient group a station was tied to (kept when saving)
const hasDept = (id) => !!id && departments.value.some(d => d.id === id)
const examDepts = computed(() => departments.value.filter(d => d.entry && d.rooms))
const printers = ref([]) // the printer points a station can be bound to
const userPrinter = ref({}) // HIS user name -> printer id (registration kiosks sign in to the HIS with their own user)
const hisUsers = ref([]) // the users that registered today: { uid, reg, nrs }
const newUser = ref('')
const userRows = computed(() => { const m = new Map(hisUsers.value.map(u => [u.uid, u])); Object.keys(userPrinter.value).forEach(uid => { if (!m.has(uid)) m.set(uid, { uid, reg: 0, nrs: 0 }) }); return [...m.values()].sort((a, b) => (a.uid in userPrinter.value ? 0 : 1) - (b.uid in userPrinter.value ? 0 : 1) || b.reg - a.reg) })
function addUser () { const u = newUser.value.trim().toUpperCase(); if (!u) return; if (!(u in userPrinter.value)) userPrinter.value[u] = ''; newUser.value = '' }
// queue zone and / or letter by the patient's right: [{ station: '' (any), ins: '10', letter: 'S', zone: 'B' }]; saved with its own button
const insRules = ref([])
// one switch for every rule: how the rule's letter numbers the queue
const INS_MODES = [
  ['letter', 'แยกตัวอักษร (แบบเดิม)', 'คิวสิทธิ์นี้ได้ตัวอักษรของแถว นับแยก เช่น L001 L002'],
  ['reserve', 'เว้นเลขคิวไว้ให้สิทธิ์', 'ใช้ตัวอักษรของโซน แต่เว้นทุก N เลขไว้ให้สิทธิ์นี้ เช่น เว้นทุก 5: คนทั่วไปได้ B001-B004 B006… คนสิทธิ์นี้ได้ B005 B010… (เลขที่เว้นไว้เลขแรกที่ยังไม่ถูกเรียกผ่านไป) จึงเรียกเรียงเลขได้ ไม่ดูเป็นการข้ามคิว'],
  ['off', 'ปิด (ใช้ตัวอักษรของโซน)', 'ไม่ใช้ตัวอักษรของกติกา คิวสิทธิ์นี้ได้เลขของโซนเรียงต่อกับคนทั่วไป (การส่งไปโซนตามสิทธิ์ ของสถานีที่ยังไม่ผูกโซน ยังทำงานเหมือนเดิม)']
]
const insMode = ref('letter')
const insList = ref([]) // the rights in the HIS (InsMst): { code, name, today }
const insError = ref('')
const zoneLetters = ref([])
const insName = (code) => insList.value.find(i => i.code === String(code).trim())?.name || ''
const letterClash = (l) => !!l && zoneLetters.value.includes(String(l).toUpperCase())
function addInsRule () { insRules.value.push({ station: '', ins: '', letter: '', zone: '', every: 5 }) }
async function saveIns () {
  busy.value = true
  try {
    const r = await api.saveHisIns(insRules.value, insMode.value)
    insRules.value = r.rules
    insMode.value = r.mode || insMode.value
    notify('บันทึกการออกคิวตามสิทธิ์แล้ว มีผลกับการลงทะเบียนครั้งถัดไป')
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
const stationPrinter = ref({}) // station code -> printer id of the queue slip ('' = by the zone / the main printer)
const stationGuide = ref({}) // station code -> printer id of the guide slip ('' = the same printer as the queue slip)
const q = ref('')
const onlyToday = ref(false)
const bulk = ref('')
const busy = ref(false)
const err = ref('')
const toast = ref('')
const authed = !!staffKey()

const notify = (m) => { toast.value = m; setTimeout(() => (toast.value = ''), 3500) }
// a saved mapping takes effect a minute later: count it down (by the server's clock)
const waitSec = ref(0)
let waitUntil = 0
let waitTimer = null
const tickWait = () => { waitSec.value = Math.max(0, Math.ceil((waitUntil - Date.now()) / 1000)); if (!waitSec.value) { clearInterval(waitTimer); waitTimer = null } }
function startWait (pendingAt, serverNow) {
  clearInterval(waitTimer); waitTimer = null
  waitUntil = pendingAt ? Date.now() + (pendingAt - serverNow) : 0
  tickWait()
  if (waitSec.value) waitTimer = setInterval(tickWait, 1000)
}
onUnmounted(() => clearInterval(waitTimer))

async function load () {
  err.value = ''
  busy.value = true
  try {
    await loadMe()
    const r = await api.hisStations()
    stations.value = r.stations
    zones.value = r.zones || []
    enabled.value = r.enabled
    triggers.value = [...(r.triggers || ['NRS', 'REG'])]
    ticketPer.value = r.ticketPer || 'visit'
    printers.value = r.printers || []
    departments.value = r.departments || []
    // a department that was deleted since is dropped (the zone's exam department is used): sending it back made the server refuse the whole save
    deptPick.value = Object.fromEntries(r.stations.filter(s => hasDept(s.departmentId)).map(s => [s.code, s.departmentId]))
    groupKeep.value = Object.fromEntries(r.stations.filter(s => s.group).map(s => [s.code, s.group]))
    stationPrinter.value = Object.fromEntries(Object.entries(r.stationPrinters || {}).map(([c, v]) => [c, typeof v === 'object' && v ? v.queue : v]))
    stationGuide.value = Object.fromEntries(Object.entries(r.stationPrinters || {}).filter(([, v]) => typeof v === 'object' && v?.guide).map(([c, v]) => [c, v.guide]))
    userPrinter.value = { ...(r.userPrinters || {}) }
    startWait(r.pendingAt, r.now)
    api.hisIns().then(i => { insRules.value = (i.rules || []).map(x => ({ ...x })); insMode.value = i.mode || 'letter'; insList.value = i.insurances || []; insError.value = i.error || ''; zoneLetters.value = i.zoneLetters || [] }).catch(e => { insError.value = e.message })
    api.hisUsers().then(u => { hisUsers.value = u.users || [] }).catch(() => {})
    const c = {}
    for (const s of r.stations) {
      if (s.guide) c[s.code] = '__guide'
      else if (s.skip) c[s.code] = '__skip'
      else if (s.zone) c[s.code] = s.zone
    }
    choice.value = c
  } catch (e) { err.value = e.message } finally { busy.value = false }
}
onMounted(() => { if (authed) load() })

// the left side lists only the stations that have no choice yet: choosing one moves it to the right side until it is cancelled there
const shown = computed(() => {
  const t = q.value.trim().toLowerCase()
  return stations.value
    .filter(s => choice.value[s.code] === undefined && (!onlyToday.value || s.today > 0) && (!t || s.code.toLowerCase().includes(t) || s.name.toLowerCase().includes(t)))
})
const notSet = computed(() => stations.value.filter(s => choice.value[s.code] === undefined))
const byZone = computed(() => zones.value.map(z => ({ ...z, list: stations.value.filter(s => choice.value[s.code] === z.id) })).filter(g => g.list.length))
const skipped = computed(() => stations.value.filter(s => choice.value[s.code] === '__skip'))
const guided = computed(() => stations.value.filter(s => choice.value[s.code] === '__guide'))
// a choice that is a zone (issues queues), not "do not issue" / "guide slip only"
const isZoneChoice = (v) => !!v && !String(v).startsWith('__')

function setChoice (code, value) { if (value === '__none') delete choice.value[code]; else choice.value[code] = value }
function applyBulk (list) {
  if (bulk.value === '') return
  list.forEach(s => setChoice(s.code, bulk.value))
  bulk.value = ''
}

async function save () {
  busy.value = true
  try {
    // "@A" = the queue runs in zone A (the department is the zone's exam department), "" = do not issue
    const map = Object.fromEntries(Object.entries(choice.value).map(([code, v]) => [code, v === '__skip' ? '' : v === '__guide' ? '!guide' : `${deptPick.value[code] || ''}@${v}${groupKeep.value[code] ? '@' + groupKeep.value[code] : ''}`]))
    // a station saved earlier with a department only (no zone) is not in `choice`: keep it, or saving would silently drop it
    for (const s of stations.value) if (s.via === 'page' && hasDept(s.departmentId) && choice.value[s.code] === undefined && !s.skip) map[s.code] = `${s.departmentId}${s.zone || s.group ? '@' + (s.zone || '') : ''}${s.group ? '@' + s.group : ''}`
    const wasMapped = stations.value.some(s => s.via === 'page')
    if (!Object.keys(map).length && wasMapped && !await askConfirm('จะล้างการจับคู่ทุกหน่วยงานเป็นว่าง ระบบจะไม่ออกคิวจาก HIS เลย ต้องการล้างจริงหรือไม่?')) { busy.value = false; return }
    const pm = Object.fromEntries(Object.entries(stationPrinter.value).filter(([code, id]) => id && isZoneChoice(choice.value[code])).map(([code, id]) => [code, stationGuide.value[code] && stationGuide.value[code] !== id ? { queue: id, guide: stationGuide.value[code] } : id])) // only stations that issue queues
    const um = Object.fromEntries(Object.entries(userPrinter.value).filter(([, id]) => id))
    const r = await api.saveHisStations(map, pm, um, !Object.keys(map).length)
    startWait(r.pendingAt, r.now)
    notify(r.pendingAt ? `บันทึกแล้ว (${r.saved} หน่วยงาน) การจับคู่มีผลใน ${waitSec.value} วินาที` : `บันทึกแล้ว (${r.saved} หน่วยงาน)`)
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
</script>

<template>
  <SettingsFrame>
    <template #lead>เลือกว่าหน่วยงานที่ลงทะเบียนใน HIS (<code>OcmNrsStn</code>) แต่ละแห่งให้คิวไปรันใน<b>โซนไหน</b> หลายหน่วยงานใช้โซนเดียวกันได้ เลือก <b>ไม่ออกคิว</b> สำหรับหน่วยงานที่ไม่ต้องใช้คิว (เช่นฉุกเฉิน) หน่วยงานที่ยังไม่เลือกจะยังไม่ออกคิว</template>
    <template v-if="authed && can('master.manage') && stations.length" #actions>
      <button class="btn primary" :disabled="busy" @click="save">บันทึกการจับคู่</button>
    </template>

    <details class="how">
      <summary><b>หน้านี้ทำอะไร</b></summary>
      <p>เมื่อผู้ป่วยลงทะเบียนใน HIS ระบบดูว่าลงทะเบียนที่ <b>หน่วยงาน</b> ไหน (ตารางด้านล่าง ซ้าย = รหัสและชื่อใน HIS) แล้วออกบัตรคิวให้ในโซนที่คุณเลือกในคอลัมน์ขวา ไม่ต้องเลือกแผนก ระบบใช้แผนกห้องตรวจที่มีห้องอยู่ในโซนนั้นเอง</p>
      <p class="ex">ตัวอย่าง: หน่วยงาน <b>11 · ห้องตรวจ 1</b> → โซน <b>A</b> = ผู้ป่วยที่ลงทะเบียนที่ 11 ได้คิว A001 ไปห้องตรวจของโซน A</p>
      <p class="muted small">กลุ่มผู้ป่วย (ประกันสังคม / เงินสด / ปกส.) ไม่ต้องเลือกที่นี่ ผูกกลุ่มกับโซนไว้ที่หน้า "กลุ่ม โซน และช่อง" แล้ว · หน่วยงานที่ยังไม่เลือก (แถวสีเหลือง) ยังไม่ออกคิว แต่ไม่หาย ออกให้ทันทีเมื่อเลือกแล้วบันทึก · หน่วยงานที่เลือกแล้วจะย้ายไปอยู่ทางขวา (กด ✕ เพื่อยกเลิก) · เพิ่มหรือลดสถานีได้ตลอด การจับคู่มีผลหลังกดบันทึก 1 นาที · ถ้าสถานีเปลี่ยนโซนขณะมีคิวรออยู่ คิวเดิมจะถูกยกเลิกและออกเลขใหม่ต่อท้ายโซนใหม่ (คิวที่ถูกเรียกแล้วไม่เปลี่ยน) · ถ้าอยู่โซนเดิมแต่สิทธิ์ใน HIS เปลี่ยนจนได้ตัวอักษรหรือเลขคนละแบบ (ตามแท็บ ③) ก็ออกเลขใหม่เช่นกัน · เลือกหลายหน่วยงานพร้อมกัน: ค้นหาด้านบน แล้วใช้ "ตั้งทั้งหมดที่แสดงอยู่เป็น…" · ห้องตรวจของแต่ละโซนตั้งที่หน้า "ตั้งค่าแผนกและห้อง"</p>
    </details>

    <p v-if="!authed || !can('master.manage')" class="warn">ต้องเข้าสู่ระบบด้วยผู้ดูแลระบบหรือหัวหน้างานก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-else-if="!enabled" class="note">ตอนนี้ระบบออกคิวอัตโนมัติจาก HIS ยัง<b>ปิดอยู่</b> (ตั้ง <code>HIS_QUEUE_ENABLED=true</code> ใน <code>server/.env</code> แล้วเปิดเซิร์ฟเวอร์ใหม่) การจับคู่ที่บันทึกไว้จะใช้ตอนเปิด</p>
    <p v-if="err" class="warn">⚠ {{ err }}</p>
    <p v-if="authed && !zones.length && !err" class="warn">ยังไม่มีโซน สร้างที่หน้า <router-link to="/staff/routing">กลุ่ม โซน และช่อง</router-link> ก่อน</p>

    <p v-if="waitSec" class="note" role="status">⏳ การจับคู่ที่บันทึกไว้จะมีผลใน <b class="mono">{{ waitSec }}</b> วินาที · แก้แล้วกดบันทึกใหม่ได้ (เริ่มนับใหม่) · คิวที่ยังรอของสถานีที่เปลี่ยนโซน จะถูกยกเลิกและออกเลขใหม่</p>

    <nav class="stabs">
      <button v-for="t in TABS" :key="t.id" type="button" :class="{ on: tab === t.id }" @click="tab = t.id">{{ t.label }}</button>
    </nav>

    <section v-show="tab === 'map'" v-if="authed && can('master.manage')" class="glass opts">
      <fieldset>
        <legend>ออกคิวเมื่อ</legend>
        <label><input type="checkbox" :checked="triggers.includes('REG')" :disabled="busy" @change="pickTriggers('REG', $event.target.checked)"> REG — เมื่อเปิด Visit (ลงทะเบียน)</label>
        <label><input type="checkbox" :checked="triggers.includes('NRS')" :disabled="busy" @change="pickTriggers('NRS', $event.target.checked)"> NRS — เมื่อออก OPD record (ซักประวัติ)</label>
        <label><input type="checkbox" :checked="triggers.includes('SMR')" :disabled="busy" @change="pickTriggers('SMR', $event.target.checked)"> SMR — เมื่อลงทะเบียนจาก Smartregister (SMARTHOSP)</label>
        <small class="muted">เลือกได้หลายจุด (ต้องมีอย่างน้อย 1) · จุดไหนมาก่อนออกคิวก่อน และไม่ออกซ้ำต่อ 1 Visit · มีผลทันที</small>
      </fieldset>
      <fieldset>
        <legend>ผู้ป่วย 1 คน ได้กี่คิว</legend>
        <label><input type="radio" name="ticketPer" :checked="ticketPer === 'visit'" :disabled="busy" @change="pickTicketPer('visit')"> ตาม Visit — เปิด 2 VN ได้ 2 คิว (แบบเดิม)</label>
        <label><input type="radio" name="ticketPer" :checked="ticketPer === 'hn'" :disabled="busy" @change="pickTicketPer('hn')"> ตาม HN — HN เดียวได้คิวเดียวต่อวัน (VN ที่เปิดเพิ่มใช้คิวเดิม)</label>
        <small v-if="ticketPer === 'department'" class="warn">ตอนนี้ตั้งใน .env ว่า HIS_QUEUE_TICKET_PER=department (คิวแยกตามแผนก) เลือกด้านบนเพื่อเปลี่ยน</small>
        <small class="muted">มีผลทันทีกับคิวที่ออกใหม่ · แบบตาม HN: ผู้ป่วยที่ได้คิวแล้ววันนี้ จะไม่ได้คิวใหม่อีกจนถึงเที่ยงคืน แม้ตรวจเสร็จแล้วกลับมาเปิด Visit ใหม่</small>
      </fieldset>
    </section>

    <template v-if="stations.length">
     <div v-show="tab === 'map'">
      <section class="glass bar">
        <input class="input" v-model="q" placeholder="ค้นหารหัสหรือชื่อหน่วยงาน" />
        <label class="chk"><input type="checkbox" v-model="onlyToday" /> เฉพาะที่มีลงทะเบียนวันนี้</label>
        <span class="muted">ทั้งหมด {{ stations.length }} · ยังไม่ได้เลือก {{ notSet.length }} · เลือกแล้ว {{ stations.length - notSet.length }}</span>
        <span class="grow"></span>
        <select class="input" v-model="bulk">
          <option value="">ตั้งทั้งหมดที่แสดงอยู่เป็น…</option>
          <option value="__skip">ไม่ออกคิว</option>
          <option value="__guide">ใบนำทางอย่างเดียว (ไม่ออกคิว)</option>
          <option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }} ({{ z.example }})</option>
        </select>
        <button class="btn ghost" :disabled="bulk === ''" @click="applyBulk(shown)">ใช้กับที่แสดง ({{ shown.length }})</button>
      </section>

      <section class="two">
        <div class="glass block">
          <div class="scroll">
            <table>
              <thead><tr><th>รหัส</th><th>ชื่อหน่วยงานใน HIS</th><th>วันนี้</th><th>เลือกโซน</th></tr></thead>
              <tbody>
                <tr v-for="s in shown" :key="s.code" :class="{ unset: s.today > 0 }">
                  <td class="mono"><b>{{ s.code }}</b></td>
                  <td>{{ s.name || '—' }}</td>
                  <td class="mono">{{ s.today || '' }}</td>
                  <td>
                    <select class="input" :value="choice[s.code] === undefined ? '__none' : choice[s.code]" @change="e => setChoice(s.code, e.target.value)">
                      <option value="__none">— เลือก —</option>
                      <option value="__skip">ไม่ออกคิว</option>
                      <option value="__guide">ใบนำทางอย่างเดียว</option>
                      <option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }} ({{ z.example }})</option>
                    </select>
                  </td>
                </tr>
                <tr v-if="!shown.length"><td colspan="4" class="muted">{{ notSet.length ? 'ไม่พบหน่วยงานที่ค้นหา' : 'เลือกครบทุกหน่วยงานแล้ว 🎉 (ดูได้ทางขวา กด ✕ ถ้าอยากยกเลิก)' }}</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="glass block">
          <div class="section-title">เลือกแล้ว (กด ✕ เพื่อยกเลิก)</div>
          <p class="muted small">เคล็ดลับ: พิมพ์ค้นหา (เช่น "ห้องตรวจ") แล้วใช้ "ตั้งทั้งหมดที่แสดงอยู่เป็น…" ด้านบน จะตั้งหลายหน่วยงานเป็นโซนเดียวกันได้ในครั้งเดียว</p>
          <div v-for="g in byZone" :key="g.id" class="grp">
            <b>{{ g.name }}</b> <span class="muted">({{ g.list.length }}) · เลข {{ g.example }}</span>
            <div class="tags"><span v-for="s in g.list" :key="s.code" class="chip pickd"><b class="cc">{{ s.code }}</b>{{ s.name }}<button class="x" title="ยกเลิก (กลับไปรายการด้านซ้าย)" @click="setChoice(s.code, '__none')">✕</button></span></div>
          </div>
          <div v-if="skipped.length" class="grp">
            <b>ไม่ออกคิว</b> <span class="muted">({{ skipped.length }})</span>
            <div class="tags"><span v-for="s in skipped" :key="s.code" class="chip pickd"><b class="cc">{{ s.code }}</b>{{ s.name }}<button class="x" title="ยกเลิก (กลับไปรายการด้านซ้าย)" @click="setChoice(s.code, '__none')">✕</button></span></div>
          </div>
          <div v-if="guided.length" class="grp">
            <b>ใบนำทางอย่างเดียว (ไม่ออกคิว)</b> <span class="muted">({{ guided.length }}) · พิมพ์ที่เครื่องพิมพ์ที่ผูกกับ IP ของเครื่องที่ลงทะเบียน (ตั้งที่ <router-link to="/staff/printers">เครื่องพิมพ์บัตรคิว</router-link>)</span>
            <div class="tags"><span v-for="s in guided" :key="s.code" class="chip pickd"><b class="cc">{{ s.code }}</b>{{ s.name }}<button class="x" title="ยกเลิก (กลับไปรายการด้านซ้าย)" @click="setChoice(s.code, '__none')">✕</button></span></div>
          </div>
          <p v-if="!byZone.length && !skipped.length && !guided.length" class="muted">ยังไม่ได้เลือกหน่วยงานใด</p>
        </div>
      </section>
     </div>
    </template>
    <section v-show="tab === 'rooms'" v-if="stations.length && examDepts.length > 1" class="glass block prn">
      <div class="section-title">🩺 ประเภทห้องของแต่ละหน่วยงาน (ห้องตรวจ / ห้องหัตถการ ...)</div>
      <p class="muted small">คิวของหน่วยงานที่เลือกโซนไว้ จะไปอยู่ในแผนก "ห้องตรวจ" ของโซนนั้นโดยอัตโนมัติ ถ้าหน่วยงานนี้เป็นของ <b>ห้องหัตถการ</b> (หรือแผนกอื่น) ให้เลือกประเภทห้องที่นี่ คิวถึงจะขึ้นในหน้าเรียกคิวของห้องประเภทนั้น แล้วกด "บันทึก" ด้านบน</p>
      <table>
        <thead><tr><th>รหัส</th><th>หน่วยงาน</th><th>โซน</th><th>ประเภทห้อง</th></tr></thead>
        <tbody>
          <tr v-for="s in stations.filter(x => isZoneChoice(choice[x.code]))" :key="s.code">
            <td class="mono"><b>{{ s.code }}</b></td>
            <td>{{ s.name || '—' }}</td>
            <td>{{ zones.find(z => z.id === choice[s.code])?.name || choice[s.code] }}</td>
            <td>
              <select class="input" :value="deptPick[s.code] || ''" @change="e => (deptPick[s.code] = e.target.value)">
                <option value="">— อัตโนมัติ (ห้องตรวจของโซน) —</option>
                <option v-for="d in examDepts" :key="d.id" :value="d.id">{{ d.name }}</option>
              </select>
            </td>
          </tr>
          <tr v-if="!stations.some(x => isZoneChoice(choice[x.code]))"><td colspan="4" class="muted">เลือกโซนให้หน่วยงานด้านบนก่อน</td></tr>
        </tbody>
      </table>
    </section>
    <section v-show="tab === 'ins'" v-if="stations.length" class="glass block prn">
      <div class="section-title">🏷 โซนและตัวอักษรคิวตามสิทธิ์ผู้ป่วย (<code>OcmInsCod</code>)</div>
      <p class="muted small"><b>ดูโซนของสถานีก่อน แล้วจึงดูสิทธิ์</b> · สถานีที่ผูกโซนไว้แล้ว คิวอยู่ในโซนนั้นเสมอ ไม่ถูกย้ายตามสิทธิ์ · แถวที่เลือก <b>โซน</b> คือกติกาของโซนนั้น ใช้เฉพาะกับผู้ป่วยที่ลงทะเบียนที่สถานีของโซนเดียวกัน เลขคิวจะใช้ <b>ตัวอักษร</b> ของแถวนั้น (เช่น โซน B + สิทธิ์ 10 + L = L001 เรียกในโซน B นับแยกตามตัวอักษร เริ่มใหม่ทุกวัน) · แถวที่ไม่เลือกโซน ใช้กับทุกโซน · สิทธิ์เดียวกันตั้งได้หลายแถว แยกตามโซน · สถานีที่ยังไม่ได้ผูกโซน (ไปห้องตรวจ) จะถูกส่งไปโซนของแถวที่ตรงสิทธิ์ · สิทธิ์ที่ไม่ได้ตั้ง ออกตามสถานีเหมือนเดิม · สถานีการเงิน ห้องยา เจาะเลือด ไม่ถูกเปลี่ยน · แถวที่ระบุสถานี ชนะแถวที่เป็น "ทุกสถานี" · กด "บันทึกสิทธิ์" ของส่วนนี้</p>
      <p v-if="insError" class="warn">⚠ อ่านรายชื่อสิทธิ์จาก HIS ไม่ได้: {{ insError }} (ยังพิมพ์รหัสสิทธิ์เองได้)</p>
      <div class="insmode">
        <b>การออกเลขคิวตามสิทธิ์</b>
        <label v-for="m in INS_MODES" :key="m[0]" :class="{ on: insMode === m[0] }"><input type="radio" v-model="insMode" :value="m[0]" /> <span><b>{{ m[1] }}</b><br /><small class="muted">{{ m[2] }}</small></span></label>
        <small class="muted">เปลี่ยนแล้วกด "บันทึกสิทธิ์" ด้านล่าง มีผลกับคิวที่ออกใหม่ คิวที่ออกไปแล้วไม่เปลี่ยน</small>
      </div>
      <datalist id="insCodes"><option v-for="i in insList" :key="i.code" :value="i.code">{{ i.name }}</option></datalist>
      <table>
        <thead><tr><th>สถานี</th><th>รหัสสิทธิ์</th><th>ชื่อสิทธิ์ใน HIS</th><th>โซนของสถานี</th><th>ตัวอักษร (ว่าง = ใช้ของโซน)</th><th v-if="insMode === 'reserve'">เว้นทุกกี่เลข</th><th></th></tr></thead>
        <tbody>
          <tr v-for="(r, i) in insRules" :key="i">
            <td><select class="input" v-model="r.station"><option value="">ทุกสถานี</option><option v-for="s in stations" :key="s.code" :value="s.code">{{ s.code }} · {{ s.name }}</option></select></td>
            <td><input class="input ins" v-model="r.ins" list="insCodes" placeholder="เช่น 10" maxlength="6" /></td>
            <td class="muted">{{ insName(r.ins) || '—' }}</td>
            <td><select class="input" v-model="r.zone"><option value="">— ทุกโซน —</option><option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }} ({{ z.example }})</option></select></td>
            <td><input class="input ltr" v-model="r.letter" maxlength="1" placeholder="S" @input="r.letter = r.letter.toUpperCase()" /><span v-if="letterClash(r.letter) && insMode === 'letter'" class="warn small"> ซ้ำกับโซน</span></td>
            <td v-if="insMode === 'reserve'"><input v-if="r.letter" class="input ltr" type="number" min="2" max="50" v-model.number="r.every" placeholder="5" /><span v-else class="muted small">ใส่ตัวอักษรก่อน</span></td>
            <td><button class="btn ghost" @click="insRules.splice(i, 1)">✕</button></td>
          </tr>
          <tr v-if="!insRules.length"><td colspan="7" class="muted">ยังไม่มีกติกา คิวออกตามสถานีและตัวอักษรของโซนทั้งหมด</td></tr>
        </tbody>
      </table>
      <div class="adduser"><button class="btn ghost" @click="addInsRule">+ เพิ่มกติกา</button><button class="btn primary" :disabled="busy" @click="saveIns">บันทึกสิทธิ์</button></div>
    </section>
    <section v-show="tab === 'print'" v-if="stations.length && printers.length" class="glass block prn">
      <div class="section-title">🖨 จุดพิมพ์ของแต่ละหน่วยงาน (ใช้กับคิวที่ออกจาก <b>NRS</b>)</div>
      <p class="muted small">คิวที่ออกจาก REG (เปิด Visit) พิมพ์ตามเครื่องที่ลงทะเบียน (IP) ส่วนคิวที่ออกจาก NRS (OPD record) พิมพ์ที่จุดพิมพ์ที่ผูกกับหน่วยงานไว้ตรงนี้ เลือกครั้งเดียวต่อหน่วยงาน แล้วกด "บันทึก" ด้านบน · ถ้าไม่เลือก จะพิมพ์ตามโซนหรือเครื่องหลัก</p>
      <table>
        <thead><tr><th>รหัส</th><th>หน่วยงาน</th><th>โซน</th><th>ใบคิว พิมพ์ที่</th><th>ใบนำทาง พิมพ์ที่</th></tr></thead>
        <tbody>
          <tr v-for="s in stations.filter(x => isZoneChoice(choice[x.code]))" :key="s.code">
            <td class="mono"><b>{{ s.code }}</b></td>
            <td>{{ s.name || '—' }}</td>
            <td>{{ zones.find(z => z.id === choice[s.code])?.name || choice[s.code] }}</td>
            <td>
              <select class="input" :value="stationPrinter[s.code] || ''" @change="e => (stationPrinter[s.code] = e.target.value)">
                <option value="">— ตามโซน / เครื่องหลัก —</option>
                <option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }} [{{ p.id }}]{{ p.kind === 'reg' ? ' · ลงทะเบียน' : '' }}</option>
              </select>
            </td>
            <td>
              <select class="input" :value="stationGuide[s.code] || ''" :disabled="!stationPrinter[s.code]" :title="stationPrinter[s.code] ? '' : 'เลือกเครื่องพิมพ์ใบคิวก่อน'" @change="e => (stationGuide[s.code] = e.target.value)">
                <option value="">— เครื่องเดียวกับใบคิว —</option>
                <option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }} [{{ p.id }}]</option>
              </select>
            </td>
          </tr>
          <tr v-if="!stations.some(x => isZoneChoice(choice[x.code]))"><td colspan="5" class="muted">เลือกโซนให้หน่วยงานด้านบนก่อน แล้วจะมาให้เลือกจุดพิมพ์ที่นี่</td></tr>
        </tbody>
      </table>
    </section>
    <section v-show="tab === 'print'" v-if="stations.length && printers.length" class="glass block prn">
      <div class="section-title">🖨 จุดพิมพ์ตามผู้ใช้ HIS (ใช้กับคิวที่ออกจาก <b>REG</b> เช่น ตู้ลงทะเบียน)</div>
      <p class="muted small">ตู้ลงทะเบียนแต่ละตู้ล็อกอิน HIS ด้วยชื่อผู้ใช้ของตัวเอง เลือกจุดพิมพ์ให้ผู้ใช้นั้นไว้ที่นี่ คิวที่ผู้ใช้นั้นเปิด Visit จะพิมพ์ที่จุดพิมพ์นี้เองอัตโนมัติ (รายชื่อมาจากผู้ที่เปิด Visit วันนี้ หรือพิมพ์เพิ่มเอง) · ผู้ใช้ที่ไม่ได้เลือก จะพิมพ์ตามเครื่องที่ล็อกอิน (IP) แทน</p>
      <table>
        <thead><tr><th>ผู้ใช้ HIS</th><th>วันนี้ (REG / NRS)</th><th>พิมพ์ที่</th></tr></thead>
        <tbody>
          <tr v-for="u in userRows" :key="u.uid">
            <td class="mono"><b>{{ u.uid }}</b></td>
            <td class="mono">{{ u.reg }} / {{ u.nrs }}</td>
            <td>
              <select class="input" :value="userPrinter[u.uid] || ''" @change="e => (userPrinter[u.uid] = e.target.value)">
                <option value="">— ตามเครื่องที่ล็อกอิน (IP) —</option>
                <option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }} [{{ p.id }}]{{ p.kind === 'reg' ? ' · ลงทะเบียน' : '' }}</option>
              </select>
            </td>
          </tr>
          <tr v-if="!userRows.length"><td colspan="3" class="muted">ยังไม่มีผู้ใช้ที่ลงทะเบียนวันนี้ (พิมพ์ชื่อผู้ใช้เพิ่มเองด้านล่างได้)</td></tr>
        </tbody>
      </table>
      <div class="adduser"><input class="input" v-model="newUser" placeholder="ชื่อผู้ใช้ HIS ของตู้ เช่น KIOSK1" @keyup.enter="addUser" /><button class="btn ghost" @click="addUser">+ เพิ่มผู้ใช้</button></div>
    </section>
    <p v-else-if="busy" class="muted">กำลังโหลดรายชื่อจาก HIS…</p>

    <div v-if="toast" class="toast">{{ toast }}</div>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
.how { padding: 10px 16px; margin: 0 0 16px; border: 1px solid var(--line); border-radius: 12px; }
.how summary { cursor: pointer; color: var(--muted); }
.how[open] summary { margin-bottom: 8px; }
.how .ex { padding: 8px 12px; border-radius: 10px; background: rgba(56, 189, 248, .1); }
.note { padding: 10px 14px; border-radius: 10px; background: rgba(251, 191, 36, .1); border: 1px solid rgba(251, 191, 36, .3); }
.bar { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; padding: 12px 14px; margin-bottom: 16px; }
.bar .input { width: auto; min-width: 190px; padding: 9px 14px; line-height: 1.6; } /* no fixed height: Thai vowels and tone marks need the room */
.grow { flex: 1; }
.opts { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px 28px; }
.opts fieldset { margin: 0; padding: 0; border: 0; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.opts legend { padding: 0; margin-bottom: 8px; font-weight: 700; }
.opts label { display: flex; gap: 8px; align-items: flex-start; font-size: 14.5px; line-height: 1.5; }
.opts input { margin-top: 5px; flex: none; }
.opts small { font-size: 13px; line-height: 1.5; }
.chk { display: flex; gap: 6px; align-items: center; font-size: 14px; color: var(--muted); }
.two { display: grid; grid-template-columns: 1.6fr 1fr; gap: 16px; align-items: start; }
.block { padding: 16px; }
.scroll { overflow: auto; max-height: 68vh; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; color: var(--muted); font-weight: 500; padding: 8px 10px; border-bottom: 1px solid var(--line-strong); position: sticky; top: 0; background: var(--panel-solid); white-space: nowrap; }
td { padding: 6px 10px; border-bottom: 1px solid var(--line); }
td .input { padding: 7px 12px; line-height: 1.6; min-width: 210px; }
tr.unset td { background: rgba(251, 191, 36, .07); }
.grp { margin-bottom: 14px; }
.small { font-size: 13px; margin: 2px 0 10px; }
.chip.pickd { display: inline-flex; align-items: center; gap: 6px; }
.chip .cc { color: var(--text); }
.chip .x { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0 2px; font: inherit; }
.chip .x:hover { color: var(--danger); }
.tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.toast { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: var(--panel-solid); border: 1px solid var(--line-strong); padding: 10px 18px; border-radius: 12px; }
@media (max-width: 900px) { .two { grid-template-columns: 1fr; } }
.trig { min-width: 320px; }
.adduser { display: flex; gap: 10px; margin-top: 12px; max-width: 520px; }
.insmode { display: grid; gap: 6px; margin: 10px 0 14px; padding: 10px 12px; border: 1px solid var(--border, rgba(127,127,127,.3)); border-radius: 10px; }
.insmode label { display: flex; gap: 8px; align-items: flex-start; padding: 6px 8px; border-radius: 8px; cursor: pointer; }
.insmode label.on { background: rgba(34, 211, 238, .12); }
.insmode input { margin-top: 4px; }
.prn { margin-top: 16px; }
.prn .input.ins { min-width: 90px; width: 110px; }
.prn .input.ltr { min-width: 60px; width: 70px; text-align: center; text-transform: uppercase; }
.prn table { width: 100%; border-collapse: collapse; }
.prn th { text-align: left; color: var(--muted); font-weight: 500; padding: 6px 10px; }
.prn td { padding: 6px 10px; border-top: 1px solid var(--line); }
.stabs { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--line, rgba(255,255,255,.12)); margin: 14px 0; }
.stabs button { font: inherit; background: none; border: 0; border-bottom: 3px solid transparent; color: var(--muted); padding: 8px 14px; cursor: pointer; }
.stabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
</style>
