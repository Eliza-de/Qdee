<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { askConfirm } from '../confirm.js'
import { api, staffKey, can, loadMe } from '../api.js'
import { notify } from '../toast.js'
import { keepDraft } from '../unsaved.js'
import TrackThemePicker from '../components/TrackThemePicker.vue'

const authed = !!staffKey()
const busy = ref(false)
const testing = ref(false)
const err = ref('')
const test = ref(null) // { ok, message }
const newKey = ref('') // the feed key, shown once after it was made
const loaded = ref(false)
const route = useRoute()
const tab = computed(() => route.params.sec) // 'look' = how the patients' page looks · 'conn' = the connection to AIA-GO

const form = ref({
  mode: 'off', site: '',
  sql: { server: '', port: '', database: 'AIAGO', user: '', password: '', encrypt: false, hasPassword: false },
  feed: { port: 3200, allow: '', hasKey: false }
})
const source = ref('page')
const envMode = ref(null)
const status = ref(null)

function fill (r) {
  source.value = r.source
  envMode.value = r.envMode
  status.value = r.status
  form.value = {
    mode: r.mode, site: r.site,
    sql: { ...r.sql, port: r.sql.port || '', password: '' },
    feed: { port: r.feed.port, allow: r.feed.allow.join(', '), hasKey: r.feed.hasKey }
  }
  before.value = JSON.stringify(form.value)
}
const before = ref('')

async function load () {
  err.value = ''
  try { fill(await api.onlineSync()); loaded.value = true } catch (e) { err.value = e.message }
}

const payload = (extra = {}) => ({
  mode: form.value.mode, site: form.value.site.trim(),
  sql: { ...form.value.sql, port: form.value.sql.port ? Number(form.value.sql.port) : 0 },
  feed: { port: Number(form.value.feed.port) || 3200, allow: form.value.feed.allow, ...extra }
})

async function save (extra) {
  busy.value = true
  err.value = ''
  newKey.value = ''
  try {
    const r = await api.saveOnlineSync(payload(extra))
    fill(r)
    if (r.generatedKey) newKey.value = r.generatedKey
    notify('บันทึกแล้ว ใช้ค่านี้ทันที')
    return true
  } catch (e) { notify('⚠ ' + e.message); return false } finally { busy.value = false }
}
keepDraft({ name: 'การเชื่อมต่อ AIA-GO', dirty: () => loaded.value && JSON.stringify(form.value) !== before.value, save: () => save(), discard: load })
async function newFeedKey () { if (await askConfirm('สร้างคีย์ใหม่?\nคีย์เดิมใช้ไม่ได้ทันที AIA-GO จะดึงคิวไม่ได้จนกว่าจะใส่คีย์ใหม่', { ok: 'สร้างคีย์ใหม่', danger: true })) save({ newKey: true }) }

async function runTest () {
  testing.value = true
  test.value = null
  try { test.value = await api.testOnlineSync({ ...form.value.sql, port: form.value.sql.port ? Number(form.value.sql.port) : 0 }) } catch (e) { test.value = { ok: false, message: e.message } } finally { testing.value = false }
}

const copyKey = async () => { try { await navigator.clipboard.writeText(newKey.value); notify('คัดลอกคีย์แล้ว') } catch { notify('คัดลอกไม่ได้ ให้เลือกข้อความแล้วคัดลอกเอง') } }

const statusText = computed(() => {
  const s = status.value
  if (!s) return ''
  if (!s.enabled) return s.lastError ? '⚠ ' + s.lastError : 'ปิดอยู่ (ไม่ได้ส่งคิวออกนอกโรงพยาบาล)'
  if (s.mode === 'feed') return `เปิดฟีดให้ AIA-GO ดึง · คิววันนี้ ${s.feedSize} รายการ`
  return `ส่งเข้า AIA-GO · ค้างส่ง ${s.pending} รายการ` + (s.lastOkAt ? ' · ส่งล่าสุด ' + new Date(s.lastOkAt).toLocaleTimeString('th-TH') : '') + (s.lastError ? ' · ⚠ ' + s.lastError : '')
})

