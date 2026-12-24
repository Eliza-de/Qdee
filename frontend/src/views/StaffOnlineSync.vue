<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, computed, onMounted } from 'vue'
import { api, staffKey, can, loadMe } from '../api.js'
import TrackThemePicker from '../components/TrackThemePicker.vue'

const authed = !!staffKey()
const busy = ref(false)
const testing = ref(false)
const err = ref('')
const toast = ref('')
const test = ref(null) // { ok, message }
const newKey = ref('') // the feed key, shown once after it was made
const loaded = ref(false)
const tab = ref('look') // 'look' = how the patients' page looks · 'conn' = the connection to AIA-GO

const form = ref({
  mode: 'off', site: '',
  sql: { server: '', port: '', database: 'AIAGO', user: '', password: '', encrypt: false, hasPassword: false },
  feed: { port: 3200, allow: '', hasKey: false }
})
const source = ref('page')
const envMode = ref(null)
const status = ref(null)

const notify = (m) => { toast.value = m; setTimeout(() => (toast.value = ''), 3500) }

function fill (r) {
  source.value = r.source
  envMode.value = r.envMode
  status.value = r.status
  form.value = {
    mode: r.mode, site: r.site,
    sql: { ...r.sql, port: r.sql.port || '', password: '' },
    feed: { port: r.feed.port, allow: r.feed.allow.join(', '), hasKey: r.feed.hasKey }
  }
}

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
    notify('บันทึกแล้ว มีผลทันที')
  } catch (e) { err.value = e.message } finally { busy.value = false }
}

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
  <SettingsFrame>
    <template #lead>ตั้งว่าโรงพยาบาลนี้ส่งข้อมูลคิวให้หน้าติดตามคิวออนไลน์อย่างไร ข้อมูลที่ส่งมีเฉพาะที่ผู้ป่วยมีสิทธิ์เห็น (เลขคิว แผนก ห้อง สถานะ อันดับ) <b>ไม่มีชื่อ HN เบอร์โทร</b> ถ้าไม่มีอินเทอร์เน็ต ระบบเรียกคิวในโรงพยาบาลทำงานตามปกติ</template>

    <p v-if="!authed || !can('master.manage')" class="warn">ต้องเข้าสู่ระบบด้วยผู้ดูแลระบบหรือหัวหน้างานก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link></p>
    <p v-if="err" class="warn">⚠ {{ err }}</p>

    <nav v-if="authed && can('master.manage')" class="ptabs" role="tablist">
      <button type="button" role="tab" :aria-selected="tab === 'look'" :class="{ on: tab === 'look' }" @click="tab = 'look'">หน้าตาหน้าคิวของคนไข้</button>
      <button type="button" role="tab" :aria-selected="tab === 'conn'" :class="{ on: tab === 'conn' }" @click="tab = 'conn'">การเชื่อมต่อ AIA-GO</button>
    </nav>

    <TrackThemePicker v-if="authed && can('master.manage')" v-show="tab === 'look'" />

    <div v-if="loaded" v-show="tab === 'conn'">
      <section class="glass block status">
        <b>สถานะ:</b> {{ statusText }}
        <details v-if="source === 'env'" class="help"><summary>ที่มาของค่าที่ใช้อยู่</summary><p class="muted small">ยังไม่เคยบันทึกจากหน้านี้ ตอนนี้ใช้ค่าจากไฟล์ <code>server/.env</code> เมื่อกดบันทึก ค่าในหน้านี้จะใช้แทนทั้งหมด</p></details>
        <p v-if="envMode === 'https'" class="note">ตอนนี้ตั้งแบบส่งผ่าน HTTPS ไว้ใน <code>.env</code> (ONLINE_SYNC_URL) หน้านี้ไม่รองรับแบบนี้ ถ้ากดบันทึก ระบบจะเลิกใช้แบบ HTTPS</p>
      </section>

      <section class="glass block">
        <div class="section-title">① เลือกวิธีเชื่อมต่อ</div>
        <label class="opt"><input type="radio" value="off" v-model="form.mode" /> <span><b>ปิด</b> <span class="muted">ไม่ส่งข้อมูลออกนอกโรงพยาบาล</span></span></label>
        <label class="opt"><input type="radio" value="sql" v-model="form.mode" /> <span><b>ส่งเข้าฐานข้อมูล AIA-GO</b> <span class="muted">เซิร์ฟเวอร์คิวต่อออกไปเขียนที่ AIA-GO (ต้องเปิดไฟร์วอลล์ขาออกไป AIA-GO)</span></span></label>
        <label class="opt"><input type="radio" value="feed" v-model="form.mode" /> <span><b>ให้ AIA-GO มาดึง</b> <span class="muted">เปิดพอร์ตอ่านอย่างเดียวให้เฉพาะ IP ของ AIA-GO (ต้องเปิดไฟร์วอลล์ขาเข้าเฉพาะ IP นั้น)</span></span></label>

        <template v-if="form.mode !== 'off'">
          <div class="section-title sub">② รหัสโรงพยาบาล</div>
          <div class="grid">
            <label>รหัสโรงพยาบาล
              <input class="input" v-model="form.site" placeholder="เช่น 24191" maxlength="10" />
            </label>
          </div>
        </template>

        <template v-if="form.mode === 'sql'">
          <div class="section-title sub">③ ฐานข้อมูล AIA-GO</div>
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
          <details class="help"><summary>💡 คำอธิบาย</summary><p class="muted small">ใช้บัญชีที่ได้จากสคริปต์ <code>sql/010</code> ซึ่งเรียกได้เฉพาะ <code>MediQ.UpsertPublicQueueVisit</code> ของรหัสโรงพยาบาลนี้ <b>ไม่ใช้ <code>sa</code></b> รหัสผ่านถูกเข้ารหัสเก็บไว้ในเซิร์ฟเวอร์ และไม่ถูกส่งกลับมาแสดง</p></details>
          <div class="row">
            <button class="btn ghost" :disabled="testing" @click="runTest">{{ testing ? 'กำลังทดสอบ…' : 'ทดสอบการเชื่อมต่อ' }}</button>
            <span v-if="test" :class="test.ok ? (test.ready ? 'ok' : 'warn') : 'warn'">{{ test.ok && test.ready ? '✔ ' : '⚠ ' }}{{ test.message }}<template v-if="test.login"> (บัญชี {{ test.login }})</template></span>
          </div>
        </template>

        <template v-if="form.mode === 'feed'">
          <div class="section-title sub">③ ฟีดให้ AIA-GO ดึง</div>
          <div class="grid">
            <label>IP ของเครื่อง AIA-GO ที่อนุญาต <span class="muted">(คั่นด้วยจุลภาค)</span>
              <input class="input" v-model="form.feed.allow" placeholder="เช่น 192.168.0.35" />
            </label>
            <label>พอร์ตของฟีด
              <input class="input" v-model="form.feed.port" inputmode="numeric" />
            </label>
          </div>
          <details class="help"><summary>💡 คำอธิบาย</summary><p class="muted small">ฟีดตอบได้อย่างเดียวคือรายการคิวสำหรับผู้ป่วย (อ่านอย่างเดียว) ต้องมีทั้ง IP ที่อนุญาตและคีย์ถึงจะดึงได้ และควรเปิดไฟร์วอลล์ให้เฉพาะ IP นั้นไปยังพอร์ตนี้</p></details>
          <div class="row">
            <span>คีย์: <b>{{ form.feed.hasKey ? 'ตั้งไว้แล้ว' : 'จะสร้างให้เมื่อบันทึก' }}</b></span>
            <button v-if="form.feed.hasKey" class="btn ghost" :disabled="busy" @click="save({ newKey: true })">สร้างคีย์ใหม่ (คีย์เดิมใช้ไม่ได้ทันที)</button>
          </div>
          <div v-if="newKey" class="keybox">
            <b>คีย์ใหม่ (แสดงครั้งเดียว คัดลอกไปใส่ <code>FEED_KEY</code> ของ aiago-puller ทันที)</b>
            <code class="mono">{{ newKey }}</code>
            <button class="btn ghost" @click="copyKey">คัดลอก</button>
          </div>
        </template>

        <div class="row end savebar">
          <button class="btn primary" :disabled="busy" @click="save()">💾 บันทึก</button>
        </div>
      </section>
    </div>
    <div v-if="toast" class="toast">{{ toast }}</div>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
