<script setup>
// "Where does this slip print?": every rule that chooses a printer, on one page and in the order the server tries them (printerForHisVia in server/src/printing.js).
//   location -> HIS station (queues of NRS) or HIS user (REG, SMR) -> IP -> zone -> HIS_QUEUE_PRINTER of the .env -> the main printer
// The rules are kept in three places on the server (locations, his-printers, printing/routing); this page saves whichever changed.
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted, watch } from 'vue'
import { api, staffKey } from '../api.js'
import { notify } from '../toast.js'
import { keepDraft } from '../unsaved.js'

const printers = ref([])
const locations = ref([])
const stations = ref([]) // of the HIS: { code, name, zone, departmentId, today }
const hisUsers = ref([])
const zones = ref([])
const hisError = ref('')
const err = ref('')
const myIp = ref('')
const loaded = ref(false)
const authed = !!staffKey()
const copy = (x) => JSON.parse(JSON.stringify(x))
const pair = (v) => (typeof v === 'object' && v ? { queue: v.queue || '', guide: v.guide || '' } : { queue: v || '', guide: '' })

const main = ref('')
const ips = ref([]) // [{ ip, printerId }]
const byZone = ref({}) // zone id -> { queue, guide }
const byLocation = ref({}) // location id -> printer id
const byStation = ref({}) // station code -> { queue, guide }
const byUser = ref({}) // HIS user -> printer id
const before = ref({})
const now = {
  routing: computed(() => JSON.stringify([main.value, ips.value, byZone.value])),
  his: computed(() => JSON.stringify([byStation.value, byUser.value])),
  loc: computed(() => JSON.stringify(byLocation.value))
}
const changed = (k) => loaded.value && now[k].value !== before.value[k]

async function load () {
  err.value = ''
  try {
    const [p, r, l] = await Promise.all([api.printing(), api.queueRouting(), api.locations()])
    printers.value = p.printers
    zones.value = r.zones.filter(z => z.kind !== 'reg' && z.id)
    main.value = p.defaultPrinterId || ''
    ips.value = p.routes.map(x => ({ ...x }))
    byZone.value = Object.fromEntries(zones.value.map(z => [z.id, pair(p.zonePrinters?.[z.id])]))
    locations.value = l.locations || []
    byLocation.value = Object.fromEntries(locations.value.map(x => [x.id, x.printerId || '']))
  } catch (e) { err.value = e.message; return }
  await loadHis()
  before.value = Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v.value]))
  loaded.value = true
}
async function loadHis () {
  try {
    const h = await api.hisStations()
    stations.value = h.stations
    byStation.value = Object.fromEntries(Object.entries(h.stationPrinters || {}).map(([c, v]) => [c, pair(v)]))
    byUser.value = { ...(h.userPrinters || {}) }
    hisError.value = ''
  } catch (e) { hisError.value = e.message; return }
  hisUsers.value = (await api.hisUsers().catch(() => ({ users: [] }))).users || []
}
// a pair is stored as one id, or { queue, guide } when the guide slip comes out of another printer
const packed = (m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v.queue || v.guide).map(([k, v]) => [k, v.guide && v.guide !== v.queue ? { queue: v.queue, guide: v.guide } : v.queue]))
async function save () {
  try {
    if (changed('loc')) for (const l of locations.value) if (byLocation.value[l.id] !== (l.printerId || '')) await api.saveLocation(l.id, { printerId: byLocation.value[l.id] })
    if (changed('his')) await api.saveHisPrinters(packed(byStation.value), Object.fromEntries(Object.entries(byUser.value).filter(([, id]) => id)))
    if (changed('routing')) await api.saveRouting({ defaultPrinterId: main.value, routes: ips.value.filter(r => r.ip.trim()), zonePrinters: packed(byZone.value) })
    await load()
    notify('บันทึกแล้ว ใช้กับบัตรใบถัดไป')
    test()
    return true
  } catch (e) { notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'บัตรพิมพ์ที่ไหน', dirty: () => Object.keys(now).some(changed), save, discard: load })
onMounted(async () => { if (!authed) return; api.whoami().then(r => { myIp.value = r.ip }).catch(() => {}); await load(); test() })

const mapped = computed(() => stations.value.filter(s => s.departmentId || s.zone))
const setStation = (code, k, id) => { const v = { ...pair(byStation.value[code]), [k]: id }; if (!v.queue) v.guide = ''; byStation.value = { ...byStation.value, [code]: v } }
const userRows = computed(() => [...new Set([...hisUsers.value.map(u => u.uid), ...Object.keys(byUser.value)])].sort())
const newUser = ref('')
function addUser () { const u = newUser.value.trim().toUpperCase(); if (u) byUser.value = { ...byUser.value, [u]: byUser.value[u] || '' }; newUser.value = '' }

