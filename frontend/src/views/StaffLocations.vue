<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, staffKey, can, loadMe } from '../api.js'

const locations = ref([])
const sessions = ref([])
const printers = ref([])
const name = ref('')
const printerId = ref('')
const shownKey = ref(null) // { name, key }: a location's key is shown once, right after it is made or renewed
const busy = ref(false)
const err = ref('')
const toast = ref('')
const authed = !!staffKey()
let timer = null

const notify = (m) => { toast.value = m; setTimeout(() => (toast.value = ''), 3500) }
const apply = (r) => { locations.value = r.locations; sessions.value = r.sessions; printers.value = r.printers }
async function load () {
  err.value = ''
  try { await loadMe(); apply(await api.locations()) } catch (e) { err.value = e.message }
}
onMounted(() => { if (authed) { load(); timer = setInterval(() => api.locations().then(apply).catch(() => {}), 5000) } })
onUnmounted(() => clearInterval(timer))

async function add () {
  busy.value = true
  try {
    const r = await api.addLocation({ name: name.value, printerId: printerId.value })
    apply(r); shownKey.value = { name: r.created.name, key: r.key }; name.value = ''; printerId.value = ''
  } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false }
}
async function setPrinter (l, id) {
  try { apply(await api.saveLocation(l.id, { printerId: id })); notify('บันทึกแล้ว') } catch (e) { notify('⚠ ' + e.message) }
}
async function renew (l) {
  if (!await askConfirm(`ออกรหัสใหม่ให้ ${l.name}? Agent ของ Location นี้ต้องใส่รหัสใหม่ทุกเครื่อง`)) return
  try { const r = await api.renewLocationKey(l.id); apply(r); shownKey.value = { name: l.name, key: r.key } } catch (e) { notify('⚠ ' + e.message) }
}
async function remove (l) {
  if (!await askConfirm(`ลบ Location ${l.name}?`)) return
  try { apply(await api.deleteLocation(l.id)) } catch (e) { notify('⚠ ' + e.message) }
}
const printerName = (id) => printers.value.find(p => p.id === id)?.name || '—'
const sessionsOf = (l) => sessions.value.filter(s => s.locationId === l.id)
</script>

<template>
  <SettingsFrame>
    <template #lead>1 Location = 1 เครื่องพิมพ์ มีหลายเครื่องคอมพิวเตอร์ ติดตั้ง Agent บนแต่ละเครื่องแล้วเลือก Location ผู้ใช้ HIS ที่ระบุตัวตนที่เครื่องไหน คิวที่ผู้ใช้นั้นเปิด (REG / NRS) จะพิมพ์ที่เครื่องพิมพ์ของ Location นั้น ผู้ใช้หนึ่งคนอยู่ได้เครื่องเดียว ถ้าไประบุตัวตนที่เครื่องอื่น เครื่องเดิมจะถูกปลด</template>

    <p v-if="!authed || !can('master.manage')" class="warn">ต้องเข้าสู่ระบบด้วยผู้ดูแลระบบหรือหัวหน้างานก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn">⚠ {{ err }}</p>

    <section v-if="shownKey" class="glass keybox">
      <b>รหัสของ {{ shownKey.name }}</b> (แสดงครั้งเดียว ใส่ในตัวติดตั้ง Agent แล้วเก็บไว้ที่ปลอดภัย ห้ามส่งทางแชต)
      <input class="input mono" readonly :value="shownKey.key" @focus="$event.target.select()" />
      <button class="btn ghost" @click="shownKey = null">ปิด (บันทึกรหัสแล้ว)</button>
    </section>

    <template v-if="authed && can('master.manage')">
      <section class="glass bar">
        <input class="input" v-model="name" placeholder="ชื่อ Location เช่น ชั้น 1 โซน A" maxlength="60" />
        <select class="input" v-model="printerId">
          <option value="">— เครื่องพิมพ์ —</option>
          <option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }} [{{ p.id }}]</option>
        </select>
        <button class="btn primary" :disabled="busy || !name.trim()" @click="add">+ เพิ่ม Location</button>
      </section>

      <section v-for="l in locations" :key="l.id" class="glass block">
        <div class="row">
          <b>{{ l.name }}</b>
          <select class="input" :value="l.printerId" @change="e => setPrinter(l, e.target.value)">
            <option value="">— ยังไม่เลือกเครื่องพิมพ์ —</option>
            <option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }} [{{ p.id }}]</option>
          </select>
          <span class="grow"></span>
          <button class="btn ghost" @click="renew(l)">ออกรหัสใหม่</button>
          <button class="btn danger" @click="remove(l)">ลบ</button>
        </div>
        <table v-if="sessionsOf(l).length">
          <thead><tr><th>ผู้ใช้ HIS</th><th>ชื่อ</th><th>เครื่อง</th><th>IP</th><th>สัญญาณล่าสุด</th></tr></thead>
          <tbody>
            <tr v-for="s in sessionsOf(l)" :key="s.uid">
              <td class="mono"><b>{{ s.uid }}</b></td><td>{{ s.name }}</td><td>{{ s.host }}</td><td class="mono">{{ s.ip }}</td>
              <td :class="s.online ? 'ok' : 'warn'">{{ s.online ? 'ออนไลน์' : 'ขาดสัญญาณ' }} ({{ s.idleSec }} วินาทีที่แล้ว) → {{ printerName(l.printerId) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else class="muted small">ยังไม่มีผู้ใช้ที่ระบุตัวตนใน Location นี้</p>
      </section>
      <p v-if="!locations.length" class="muted">ยังไม่มี Location</p>
    </template>

    <div v-if="toast" class="toast">{{ toast }}</div>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
.ok { color: var(--ok); }
.bar, .keybox { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 12px 14px; margin-bottom: 16px; }
.bar .input { width: auto; min-width: 220px; padding: 9px 14px; line-height: 1.6; }
.keybox .input { flex: 1 1 100%; }
.block { padding: 14px 16px; margin-bottom: 12px; }
.row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 8px; }
.row .input { width: auto; min-width: 220px; padding: 7px 12px; line-height: 1.6; }
.grow { flex: 1; }
.small { font-size: 13px; margin: 2px 0; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; color: var(--muted); font-weight: 500; padding: 6px 10px; border-bottom: 1px solid var(--line-strong); }
td { padding: 6px 10px; border-bottom: 1px solid var(--line); }
.toast { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: var(--panel-solid); border: 1px solid var(--line-strong); padding: 10px 18px; border-radius: 12px; }
</style>
