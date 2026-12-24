<script setup>
import { ref, reactive, computed, watch, onMounted, onUnmounted } from 'vue'
import { api, socket, me, can, canDept, loadMe, signIn, signOut, staffKey } from '../api.js'
import { appUrl, serverUrl } from '../config.js'
import { applyPrefs } from '../prefs.js'

// The hospital's own start page: sign in first, then only the menus this account may use.
// (Kiosk, TV and the patient tracking page stay open by their own links; nothing here is needed for them.)
const ready = ref(!staffKey()) // with no saved session there is nothing to wait for
const username = ref('')
const password = ref('')
const pwInput = ref(null)
// Enter in the staff code moves down to the password (a filled-in password, e.g. by the browser, signs in at once)
const userEnter = (e) => { if (!password.value) { e.preventDefault(); pwInput.value?.focus() } }
const showPw = ref(false)
const err = ref('')
const busy = ref(false)
const media = ref({ orgName: '', logoUrl: null })
const depts = ref([])

const signedIn = computed(() => !!me.user)
const mustChange = computed(() => !!me.user?.mustChangePassword)
const myDepts = computed(() => depts.value.filter(d => canDept(d.id)))

const loadDepts = async () => { try { depts.value = await api.departments() } catch { /* shown empty */ } }
// numbers count up/down smoothly when a queue changes (public figures only: how many are waiting per department)
const shownCount = reactive({})
const timers = {}
function tweenTo (id, target) {
  const from = shownCount[id] ?? 0
  if (from === target) { shownCount[id] = target; return }
  cancelAnimationFrame(timers[id])
  const t0 = performance.now()
  const step = (now) => {
    const k = Math.min(1, (now - t0) / 700)
    shownCount[id] = Math.round(from + (target - from) * (1 - Math.pow(1 - k, 3)))
    if (k < 1) timers[id] = requestAnimationFrame(step)
  }
  timers[id] = requestAnimationFrame(step)
}
watch(depts, (list) => list.forEach(d => tweenTo(d.id, d.waiting || 0)), { deep: true })
const totalWaiting = computed(() => depts.value.reduce((a, d) => a + (d.waiting || 0), 0))

// the journey a patient takes, lit one step after another
const steps = [
  { icon: '📝', title: 'กดคิวลงทะเบียน', desc: 'แตะที่ตู้ รับบัตรพร้อม QR' },
  { icon: '📱', title: 'ติดตามผ่านมือถือ', desc: 'ดูลำดับและเวลารอได้ทุกที่' },
  { icon: '📺', title: 'ฟังเสียงเรียกคิว', desc: 'จอทีวีและประกาศภาษาไทย' },
  { icon: '🩺', title: 'เข้าห้องตรวจ', desc: 'ส่งต่อแผนกต่อเนื่องจนจบ' }
]
const active = ref(0)
const progress = computed(() => `${(active.value / (steps.length - 1)) * 100}%`)
let stepTimer
onMounted(() => { applyPrefs() }) // back from the tracking page (its own colours): this computer's look again (white by default)
onMounted(() => { stepTimer = setInterval(() => { active.value = (active.value + 1) % steps.length }, 2400) })
onUnmounted(() => clearInterval(stepTimer))

onMounted(async () => {
  loadDepts(); socket.on('queue:update', loadDepts)
  api.media().then(m => { media.value = { orgName: m.orgName || '', logoUrl: serverUrl(m.logoUrl) } }).catch(() => {})
  await loadMe()
  ready.value = true
  toStaffPage()
})
onUnmounted(() => socket.off('queue:update', loadDepts))

// ordinary staff go straight to their own page; only an administrator lands on the menu
function toStaffPage () {
  if (me.user?.role === 'staff') window.location.replace(appUrl('staff', '/staff'))
}

async function login () {
  err.value = ''
  busy.value = true
  try {
    await signIn(username.value.trim(), password.value)
    password.value = ''
    await loadDepts()
    toStaffPage()
    if (me.user?.role === 'admin') window.location.replace(appUrl('staff', '/staff/departments'))
  } catch (e) { err.value = e.message } finally { busy.value = false }
}
async function logout () { await signOut(); username.value = ''; password.value = ''; showPw.value = false }

