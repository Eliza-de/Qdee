<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { askConfirm } from '../confirm.js'
import { api, me, staffKey } from '../api.js'
import { notify } from '../toast.js'
import { keepDraft } from '../unsaved.js'

const users = ref([])
const route = useRoute()
const tab = computed(() => route.params.sec || 'users')
const q = ref('')
const shownUsers = computed(() => { const k = q.value.trim().toLowerCase(); return k ? users.value.filter(u => (u.id + ' ' + (u.name || '')).toLowerCase().includes(k)) : users.value })
const roles = ref([])
const permissionLabels = ref({})
const depts = ref([])
const doctors = ref([])
const audit = ref([])
const draft = ref(null)
const isNew = ref(false)
const busy = ref(false)
const authed = !!staffKey()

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

const before = ref('')
const dirty = () => !!draft.value && JSON.stringify(draft.value) !== before.value
async function open (u, fresh) {
  if (dirty() && !await askConfirm(`ทิ้งที่แก้ของ ${draft.value.name || 'ผู้ใช้ใหม่'}?`, { ok: 'ทิ้งที่แก้', cancel: 'กลับไปแก้ต่อ', danger: true })) return
  isNew.value = fresh; draft.value = u; before.value = JSON.stringify(u)
}
const create = () => open({ id: '', name: '', role: 'staff', deptIds: [], doctorId: '', active: true, password: '' }, true)
const edit = (u) => open({ ...u, deptIds: [...u.deptIds], doctorId: u.doctorId || '', password: '' }, false)

async function save () {
  try {
    const body = { ...draft.value, doctorId: draft.value.doctorId || null }
    if (!body.password) delete body.password
    await api.saveUser(draft.value.id.trim().toLowerCase(), body)
    draft.value = null
    await load()
    notify('บันทึกแล้ว')
    return true
  } catch (e) { notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'ผู้ใช้', dirty: () => dirty(), save, discard: () => { draft.value = null } })

async function remove () {
  if (!await askConfirm(`ลบผู้ใช้ ${draft.value.name}?`)) return
  busy.value = true
  try { await api.removeUser(draft.value.id); draft.value = null; await load(); notify('ลบแล้ว') } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}

const ACTION = { login: 'เข้าสู่ระบบ', 'login.failed': 'เข้าสู่ระบบไม่สำเร็จ', 'login.expired': 'บัญชีหมดอายุ', 'login.no-department': 'ไม่มีแผนกที่ผูกไว้', 'password.changed': 'เปลี่ยนรหัสผ่าน', 'user.created': 'เพิ่มผู้ใช้', 'user.updated': 'แก้ไขผู้ใช้', 'user.deleted': 'ลบผู้ใช้', request: 'ดำเนินการ' }
// a change made through a page is logged as its request: said in words here, the first line that fits. The exact request stays readable as the hover text.
const DID = [
  [/staff\/call-next/, 'เรียกคิวถัดไป'], [/tickets\/[^/]+\/recall/, 'เรียกซ้ำ'], [/tickets\/[^/]+\/(done|finish|complete)/, 'ปิดคิว'], [/tickets\/[^/]+\/skip/, 'ข้ามคิว'], [/tickets\/[^/]+\/cancel/, 'ยกเลิกคิว'], [/tickets\/[^/]+\/(transfer|release|route)/, 'ส่งต่อคิว'], [/staff\/tickets/, 'จัดการคิว'],
  [/staff\/(screening)/, 'ซักประวัติ'], [/staff\/pharmacy/, 'งานห้องยา'], [/staff\/rooms\/open/, 'เปิดหรือปิดห้อง'], [/staff\/rooms/, 'แก้ห้องและจุดบริการ'], [/staff\/assignments/, 'เลือกแพทย์ประจำห้อง'], [/staff\/departments/, 'แก้แผนก'], [/staff\/doctors/, 'แก้ทะเบียนแพทย์'], [/staff\/routing/, 'แก้กติกาคิว'], [/staff\/features/, 'แก้ขั้นตอนเสริม'],
  [/staff\/voice/, 'แก้เสียงเรียกคิว'], [/printing\/reprint/, 'พิมพ์ซ้ำ'], [/printing\/routing|his-printers/, 'แก้กติกาบัตรพิมพ์ที่ไหน'], [/printing\/test/, 'ทดสอบกติกาพิมพ์'], [/staff\/printers/, 'แก้เครื่องพิมพ์'], [/staff\/his-ins/, 'แก้เลขคิวตามสิทธิ์'], [/staff\/his-/, 'แก้การเชื่อมต่อ HIS'], [/staff\/locations/, 'แก้เครื่องหน้างาน'],
  [/staff\/track-theme/, 'แก้หน้าคิวบนมือถือ'], [/staff\/online-sync/, 'แก้การเชื่อมต่อ AIA-GO'], [/staff\/displays/, 'แก้จอเรียกคิว'], [/staff\/media/, 'แก้สื่อบนจอ'], [/staff\/users/, 'แก้ผู้ใช้'], [/staff\/reset/, 'ล้างคิวของวัน']
]
const what = (a) => (a.action === 'request' ? DID.find(([re]) => re.test(a.path || ''))?.[1] || a.path : ACTION[a.action] || a.action)
const detail = (a) => (a.action === 'request' ? (a.status >= 400 ? `ไม่สำเร็จ (${a.status})` : 'สำเร็จ') : [a.number && 'คิว ' + a.number, a.target && 'ผู้ใช้ ' + a.target, a.role && (roleOf(a.role)?.label || a.role), a.passwordReset && 'ตั้งรหัสผ่านใหม่', a.ip].filter(Boolean).join(' · '))
</script>