// ---- try a case: the server answers with the saved rules
const ask = ref({ trigger: 'NRS', station: '', uid: '', ip: '', zone: '', locationId: '' })
const got = ref(null)
const RULE = { location: 'เครื่องหน้างาน', station: 'หน่วยงานใน HIS', user: 'ผู้ใช้ HIS', ip: 'IP ของเครื่องที่ลงทะเบียน', zone: 'โซนของคิว', forced: 'ค่าในไฟล์ .env ของเซิร์ฟเวอร์', main: 'เครื่องพิมพ์หลัก' }
async function test () {
  const a = ask.value
  try { got.value = await api.testPrintRules({ ...a, station: a.trigger === 'NRS' ? a.station : '', uid: a.trigger === 'NRS' ? '' : a.uid }) } catch { got.value = null }
}
watch(ask, test, { deep: true })
watch(() => ask.value.station, (code) => { const s = stations.value.find(x => x.code === code); if (s?.zone) ask.value.zone = s.zone })
const count = (m) => Object.values(m).filter(v => (typeof v === 'object' ? v.queue : v)).length
const facts = computed(() => ({ location: `ตั้งไว้ ${count(byLocation.value)} จุด`, station: hisError.value ? 'อ่าน HIS ไม่ได้' : `ตั้งไว้ ${count(byStation.value)} หน่วยงาน`, user: hisError.value ? 'อ่าน HIS ไม่ได้' : `ตั้งไว้ ${count(byUser.value)} ผู้ใช้`, ip: `ตั้งไว้ ${ips.value.length} เครื่อง`, zone: `ตั้งไว้ ${count(byZone.value)} โซน`, main: printers.value.find(p => p.id === main.value)?.name || 'ยังไม่ได้เลือก' }))
</script>