// every menu, shown only when the account has the permission
const sections = computed(() => {
  const m = [
    { title: 'งานประจำวัน', items: [
      { app: 'staff', to: '/staff', icon: '🩺', title: 'เรียกคิว', desc: 'เรียกคิว เรียกซ้ำ ข้าม และส่งต่อแผนก', show: can('queue.call') },
      { app: 'dashboard', to: '/dashboard', icon: '📈', title: 'แดชบอร์ด', desc: 'ภาพรวมผู้รับบริการ เวลารอ เลือกช่วงวันเวลา Export ได้', show: true },
      { app: 'staff', to: '/staff/report', icon: '📊', title: 'รายงาน', desc: 'รายละเอียดทีละคิว ดาวน์โหลด CSV', show: can('report.view') },
      { app: 'staff', to: '/staff/printers', icon: '🖨', title: 'เครื่องพิมพ์บัตรคิว', desc: 'สถานะเครื่องพิมพ์ และพิมพ์ซ้ำ', show: can('master.manage') }
    ] },
    { title: 'ตั้งค่าระบบ', items: [
      { app: 'staff', to: '/staff/departments', icon: '⚙', title: 'แผนกและห้อง', desc: 'ตั้งค่าแผนก จุดบริการ และเส้นทางผู้ป่วย', show: can('master.manage') },
      { app: 'staff', to: '/staff/routing', icon: '🧭', title: 'กลุ่ม โซน และช่อง', desc: 'ประกันสังคม/เงินสด/ปกส. โซน A B C และช่องการเงิน-ห้องยาแต่ละชั้น', show: can('master.manage') },
      { app: 'staff', to: '/staff/his-stations', icon: '🏥', title: 'จับคู่หน่วยงาน HIS → โซน', desc: 'หน่วยงานใน HIS ให้คิวไปรันในโซนไหน', show: can('master.manage') },
      { app: 'staff', to: '/staff/online-sync', icon: '🌐', title: 'เชื่อมต่อ AIA-GO', desc: 'ส่งคิวให้หน้าติดตามออนไลน์ ตั้งเซิร์ฟเวอร์ บัญชี และทดสอบการเชื่อมต่อ', show: can('master.manage') },
      { app: 'staff', to: '/staff/displays', icon: '📺', title: 'จอเรียกคิว', desc: 'สร้างจอ ตัวเลือก 5 รูปแบบ', show: can('master.manage') },
      { app: 'staff', to: '/staff/media', icon: '🎬', title: 'สื่อบนจอ', desc: 'โลโก้ ข้อความวิ่ง วิดีโอประชาสัมพันธ์', show: can('master.manage') },
      { app: 'staff', to: '/staff/users', icon: '👥', title: 'ผู้ใช้และสิทธิ์', desc: 'บัญชีผู้ใช้ และบันทึกการใช้งาน', show: can('users.manage') }
    ] },
    { title: 'หน้าสำหรับผู้ป่วยและหน้าจอสาธารณะ', items: [
      { app: 'kiosk', to: '/kiosk', icon: '📝', title: 'ตู้ลงทะเบียน', desc: 'ผู้ป่วยแตะเพื่อรับบัตรคิวลงทะเบียน', show: can('master.manage') },
      { app: 'display', to: '/display', icon: '📺', title: 'จอเรียกคิว (ทีวี)', desc: 'หน้าจอที่ทีวีใช้เปิด', show: can('master.manage') },
      { app: 'patient', to: '/track', icon: '📱', title: 'ติดตามคิวออนไลน์', desc: 'ตัวอย่างหน้าที่ผู้ป่วยเห็นบนมือถือ', show: can('master.manage') }
    ] }
  ]
  return m.map(s => ({ ...s, items: s.items.filter(i => i.show) })).filter(s => s.items.length)
})
</script>

