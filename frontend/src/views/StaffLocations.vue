<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, onMounted, onUnmounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, staffKey, can, loadMe } from '../api.js'
import { notify } from '../toast.js'

const locations = ref([])
const sessions = ref([])
const printers = ref([])
const name = ref('')
const printerId = ref('')
const shownKey = ref(null) // { name, key }: a location's key is shown once, right after it is made or renewed
const busy = ref(false)
const err = ref('')
const authed = !!staffKey()
let timer = null

const apply = (r) => { locations.value = r.locations; sessions.value = r.sessions; printers.value = r.printers }
async function load () {
  err.value = ''
  try { await loadMe(); apply(await api.locations()) } catch (e) { err.value = e.message }
}
onMounted(() => { if (authed) { load(); timer = setInterval(() => { if (!document.hidden) api.locations().then(apply).catch(() => {}) }, 5000) } })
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
  if (!await askConfirm(`ออกรหัสใหม่ให้ ${l.name}?\nรหัสเดิมใช้ไม่ได้ทันที ทุกเครื่องที่จุดนี้ต้องใส่รหัสใหม่`, { ok: 'ออกรหัสใหม่', danger: true })) return
  try { const r = await api.renewLocationKey(l.id); apply(r); shownKey.value = { name: l.name, key: r.key } } catch (e) { notify('⚠ ' + e.message) }
}
async function remove (l) {
  if (!await askConfirm(`ลบเครื่องหน้างาน ${l.name}?`)) return
  try { apply(await api.deleteLocation(l.id)) } catch (e) { notify('⚠ ' + e.message) }
}
const printerName = (id) => printers.value.find(p => p.id === id)?.name || '—'
const sessionsOf = (l) => sessions.value.filter(s => s.locationId === l.id)
</script>

<template>
  <SettingsFrame effect="now">

    <p v-if="!authed || !can('master.manage')" class="warn">ต้องเข้าสู่ระบบด้วยผู้ดูแลระบบหรือหัวหน้างานก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>

    <section v-if="shownKey" class="glass keybox">
      <b>รหัสของ {{ shownKey.name }}</b> แสดงครั้งเดียว ใส่ในตัวติดตั้งโปรแกรมหน้างาน ห้ามส่งทางแชต
      <input class="input mono" readonly :value="shownKey.key" @focus="$event.target.select()" />
      <button class="btn ghost" @click="shownKey = null">ปิด (บันทึกรหัสแล้ว)</button>
    </section>

    <template v-if="authed && can('master.manage')">
      <section class="glass bar">
        <label>ชื่อจุด <input class="input" v-model="name" placeholder="เช่น เคาน์เตอร์ ชั้น 1" maxlength="60" /></label>
        <label>เครื่องพิมพ์ของจุดนี้ <select class="input" v-model="printerId">
          <option value="">เลือกทีหลังได้</option>
          <option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }} [{{ p.id }}]</option>
        </select></label>
        <button type="button" class="btn" :disabled="busy || !name.trim()" @click="add">เพิ่มจุด</button>
      </section>

      <section v-for="l in locations" :key="l.id" class="glass block">
        <div class="row">
          <h2>{{ l.name }}</h2>
          <select class="input" :aria-label="'เครื่องพิมพ์ของ ' + l.name" :value="l.printerId" @change="e => setPrinter(l, e.target.value)">
            <option value="">ยังไม่เลือกเครื่องพิมพ์</option>
            <option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }} [{{ p.id }}]</option>
          </select>
          <span class="grow"></span>
          <button class="btn ghost" @click="renew(l)">ออกรหัสใหม่</button>
          <button class="btn danger" @click="remove(l)">ลบ</button>
        </div>
        <div v-if="sessionsOf(l).length" class="scroll"><table>
          <thead><tr><th>ผู้ใช้ HIS</th><th>ชื่อ</th><th>เครื่อง</th><th>IP</th><th>สัญญาณล่าสุด</th></tr></thead>
          <tbody>
            <tr v-for="s in sessionsOf(l)" :key="s.uid">
              <td class="mono"><b>{{ s.uid }}</b></td><td>{{ s.name }}</td><td>{{ s.host }}</td><td class="mono">{{ s.ip }}</td>
              <td :class="s.online ? 'ok' : 'warn'">{{ s.online ? 'ออนไลน์' : 'ขาดสัญญาณ' }} ({{ s.idleSec }} วินาทีที่แล้ว) → {{ printerName(l.printerId) }}</td>
            </tr>
          </tbody>
        </table></div>
        <p v-else class="muted small">ยังไม่มีใครเข้าใช้โปรแกรมหน้างานที่จุดนี้</p>
      </section>
      <p v-if="!locations.length" class="muted">ยังไม่มีเครื่องหน้างาน ใช้เมื่อต้องการให้บัตรพิมพ์ใกล้คนที่ลงทะเบียน</p>
    </template>

  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
.ok { color: var(--ok); }
.bar, .keybox { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 12px 14px; margin-bottom: 16px; }
.bar .input { width: auto; min-width: 220px; padding: 9px 14px; line-height: 1.6; }
.keybox .input { flex: 1 1 100%; }
.bar label { display: grid; gap: 4px; font-size: 13.5px; color: var(--muted); } .bar label .input { color: var(--text); } .bar { align-items: flex-end !important; }
h2 { margin: 0; font-size: 17px; line-height: 1.4; }
.block { padding: 14px 16px; margin-bottom: 12px; }
.row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 8px; }
.row .input { width: auto; min-width: 220px; padding: 7px 12px; line-height: 1.6; }
.grow { flex: 1; }
.small { font-size: 13px; margin: 2px 0; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; color: var(--muted); font-weight: 500; padding: 6px 10px; border-bottom: 1px solid var(--line-strong); }
td { padding: 6px 10px; border-bottom: 1px solid var(--line); }
</style>
