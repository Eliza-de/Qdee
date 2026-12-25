<script setup>
// The optional steps of the queue (server/src/features.js): what this branch uses, grouped by where in the hospital it happens. A step that only works together with
// another one stands under it and is out of reach while that one is off (its own choice is kept).
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted } from 'vue'
import { api, staffKey } from '../api.js'
import { notify } from '../toast.js'
import { keepDraft } from '../unsaved.js'

const STEPS = [
  { title: 'ก่อนเข้าห้องตรวจ', items: [
    { key: 'screening', name: 'เรียกซักประวัติ วัดความดัน', note: 'ผู้ป่วยถูกเรียกไปจุดซักประวัติก่อน โดยไม่เสียลำดับคิวห้องตรวจ' }
  ] },
  { title: 'แล็บและเอกซเรย์', items: [
    { key: 'hisOrderLab', name: 'ส่งไปแล็บเองเมื่อ HIS มีใบสั่ง', note: 'ตรวจใบสั่งใน HIS ทุก 10 วินาที แล้วเพิ่มขั้นตอนแล็บให้ผู้ป่วย' },
    { key: 'hisOrderXray', name: 'ส่งไปเอกซเรย์เองเมื่อ HIS มีใบสั่ง', note: 'แบบเดียวกับแล็บ' },
    { key: 'orderBadge', name: 'แสดงป้ายแล็บ เอกซเรย์ ยา ในรายการคิว', note: 'เจ้าหน้าที่เห็นว่ามีใบสั่งไหม และตรวจแล้วหรือยัง' },
    { key: 'sendWarn', name: 'เตือนก่อนส่งต่อถ้ายังไม่ได้ตรวจ', note: 'พยาบาลยังยืนยันส่งต่อได้' }
  ] },
  { title: 'หลังแพทย์ตรวจเสร็จ', items: [
    { key: 'nurseHold', name: 'ให้พยาบาลเป็นคนส่งต่อ', note: 'คิวรอที่แท็บ "รอส่งต่อ" ไม่ไปการเงินเอง' }
  ] },
  { title: 'ยา', items: [
    { key: 'drugCheck', name: 'ตรวจว่ามียาไหมก่อนไปการเงิน', note: 'ไม่มียาไปการเงินเลย มียารอห้องยาคีย์ก่อน ใช้คู่กับ "ให้พยาบาลเป็นคนส่งต่อ"', kids: [
      { key: 'drugAuto', name: 'ให้ Qdee เช็กรายการยาใน HIS เอง', note: 'ปิดไว้ พยาบาลเลือกเองว่ามียาหรือไม่มียา' },
      { key: 'drugCheckSql', name: 'ให้โปรแกรมอื่นยืนยันผ่าน SQL', note: 'ผู้ดูแลฐานข้อมูลต้องรันสคริปต์ 024 ในฐาน MediQ ก่อน' }
    ] },
    { key: 'pharmacyReceive', name: 'ห้องยาสแกนรับเอกสาร', note: 'ยิง QR หรือ HN แล้วระบบบันทึกเวลารับ' },
    { key: 'pharmacyPrep', name: 'ห้องยาแจ้งว่ากำลังจัดยา', note: 'ผู้ป่วยเห็นสถานะบนมือถือและบนจอ' }
  ] },
  { title: 'การเงิน', items: [
    { key: 'cashierDrugAsk', name: 'ถามว่ามียาไหมตอนกดเสร็จสิ้น', note: 'ไม่มียา คิวจบที่การเงิน' },
    { key: 'mergeVisits', name: 'เรียกรวมเมื่อผู้ป่วยมีหลายคิว', note: 'การเงินและห้องยาเห็นว่าแต่ละคิวถึงไหน และเรียกทีเดียวได้' }
  ] },
  { title: 'จุดพิมพ์', items: [
    { key: 'manualIssue', name: 'ปุ่มออกคิวเอง', note: 'ค้น HN หรือ VN จาก HIS แล้วพิมพ์บัตรทันที ใช้เมื่อคิวไม่ออกเอง' }
  ] }
]
const KEYS = STEPS.flatMap(s => s.items.flatMap(i => [i.key, ...(i.kids || []).map(k => k.key)]))
const feat = ref({ screenOffZones: [] })
const before = ref('')
const zones = ref([])
const err = ref('')
const loaded = ref(false)
const authed = !!staffKey()
const now = computed(() => JSON.stringify([KEYS.map(k => !!feat.value[k]), [...(feat.value.screenOffZones || [])].sort()]))