<template>
  <main class="home" :class="{ gated: ready && !signedIn }">
    <!-- 1) not signed in: the system's story on the left, the sign-in panel on the right (nothing on the left is a link) -->
    <section v-if="ready && !signedIn" class="gate">
      <div class="left">
        <div class="orb o1"></div><div class="orb o2"></div>
        <div class="left-in">
          <span class="chip accent rise" style="--d:0"><span class="live-dot"></span> Realtime Queue Platform</span>
          <h1 class="hero rise" style="--d:1">ระบบคิวอัจฉริยะ<br><span class="shimmer">รอน้อยลง รู้ทุกความเคลื่อนไหว</span></h1>
          <p class="muted lead rise" style="--d:2">กดคิวลงทะเบียนที่ตู้ แล้วติดตามผ่านมือถือได้ทุกที่ในโรงพยาบาล ระบบจะแจ้งเตือนเมื่อใกล้ถึงคิวของคุณ</p>

          <ol class="flow rise" style="--d:3" :style="{ '--p': progress }">
            <li v-for="(st, i) in steps" :key="st.title" :class="{ on: i === active, done: i < active }">
              <span class="node">{{ st.icon }}</span>
              <b>{{ st.title }}</b>
              <small class="muted">{{ st.desc }}</small>
            </li>
          </ol>

          <div class="board rise" style="--d:4">
            <div class="board-head">
              <span class="board-title">สถานะคิวขณะนี้</span>
              <span class="total"><span class="live-dot"></span> กำลังรอรวม <b class="mono">{{ totalWaiting }}</b> คิว</span>
            </div>
            <div class="grid">
              <div v-for="(d, i) in depts" :key="d.id" class="dc pop" :style="{ '--c': d.color, '--i': i }">
                <span class="dic">{{ d.icon }}</span>
                <span class="dn"><b>{{ d.name }}</b><small class="muted">{{ d.nameEn }}</small></span>
                <span class="dcount mono">{{ shownCount[d.id] ?? d.waiting }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <aside class="right">
        <div class="panel rise" style="--d:2">
          <img v-if="media.logoUrl" :src="media.logoUrl" class="logo logo-raised" alt="" />
          <div v-else class="mark"><svg viewBox="0 0 24 24" width="30" height="30"><path fill="currentColor" d="M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z"/></svg></div>
          <small v-if="media.orgName" class="org">{{ media.orgName }}</small>
          <h2 class="signin-title">ยินดีต้อนรับ</h2>
          <p class="muted sub">เข้าสู่ระบบด้วยรหัสพนักงาน</p>
          <form @submit.prevent="login" class="form">
            <label>รหัสพนักงาน
              <span class="field">
                <span class="fi">👤</span>
                <input class="input" v-model="username" autocomplete="username" autocapitalize="off" autofocus placeholder="เช่น 123456" @keydown.enter="userEnter" />
              </span>
            </label>
            <label>รหัสผ่าน
              <span class="field">
                <span class="fi">🔒</span>
                <input ref="pwInput" class="input" :type="showPw ? 'text' : 'password'" v-model="password" autocomplete="current-password" placeholder="เว้นว่างได้ ถ้าไม่ได้ตั้งรหัสผ่านไว้" />
                <button type="button" class="eye" :title="showPw ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'" @click="showPw = !showPw">{{ showPw ? '🙈' : '👁' }}</button>
              </span>
            </label>
            <button class="go" :disabled="busy || !username.trim()">
              <span v-if="busy">กำลังตรวจสอบ…</span><span v-else>เข้าสู่ระบบ <i>→</i></span>
            </button>
            <p v-if="err" class="err" role="alert">⚠ {{ err }}</p>
          </form>
          <p class="muted foot">เมนูหลังเข้าสู่ระบบจะแสดงตามสิทธิ์ของแต่ละคน</p>
          <p class="foot"><a class="manual" :href="serverUrl('/manual')" target="_blank" rel="noopener">📖 คู่มือการใช้งาน</a></p>
        </div>
        <small class="brand muted">Qdee · ระบบคิวอัจฉริยะ</small>
      </aside>
    </section>

    <!-- 2) signed in, must pick a new password first (Qdee's own accounts only) -->
    <section v-else-if="signedIn && mustChange" class="center">
      <div class="panel solo glass">
        <h2>ต้องเปลี่ยนรหัสผ่านก่อนใช้งาน</h2>
        <p class="muted">บัญชีนี้ต้องตั้งรหัสผ่านใหม่ในครั้งแรก</p>
        <a class="go solo-btn" :href="appUrl('staff', '/staff')">ไปเปลี่ยนรหัสผ่าน</a>
        <button class="btn ghost" @click="logout">ออกจากระบบ</button>
      </div>
    </section>

    <!-- 3) signed in: menus by permission -->
    <template v-else-if="signedIn">
      <section v-for="s in sections" :key="s.title" class="sec">
        <h2 class="section-title">{{ s.title }}</h2>
        <div class="tiles">
          <a v-for="i in s.items" :key="i.to" :href="appUrl(i.app, i.to)" class="tile glass">
            <span class="ic">{{ i.icon }}</span>
            <h3>{{ i.title }}</h3>
            <p class="muted">{{ i.desc }}</p>
            <span class="arrow">→</span>
          </a>
        </div>
      </section>

      <section v-if="myDepts.length" class="sec">
        <h2 class="section-title">สถานะคิวขณะนี้</h2>
        <div class="depts">
          <div v-for="d in myDepts" :key="d.id" class="dept glass" :style="{ '--c': d.color }">
            <div class="icon">{{ d.icon }}</div>
            <div class="info"><b>{{ d.name }}</b><span class="muted">{{ d.nameEn }}</span></div>
            <div class="count"><span class="mono">{{ d.waiting }}</span><small class="muted">รออยู่</small></div>
          </div>
        </div>
      </section>
      <p class="out"><button class="link" @click="logout">ออกจากระบบ</button></p>
    </template>
  </main>
