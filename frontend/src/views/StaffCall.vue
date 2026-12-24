<script setup>
// The page another program opens:  /staff/call?com=<OcmNum>&uid=<HIS user code>
// Shows only that patient's queue ticket and calls it (Thai, English, or Thai + English) from the room this computer is locked to.
// The room is picked behind the small gear (zone, then room) and locked on this computer; a PIN is optional (a convenience, not security).
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import { api, socket, STATUS } from '../api.js'
import { t, prefs, applyPrefs } from '../prefs.js'

const route = useRoute()
const com = String(route.query.com || '').trim()
const uid = String(route.query.uid || '').trim()

const LOCK_KEY = 'embedRoom'
const read = () => { try { return JSON.parse(localStorage.getItem(LOCK_KEY) || 'null') } catch { return null } }
const lock = ref(read()) // { dept, room, label, zone, zoneName, pin }

const ticket = ref(null)
const user = ref(null)
const loaded = ref(false)
const error = ref('')
const notice = ref('')
const busy = ref(false)
// finishing the visit in the room: send on to the extra steps (blood draw / X-ray / dental) or just finish (then it goes to pharmacy / cashier)
const finish = ref(null) // { addons, needZone, needGroup, zones, groups } while the patient is being seen
const guide = ref(null) // a registration at a guide-only station (no queue): { station, printed, held, patientName, hn }
const picked = ref([])
const confirming = ref(false)
const finGroup = ref('')
const finZone = ref('')

// ?demo=guide: how the page looks for a guide-only registration, with made-up data, without the HIS or the server (nothing is printed)
const demo = route.query.demo === 'guide'
const demoPrinted = ref(false)
async function refresh () {
  if (demo) {
    guide.value = { station: '05', printed: demoPrinted.value, held: demoPrinted.value ? '' : 'ไม่มีเครื่องพิมพ์ของ IP 10.0.0.5 — ผูก IP กับเครื่องพิมพ์ที่หน้า "เครื่องพิมพ์บัตรคิว" (เครื่องพิมพ์ต้องเป็นโหมดอัตโนมัติ)', patientName: 'นายตัวอย่าง ใบนำทาง', hn: '66 55' }
    ticket.value = null; error.value = ''; loaded.value = true; return
  }
  if (!com || !uid) { error.value = 'ลิงก์ต้องมี ?com=<เลขทะเบียน>&uid=<รหัสผู้ใช้>'; loaded.value = true; return }
  try {
    const r = await api.embedVisit(com, uid)
    user.value = r.user; ticket.value = r.ticket; finish.value = r.finish; guide.value = r.guide || null; error.value = ''
    picked.value = picked.value.filter(id => r.finish?.addons.some(a => a.id === id))
    if (!r.finish) confirming.value = false
  } catch (e) { error.value = e.message } finally { loaded.value = true }
}

const pickedNames = computed(() => (finish.value?.addons || []).filter(a => picked.value.includes(a.id)).map(a => a.name))
const needMore = computed(() => !!finish.value && ((finish.value.needGroup && !finGroup.value) || (finish.value.needZone && !finZone.value)))
async function complete () {
  if (!lock.value || busy.value) return
  busy.value = true; notice.value = ''
  const names = pickedNames.value
  try {
    const r = await api.embedComplete(com, uid, lock.value.dept, lock.value.room, picked.value, finGroup.value, finZone.value)
    ticket.value = r.ticket; finish.value = r.finish; picked.value = []; confirming.value = false; error.value = ''
    notice.value = names.length ? `ส่งต่อแล้ว: ${names.join(', ')}` : 'ตรวจเสร็จแล้ว คิวไปขั้นตอนถัดไป (ห้องยา/การเงิน)'
  } catch (e) { error.value = e.message; confirming.value = false } finally { busy.value = false }
}

// print the guide slip again, at the printer bound to this computer's IP
async function reprintGuide () {
  if (busy.value) return
  if (demo) { demoPrinted.value = true; notice.value = 'ส่งพิมพ์ใบนำทางที่ เครื่องพิมพ์ชั้น 1 แล้ว (ตัวอย่าง ไม่ได้พิมพ์จริง)'; refresh(); return }
  busy.value = true; notice.value = ''
  try { const r = await api.embedGuidePrint(com, uid); notice.value = `ส่งพิมพ์ใบนำทางที่ ${r.printerName} แล้ว`; error.value = ''; refresh() } catch (e) { error.value = e.message } finally { busy.value = false }
}

