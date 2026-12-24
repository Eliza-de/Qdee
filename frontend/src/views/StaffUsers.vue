<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, me, staffKey } from '../api.js'

const users = ref([])
const TABS = [{ id: 'users', label: '① ผู้ใช้' }, { id: 'audit', label: '② บันทึกการใช้งาน' }]
const tab = ref('users')
const q = ref('')
const shownUsers = computed(() => { const k = q.value.trim().toLowerCase(); return k ? users.value.filter(u => (u.id + ' ' + (u.name || '')).toLowerCase().includes(k)) : users.value })
const roles = ref([])
const permissionLabels = ref({})
const depts = ref([])
const doctors = ref([])
const audit = ref([])
const draft = ref(null)
const isNew = ref(false)
const toast = ref('')
const busy = ref(false)
const authed = !!staffKey()

const notify = (msg) => { toast.value = msg; setTimeout(() => (toast.value = ''), 3500) }
const roleOf = (id) => roles.value.find(r => r.id === id)
const deptName = (id) => depts.value.find(d => d.id === id)?.name || id
const doctorName = (id) => doctors.value.find(d => d.id === id)?.name || id
const when = (t) => (t ? new Date(t).toLocaleString('th-TH', { hour12: false }) : '—')
const rolePerms = computed(() => (roleOf(draft.value?.role)?.permissions || []).map(p => permissionLabels.value[p]))

async function load () {
  try {
    const [u, d, dr] = await Promise.all([api.users(), api.departments(), api.doctors()])
    users.value = u.users; roles.value = u.roles; permissionLabels.value = u.permissions
    depts.value = d; doctors.value = dr
    audit.value = await api.audit(60)
  } catch (e) { notify('⚠ ' + e.message) }
}
onMounted(load)

const create = () => { isNew.value = true; draft.value = { id: '', name: '', role: 'staff', deptIds: [], doctorId: '', active: true, password: '' } }
const edit = (u) => { isNew.value = false; draft.value = { ...u, deptIds: [...u.deptIds], doctorId: u.doctorId || '', password: '' } }