</template>

<style scoped>
.home { max-width: 1100px; margin: 0 auto; padding: 28px 20px 60px; }
.home.gated { max-width: none; padding: 0; }

/* ---------- signed-out: split screen ---------- */
.gate { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(360px, 1fr); min-height: calc(100vh - var(--topbar-h, 65px)); }
/* a wide window: the start page is exactly the window (no page scroll bar); a very low window scrolls inside the left side only */
@media (min-width: 861px) { .gate { height: calc(100vh - var(--topbar-h, 65px)); min-height: 0; } .left { overflow-y: auto; scrollbar-width: none; } .left::-webkit-scrollbar { display: none; } .right { overflow-y: auto; scrollbar-width: thin; } }
.left { position: relative; overflow: hidden; display: flex; align-items: center; padding: clamp(16px, 4vh, 48px) clamp(24px, 5vw, 72px); }
.left-in { position: relative; z-index: 1; width: 100%; max-width: 820px; margin: 0 auto; }
.hero { font-size: clamp(32px, min(5.2vw, 8vh), 68px); line-height: 1.12; margin: clamp(8px, 2vh, 20px) 0 clamp(8px, 1.6vh, 16px); }
.shimmer { color: var(--accent); } /* the second line in the accent (no gradient text) */
.lead { font-size: 17px; line-height: 1.7; max-width: 620px; margin: 0 0 clamp(14px, 3.4vh, 38px); }