onMounted(async () => { await loadMe(); if (authed && can('master.manage')) load() })
</script>

<template>
  <SettingsFrame effect="save">
    <p v-if="!authed || !can('master.manage')" class="warn">ต้องเข้าสู่ระบบด้วยผู้ดูแลระบบหรือหัวหน้างานก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn" role="alert">{{ err }}</p>

    <!-- both stay while the person goes from one page to the other: what is being edited is kept -->
    <TrackThemePicker v-if="authed && can('master.manage')" v-show="tab === 'look'" />

    <div v-if="loaded" v-show="tab === 'conn'">
      <section class="glass block status">
        <b>สถานะ:</b> {{ statusText }}
        <details v-if="source === 'env'" class="help"><summary>ที่มาของค่าที่ใช้อยู่</summary><p class="muted small">ยังไม่เคยบันทึกจากหน้านี้ ตอนนี้ใช้ค่าจากไฟล์ <code>server/.env</code> เมื่อกดบันทึก ค่าในหน้านี้จะใช้แทนทั้งหมด</p></details>
        <p v-if="envMode === 'https'" class="note">ตอนนี้ตั้งแบบส่งผ่าน HTTPS ไว้ใน <code>.env</code> (ONLINE_SYNC_URL) หน้านี้ไม่รองรับแบบนี้ ถ้ากดบันทึก ระบบจะเลิกใช้แบบ HTTPS</p>
      </section>

      <section class="glass block">
        <h2>วิธีเชื่อมต่อ</h2>
        <label class="opt"><input type="radio" value="off" v-model="form.mode" /> <span><b>ปิด</b> <span class="muted">ไม่ส่งข้อมูลออกนอกโรงพยาบาล</span></span></label>
        <label class="opt"><input type="radio" value="sql" v-model="form.mode" /> <span><b>ส่งเข้าฐานข้อมูล AIA-GO</b> <span class="muted">เซิร์ฟเวอร์คิวต่อออกไปเขียนที่ AIA-GO (ต้องเปิดไฟร์วอลล์ขาออกไป AIA-GO)</span></span></label>
        <label class="opt"><input type="radio" value="feed" v-model="form.mode" /> <span><b>ให้ AIA-GO มาดึง</b> <span class="muted">เปิดพอร์ตอ่านอย่างเดียวให้เฉพาะ IP ของ AIA-GO (ต้องเปิดไฟร์วอลล์ขาเข้าเฉพาะ IP นั้น)</span></span></label>

        <template v-if="form.mode !== 'off'">
          <h2 class="sub">รหัสโรงพยาบาล</h2>
          <div class="grid">
            <label>รหัสโรงพยาบาล
              <input class="input" v-model="form.site" placeholder="เช่น 24191" maxlength="10" />
            </label>
          </div>
        </template>

        <template v-if="form.mode === 'sql'">
          <h2 class="sub">ฐานข้อมูล AIA-GO</h2>
          <div class="grid">
            <label>Server Name
              <input class="input" v-model="form.sql.server" placeholder="เช่น 192.168.0.35" autocomplete="off" />
            </label>
            <label>พอร์ต <span class="muted">(เว้นว่าง = 1433)</span>
              <input class="input" v-model="form.sql.port" inputmode="numeric" placeholder="1433" />
            </label>
            <label>Database Name
              <input class="input" v-model="form.sql.database" autocomplete="off" />
            </label>
            <label>Login
              <input class="input" v-model="form.sql.user" autocomplete="off" />
            </label>
            <label>Password
              <input class="input" type="password" v-model="form.sql.password" autocomplete="new-password" :placeholder="form.sql.hasPassword ? '•••••••• (เว้นว่าง = ใช้รหัสเดิม)' : ''" />
            </label>
            <label class="chk"><input type="checkbox" v-model="form.sql.encrypt" /> เข้ารหัสการเชื่อมต่อ (Encrypt)</label>
          </div>
          <details class="help"><summary>คำอธิบาย</summary><p class="muted small">ใช้บัญชีที่ได้จากสคริปต์ <code>sql/010</code> ซึ่งเรียกได้เฉพาะ <code>MediQ.UpsertPublicQueueVisit</code> ของรหัสโรงพยาบาลนี้ <b>ไม่ใช้ <code>sa</code></b> รหัสผ่านถูกเข้ารหัสเก็บไว้ในเซิร์ฟเวอร์ และไม่ถูกส่งกลับมาแสดง</p></details>
          <div class="row">
            <button class="btn ghost" :disabled="testing" @click="runTest">{{ testing ? 'กำลังทดสอบ…' : 'ทดสอบการเชื่อมต่อ' }}</button>
            <span v-if="test" :class="test.ok ? (test.ready ? 'ok' : 'warn') : 'warn'">{{ test.ok && test.ready ? '✔ ' : '⚠ ' }}{{ test.message }}<template v-if="test.login"> (บัญชี {{ test.login }})</template></span>
          </div>
        </template>

        <template v-if="form.mode === 'feed'">
          <h2 class="sub">ฟีดให้ AIA-GO ดึง</h2>
          <div class="grid">
            <label>IP ของเครื่อง AIA-GO ที่อนุญาต <span class="muted">(คั่นด้วยจุลภาค)</span>
              <input class="input" v-model="form.feed.allow" placeholder="เช่น 192.168.0.35" />
            </label>
            <label>พอร์ตของฟีด
              <input class="input" v-model="form.feed.port" inputmode="numeric" />
            </label>
          </div>
          <details class="help"><summary>คำอธิบาย</summary><p class="muted small">ฟีดตอบได้อย่างเดียวคือรายการคิวสำหรับผู้ป่วย (อ่านอย่างเดียว) ต้องมีทั้ง IP ที่อนุญาตและคีย์ถึงจะดึงได้ และควรเปิดไฟร์วอลล์ให้เฉพาะ IP นั้นไปยังพอร์ตนี้</p></details>
          <div class="row">
            <span>คีย์: <b>{{ form.feed.hasKey ? 'ตั้งไว้แล้ว' : 'จะสร้างให้เมื่อบันทึก' }}</b></span>
            <button v-if="form.feed.hasKey" class="btn ghost" :disabled="busy" @click="newFeedKey">สร้างคีย์ใหม่ (คีย์เดิมใช้ไม่ได้ทันที)</button>
          </div>
          <div v-if="newKey" class="keybox">
            <b>คีย์ใหม่ (แสดงครั้งเดียว คัดลอกไปใส่ <code>FEED_KEY</code> ของ aiago-puller ทันที)</b>
            <code class="mono">{{ newKey }}</code>
            <button class="btn ghost" @click="copyKey">คัดลอก</button>
          </div>
        </template>

      </section>
    </div>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
