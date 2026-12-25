<script setup>
// The departments: name, colour, icon, what kind of place it is and how long a visit takes. Their rooms are on ห้องและจุดบริการ, their zones on โซนและเลขคิว,
// the optional steps on ขั้นตอนเสริม.
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, socket, staffKey } from '../api.js'
import { notify } from '../toast.js'
import { keepDraft } from '../unsaved.js'

// icons to pick from (all from older emoji sets, so every computer and phone can draw them; the box still takes any emoji typed in)
const ICONS = ['🩺', '🏥', '🧸', '🦷', '👁', '👂', '🦴', '📷', '🧪', '💉', '💊', '💳', '📝', '🧠', '❤', '🫁', '🤰', '👶', '🧓', '🚑', '🩹', '🌡', '🔬', '🧬', '♿', '🛏', '📋', '🧾']
const CORE = ['LAB', 'XRY', 'FIN', 'PHA', 'REG'] // every visit depends on these: they can be changed, not deleted
const depts = ref([])
const draft = ref(null)
const before = ref('')
const isNew = ref(false)
const loaded = ref(false)
const busy = ref(false)
const err = ref('')
const authed = !!staffKey()
const groups = computed(() => [
  { title: 'ห้องตรวจ ผู้ป่วยเริ่มที่นี่', items: depts.value.filter(d => d.entry) },
  { title: 'บริการเสริม ห้องตรวจส่งต่อมา', items: depts.value.filter(d => !d.entry && d.addon) },
  { title: 'การเงิน ห้องยา และอื่น ๆ', items: depts.value.filter(d => !d.entry && !d.addon) }
].filter(g => g.items.length))

async function load () { try { depts.value = await api.departments(); loaded.value = true; err.value = '' } catch (e) { err.value = e.message } }
onMounted(() => { load(); socket.on('departments:update', load) })
onUnmounted(() => socket.off('departments:update', load))

const freeLetter = () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'.split('').find(c => !depts.value.some(d => d.prefix === c)) || 'Z'
const dirty = () => !!draft.value && JSON.stringify(draft.value) !== before.value
async function open (d) {
  if (dirty() && !await askConfirm(`ทิ้งที่แก้ของ ${draft.value.name || 'แผนกใหม่'}?`, { ok: 'ทิ้งที่แก้', cancel: 'กลับไปแก้ต่อ', danger: true })) return
  isNew.value = !d
  draft.value = d
    ? { id: d.id, prefix: d.prefix, name: d.name, nameEn: d.nameEn || '', color: d.color, icon: d.icon, avgMinutes: d.avgMinutes, entry: !!d.entry, addon: !!d.addon, addonOrder: d.addonOrder ?? 50 }
    : { id: '', prefix: freeLetter(), name: '', nameEn: '', color: '#22d3ee', icon: '🏥', avgMinutes: 5, entry: false, addon: false, addonOrder: 50 }
  before.value = JSON.stringify(draft.value)
}
async function save () {
  const d = draft.value
  const id = String(d.id).trim().toUpperCase()
  if (isNew.value && depts.value.some(x => x.id === id)) { notify(`⚠ มีแผนกรหัส ${id} อยู่แล้ว`); return false }
  try {
    // the rooms are not sent for a department that exists: this page must not write back an old list of them. A new one starts with one room.
    await api.saveDepartment(id, { ...d, ...(isNew.value ? { counters: [`${d.name.trim() || 'ห้อง'} 1`] } : {}) })
    draft.value = null
    await load()
    notify('บันทึกแล้ว ทุกเครื่องได้ค่าใหม่')
    return true
  } catch (e) { notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'แผนก', dirty, save, discard: () => { draft.value = null } })