/* journey: four nodes on a line that fills as the steps advance */
.flow { list-style: none; position: relative; display: grid; grid-template-columns: repeat(4, 1fr); padding: 0; margin: 0 0 clamp(16px, 3.8vh, 42px); }
.flow::before, .flow::after { content: ''; position: absolute; top: 23px; left: 12.5%; height: 2px; border-radius: 2px; }
.flow::before { right: 12.5%; background: var(--line-strong, rgba(255,255,255,.14)); }
.flow::after { width: calc(var(--p, 0%) * .75); background: var(--accent); transition: width .9s cubic-bezier(.3, .7, .2, 1); }
.flow li { position: relative; z-index: 1; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 4px; padding: 0 6px; opacity: .55; transition: opacity .5s; }
.flow li b { font-family: var(--display); font-size: 16px; margin-top: 8px; }
.flow li small { font-size: 14px; line-height: 1.45; max-width: 160px; }
.node { width: 48px; height: 48px; display: grid; place-items: center; font-size: 22px; border-radius: 50%; background: var(--panel, #070b14); border: 2px solid var(--line-strong, rgba(255,255,255,.18)); transition: transform .5s, border-color .5s, box-shadow .5s, background .5s; }
.flow li.done { opacity: .85; }
.flow li.done .node { border-color: var(--accent); }
.flow li.on { opacity: 1; }
.flow li.on .node { transform: scale(1.14); border-color: var(--accent); background: var(--accent); color: var(--on-accent); }

/* live board */
.board-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
.board-title { font-family: var(--display); font-size: 18px; font-weight: 700; color: var(--text); }
.total { display: inline-flex; align-items: center; gap: 8px; font-size: 13.5px; color: var(--muted); padding: 5px 12px; border-radius: 999px; border: 1.5px solid var(--line-strong); background: var(--panel); }
.total b { color: var(--text); font-size: 15px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
.dc { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-radius: 14px; border: 1px solid var(--line); background: var(--panel); box-shadow: var(--shadow, none); }
.dic { width: 38px; height: 38px; flex: none; display: grid; place-items: center; font-size: 20px; border-radius: 10px; background: color-mix(in srgb, var(--c) 15%, transparent); }
.dn { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.dn b { font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dn small { font-size: 13px; }
.dcount { font-family: var(--display); font-weight: 700; font-size: 30px; line-height: 1; color: var(--accent); }

/* glow + entrance */
/* the Qdee shapes behind the text (no blur, no glow) */
.orb { display: none; }
.o1 { width: 420px; height: 380px; background: var(--blob, var(--accent)); top: -150px; right: -120px; border-radius: 58% 42% 55% 45% / 52% 46% 54% 48%; opacity: .9; }
.o2 { width: 300px; height: 260px; background: var(--blob-2, var(--accent-2)); bottom: -90px; left: -80px; border-radius: 45% 55% 50% 50% / 55% 48% 52% 45%; }
.rise { opacity: 0; animation: rise .7s cubic-bezier(.2, .7, .2, 1) forwards; animation-delay: calc(var(--d, 0) * 110ms); }
.pop { opacity: 0; animation: rise .55s cubic-bezier(.2, .7, .2, 1) forwards; animation-delay: calc(700ms + var(--i, 0) * 70ms); }
@keyframes rise { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: none; } }
@keyframes shimmer { to { background-position: -250% 0; } }
@keyframes bob { 0%, 100% { transform: scale(1.14) translateY(0); } 50% { transform: scale(1.14) translateY(-3px); } }
@keyframes drift { 0%, 100% { transform: translate(0, 0); } 50% { transform: translate(40px, 30px); } }

/* sign-in panel: its own column, centred */
.right { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; padding: 40px 28px;
  background: var(--panel); border-left: 1px solid var(--line); }
.panel { width: 100%; max-width: 380px; display: flex; flex-direction: column; align-items: center; text-align: center; }
.logo { height: 64px; max-width: 230px; margin-bottom: 16px; }
.mark { width: 64px; height: 64px; border-radius: 18px; display: grid; place-items: center; color: var(--on-accent, #04101c); margin-bottom: 10px; background: var(--accent); border-radius: 16px; }
.org { color: var(--muted); letter-spacing: .03em; }
.signin-title { font-size: 32px; margin: 14px 0 4px; }
.sub { margin: 0 0 26px; font-size: 16px; line-height: 1.6; }
.form { width: 100%; display: grid; gap: 16px; text-align: left; }
.form label { display: flex; flex-direction: column; gap: 7px; font-size: 15px; font-weight: 600; color: var(--text); }
.field { position: relative; display: block; }
.field .input { width: 100%; height: 50px; box-sizing: border-box; padding-left: 44px; padding-right: 46px; font-size: 16px; border-radius: 14px; }
.fi { position: absolute; left: 15px; top: 50%; transform: translateY(-50%); font-size: 16px; opacity: .7; pointer-events: none; }
.eye { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 38px; height: 38px; border: 0; border-radius: 10px; background: transparent; color: var(--muted); cursor: pointer; font-size: 16px; }
.eye:hover { background: rgba(255,255,255,.06); }
.go { height: 54px; width: 100%; margin-top: 4px; border: 0; border-radius: 12px; font-family: var(--display); cursor: pointer; font: inherit; font-size: 16.5px; font-weight: 600; color: var(--on-accent, #04101c);
  background: var(--accent); transition: transform .15s, box-shadow .2s, filter .2s; display: inline-flex; align-items: center; justify-content: center; text-decoration: none; }
.go i { font-style: normal; display: inline-block; margin-left: 6px; transition: transform .2s; }
.go:hover:not(:disabled) { transform: translateY(-1px); filter: brightness(1.08); }
.go:hover:not(:disabled) i { transform: translateX(4px); }
.go:disabled { opacity: .55; cursor: not-allowed; }
.err { margin: 0; padding: 10px 12px; border-radius: 12px; background: var(--tint); border: 1.5px solid var(--danger); color: var(--danger); font-size: 15px; }
.foot { font-size: 14px; margin: 18px 0 0; }
.manual { color: var(--accent, #22d3ee); font-weight: 600; font-size: 14px; text-decoration: none; }
.manual:hover { text-decoration: underline; }
.brand { font-size: 12px; letter-spacing: .06em; opacity: .7; }

.center { min-height: 60vh; display: grid; place-items: center; }
.panel.solo { padding: 32px; max-width: 420px; gap: 10px; }
.solo-btn { width: auto; padding: 0 28px; }

@media (prefers-reduced-motion: reduce) { .rise, .pop { animation: none; opacity: 1; } .shimmer, .orb, .flow li.on .node { animation: none; } }
@media (max-width: 980px) {
  .gate { grid-template-columns: 1fr; }
  .right { order: -1; border-left: 0; border-bottom: 1px solid var(--line); padding: 32px 20px; }
  .left { padding: 36px 20px 48px; }
  .flow { grid-template-columns: repeat(2, 1fr); row-gap: 22px; }
  .flow::before, .flow::after { display: none; }
}

/* ---------- signed-in: menus ---------- */
.out { text-align: center; margin: 8px 0 0; }
.out .link { background: none; border: 0; padding: 10px 14px; font: inherit; color: var(--muted); cursor: pointer; text-decoration: underline; }
.who { display: flex; justify-content: flex-end; align-items: center; gap: 12px; padding: 14px 18px; margin-bottom: 22px; flex-wrap: wrap; }
.sec { margin-bottom: 28px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
.tile { position: relative; padding: 20px; color: var(--text); transition: transform .2s, border-color .2s; min-height: 140px; }
.tile:hover { transform: translateY(-3px); border-color: var(--line-strong); }
.ic { font-size: 26px; }
.tile h3 { font-size: 18px; margin: 10px 0 6px; }
.tile p { margin: 0; font-size: 13.5px; line-height: 1.55; }
.arrow { position: absolute; right: 18px; top: 16px; color: var(--muted); }
.depts { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px; }
.dept { display: flex; align-items: center; gap: 14px; padding: 14px 16px; border-left: 3px solid var(--c); }
.icon { font-size: 24px; width: 44px; height: 44px; display: grid; place-items: center; border-radius: 12px; background: color-mix(in srgb, var(--c) 14%, transparent); }
.info { flex: 1; display: flex; flex-direction: column; }
.info span { font-size: 13px; }
.count { text-align: right; display: flex; flex-direction: column; }
.count .mono { font-size: 26px; color: var(--c); line-height: 1; }
</style>