function take (f) { feat.value = f; before.value = now.value; loaded.value = true }
async function load () { err.value = ''; try { take(await api.features()) } catch (e) { err.value = e.message } }
async function save () {
  try { take({ ...feat.value, ...await api.saveFeatures(feat.value) }); notify('บันทึกแล้ว ทุกเครื่องที่เปิดอยู่เปลี่ยนเอง'); return true } catch (e) { notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'ขั้นตอนเสริม', dirty: () => loaded.value && now.value !== before.value, save, discard: load })
onMounted(() => { load(); api.queueRouting().then(r => { zones.value = r.zones.filter(z => z.kind !== 'reg') }).catch(() => {}) })

const usesScreening = (id) => !(feat.value.screenOffZones || []).includes(id)
const toggleZone = (id) => { const off = feat.value.screenOffZones || []; feat.value.screenOffZones = usesScreening(id) ? [...off, id] : off.filter(z => z !== id) }
// a test machine only (QDEE_DEMO_SEED): made-up queues for trying the steps
async function seedDemo () { try { const r = await api.demoSeed(); await load(); notify(`สร้างคิวทดสอบแล้ว ${r.made.map(m => m.number).join(', ')} ที่ ${r.department}`) } catch (e) { notify('⚠ ' + e.message) } }
</script>

<template>
  <SettingsFrame effect="save">
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>
    <section v-for="s in STEPS" :key="s.title" class="glass box">
      <h2>{{ s.title }}</h2>
      <template v-for="i in s.items" :key="i.key">
        <label class="step"><input type="checkbox" v-model="feat[i.key]" :disabled="!authed || !loaded" /><span><b>{{ i.name }}</b><small>{{ i.note }}</small></span></label>
        <label v-for="k in i.kids" :key="k.key" class="step kid" :class="{ dis: !feat[i.key] }"><input type="checkbox" :checked="feat[i.key] && feat[k.key]" :disabled="!authed || !loaded || !feat[i.key]" @change="feat[k.key] = $event.target.checked" /><span><b>{{ k.name }}</b><small>{{ feat[i.key] ? k.note : `ใช้ได้เมื่อเปิด "${i.name}"` }}</small></span></label>
        <div v-if="i.key === 'screening' && feat.screening" class="zones" role="group" aria-label="โซนที่ต้องซักประวัติ">
          <span>โซนที่ต้องซักประวัติ</span>
          <label v-for="z in zones" :key="z.id"><input type="checkbox" :checked="usesScreening(z.id)" @change="toggleZone(z.id)" /> {{ z.name }}</label>
          <p>จุดซักประวัติตั้งชื่อและเลขห้องได้ที่ <router-link to="/staff/room-master">ห้องและจุดบริการ</router-link></p>
        </div>
      </template>
    </section>
    <p v-if="feat.demoSeed" class="note"><button type="button" class="btn sm" :disabled="!authed" @click="seedDemo">สร้างคิวทดสอบ 6 คิว</button> เฉพาะเครื่องทดสอบ และเปิดขั้นตอนที่เกี่ยวข้องให้ด้วย</p>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
h2 { margin: 0 0 4px; font-size: 17px; line-height: 1.4; }
.step { display: flex; gap: 12px; align-items: flex-start; padding: 10px 0; border-top: 1px solid var(--line); cursor: pointer; }
h2 + .step { border-top: 0; }
.step input { width: 20px; height: 20px; margin: 3px 0 0; flex: none; }
.step b { display: block; font-weight: 600; } .step small { display: block; max-width: 70ch; font-size: 14px; line-height: 1.55; color: var(--muted); }
.kid { margin-left: 32px; } .kid.dis { cursor: default; } .kid.dis b { color: var(--muted); }
.zones { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; margin: 0 0 8px 32px; font-size: 14.5px; } .zones label { display: inline-flex; gap: 7px; align-items: center; min-height: 36px; cursor: pointer; } .zones input { width: 18px; height: 18px; } .zones p { flex-basis: 100%; margin: 0; color: var(--muted); font-size: 14px; }
</style>
