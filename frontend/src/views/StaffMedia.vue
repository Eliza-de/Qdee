<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
const TABS = [{ id: 'org', label: '① ชื่อโรงพยาบาล / โลโก้' }, { id: 'ann', label: '② ข้อความประกาศ' }, { id: 'video', label: '③ วิดีโอและโฆษณา' }]
const tab = ref('org')
import { ref, onMounted } from 'vue'
import { askConfirm } from '../confirm.js'
import { api, uploadMedia, staffKey } from '../api.js'
import { serverUrl } from '../config.js'

const media = ref({ orgName: '', announcements: [], logo: null, videos: [] })
const orgName = ref('')
const orgNameEn = ref('')
const announcements = ref([])
const idleMinutes = ref(0)
const progress = ref(null) // 0..1 while a file is uploading
const toast = ref('')
const busy = ref(false)
const authed = !!staffKey()

function notify (msg) { toast.value = msg; setTimeout(() => (toast.value = ''), 3000) }

function apply (m) {
  media.value = { ...m, logo: m.logo && { ...m.logo, url: serverUrl(m.logo.url) }, videos: m.videos.map(v => ({ ...v, url: serverUrl(v.url) })) }
  orgName.value = m.orgName
  orgNameEn.value = m.orgNameEn || ''
  idleMinutes.value = m.idleMinutes || 0
  announcements.value = m.announcements.map(a => ({ ...a }))
}

async function load () {
  try { apply(await api.staffMedia()) } catch (e) { notify('⚠ ' + e.message) }
}
onMounted(load)

async function run (fn, msg) {
  busy.value = true
  try { apply(await fn()); if (msg) notify(msg) } catch (e) { notify('⚠ ' + e.message) } finally { busy.value = false; progress.value = null }
}

const saveSettings = () => run(() => api.saveMedia({ orgName: orgName.value, orgNameEn: orgNameEn.value, announcements: announcements.value, idleMinutes: Number(idleMinutes.value) || 0 }), 'บันทึกแล้ว')
const addAnnouncement = () => announcements.value.push({ id: '', text: '', textEn: '', active: true })
const removeAnnouncement = (i) => announcements.value.splice(i, 1)

function onFile (kind, e) {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  const name = kind === 'video' ? file.name.replace(/\.[^.]+$/, '') : ''
  run(() => uploadMedia(kind, file, name, p => (progress.value = p)), kind === 'video' ? 'เพิ่มวิดีโอแล้ว' : 'เปลี่ยนโลโก้แล้ว')
}

// play order: the display plays the shown videos top to bottom, then starts again
const move = (index, by) => {
  const ids = media.value.videos.map(v => v.id)
  const target = index + by
  if (target < 0 || target >= ids.length) return
  ;[ids[index], ids[target]] = [ids[target], ids[index]]
  run(() => api.reorderVideos(ids))
}
const toggleVideo = (v) => run(() => api.setVideoActive(v.id, !v.active))
const removeVideo = async (v) => await askConfirm(`ลบวิดีโอ "${v.name}"?`) && run(() => api.removeMedia(v.id), 'ลบแล้ว')
const removeLogo = async () => await askConfirm('ลบโลโก้?') && run(() => api.removeMedia('logo'), 'ลบแล้ว')
const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1) + ' MB'
</script>