async function call (lang) {
  if (!lock.value || busy.value) return
  busy.value = true; notice.value = ''
  try {
    const r = await api.embedCall(com, uid, lock.value.dept, lock.value.room, lang)
    ticket.value = r.ticket; error.value = ''
    notice.value = `เรียกคิว ${r.ticket.number} ที่ ${lock.value.label} แล้ว`
  } catch (e) { error.value = e.message } finally { busy.value = false }
}

// ---- settings behind the gear ----
const open = ref(false)
const depts = ref([])
const cfg = ref({ zones: [], counterZone: {}, counterGroup: {} })
const pickZone = ref('')
const pin = ref('')
const unlockPin = ref('')
const settingsErr = ref('')
const FIXED = ['REG', 'FIN', 'PHA', 'LAB', 'XRY'] // not exam rooms

const examZones = computed(() => cfg.value.zones.filter(z => z.id && z.kind !== 'reg'))
const roomInZone = (z, deptId, name) => {
  const many = cfg.value.counterZones?.[deptId]?.[name]
  const set = many?.length ? many : (cfg.value.counterZone?.[deptId]?.[name] ? [cfg.value.counterZone[deptId][name]] : [])
  return set.length ? set.includes(z.id) : !!z.groups?.length && z.groups.includes(cfg.value.counterGroup?.[deptId]?.[name])
}
const zoneRooms = computed(() => {
  const z = examZones.value.find(x => x.id === pickZone.value)
  if (!z) return []
  return depts.value.filter(d => !FIXED.includes(d.id)).flatMap(d => d.counters
    .map((c, i) => ({ dept: d.id, room: c, label: d.spoken?.[i] || c, zone: z.id, zoneName: z.name }))
    .filter(r => roomInZone(z, r.dept, r.room)))
})

async function openSettings () {
  settingsErr.value = ''; unlockPin.value = ''
  try {
    const [d, c] = await Promise.all([api.departments(), api.queueRouting()])
    depts.value = d; cfg.value = c
    pickZone.value = ticket.value?.zone || lock.value?.zone || examZones.value[0]?.id || '' // the zone the patient is bound to comes first
  } catch (e) { settingsErr.value = e.message }
  open.value = true
}
// pharmacy: group -> zone -> service area (floor) -> counter, the same choices the pharmacy room of Qdee makes
const mode = ref('exam')
const pickGroup = ref('')
const pickArea = ref('')
const phaDept = computed(() => depts.value.find(d => d.id === 'PHA'))
const phaAreas = computed(() => cfg.value.areas?.PHA || [])
const areasForPick = computed(() => { // the areas the map sends this zone x group to come first; when none is mapped every area is offered
  const ids = new Set((cfg.value.map || []).filter(m => (!m.zone || m.zone === pickZone.value) && (!m.group || m.group === pickGroup.value) && m.areas?.PHA).map(m => m.areas.PHA))
  const hit = phaAreas.value.filter(a => ids.has(a.id))
  return hit.length ? hit : phaAreas.value
})
const phaRooms = computed(() => {
  const d = phaDept.value
  if (!d) return []
  const z = examZones.value.find(x => x.id === pickZone.value)
  const g = (cfg.value.groups || []).find(x => x.id === pickGroup.value)
  const area = phaAreas.value.find(a => a.id === pickArea.value)
  const names = phaAreas.value.length ? (area ? area.counters : []) : d.counters
  return names.map(c => ({ dept: 'PHA', room: c, label: d.spoken?.[d.counters.indexOf(c)] || c, zone: z?.id || '', zoneName: z?.name || '', group: g?.id || '', groupName: g?.name || '', area: area?.id || '', areaName: area?.name || '' }))
})
function lockRoom (r) {
  const next = { dept: r.dept, room: r.room, label: r.label, zone: r.zone, zoneName: r.zoneName, group: r.group || '', groupName: r.groupName || '', area: r.area || '', areaName: r.areaName || '', pin: pin.value.trim() }
  try { localStorage.setItem(LOCK_KEY, JSON.stringify(next)) } catch { settingsErr.value = 'เครื่องนี้จำค่าไม่ได้ (เบราว์เซอร์ปิดการเก็บข้อมูล)'; return }
  lock.value = next; pin.value = ''; open.value = false; notice.value = ''; error.value = ''
}
function unlock () {
  if (lock.value?.pin && unlockPin.value.trim() !== lock.value.pin) { settingsErr.value = 'รหัสปลดล็อกไม่ถูกต้อง'; return }
  try { localStorage.removeItem(LOCK_KEY) } catch { /* not remembered */ }
  lock.value = null; settingsErr.value = ''; unlockPin.value = ''
}