<template>
  <SettingsFrame effect="save">
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>
    <p v-if="loaded && !printers.length" class="note">ยังไม่มีเครื่องพิมพ์ เพิ่มที่หน้า <router-link to="/staff/printers">เครื่องพิมพ์</router-link> ก่อน</p>

    <template v-if="loaded && printers.length">
      <section class="glass box">
        <h2>ลองดูว่าคิวแบบนี้จะพิมพ์ที่ไหน</h2>
        <div class="try">
          <label>ออกคิวตอน <select class="input" v-model="ask.trigger"><option value="NRS">ซักประวัติ (NRS)</option><option value="REG">ลงทะเบียน (REG)</option></select></label>
          <label>ผู้ใช้นั่งที่ <select class="input" v-model="ask.locationId"><option value="">ไม่มีโปรแกรมหน้างาน</option><option v-for="l in locations" :key="l.id" :value="l.id">{{ l.name }}</option></select></label>
          <label v-if="ask.trigger === 'NRS'">หน่วยงานใน HIS <select class="input" v-model="ask.station"><option value="">ไม่ระบุ</option><option v-for="s in mapped" :key="s.code" :value="s.code">{{ s.code }} · {{ s.name }}</option></select></label>
          <label v-else>ผู้ใช้ HIS <select class="input" v-model="ask.uid"><option value="">ไม่ระบุ</option><option v-for="u in userRows" :key="u" :value="u">{{ u }}</option></select></label>
          <label>IP เครื่อง <select class="input" v-model="ask.ip"><option value="">ไม่ระบุ</option><option v-for="r in ips.filter(x => x.ip)" :key="r.ip" :value="r.ip">{{ r.ip }}</option></select></label>
          <label>โซนของคิว <select class="input" v-model="ask.zone"><option value="">ไม่มีโซน</option><option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }}</option></select></label>
        </div>
        <p v-if="got" class="res" role="status">
          <template v-if="got.printerName">พิมพ์ที่ <b>{{ got.printerName }}</b> เพราะตรงกติกา "{{ RULE[got.via] || got.via }}"<span v-if="!got.online" class="bad"> แต่เครื่องนี้ยังออฟไลน์</span></template>
          <template v-else><b class="bad">ไม่พิมพ์</b> ไม่มีกติกาข้อไหนตรง หรือเครื่องที่ตรงปิดอยู่หรือตั้งไว้ไม่ให้พิมพ์เอง ดูที่หน้า <router-link to="/staff/printers">เครื่องพิมพ์</router-link></template>
          <small v-if="Object.keys(now).some(changed)">ผลนี้คิดจากค่าที่บันทึกแล้ว ยังไม่รวมที่กำลังแก้</small>
        </p>
      </section>

      <h2 class="order">กติกา ใช้ข้อแรกที่ตรง เรียงจากบนลงล่าง</h2>

      <details class="glass rule" :class="{ hit: got?.via === 'location' }">
        <summary><span class="no">1</span><b>เครื่องหน้างาน</b><span>จุดที่ผู้ใช้ที่ลงทะเบียนนั่งอยู่</span><em>{{ facts.location }}</em></summary>
        <div v-for="l in locations" :key="l.id" class="pair"><label :for="'loc-' + l.id">{{ l.name }}</label><select :id="'loc-' + l.id" class="input" v-model="byLocation[l.id]"><option value="">ไม่ใช้กติกานี้</option><option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }}</option></select></div>
        <p v-if="!locations.length" class="muted">ยังไม่มีเครื่องหน้างาน</p>
        <p><router-link to="/staff/locations">เพิ่มหรือดูเครื่องหน้างาน</router-link></p>
      </details>

      <details class="glass rule" :class="{ hit: got?.via === 'station' }">
        <summary><span class="no">2</span><b>หน่วยงานใน HIS</b><span>คิวที่ออกตอนซักประวัติ (NRS)</span><em>{{ facts.station }}</em></summary>
        <p v-if="hisError" class="warn">อ่านรายชื่อจาก HIS ไม่ได้: {{ hisError }}</p>
        <div v-else class="scroll"><table>
          <thead><tr><th>หน่วยงาน</th><th>ใบคิวพิมพ์ที่</th><th>ใบนำทางพิมพ์ที่</th></tr></thead>
          <tbody><tr v-for="s in mapped" :key="s.code">
            <th scope="row"><span class="mono">{{ s.code }}</span> {{ s.name }}</th>
            <td><select class="input" :aria-label="'เครื่องพิมพ์ใบคิวของ ' + s.name" :value="pair(byStation[s.code]).queue" @change="setStation(s.code, 'queue', $event.target.value)"><option value="">ไม่ใช้กติกานี้</option><option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }}</option></select></td>
            <td><select class="input" :aria-label="'เครื่องพิมพ์ใบนำทางของ ' + s.name" :disabled="!pair(byStation[s.code]).queue" :value="pair(byStation[s.code]).guide" @change="setStation(s.code, 'guide', $event.target.value)"><option value="">เครื่องเดียวกับใบคิว</option><option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }}</option></select></td>
          </tr></tbody>
        </table></div>
        <p v-if="!hisError && !mapped.length" class="muted">ยังไม่ได้จับคู่หน่วยงาน ทำที่หน้า <router-link to="/staff/his-stations">HIS</router-link></p>
      </details>

      <details class="glass rule" :class="{ hit: got?.via === 'user' }">
        <summary><span class="no">3</span><b>ผู้ใช้ HIS</b><span>คิวที่ออกตอนลงทะเบียน (REG, SMR) เช่น ตู้ลงทะเบียน</span><em>{{ facts.user }}</em></summary>
        <p v-if="hisError" class="warn">อ่านรายชื่อจาก HIS ไม่ได้: {{ hisError }}</p>
        <template v-else>
          <div v-for="u in userRows" :key="u" class="pair"><label :for="'usr-' + u" class="mono">{{ u }}</label><select :id="'usr-' + u" class="input" :value="byUser[u] || ''" @change="byUser = { ...byUser, [u]: $event.target.value }"><option value="">ไม่ใช้กติกานี้</option><option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }}</option></select></div>
          <form class="pair" @submit.prevent="addUser"><input class="input" v-model="newUser" aria-label="ชื่อผู้ใช้ HIS" placeholder="ชื่อผู้ใช้ HIS เช่น KIOSK1" /><button class="btn sm">เพิ่มผู้ใช้</button></form>
        </template>
      </details>

      <details class="glass rule" :class="{ hit: got?.via === 'ip' }">
        <summary><span class="no">4</span><b>IP ของเครื่องที่ลงทะเบียน</b><span>ใช้กับตู้กดบัตรด้วย</span><em>{{ facts.ip }}</em></summary>
        <div v-for="(r, i) in ips" :key="i" class="pair"><input class="input mono" v-model="r.ip" :aria-label="`IP แถวที่ ${i + 1}`" placeholder="เช่น 192.168.1.50" /><select class="input" v-model="r.printerId" :aria-label="`เครื่องพิมพ์ของ IP แถวที่ ${i + 1}`"><option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }}</option></select><button type="button" class="btn ghost sm" :aria-label="`ลบ IP แถวที่ ${i + 1}`" @click="ips.splice(i, 1)">ลบ</button></div>
        <div class="acts"><button type="button" class="btn sm" @click="ips.push({ ip: '', printerId: main || printers[0].id })">เพิ่ม IP</button><button v-if="myIp && !ips.some(r => r.ip === myIp)" type="button" class="btn sm" @click="ips.push({ ip: myIp, printerId: main || printers[0].id })">เพิ่มเครื่องนี้ ({{ myIp }})</button></div>
      </details>

      <details class="glass rule" :class="{ hit: got?.via === 'zone' }">
        <summary><span class="no">5</span><b>โซนของคิว</b><span>ใช้เมื่อไม่ตรงข้อ 1 ถึง 4</span><em>{{ facts.zone }}</em></summary>
        <div class="scroll"><table>
          <thead><tr><th>โซน</th><th>ใบคิวพิมพ์ที่</th><th>ใบนำทางพิมพ์ที่</th></tr></thead>
          <tbody><tr v-for="z in zones" :key="z.id">
            <th scope="row">{{ z.name }}</th>
            <td><select class="input" v-model="byZone[z.id].queue" :aria-label="'เครื่องพิมพ์ใบคิวของ ' + z.name"><option value="">ไม่ใช้กติกานี้</option><option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }}</option></select></td>
            <td><select class="input" v-model="byZone[z.id].guide" :aria-label="'เครื่องพิมพ์ใบนำทางของ ' + z.name"><option value="">เครื่องเดียวกับใบคิว</option><option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }}</option></select></td>
          </tr></tbody>
        </table></div>
      </details>

      <section class="glass rule flat" :class="{ hit: got?.via === 'main' || got?.via === 'forced' }">
        <div class="sum"><span class="no">6</span><b><label for="main-printer">เครื่องพิมพ์หลัก</label></b><span>ใช้เมื่อไม่ตรงข้อไหนเลย</span><select id="main-printer" class="input" v-model="main"><option value="">ไม่พิมพ์</option><option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }}</option></select></div>
        <p class="muted">ถ้าเซิร์ฟเวอร์ตั้ง HIS_QUEUE_PRINTER ไว้ในไฟล์ .env คิวจาก HIS จะใช้เครื่องนั้นก่อนเครื่องพิมพ์หลัก</p>
      </section>
    </template>
  </SettingsFrame>
