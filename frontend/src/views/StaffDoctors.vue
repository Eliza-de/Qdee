<script setup>
// The register of doctors: who they are and which departments they see patients in. Which room a doctor is in today is on the page เปิดห้องและแพทย์.
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, socket, staffKey } from '../api.js'
import { notify } from '../toast.js'
import { keepDraft } from '../unsaved.js'

const doctors = ref([])
const depts = ref([])
const draft = ref(null)
const before = ref('')
const isNew = ref(false)
const loaded = ref(false)
const err = ref('')
const authed = !!staffKey()
const examDepts = computed(() => depts.value.filter(d => d.entry))
const deptNames = (d) => (d.deptIds.length ? d.deptIds.map(id => depts.value.find(x => x.id === id)?.name || id).join(', ') : 'ทุกแผนก')

async function load () { try { doctors.value = await api.doctors(); loaded.value = true } catch (e) { err.value = e.message } }
onMounted(async () => { api.departments().then(d => { depts.value = d }).catch(() => {}); await load(); socket.on('doctors:update', load) })
onUnmounted(() => socket.off('doctors:update', load))

const dirty = () => !!draft.value && JSON.stringify(draft.value) !== before.value
async function open (d) {
  if (dirty() && !await askConfirm(`ทิ้งที่แก้ของ ${draft.value.name || 'แพทย์ใหม่'}?`, { ok: 'ทิ้งที่แก้', cancel: 'กลับไปแก้ต่อ', danger: true })) return
  isNew.value = !d
  draft.value = d ? { ...d, deptIds: [...d.deptIds] } : { id: freeId(), name: '', deptIds: [], active: true }
  before.value = JSON.stringify(draft.value)
}
// the code is only for the system (HIS_QUEUE_DOCTOR_MAP uses it): offered, so nobody has to think of one
const freeId = () => { let n = doctors.value.length + 1; while (doctors.value.some(d => d.id === 'dr-' + n)) n++; return 'dr-' + n }
async function save () {
  if (!draft.value.name.trim()) { notify('⚠ ใส่ชื่อแพทย์ก่อน'); return false }
  if (isNew.value && doctors.value.some(d => d.id === draft.value.id.trim().toLowerCase())) { notify('⚠ รหัสนี้มีแพทย์คนอื่นใช้แล้ว'); return false }
  try { await api.saveDoctor(draft.value.id.trim().toLowerCase(), draft.value); draft.value = null; await load(); notify('บันทึกแล้ว'); return true } catch (e) { notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'ทะเบียนแพทย์', dirty, save, discard: () => { draft.value = null } })
async function remove () {
  if (!await askConfirm(`ลบ ${draft.value.name}?\nถ้าแพทย์หยุดชั่วคราว ใช้ปิดใช้งานแทนได้`)) return
  try { await api.removeDoctor(draft.value.id); draft.value = null; await load(); notify('ลบแล้ว') } catch (e) { notify('⚠ ' + e.message) }
}
</script>

<template>
  <SettingsFrame effect="save">
    <template #actions><button type="button" class="btn" :disabled="!authed" @click="open(null)">เพิ่มแพทย์</button></template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>

    <section v-if="draft" class="glass form">
      <h2>{{ isNew ? 'เพิ่มแพทย์' : 'แก้ไข ' + draft.name }}</h2>
      <div class="grid">
        <label>ชื่อที่แสดง <input class="input" v-model="draft.name" placeholder="เช่น นพ.สมชาย ใจดี" /></label>
        <label>รหัสในระบบ <input class="input mono" v-model="draft.id" :disabled="!isNew" maxlength="20" /></label>
      </div>
      <fieldset><legend>แผนกที่ตรวจ ไม่เลือกหมายถึงทุกแผนก</legend><label v-for="d in examDepts" :key="d.id"><input type="checkbox" :value="d.id" v-model="draft.deptIds" /> {{ d.name }}</label></fieldset>
      <label class="on"><input type="checkbox" v-model="draft.active" /> เปิดใช้งาน เลือกในหน้าเปิดห้องได้</label>
      <div class="acts"><button type="button" class="btn ghost sm" @click="draft = null">ปิด</button><button v-if="!isNew" type="button" class="btn danger sm" @click="remove">ลบแพทย์</button></div>
    </section>

    <section class="glass">
      <h2>แพทย์ {{ doctors.length }} คน</h2>
      <div v-if="doctors.length" class="scroll">
        <table>
          <thead><tr><th>ชื่อ</th><th>แผนกที่ตรวจ</th><th>รหัส</th><th>สถานะ</th></tr></thead>
          <tbody><tr v-for="d in doctors" :key="d.id" :class="{ sel: draft?.id === d.id && !isNew }"><th scope="row"><button type="button" class="link" @click="open(d)">{{ d.name }}</button></th><td>{{ deptNames(d) }}</td><td class="mono muted">{{ d.id }}</td><td><span class="chip" :class="{ ok: d.active }">{{ d.active ? 'ใช้งาน' : 'ปิด' }}</span></td></tr></tbody>
        </table>
      </div>
      <p v-else-if="loaded" class="muted">ยังไม่มีแพทย์ เพิ่มแล้วจะเลือกให้แต่ละห้องได้ที่หน้าเปิดห้องและแพทย์</p>
      <p class="hint"><router-link to="/staff/room-master/today">เลือกว่าวันนี้แพทย์อยู่ห้องไหน</router-link></p>
    </section>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
h2 { margin: 0 0 10px; font-size: 17px; line-height: 1.4; }
.form { display: flex; flex-direction: column; gap: 14px; } .form h2 { margin: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; } .grid label { display: grid; gap: 4px; font-size: 13.5px; color: var(--muted); } .grid .input { width: 100%; color: var(--text); }
fieldset { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 0; padding: 0; border: 0; } legend { padding: 0; margin-bottom: 4px; font-size: 14px; color: var(--muted); } fieldset label, .on { display: inline-flex; gap: 8px; align-items: center; min-height: 40px; cursor: pointer; } input[type=checkbox] { width: 18px; height: 18px; }
.acts { display: flex; gap: 8px; }
table { width: 100%; border-collapse: collapse; } thead th { padding: 6px 10px; text-align: left; font-size: 13.5px; color: var(--muted); } tbody th { text-align: left; padding: 6px 10px; font-weight: 600; } td { padding: 8px 10px; } tbody tr { border-top: 1px solid var(--line); } tr.sel { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.link { min-height: 36px; padding: 0; border: 0; background: none; color: var(--link); font: inherit; font-weight: 600; text-align: left; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.hint { margin: 12px 0 0; font-size: 14.5px; }
</style>