<template>
  <SettingsFrame>
    <template #lead>ชื่อโรงพยาบาล โลโก้ ข้อความประกาศ และวิดีโอประชาสัมพันธ์ แสดงบนทุกจอที่เปิด <span class="mono">/display</span> เปลี่ยนแล้วจอเปลี่ยนตามทันที</template>
    <p v-if="!authed" class="warn">ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อน <router-link to="/staff">เข้าสู่ระบบ</router-link>จึงจะบันทึกได้</p>

    <nav class="stabs">
      <button v-for="t in TABS" :key="t.id" type="button" :class="{ on: tab === t.id }" @click="tab = t.id">{{ t.label }}</button>
    </nav>

    <section v-show="tab === 'org'" class="glass card">
      <div class="section-title">🏢 ชื่อโรงพยาบาล / โลโก้</div>
      <div class="two">
        <label>ชื่อที่แสดงมุมซ้ายบนของจอ
          <input class="input" v-model="orgName" placeholder="เช่น โรงพยาบาลตัวอย่าง" />
          <input class="input" v-model="orgNameEn" placeholder="ชื่อภาษาอังกฤษ เช่น Sample Hospital" style="margin-top:8px" />
        </label>
        <div class="logo">
          <img v-if="media.logo" :src="media.logo.url" class="logo-raised" alt="โลโก้" />
          <span v-else class="muted">ยังไม่มีโลโก้</span>
          <label class="btn" :class="{ disabled: busy || !authed }">เลือกรูป (PNG/JPG, ≤5 MB)
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden :disabled="busy || !authed" @change="onFile('logo', $event)" />
          </label>
          <button v-if="media.logo" class="btn ghost" :disabled="busy" @click="removeLogo">ลบโลโก้</button>
        </div>
      </div>
    </section>

    <section v-show="tab === 'ann'" class="glass card">
      <div class="section-title">📢 ข้อความประกาศ (ตัววิ่งด้านล่างจอ)</div>
      <p v-if="!announcements.length" class="muted">ยังไม่มีข้อความ — จอจะใช้ข้อความมาตรฐานของระบบ</p>
      <div v-for="(a, i) in announcements" :key="i" class="ann">
        <input type="checkbox" v-model="a.active" title="แสดง/ซ่อน" />
        <div class="ann-text">
          <input class="input" v-model="a.text" maxlength="140" placeholder="ข้อความประกาศ (ภาษาไทย)" />
          <input class="input en" v-model="a.textEn" maxlength="150" placeholder="English (แสดงใต้ข้อความไทยบนจอ เช่น Thank you for your patience)" />
        </div>
        <button class="btn ghost sm" @click="removeAnnouncement(i)">✕</button>
      </div>
      <div class="row">
        <button class="btn" :disabled="announcements.length >= 30" @click="addAnnouncement">+ เพิ่มข้อความ</button>
      </div>
    </section>

    <section v-show="tab === 'video'" class="glass card">
      <div class="section-title">⏱ โฆษณาเต็มครึ่งจอเมื่อไม่มีการเรียกคิว</div>
      <details class="help"><summary>💡 อธิบาย</summary><p class="muted">ถ้าไม่มีการเรียกคิวนานเท่าที่ตั้งไว้ จอเรียกคิวจะเปลี่ยนเป็นวิดีโอประชาสัมพันธ์ขนาดใหญ่ครึ่งจอ อีกครึ่งจอแสดงคิว พอมีการเรียกคิวใหม่จอกลับเป็นแบบเดิมทันที · ต้องมีวิดีโอที่เปิดใช้อย่างน้อย 1 ไฟล์ · ปิดวิดีโอเฉพาะจอ (ปุ่ม 🎬) แล้วจอนั้นจะไม่เปลี่ยน</p></details>
      <label class="idle">ไม่มีการเรียกคิวนาน
        <input class="input" type="number" min="0" max="240" step="1" v-model="idleMinutes" />
        นาที <small class="muted">(0 = ไม่ใช้)</small>
      </label>
    </section>

    <div class="row save">
      <button class="btn primary" :disabled="busy || !authed" @click="saveSettings">💾 บันทึก (ชื่อ ข้อความประกาศ เวลาโฆษณา)</button>
    </div>

    <section v-show="tab === 'video'" class="glass card">
      <div class="section-title">🎬 วิดีโอประชาสัมพันธ์ ({{ media.videos.filter(v => v.active).length }} เปิดใช้)</div>
      <details class="help"><summary>💡 อธิบาย</summary><p class="muted">เล่นวนต่อกันบนจอตามลำดับเลขด้านซ้าย (ใช้ ▲ ▼ จัดลำดับ) ไม่มีเสียง (เสียงเรียกคิวต้องชัด) · MP4 (H.264) เล่นได้ทุกเครื่อง ไม่เกิน 500 MB ต่อไฟล์</p></details>
      <ul class="videos">
        <li v-for="(v, i) in media.videos" :key="v.id" :class="{ off: !v.active }">
          <span class="order">
            <button class="btn ghost sm" :disabled="busy || i === 0" title="เลื่อนขึ้น (เล่นก่อน)" @click="move(i, -1)">▲</button>
            <b class="mono pos">{{ v.active ? media.videos.slice(0, i + 1).filter(x => x.active).length : '–' }}</b>
            <button class="btn ghost sm" :disabled="busy || i === media.videos.length - 1" title="เลื่อนลง (เล่นหลัง)" @click="move(i, 1)">▼</button>
          </span>
          <video :src="v.url" muted preload="metadata"></video>
          <span class="vname">{{ v.name }} <small class="muted">{{ mb(v.size) }}</small></span>
          <button class="btn sm" :disabled="busy" @click="toggleVideo(v)">{{ v.active ? 'ซ่อน' : 'แสดง' }}</button>
          <button class="btn ghost sm" :disabled="busy" @click="removeVideo(v)">🗑</button>
        </li>
      </ul>
      <label class="btn primary" :class="{ disabled: busy || !authed }">+ อัปโหลดวิดีโอ
        <input type="file" accept="video/mp4,video/webm,video/ogg" hidden :disabled="busy || !authed" @change="onFile('video', $event)" />
      </label>
      <div v-if="progress !== null" class="bar"><span :style="{ width: Math.round(progress * 100) + '%' }"></span><small>{{ Math.round(progress * 100) }}%</small></div>
    </section>

    <transition name="fade"><div v-if="toast" class="toast">{{ toast }}</div></transition>
  </SettingsFrame>