let timer = null
const onUpdate = () => refresh()
onMounted(() => { applyPrefs(); refresh(); timer = setInterval(refresh, 4000); socket.on('queue:update', onUpdate) })
onUnmounted(() => { clearInterval(timer); socket.off('queue:update', onUpdate) })

const statusText = computed(() => (ticket.value ? STATUS?.[ticket.value.status]?.label || ticket.value.status : ''))
// a step after the exam room (blood draw, X-ray, cashier ...) is not called from here
const canCallHere = computed(() => !!ticket.value && !!lock.value && ((ticket.value.entry && ticket.value.stepIndex === 0) || ticket.value.departmentId === lock.value.dept))
const heldElsewhere = computed(() => !!ticket.value && !!lock.value && ['called', 'serving'].includes(ticket.value.status) && ticket.value.counter && ticket.value.counter !== lock.value.room)
</script>

<template>
  <main class="call">
    <p v-if="!loaded" class="muted">{{ t('กำลังโหลด…') }}</p>

    <template v-else>
      <p v-if="error" class="err" role="alert">{{ error }}</p>

      <p v-if="demo" class="warn">ตัวอย่างหน้าจอ (ข้อมูลสมมติ ไม่ได้ต่อ HIS และไม่พิมพ์จริง)</p>
      <section v-if="ticket" class="card">
        <div v-if="ticket.patientName" class="name">{{ ticket.patientName }}</div>
        <div class="top">
          <div class="info">
            <div class="meta">
              <span v-if="ticket.hn" class="chip">HN {{ ticket.hn }}</span>
              <span v-if="ticket.zoneName" class="chip">{{ t('โซน') }} {{ ticket.zoneName }}</span>
              <span v-if="ticket.visits?.length > 1" class="chip" :title="ticket.visits.map(v => (v.name || v.station) + (v.vn ? ' VN ' + v.vn : '')).join('\n')">📋 {{ ticket.visits.length }} Visit · {{ t('อีกที่:') }} {{ ticket.visits.slice(1).map(v => v.name || v.station).join(', ') }}</span>
              <span v-if="ticket.stationChange" class="chip">↪ {{ t(ticket.stationChange.reason === 'ins' ? 'เปลี่ยนสิทธิ์' : 'เปลี่ยนสถานี') }}: {{ ticket.stationChange.fromNumber }} → {{ ticket.stationChange.toNumber }}</span>
              <span class="chip st" :class="ticket.status">{{ statusText }}<template v-if="ticket.counter"> ({{ ticket.counter }})</template></span>
            </div>
            <p v-if="lock" class="room">{{ t('เรียกจาก:') }} <b>{{ lock.label }}</b></p>
          </div>
          <div class="numbox"><div class="no">{{ ticket.number }}</div></div>
        </div>

        <p v-if="!lock" class="warn">{{ t('ยังไม่ได้เลือกห้อง กดปุ่ม ⚙ มุมขวาล่างเพื่อเลือกห้องแล้วล็อก') }}</p>
        <template v-else>
          <p v-if="heldElsewhere" class="warn">คิวนี้ถูกเรียกไปที่ห้อง {{ ticket.counter }} แล้ว</p>
          <p v-if="!canCallHere" class="warn">{{ t('ขั้นตอนต่อไป:') }} {{ ticket.departmentName }} ({{ statusText }})</p>
          <div v-if="canCallHere" class="btns" role="group" aria-label="เรียกคิว">
            <button type="button" :disabled="busy" @click="call('th')">{{ t('เรียก ไทย') }}</button>
            <button type="button" :disabled="busy" @click="call('en')">{{ t('เรียก English') }}</button>
            <button type="button" :disabled="busy" @click="call('both')">{{ t('เรียก ไทย + EN') }}</button>
          </div>
        </template>
        <p v-if="notice" class="ok" role="status">{{ notice }}</p>

        <div v-if="lock && finish && canCallHere && !heldElsewhere" class="fin">
          <p class="room"><b>{{ t('ตรวจเสร็จ / ส่งต่อ') }}</b></p>
          <p class="muted small">{{ t('ไม่เลือกอะไร = ตรวจเสร็จ คิวไปห้องยา/การเงิน · เลือกด้านล่าง = ไปเจาะเลือด/เอกซเรย์ก่อน') }}</p>
          <div class="adds">
            <label v-for="a in finish.addons" :key="a.id" class="add"><input v-model="picked" type="checkbox" :value="a.id" :disabled="busy"> {{ a.icon }} {{ a.name }}</label>
          </div>
          <div v-if="finish.needGroup || finish.needZone" class="adds">
            <select v-if="finish.needGroup" v-model="finGroup"><option value="">{{ t('— เลือกกลุ่มผู้ป่วย —') }}</option><option v-for="g in finish.groups" :key="g.id" :value="g.id">{{ g.name }}</option></select>
            <select v-if="finish.needZone" v-model="finZone"><option value="">{{ t('— เลือกโซน —') }}</option><option v-for="z in finish.zones" :key="z.id" :value="z.id">{{ z.name }}</option></select>
          </div>
          <div class="btns">
            <button v-if="!confirming" type="button" class="go" :disabled="busy || needMore" @click="confirming = true">{{ picked.length ? t('ส่งต่อ') : t('ตรวจเสร็จ') }}</button>
            <template v-else>
              <button type="button" class="go" :disabled="busy" @click="complete">{{ t('ยืนยัน:') }} {{ picked.length ? pickedNames.join(', ') : t('ตรวจเสร็จ') }}</button>
              <button type="button" class="ghost" :disabled="busy" @click="confirming = false">{{ t('ยกเลิก') }}</button>
            </template>
          </div>
        </div>
      </section>

      <section v-else-if="guide" class="card">
        <div v-if="guide.patientName" class="name">{{ guide.patientName }}</div>
        <div class="meta">
          <span v-if="guide.hn" class="chip">HN {{ guide.hn }}</span>
          <span class="chip">หน่วยงาน {{ guide.station }}</span>
          <span class="chip st" :class="guide.printed ? 'done' : 'waiting'">{{ guide.printed ? 'พิมพ์ใบนำทางแล้ว' : 'รอพิมพ์ใบนำทาง' }}</span>
        </div>
        <p class="room"><b>หน่วยงานนี้ออกใบนำทางอย่างเดียว ไม่มีคิวให้เรียก</b></p>
        <p v-if="!guide.printed && guide.held" class="warn">{{ guide.held }}</p>
        <div class="btns"><button type="button" :disabled="busy" @click="reprintGuide">🖨 {{ guide.printed ? 'พิมพ์ใบนำทางซ้ำ' : 'พิมพ์ใบนำทางที่เครื่องนี้' }}</button></div>
        <p class="muted small">พิมพ์ที่เครื่องพิมพ์ที่ผูกกับ IP ของเครื่องนี้ (ตั้งที่หน้า "เครื่องพิมพ์บัตรคิว")</p>
        <p v-if="notice" class="ok" role="status">{{ notice }}</p>
      </section>

      <section v-else-if="!error" class="card">
        <p class="muted">ยังไม่พบคิวของผู้ป่วยรายนี้ในวันนี้ (เลขทะเบียน {{ com }}) หน้านี้จะอัปเดตเองเมื่อมีคิว</p>
      </section>
    </template>

    <button class="gear" type="button" aria-label="ตั้งค่าห้อง" @click="open ? (open = false) : openSettings()">⚙</button>

    <div v-if="open" class="panel" role="dialog" aria-label="ตั้งค่าห้อง">
      <p v-if="settingsErr" class="err">{{ settingsErr }}</p>
      <div class="langs"><button type="button" :class="{ on: prefs.lang === 'th' }" @click="prefs.lang = 'th'">TH</button><button type="button" :class="{ on: prefs.lang === 'en' }" @click="prefs.lang = 'en'">EN</button></div>

      <template v-if="lock">
        <p>{{ t('ล็อกอยู่ที่:') }} <b>{{ lock.label }}</b> ({{ t('โซน') }} {{ lock.zoneName }}<template v-if="lock.groupName"> · {{ lock.groupName }}</template><template v-if="lock.areaName"> · {{ lock.areaName }}</template>)</p>
        <label v-if="lock.pin">{{ t('รหัสปลดล็อก') }} <input v-model="unlockPin" type="password" inputmode="numeric" autocomplete="off"></label>
        <button type="button" @click="unlock">{{ t('ปลดล็อก') }}</button>
      </template>

      <template v-else>
        <div class="langs"><button type="button" :class="{ on: mode === 'exam' }" @click="mode = 'exam'">🩺 {{ t('ห้องตรวจ') }}</button><button type="button" :class="{ on: mode === 'pha' }" @click="mode = 'pha'">💊 {{ t('ห้องยา') }}</button></div>
        <template v-if="mode === 'pha'">
          <p class="muted">{{ t('ห้องยา: เลือกกลุ่ม โซน ชั้น/พื้นที่ แล้วเลือกช่องบริการ') }}</p>
          <div class="zones"><button v-for="g in cfg.groups" :key="g.id" type="button" :class="{ on: pickGroup === g.id }" @click="pickGroup = pickGroup === g.id ? '' : g.id">{{ g.name }}</button></div>
          <div class="zones"><button v-for="z in examZones" :key="z.id" type="button" :class="{ on: pickZone === z.id }" @click="pickZone = z.id">โซน {{ z.name }}</button></div>
          <div v-if="phaAreas.length" class="zones"><button v-for="a in areasForPick" :key="a.id" type="button" :class="{ on: pickArea === a.id }" @click="pickArea = a.id">{{ a.name }}</button></div>
          <label>{{ t('รหัสปลดล็อก (ไม่บังคับ)') }} <input v-model="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12"></label>
          <p v-if="!phaRooms.length" class="muted">{{ phaAreas.length ? t('เลือกชั้น/พื้นที่ก่อน') : t('ยังไม่มีช่องบริการของห้องยา') }}</p>
          <div class="rooms"><button v-for="r in phaRooms" :key="r.room" type="button" @click="lockRoom(r)">{{ r.label }}<small>{{ t('ล็อกช่องนี้') }}</small></button></div>
        </template>
        <template v-else>
        <p v-if="ticket?.zone" class="muted">โซนของผู้ป่วยรายนี้คือ {{ ticket.zoneName }} (ถ้าผู้ป่วยถูกย้ายไปโซนอื่น เลือกโซนของห้องที่คุณอยู่ได้เลย เรียกได้ทุกโซน)</p>
        <p v-else class="muted">คิวนี้ยังไม่มีโซน เลือกโซน แล้วเลือกห้อง</p>
        <div class="zones">
          <button v-for="z in examZones" :key="z.id" type="button" :class="{ on: pickZone === z.id }" @click="pickZone = z.id">โซน {{ z.name }}</button>
        </div>
        <label>{{ t('รหัสปลดล็อก (ไม่บังคับ)') }} <input v-model="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12"></label>
        <p v-if="!zoneRooms.length" class="muted">{{ t('ยังไม่มีห้องตรวจในโซนนี้') }}</p>
        <div class="rooms">
          <button v-for="r in zoneRooms" :key="r.dept + r.room" type="button" @click="lockRoom(r)">{{ r.label }}<small>{{ t('ล็อกห้องนี้') }}</small></button>
        </div>
        </template>
      </template>
    </div>
  </main>