<template>
  <SettingsFrame :effect="tab === 'users' ? 'save' : ''">
    <template v-if="tab === 'users'" #actions><button type="button" class="btn" :disabled="!authed" @click="create">เพิ่มผู้ใช้</button></template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบด้วยบัญชีผู้ดูแลระบบก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>

    <section v-show="tab === 'users'" class="glass card">
      <div class="bar">
        <h2>ผู้ใช้ {{ shownUsers.length }}{{ q ? ' จาก ' + users.length : '' }} คน</h2>
        <input class="input find" type="search" v-model="q" placeholder="ค้นหาชื่อ" aria-label="ค้นหาผู้ใช้" />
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

        <h3>แผนกและแพทย์</h3>
        <div class="checks">
          <span class="muted">จำกัดแผนก (ไม่เลือก = ทุกแผนก)</span>
          <label v-for="d in depts" :key="d.id" class="opt"><input type="checkbox" :value="d.id" v-model="draft.deptIds" /> {{ d.icon }} {{ d.name }}</label>
        </div>
        <div class="grid">
          <label>ผูกกับแพทย์ <small class="muted">(แพทย์กด "ฉันอยู่ห้องนี้" ได้)</small>
            <select class="input" v-model="draft.doctorId">
              <option value="">ไม่ผูก</option>
              <option v-for="d in doctors" :key="d.id" :value="d.id">{{ d.name }}</option>
            </select>
          </label>
          <label class="opt act"><input type="checkbox" v-model="draft.active" :disabled="draft.id === me.user?.id" /> เปิดใช้งานบัญชี</label>
        </div>
        <div class="row-btns">
          <button type="button" class="btn ghost sm" @click="draft = null">ปิด</button>
          <button v-if="!isNew && draft.id !== me.user?.id" type="button" class="btn danger sm" :disabled="busy" @click="remove">ลบผู้ใช้</button>
        </div>
      </div>
      <div class="scroll">
        <table>
          <thead><tr><th>ชื่อผู้ใช้</th><th>ชื่อ</th><th>บทบาท</th><th>แผนกที่ทำงานได้</th><th>แพทย์ที่ผูกไว้</th><th>เข้าล่าสุด</th><th>สถานะ</th></tr></thead>
          <tbody>
            <tr v-for="u in shownUsers" :key="u.id" :class="{ off: !u.active, sel: draft?.id === u.id && !isNew }">
              <td><button type="button" class="link mono" @click="edit(u)">{{ u.id }}</button><small v-if="u.id === me.user?.id" class="muted"> (คุณ)</small><small v-if="u.source === 'his'" class="muted"> · HIS</small></td>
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
        <h2>ล่าสุด {{ audit.length }} รายการ</h2>
        <button type="button" class="btn ghost sm" @click="load">โหลดใหม่</button>
      </div>
      <div class="scroll">
        <table>
          <thead><tr><th>เวลา</th><th>ผู้ใช้</th><th>การกระทำ</th><th>รายละเอียด</th></tr></thead>
          <tbody>
            <tr v-for="(a, i) in audit" :key="i">
              <td class="mono muted">{{ when(a.at) }}</td>
              <td class="mono">{{ a.user }}</td>
              <td>{{ what(a) }}</td>
              <td class="muted" :title="a.path ? `${a.method} ${a.path}` : undefined">{{ detail(a) }}</td>
            </tr>
            <tr v-if="!audit.length"><td colspan="4" class="muted">ยังไม่มีบันทึก</td></tr>
          </tbody>
        </table>
      </div>
    </section>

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
tr.sel { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.link { min-height: 36px; padding: 0; border: 0; background: none; color: var(--link); font-weight: 600; font-size: inherit; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
h2 { margin: 0; font-size: 17px; line-height: 1.4; }
h3 { margin: 6px 0 0; font-size: 15px; }
tr.off { opacity: .55; }
.editor { display: flex; flex-direction: column; gap: 12px; padding: 16px; border-radius: 12px; border: 1px solid var(--line-strong); }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; align-items: end; }
.grid label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
.perms { margin: 0; font-size: 13px; }
.checks { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: center; }
.opt { display: flex; flex-direction: row !important; align-items: center; gap: 8px; font-size: 15px; color: var(--text) !important; cursor: pointer; }
.opt input { width: 18px; height: 18px; }
.row-btns { display: flex; gap: 10px; flex-wrap: wrap; }
.find { max-width: 240px; margin-left: auto; }
</style>
