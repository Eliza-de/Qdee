<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, socket, staffKey, roomLabel, loadRoomNames } from '../api.js'

const doctors = ref([])
const depts = ref([])
const assignments = ref({})
const draft = ref(null)
const isNew = ref(false)
const toast = ref('')
const busy = ref(false)
const authed = !!staffKey()

const examDepts = computed(() => depts.value.filter(d => d.entry))
const notify = (msg) => { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

async function load () {
  const [d, a] = await Promise.all([api.doctors(), api.assignments()])
  doctors.value = d
  assignments.value = a
}
async function init () { depts.value = await api.departments(); await load() }

onMounted(() => { loadRoomNames(); init(); socket.on('assignments:update', load); socket.on('doctors:update', load) })
onUnmounted(() => { socket.off('assignments:update', load); socket.off('doctors:update', load) })

const create = () => { isNew.value = true; draft.value = { id: '', name: '', deptIds: [], active: true } }
const edit = (d) => { isNew.value = false; draft.value = { ...d, deptIds: [...d.deptIds] } }

async function save () {
  busy.value = true
  try {
    await api.saveDoctor(draft.value.id.trim().toLowerCase(), draft.value)
    draft.value = null
    await load()
    notify('บันทึกแล้ว')
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

async function remove () {
  if (!await askConfirm(`ลบ ${draft.value.name}?`)) return
  busy.value = true
  try { await api.removeDoctor(draft.value.id); draft.value = null; await load(); notify('ลบแล้ว') } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

// doctors that may sit in this department's rooms
const eligible = (dept) => doctors.value.filter(d => d.active && (!d.deptIds.length || d.deptIds.includes(dept.id)))
const inRoom = (dept, counter) => assignments.value[dept.id]?.[counter] || ''
const deptNames = (d) => d.deptIds.length ? d.deptIds.map(id => depts.value.find(x => x.id === id)?.name || id).join(', ') : 'ทุกแผนกห้องตรวจ'

async function assign (dept, counter, doctorId) {
  try { assignments.value = await api.assignDoctor(dept.id, counter, doctorId); notify(doctorId ? 'กำหนดแพทย์แล้ว' : 'ปล่อยห้องว่างแล้ว') } catch (e) { notify('⚠ ' + e.message); await load() }
}
</script>

<template>
  <main class="container">
    <header class="head">
      <div>
        <h1>แพทย์และห้องตรวจ</h1>
        <p class="muted">ทะเบียนแพทย์ และกำหนดว่าวันนี้แพทย์แต่ละท่านอยู่ห้องไหน แพทย์เปลี่ยนห้องเองได้ที่หน้าเรียกคิวของห้อง (ระบบล้างการกำหนดทุกเที่ยงคืน) ผู้ป่วยเลือกแพทย์ที่ตู้ได้เมื่อแพทย์เข้าห้องแล้ว</p>
      </div>
      <router-link to="/staff" class="btn ghost">← กลับ</router-link>
    </header>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link>จึงจะแก้ไขได้</p>

    <section class="glass card">
      <div class="bar">
        <div class="section-title">👨‍⚕️ ทะเบียนแพทย์ · {{ doctors.length }} ท่าน</div>
        <button class="btn primary" :disabled="!authed" @click="create">+ เพิ่มแพทย์</button>
      </div>
      <p v-if="!doctors.length" class="muted">ยังไม่มีแพทย์ — กด "เพิ่มแพทย์"</p>
      <ul class="docs">
        <li v-for="d in doctors" :key="d.id" :class="{ off: !d.active }">
          <button class="doc" @click="edit(d)">
            <b>{{ d.name }}</b>
            <span class="muted">{{ d.id }} · {{ deptNames(d) }}<template v-if="!d.active"> · ปิดใช้งาน</template></span>
          </button>
        </li>
      </ul>

      <div v-if="draft" class="editor">
        <div class="grid">
          <label>รหัส <small class="muted">(a-z 0-9 -)</small>
            <input class="input mono" v-model="draft.id" :disabled="!isNew" placeholder="เช่น somchai" />
          </label>
          <label>ชื่อที่แสดง
            <input class="input" v-model="draft.name" placeholder="เช่น นพ.สมชาย ใจดี" />
          </label>
        </div>
        <div class="checks">
          <span class="muted">ประจำห้องตรวจ (ไม่เลือก = ทุกแผนก)</span>
          <label v-for="d in examDepts" :key="d.id" class="opt"><input type="checkbox" :value="d.id" v-model="draft.deptIds" /> {{ d.icon }} {{ d.name }}</label>
          <label class="opt"><input type="checkbox" v-model="draft.active" /> เปิดใช้งาน</label>
        </div>
        <div class="row">
          <button class="btn primary" :disabled="busy || !authed" @click="save">💾 บันทึก</button>
          <button class="btn ghost" @click="draft = null">ยกเลิก</button>
          <button v-if="!isNew" class="btn danger" :disabled="busy || !authed" @click="remove">🗑 ลบ</button>
        </div>
      </div>
    </section>

    <section v-for="d in examDepts" :key="d.id" class="glass card" :style="{ '--c': d.color }">
      <div class="section-title">{{ d.icon }} {{ d.name }} — แพทย์ประจำห้องวันนี้</div>
      <div class="rooms">
        <label v-for="c in d.counters" :key="c" class="room" :class="{ on: inRoom(d, c) }">
          <span>{{ roomLabel(c) }}</span>
          <select class="input" :value="inRoom(d, c)" :disabled="!authed" @change="assign(d, c, $event.target.value)">
            <option value="">— ว่าง —</option>
            <option v-for="doc in eligible(d)" :key="doc.id" :value="doc.id">{{ doc.name }}</option>
          </select>
        </label>
      </div>
    </section>

    <transition name="fade"><div v-if="toast" class="toast">{{ toast }}</div></transition>
  </main>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 16px; flex-wrap: wrap; }
.head p { margin: 6px 0 0; max-width: 700px; }
.warn { color: var(--danger); }
.card { padding: 20px; margin-bottom: 16px; display: flex; flex-direction: column; gap: 12px; border-top: 3px solid var(--c, var(--line-strong)); }
.card p { margin: 0; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.docs { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 8px; }
.docs li.off { opacity: .5; }
.doc { width: 100%; display: flex; flex-direction: column; gap: 2px; text-align: left; padding: 10px 12px; border-radius: 10px; background: rgba(255,255,255,.04); border: 0; font: inherit; color: var(--text); cursor: pointer; }
.doc:hover { background: rgba(255,255,255,.08); }
.doc .muted { font-size: 12.5px; }
.editor { display: flex; flex-direction: column; gap: 12px; padding: 14px; border-radius: 12px; border: 1px solid var(--line-strong); }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.grid label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
.checks { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; }
.opt { display: flex; align-items: center; gap: 8px; font-size: 15px; cursor: pointer; }
.opt input { width: 18px; height: 18px; }
.row { display: flex; gap: 10px; flex-wrap: wrap; }
.rooms { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
.room { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 10px; background: rgba(255,255,255,.04); font-size: 14px; }
.room.on { background: color-mix(in srgb, var(--c) 14%, transparent); }
</style>