async function remove () {
  if (!await askConfirm(`ลบแผนก ${draft.value.name}?\nห้องทั้งหมดของแผนกนี้จะถูกลบด้วย`)) return
  busy.value = true
  try { await api.removeDepartment(draft.value.id); draft.value = null; await load(); notify('ลบแล้ว') } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
</script>

<template>
  <SettingsFrame effect="save">
    <template #actions><button type="button" class="btn" :disabled="!authed" @click="open(null)">เพิ่มแผนก</button></template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>

    <section v-if="draft" class="glass form">
      <h2>{{ isNew ? 'เพิ่มแผนก' : 'แก้ไข ' + draft.name }}</h2>
      <div class="grid">
        <label>ชื่อแผนก <input class="input" v-model="draft.name" placeholder="เช่น กายภาพบำบัด" /></label>
        <label>ชื่ออังกฤษ <input class="input" v-model="draft.nameEn" placeholder="เช่น Physiotherapy" /></label>
        <label>รหัส A-Z 0-9 ยาว 2 ถึง 5 ตัว <input class="input mono up" v-model="draft.id" :disabled="!isNew" maxlength="5" /></label>
        <label>เวลาบริการเฉลี่ย (นาที) <input class="input" type="number" min="1" max="120" v-model.number="draft.avgMinutes" /></label>
      </div>
      <p class="hint">เวลาบริการใช้คำนวณเวลารอตอนเช้า เมื่อมีคิวจริงแล้วระบบใช้เวลาจริงแทน</p>
      <fieldset>
        <legend>ผู้ป่วยมาที่แผนกนี้อย่างไร</legend>
        <label><input type="checkbox" v-model="draft.entry" /><span><b>เริ่มที่นี่ (ห้องตรวจ)</b><small>ออกบัตรคิวได้ ตรวจเสร็จไปการเงินแล้วไปห้องยา</small></span></label>
        <label><input type="checkbox" v-model="draft.addon" /><span><b>ห้องตรวจส่งต่อมา (บริการเสริม)</b><small>เช่น เจาะเลือด เอกซเรย์</small></span></label>
        <label v-if="draft.addon" class="ord">ลำดับเมื่อต้องไปหลายบริการ เลขน้อยไปก่อน <input class="input" type="number" min="1" v-model.number="draft.addonOrder" /></label>
      </fieldset>
      <div class="look">
        <label>สี <input class="input color" type="color" v-model="draft.color" /></label>
        <label>ไอคอน <input class="input ic" v-model="draft.icon" maxlength="4" /></label>
        <div class="icons" role="group" aria-label="เลือกไอคอน"><button v-for="i in ICONS" :key="i" type="button" :aria-pressed="draft.icon === i" :aria-label="'ไอคอน ' + i" @click="draft.icon = i">{{ i }}</button></div>
      </div>
      <div class="acts"><button type="button" class="btn ghost sm" @click="draft = null">ปิด</button><button v-if="!isNew && !CORE.includes(draft.id)" type="button" class="btn danger sm" :disabled="busy" @click="remove">ลบแผนก</button><span v-if="!isNew && CORE.includes(draft.id)" class="hint">แผนกหลักของระบบ ลบไม่ได้</span></div>
    </section>

    <section v-for="g in groups" :key="g.title" class="glass">
      <h2>{{ g.title }}</h2>
      <div class="scroll">
        <table>
          <thead><tr><th>แผนก</th><th>รหัส</th><th>ห้อง</th><th>เวลาบริการ</th></tr></thead>
          <tbody><tr v-for="d in g.items" :key="d.id" :class="{ sel: draft?.id === d.id && !isNew }"><th scope="row"><i class="sw" :style="{ background: d.color }"></i><button type="button" class="link" @click="open(d)">{{ d.name }}</button></th><td class="mono muted">{{ d.id }}</td><td><router-link to="/staff/room-master">{{ d.counters.length }} ห้อง</router-link></td><td>{{ d.avgMinutes }} นาที</td></tr></tbody>
        </table>
      </div>
    </section>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
h2 { margin: 0 0 8px; font-size: 17px; line-height: 1.4; }
.form { display: flex; flex-direction: column; gap: 14px; } .form h2 { margin: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; } .grid label, .look > label { display: grid; gap: 4px; font-size: 13.5px; color: var(--muted); } .grid .input { width: 100%; color: var(--text); } .up { text-transform: uppercase; }
fieldset { display: grid; gap: 4px; margin: 0; padding: 0; border: 0; } legend { padding: 0; margin-bottom: 4px; font-weight: 600; } fieldset label { display: flex; gap: 10px; align-items: flex-start; min-height: 44px; cursor: pointer; } fieldset input[type=checkbox] { width: 18px; height: 18px; margin: 4px 0 0; flex: none; }
b { font-weight: 600; } small { display: block; font-size: 13.5px; color: var(--muted); } .ord { align-items: center !important; } .ord .input { width: 90px; }
.look { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; } .color { width: 64px; height: 46px; padding: 3px; } .ic { width: 76px; text-align: center; font-size: 20px; }
.icons { display: flex; flex-wrap: wrap; gap: 4px; flex: 1 1 320px; } .icons button { width: 40px; height: 40px; border: 1.5px solid var(--line); border-radius: 8px; background: none; font-size: 19px; cursor: pointer; } .icons button[aria-pressed="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); }
.acts { display: flex; gap: 8px; align-items: center; } .hint { margin: 0; font-size: 14px; color: var(--muted); }
table { width: 100%; border-collapse: collapse; } thead th { padding: 6px 10px; text-align: left; font-size: 13.5px; color: var(--muted); } tbody th { padding: 6px 10px; text-align: left; font-weight: 600; } td { padding: 8px 10px; white-space: nowrap; } tbody tr { border-top: 1px solid var(--line); } tr.sel { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.sw { display: inline-block; width: 12px; height: 12px; margin-right: 10px; border-radius: 3px; }
.link { min-height: 36px; padding: 0; border: 0; background: none; color: var(--link); font: inherit; font-weight: 600; text-align: left; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
</style>