/* tabs: one quiet row, the open one underlined in the accent (the same as กลุ่ม โซน และช่อง) */
.ptabs { display: flex; gap: 2px; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 18px; }
.ptabs button { font: inherit; font-size: 15px; background: none; border: 0; border-bottom: 3px solid transparent; margin-bottom: -1px; color: var(--muted); padding: 0 16px; min-height: 44px; cursor: pointer; }
.ptabs button:hover { color: var(--text); }
.ptabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.ok { color: var(--ok, #34d399); }
.note { padding: 10px 14px; border-radius: 10px; background: rgba(251, 191, 36, .1); border: 1px solid rgba(251, 191, 36, .3); }
.block { padding: 16px; margin-bottom: 16px; }
.status p { margin: 8px 0 0; }
.opt { display: flex; gap: 10px; align-items: flex-start; padding: 8px 0; cursor: pointer; }
.opt input { margin-top: 5px; }
.sub { margin-top: 18px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 16px; margin-top: 12px; }
.grid label { display: flex; flex-direction: column; gap: 6px; font-size: 14px; color: var(--muted); }
.grid .input { padding: 9px 14px; line-height: 1.6; } /* no fixed height: Thai vowels and tone marks need the room */
.chk { flex-direction: row !important; align-items: center; }
.small { font-size: 13px; margin: 10px 0; }
.row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-top: 10px; }
.row.end { justify-content: flex-end; margin-top: 18px; }
.keybox { margin-top: 12px; padding: 12px 14px; border-radius: 10px; background: rgba(56, 189, 248, .1); display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.keybox .mono { word-break: break-all; user-select: all; }
.toast { position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%); background: var(--panel-solid); border: 1px solid var(--line-strong); padding: 10px 18px; border-radius: 12px; }
@media (max-width: 700px) { .grid { grid-template-columns: 1fr; } }
.stabs { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--line, rgba(255,255,255,.12)); margin: 0 0 4px; }
.stabs button { font: inherit; background: none; border: 0; border-bottom: 3px solid transparent; color: var(--muted); padding: 8px 14px; cursor: pointer; }
.stabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.help { margin-top: 2px; }
.help > summary { cursor: pointer; font-size: 13px; color: var(--muted); user-select: none; }
.help > p, .help > div { margin-top: 6px; }
.savebar { position: sticky; bottom: 0; z-index: 5; padding: 10px 0 4px; background: var(--panel-solid, var(--bg, #0b1220)); border-top: 1px solid var(--line, rgba(255,255,255,.12)); }
</style>