.ok { color: var(--ok, #34d399); }
.note { padding: 10px 14px; border-radius: 10px; background: rgba(251, 191, 36, .1); border: 1px solid rgba(251, 191, 36, .3); }
.block { padding: 16px; margin-bottom: 16px; }
.status p { margin: 8px 0 0; }
.opt { display: flex; gap: 10px; align-items: flex-start; padding: 8px 0; cursor: pointer; }
.opt input { margin-top: 5px; }
h2 { margin: 0 0 6px; font-size: 17px; line-height: 1.4; }
h2.sub { margin-top: 20px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 16px; margin-top: 12px; }
.grid label { display: flex; flex-direction: column; gap: 6px; font-size: 14px; color: var(--muted); }
.grid .input { padding: 9px 14px; line-height: 1.6; } /* no fixed height: Thai vowels and tone marks need the room */
.chk { flex-direction: row !important; align-items: center; }
.small { font-size: 13px; margin: 10px 0; }
.row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
.keybox { margin-top: 12px; padding: 12px 14px; border-radius: 10px; background: rgba(56, 189, 248, .1); display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.keybox .mono { word-break: break-all; user-select: all; }
@media (max-width: 700px) { .grid { grid-template-columns: 1fr; } }
.help { margin-top: 2px; }
.help > summary { cursor: pointer; font-size: 13px; color: var(--muted); user-select: none; }
.help > p, .help > div { margin-top: 6px; }
</style>