async function save () {
  busy.value = true
  try {
    const body = { ...draft.value, doctorId: draft.value.doctorId || null }
    if (!body.password) delete body.password
    await api.saveUser(draft.value.id.trim().toLowerCase(), body)
    draft.value = null
    await load()
    notify('บันทึกแล้ว')
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

async function remove () {
  if (!await askConfirm(`ลบผู้ใช้ ${draft.value.name}?`)) return
  busy.value = true
  try { await api.removeUser(draft.value.id); draft.value = null; await load(); notify('ลบแล้ว') } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

const ACTION = { login: 'เข้าสู่ระบบ', 'login.failed': 'เข้าสู่ระบบไม่สำเร็จ', 'login.expired': 'บัญชีหมดอายุ', 'login.no-department': 'ไม่มีแผนกที่ผูกไว้', 'password.changed': 'เปลี่ยนรหัสผ่าน', 'user.created': 'เพิ่มผู้ใช้', 'user.updated': 'แก้ไขผู้ใช้', 'user.deleted': 'ลบผู้ใช้', request: 'ดำเนินการ' }
const detail = (a) => (a.action === 'request' ? `${a.method} ${a.path} → ${a.status}` : [a.target && 'ผู้ใช้ ' + a.target, a.role, a.passwordReset && 'ตั้งรหัสผ่านใหม่', a.ip].filter(Boolean).join(' · '))
</script>

<template>
  <SettingsFrame>
    <template #lead>แต่ละคนมีชื่อผู้ใช้และรหัสผ่านของตัวเอง กำหนดบทบาท และจำกัดแผนกที่ทำงานได้ (เช่น เจ้าหน้าที่การเงินเรียกคิวได้เฉพาะการเงิน) ผู้ใช้ที่ผู้ดูแลตั้งรหัสให้ ต้องตั้งรหัสผ่านใหม่เองตอนเข้าสู่ระบบครั้งแรก</template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบด้วยบัญชีผู้ดูแลระบบก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>

    <nav class="stabs">
      <button v-for="t in TABS" :key="t.id" type="button" :class="{ on: tab === t.id }" @click="tab = t.id">{{ t.label }}</button>
    </nav>

    <section v-show="tab === 'users'" class="glass card">
      <div class="bar">
        <div class="section-title">👥 ผู้ใช้ · {{ shownUsers.length }}{{ q ? ' / ' + users.length : '' }} คน</div>
        <input class="input find" v-model="q" placeholder="ค้นหาชื่อผู้ใช้ / ชื่อ" />
        <button class="btn primary" :disabled="!authed" @click="create">+ เพิ่มผู้ใช้</button>
      </div>
      <div v-if="draft" class="editor">
        <div class="grid">
          <label>ชื่อผู้ใช้ <small class="muted">(a-z 0-9 . _ - ยาว 3–30)</small>
            <input class="input mono" v-model="draft.id" :disabled="!isNew" placeholder="เช่น somsri" autocapitalize="off" />
          </label>
          <label>ชื่อที่แสดง
            <input class="input" v-model="draft.name" placeholder="เช่น สมศรี (การเงิน)" />
          </label>
          <label>บทบาท
            <select class="input" v-model="draft.role" :disabled="draft.id === me.user?.id">
              <option v-for="r in roles" :key="r.id" :value="r.id">{{ r.label }}</option>
            </select>
          </label>
          <label v-if="draft.source !== 'his'">{{ isNew ? 'รหัสผ่านเริ่มต้น' : 'ตั้งรหัสผ่านใหม่ให้' }} <small class="muted">(อย่างน้อย 8 ตัว{{ isNew ? '' : ' · เว้นว่างถ้าไม่เปลี่ยน' }})</small>
            <input class="input" type="password" v-model="draft.password" autocomplete="new-password" />
          </label>
        </div>
        <p class="muted perms">บทบาทนี้ทำได้: {{ rolePerms.join(' · ') }}</p>

        <div class="esec">🏥 แผนกและการผูกแพทย์</div>
        <div class="checks">
          <span class="muted">จำกัดแผนก (ไม่เลือก = ทุกแผนก)</span>
          <label v-for="d in depts" :key="d.id" class="opt"><input type="checkbox" :value="d.id" v-model="draft.deptIds" /> {{ d.icon }} {{ d.name }}</label>
        </div>
        <div class="grid">
          <label>ผูกกับแพทย์ <small class="muted">(แพทย์กด "ฉันอยู่ห้องนี้" ได้)</small>
            <select class="input" v-model="draft.doctorId">
              <option value="">— ไม่ผูก —</option>
              <option v-for="d in doctors" :key="d.id" :value="d.id">{{ d.name }}</option>
            </select>
          </label>
          <label class="opt act"><input type="checkbox" v-model="draft.active" :disabled="draft.id === me.user?.id" /> เปิดใช้งานบัญชี</label>
        </div>
        <div class="row-btns">
          <button class="btn primary" :disabled="busy || !authed" @click="save">💾 บันทึก</button>
          <button class="btn ghost" @click="draft = null">ยกเลิก</button>
          <button v-if="!isNew && draft.id !== me.user?.id" class="btn danger" :disabled="busy" @click="remove">🗑 ลบผู้ใช้</button>
        </div>
      </div>
      <div class="scroll">
        <table>
          <thead><tr><th>ชื่อผู้ใช้</th><th>ชื่อ</th><th>บทบาท</th><th>แผนกที่ทำงานได้</th><th>แพทย์ที่ผูกไว้</th><th>เข้าล่าสุด</th><th>สถานะ</th></tr></thead>
          <tbody>
            <tr v-for="u in shownUsers" :key="u.id" class="row" :class="{ off: !u.active }" @click="edit(u)">
              <td class="mono"><b>{{ u.id }}</b><small v-if="u.id === me.user?.id" class="muted"> (คุณ)</small><small v-if="u.source === 'his'" class="muted"> · HIS</small></td>
              <td>{{ u.name }}</td>
              <td>{{ u.roleLabel }}</td>
              <td>{{ u.deptIds.length ? u.deptIds.map(deptName).join(', ') : 'ทุกแผนก' }}</td>
              <td>{{ u.doctorId ? doctorName(u.doctorId) : '' }}</td>
              <td class="muted">{{ when(u.lastLoginAt) }}</td>
              <td><span class="chip" :class="u.active ? 'ok' : 'warn'">{{ u.active ? 'ใช้งาน' : 'ปิด' }}</span><span v-if="u.mustChangePassword" class="chip"> รอตั้งรหัสใหม่</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-show="tab === 'audit'" class="glass card">
      <div class="bar">
        <div class="section-title">📜 บันทึกการใช้งานล่าสุด</div>
        <button class="btn ghost sm" @click="load">รีเฟรช</button>
      </div>
      <div class="scroll">
        <table>
          <thead><tr><th>เวลา</th><th>ผู้ใช้</th><th>การกระทำ</th><th>รายละเอียด</th></tr></thead>
          <tbody>
            <tr v-for="(a, i) in audit" :key="i">
              <td class="mono muted">{{ when(a.at) }}</td>
              <td class="mono">{{ a.user }}</td>
              <td>{{ ACTION[a.action] || a.action }}</td>
              <td class="muted">{{ detail(a) }}</td>
            </tr>
            <tr v-if="!audit.length"><td colspan="4" class="muted">ยังไม่มีบันทึก</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <transition name="fade"><div v-if="toast" class="toast">{{ toast }}</div></transition>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
.card { padding: 20px; margin-bottom: 16px; display: flex; flex-direction: column; gap: 12px; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.scroll { overflow: auto; max-height: 55vh; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; color: var(--muted); font-weight: 500; padding: 8px 10px; border-bottom: 1px solid var(--line-strong); white-space: nowrap; position: sticky; top: 0; background: var(--panel-solid); }
td { padding: 8px 10px; border-bottom: 1px solid var(--line); }
tr.row { cursor: pointer; }
tr.row:hover { background: rgba(255,255,255,.04); }
tr.off { opacity: .55; }
.editor { display: flex; flex-direction: column; gap: 12px; padding: 16px; border-radius: 12px; border: 1px solid var(--line-strong); }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; align-items: end; }
.grid label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
.perms { margin: 0; font-size: 13px; }
.checks { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; }
.opt { display: flex; flex-direction: row !important; align-items: center; gap: 8px; font-size: 15px; color: var(--text) !important; cursor: pointer; }
.opt input { width: 18px; height: 18px; }
.row-btns { display: flex; gap: 10px; flex-wrap: wrap; }
.stabs { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--line, rgba(255,255,255,.12)); margin: 6px 0 14px; }
.stabs button { font: inherit; background: none; border: 0; border-bottom: 3px solid transparent; color: var(--muted); padding: 8px 14px; cursor: pointer; }
.stabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.help { margin-top: 2px; }
.help > summary { cursor: pointer; font-size: 13px; color: var(--muted); user-select: none; }
.help > p { margin-top: 6px; }
.find { max-width: 240px; margin-left: auto; }
.esec { font-size: 13px; font-weight: 600; color: var(--muted); border-bottom: 1px solid var(--line); padding-bottom: 4px; }
</style>