</template>

<style scoped>
.warn { color: var(--danger); }
.card { padding: 20px; margin-bottom: 16px; display: flex; flex-direction: column; gap: 12px; }
.card p { margin: 0; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
.two label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
.ann-text { flex: 1; display: grid; gap: 6px; min-width: 0; }
.ann-text .en { font-size: .95em; }
.logo { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.logo img { max-height: 60px; max-width: 100%; }
.ann { display: flex; gap: 8px; align-items: center; }
.ann .input { flex: 1; }
.ann input[type=checkbox] { width: 18px; height: 18px; }
.row { display: flex; gap: 10px; }
.idle { display: flex; align-items: center; gap: 10px; flex-direction: row !important; color: var(--text) !important; font-size: 15px !important; }
.idle .input { width: 90px; }
.save { margin-bottom: 16px; }
.videos { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.videos li { display: flex; align-items: center; gap: 12px; padding: 8px 10px; border-radius: 10px; background: rgba(255,255,255,.04); }
.videos li.off { opacity: .5; }
.order { display: flex; flex-direction: column; align-items: center; gap: 2px; }
.order .btn { padding: 0 8px; line-height: 1.4; }
.pos { font-size: 18px; min-width: 24px; text-align: center; }
.videos video { width: 120px; height: 68px; object-fit: cover; border-radius: 6px; background: #000; }
.vname { flex: 1; }
.btn.disabled { opacity: .5; pointer-events: none; }
.bar { position: relative; height: 22px; border-radius: 999px; background: rgba(255,255,255,.08); overflow: hidden; }
.bar span { display: block; height: 100%; background: var(--accent); transition: width .2s; }
.bar small { position: absolute; inset: 0; display: grid; place-items: center; color: #04101c; font-weight: 600; }
@media (max-width: 700px) { .two { grid-template-columns: 1fr; } }
.stabs { display: flex; gap: 4px; flex-wrap: wrap; border-bottom: 1px solid var(--line, rgba(255,255,255,.12)); margin: 6px 0 14px; }
.stabs button { font: inherit; background: none; border: 0; border-bottom: 3px solid transparent; color: var(--muted); padding: 8px 14px; cursor: pointer; }
.stabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.help { margin-top: 2px; }
.help > summary { cursor: pointer; font-size: 13px; color: var(--muted); user-select: none; }
.help > p { margin-top: 6px; }
.save { position: sticky; bottom: 0; padding: 10px 0; background: var(--panel-solid, var(--bg, #0b1220)); border-top: 1px solid var(--line, rgba(255,255,255,.12)); z-index: 5; }
</style>