</template>

<style scoped>
.warn, .bad { color: var(--danger); }
.box { display: flex; flex-direction: column; gap: 14px; }
h2 { margin: 0; font-size: 17px; line-height: 1.4; } .order { margin: 14px 0 10px; }
.try { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px 14px; } .try label { display: grid; gap: 4px; font-size: 13.5px; color: var(--muted); } .try .input { width: 100%; min-width: 0; color: var(--text); }
.res { margin: 0; padding: 12px 14px; border-radius: 10px; background: var(--tint); } .res small { display: block; color: var(--muted); font-size: 13.5px; }
.sbody > .rule { padding: 0; margin-bottom: 10px; } .rule.hit { border-color: var(--accent) !important; background: color-mix(in srgb, var(--accent) 9%, var(--panel-solid)); }
summary, .sum { display: grid; grid-template-columns: 30px minmax(180px, .8fr) minmax(0, 1.3fr) auto; gap: 12px; align-items: center; min-height: 58px; padding: 8px 18px; } summary { cursor: pointer; } summary::-webkit-details-marker { display: none; } summary span:not(.no), .sum > span:not(.no) { color: var(--muted); font-size: 14.5px; }
summary em { font-style: normal; font-size: 14.5px; font-weight: 600; } summary em::after { content: ''; display: inline-block; width: 7px; height: 7px; margin: 0 4px 3px 12px; border: solid currentColor; border-width: 0 2px 2px 0; transform: rotate(45deg); } details[open] summary em::after { transform: rotate(-135deg); margin-bottom: -1px; }
.no { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--tint); font-weight: 600; } .hit .no { background: var(--accent); color: var(--on-accent); }
.rule > :not(summary):not(.sum) { margin: 0 18px 12px; } .rule > p { font-size: 14.5px; }
.pair { display: grid; grid-template-columns: minmax(140px, 1fr) minmax(180px, 1.4fr) auto; gap: 10px; align-items: center; max-width: 720px; } .acts { display: flex; flex-wrap: wrap; gap: 8px; }
table { width: 100%; border-collapse: collapse; } thead th { padding: 6px 8px; text-align: left; font-size: 13.5px; color: var(--muted); white-space: nowrap; } tbody th { padding: 6px 8px; text-align: left; font-weight: 500; min-width: 160px; } td { padding: 6px 8px; } tbody tr { border-top: 1px solid var(--line); } td .input { width: 100%; min-width: 180px; }
@media (max-width: 700px) { summary, .sum { grid-template-columns: 30px 1fr; padding: 10px 14px; } summary span:not(.no), summary em, .sum > span:not(.no), .sum .input { grid-column: 2; } .pair { grid-template-columns: 1fr; } }
</style>