</template>

<style scoped>
.call { min-height: 100vh; padding: 16px; font-family: inherit; display: grid; align-content: start; gap: 12px; }
.card { background: rgba(127, 127, 127, 0.12); border-radius: 14px; padding: 18px; display: grid; gap: 12px; container-type: inline-size; }
/* the name across the full width (a long one takes two lines); under it the chips and room on the left and the queue number in a box of its own on the right */
.card { background: color-mix(in srgb, CanvasText 7%, Canvas); border: 1px solid color-mix(in srgb, CanvasText 22%, transparent); }
.top { display: grid; grid-template-columns: minmax(0, 1fr) minmax(36%, auto); gap: 16px; align-items: stretch; }
.info { display: flex; flex-direction: column; justify-content: center; gap: 10px; min-width: 0; }
.numbox { display: grid; place-items: center; padding: 8px 16px; border-radius: 14px; background: #0b3d91; box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.18); }
.no { font-size: clamp(3rem, 20cqw, 6.5rem); font-weight: 800; line-height: 1; letter-spacing: 0.02em; font-variant-numeric: tabular-nums; color: #fff; }
.name { font-size: clamp(1.25rem, 5cqw, 1.75rem); font-weight: 700; line-height: 1.3; overflow-wrap: anywhere; color: CanvasText; }
.meta { display: flex; flex-wrap: wrap; gap: 6px 8px; font-size: 1rem; font-weight: 600; }
.chip { padding: 4px 12px; border-radius: 999px; background: color-mix(in srgb, CanvasText 14%, Canvas); border: 1px solid color-mix(in srgb, CanvasText 35%, transparent); color: CanvasText; white-space: nowrap; }
.chip.st.called, .chip.st.serving { background: #1a73e8; border-color: #1a73e8; color: #fff; }
.chip.st.done { background: #2e7d32; border-color: #2e7d32; color: #fff; }
.room { margin: 0; font-size: 1.15rem; color: CanvasText; }
.room b { font-weight: 800; }
@container (max-width: 380px) { .top { grid-template-columns: minmax(0, 1fr); } .numbox { order: -1; } }
.btns { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 6px; }
.btns button { flex: 1 1 130px; padding: 14px 10px; font-size: 1.1rem; font-weight: 700; border-radius: 10px; border: 0; background: #0f5bd8; color: #fff; cursor: pointer; }
.btns button:disabled { opacity: 0.5; cursor: wait; }
.fin { margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(127, 127, 127, 0.3); display: grid; gap: 8px; }
.small { font-size: 0.85rem; }
.adds { display: flex; flex-wrap: wrap; gap: 8px 16px; }
.add { display: inline-flex; flex-direction: row; align-items: center; gap: 6px; font-size: 1rem; }
.adds select { padding: 8px; border-radius: 6px; border: 1px solid rgba(127, 127, 127, 0.5); background: transparent; color: inherit; }
.btns .go { background: #2e7d32; }
.btns .ghost { background: transparent; color: inherit; border: 1px solid rgba(127, 127, 127, 0.5); }
.err { color: #c62828; margin: 0; }
.warn { color: #b26a00; margin: 4px 0; }
.ok { color: #2e7d32; margin: 4px 0 0; }
.muted { opacity: 0.8; margin: 0; }
.gear { position: fixed; right: 10px; bottom: 10px; width: 36px; height: 36px; border-radius: 50%; border: 0; background: transparent; font-size: 20px; opacity: 0.25; cursor: pointer; }
.gear:hover, .gear:focus-visible { opacity: 0.9; }
.panel { position: fixed; right: 10px; bottom: 54px; width: min(380px, calc(100vw - 20px)); max-height: 70vh; overflow: auto; background: Canvas; color: CanvasText; border: 1px solid rgba(127, 127, 127, 0.4); border-radius: 12px; padding: 14px; display: grid; gap: 10px; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.3); }
.zones, .rooms, .langs { display: flex; flex-wrap: wrap; gap: 8px; }
.langs button { padding: 6px 12px; border-radius: 8px; border: 1px solid rgba(127, 127, 127, 0.5); background: transparent; color: inherit; cursor: pointer; }
.langs button.on { background: #1a73e8; color: #fff; border-color: #1a73e8; }
.zones button, .rooms button, .panel > button, .panel label + button { padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(127, 127, 127, 0.5); background: transparent; color: inherit; cursor: pointer; }
.zones button.on { background: #1a73e8; color: #fff; border-color: #1a73e8; }
.rooms button { display: grid; text-align: left; }
.rooms small { opacity: 0.6; }
label { display: grid; gap: 4px; font-size: 0.9rem; }
input { padding: 8px; border-radius: 6px; border: 1px solid rgba(127, 127, 127, 0.5); }
</style>
