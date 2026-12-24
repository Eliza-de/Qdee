<script setup>
import { ref, onMounted, onUnmounted, computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import { socket, me, loadMe, can, api, PAGE_VERSION } from './api.js'
import { appUrl } from './config.js'
import { prefs, applyPrefs, ACCENTS, hospitalColor, t } from './prefs.js'
import { SETTINGS, STEPS, ICONS, groupSettings } from './settingsMenu.js'
import ConfirmDialog from './components/ConfirmDialog.vue'

const props = defineProps({ app: { type: String, default: 'patient' } })
const route = useRoute()
const online = ref(socket.connected)
// the compact call window (desktop program) has no menu bar: /staff?widget=1
const widgetWindow = new URLSearchParams(location.search).get('widget') === '1'
const bare = computed(() => route.meta.bare || widgetWindow)
// patients on the tracking page get no staff menu (also when it is served by the hospital's own server)
// and the start page shows no menu until somebody has signed in
const showMenu = computed(() => props.app !== 'track' && !route.path.startsWith('/track') && !(props.app === 'patient' && route.path === '/' && !me.user))

const onC = () => (online.value = true)
const onD = () => (online.value = false)
// the language / colour choices only dress the staff screens (the patient and display pages keep their own look)
const dressable = props.app === 'staff' || props.app === 'dashboard'
const prefsOpen = ref(false)

// ---- version: the page tells the user when the server has a newer version (a release was put on the server) ----
const serverVersion = ref('')
const verOpen = ref(false)
const stale = computed(() => !!serverVersion.value && PAGE_VERSION !== 'dev' && serverVersion.value !== PAGE_VERSION)
const unattended = ['display', 'kiosk', 'printer'].includes(props.app) || widgetWindow // nobody is there to press "update": the page reloads itself a little later
let reloadTimer = null
function learnVersion (v) {
  if (!v) return
  serverVersion.value = String(v)
  if (stale.value && unattended && !reloadTimer) reloadTimer = setTimeout(() => location.reload(), 30000 + Math.random() * 90000) // spread out, so the machines do not all reload at once
}
const checkVersion = async () => { try { learnVersion((await api.appVersion()).version) } catch { /* offline: the next check tries again */ } }
const reloadNow = () => location.reload()
// the panel hangs under the button but stays inside the window (on the start page the button is near the left edge)
const verPos = ref({})
function toggleVer (e) {
  verOpen.value = !verOpen.value
  if (!verOpen.value) return
  checkVersion()
  const r = e.currentTarget.getBoundingClientRect()
  const w = Math.min(300, window.innerWidth - 24)
  verPos.value = { top: `${r.bottom + 8}px`, left: `${Math.max(12, Math.min(r.right - w, window.innerWidth - w - 12))}px`, width: `${w}px` }
}
// the height of the top bar, for pages that fill the window under it
const topbarEl = ref(null)
let topObs = null
onMounted(() => { if (typeof ResizeObserver === 'undefined') return; topObs = new ResizeObserver(() => { if (topbarEl.value) document.documentElement.style.setProperty('--topbar-h', Math.round(topbarEl.value.getBoundingClientRect().height) + 'px') }); watch(topbarEl, (el, old) => { if (old) topObs.unobserve(old); if (el) topObs.observe(el) }, { immediate: true }) })
onUnmounted(() => topObs?.disconnect())
let verTimer = null
onMounted(() => { socket.on('app:version', learnVersion); checkVersion(); verTimer = setInterval(checkVersion, 5 * 60 * 1000) })
onUnmounted(() => { socket.off('app:version', learnVersion); clearInterval(verTimer); clearTimeout(reloadTimer) })
onMounted(() => { if (dressable) applyPrefs(); socket.on('connect', onC); socket.on('disconnect', onD); loadMe() })
onUnmounted(() => { socket.off('connect', onC); socket.off('disconnect', onD) })

// every app is a separate page, so these are plain links (full page load), possibly to another host
const links = [
  { app: 'kiosk', path: '/kiosk', label: 'ลงทะเบียน' },
  { app: 'patient', path: '/track', label: 'ติดตามคิว' },
  { app: 'display', path: '/display', label: 'จอเรียกคิว' },
  { app: 'staff', path: '/staff', label: 'เจ้าหน้าที่' },
  { app: 'dashboard', path: '/dashboard', label: 'แดชบอร์ด' }
]
// a signed-in ordinary staff member (not admin / supervisor) only needs the staff page and the dashboard
const shownLinks = computed(() => (me.user?.role === 'staff' ? links.filter(l => l.app === 'staff' || l.app === 'dashboard') : links))
// the settings menu (after the dashboard): the list lives in settingsMenu.js, shared with the settings pages' own side list
const settingsItems = computed(() => (me.user ? SETTINGS.filter(i => !i.perm || can(i.perm)) : []))
const settingsGroups = computed(() => groupSettings(settingsItems.value))
const settingsOpen = ref(false)
// the panel is wider than the button, so it is placed under the button but kept inside the window
const settingsBtn = ref(null)
const panelPos = ref({})
function toggleSettings () {
  settingsOpen.value = !settingsOpen.value
  if (!settingsOpen.value || !settingsBtn.value) return
  const r = settingsBtn.value.getBoundingClientRect()
  // the settings list opens flush left, under the top bar (the same list as the rail on the settings pages)
  panelPos.value = { top: '64px', left: '8px', width: `${Math.min(280, window.innerWidth - 16)}px` }
}
const onKey = (e) => { if (e.key === 'Escape') { settingsOpen.value = false; prefsOpen.value = false } }
onMounted(() => document.addEventListener('keydown', onKey))
onUnmounted(() => document.removeEventListener('keydown', onKey))
const settingsActive = computed(() => SETTINGS.some(i => route.path.startsWith(i.path)))
const closeSettings = (e) => { if (!e.target.closest?.('.settings')) settingsOpen.value = false; if (!e.target.closest?.('.prefs')) { prefsOpen.value = false; verOpen.value = false } }
onMounted(() => document.addEventListener('click', closeSettings))
onUnmounted(() => document.removeEventListener('click', closeSettings))
const isHere = (l) => l.app === props.app && (l.app !== 'patient' || route.path.startsWith('/track'))
</script>

<template>
  <header v-if="!bare" ref="topbarEl" class="topbar">
    <component :is="showMenu ? 'a' : 'span'" :href="showMenu ? appUrl('patient', '/') : undefined" class="brand">
      <span class="logo">
        <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z"/></svg>
      </span>
      <span class="bwrap"><span class="bn"><b>Q</b>dee<em class="qdot">.</em></span><small class="bth">คิวดี</small></span>
    </component>
    <nav v-if="showMenu">
      <a v-for="l in shownLinks" :key="l.app" :href="appUrl(l.app, l.path)" :class="{ 'router-link-active': isHere(l) }">{{ t(l.label) }}</a>
      <div v-if="settingsItems.length" class="settings">
        <button ref="settingsBtn" type="button" :class="{ 'router-link-active': settingsActive || settingsOpen }" :aria-expanded="settingsOpen" @click="toggleSettings">{{ t('⚙ ตั้งค่า') }}</button>
        <div v-if="settingsOpen" class="menu spanel" :style="panelPos" role="navigation" :aria-label="t('ตั้งค่า')">
          <section v-for="g in settingsGroups" :key="g.name" class="sgroup">
            <h3 class="mgroup"><span v-if="STEPS[g.name]" class="stp" aria-hidden="true">{{ STEPS[g.name] }}</span>{{ t(g.name) }}</h3>
            <a v-for="i in g.items" :key="i.path" :href="appUrl('staff', i.path)" class="sitem" :class="{ 'router-link-active': route.path.startsWith(i.path) }">
              <svg class="sico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path :d="ICONS[i.icon]" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <b>{{ t(i.label) }}</b>
            </a>
          </section>
        </div>
      </div>
    </nav>
    <span class="prefs">
      <button v-if="dressable" type="button" class="pbtn" :title="t('ภาษา')" @click="prefs.lang = prefs.lang === 'th' ? 'en' : 'th'">{{ prefs.lang === 'th' ? 'TH' : 'EN' }}</button>
      <!-- light / dark for everyone (kept on this computer or phone) -->
      <button type="button" class="pbtn moon" :aria-label="prefs.mode === 'dark' ? t('โหมดสว่าง') : t('โหมดมืด')" :title="prefs.mode === 'dark' ? t('โหมดสว่าง') : t('โหมดมืด')" @click="prefs.mode = prefs.mode === 'dark' ? 'light' : 'dark'">
        <svg v-if="prefs.mode === 'dark'" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="currentColor"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <svg v-else viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z"/></svg>
      </button>
      <button v-if="dressable" type="button" class="pbtn" aria-label="Accent colour" @click="prefsOpen = !prefsOpen">🎨</button>
      <button type="button" class="pbtn ver" :class="{ stale }" :title="t('เวอร์ชันของโปรแกรม')" @click.stop="toggleVer($event)">{{ stale ? '⬆' : 'v' }}{{ PAGE_VERSION.split('-').pop() }}</button>
      <div v-if="verOpen" class="menu glass pmenu vmenu" :style="verPos" @click.stop>
        <div class="prow"><span>{{ t('เวอร์ชันหน้านี้') }}</span><b class="mono">{{ PAGE_VERSION }}</b></div>
        <div class="prow"><span>{{ t('เวอร์ชันบนเซิร์ฟเวอร์') }}</span><b class="mono">{{ serverVersion || '…' }}</b></div>
        <div class="prow" :class="stale ? 'vnew' : 'vok'">{{ stale ? t('มีเวอร์ชันใหม่ กดอัปเดตเพื่อใช้เวอร์ชันล่าสุด') : t('เป็นเวอร์ชันล่าสุดแล้ว') }}</div>
        <button type="button" class="btn sm" :class="{ primary: stale }" @click="reloadNow">{{ t('⟳ อัปเดต / โหลดหน้าใหม่') }}</button>
      </div>
      <div v-if="prefsOpen" class="menu glass pmenu">
        <div class="prow"><span>{{ t('สีหลัก') }}</span>
          <button type="button" class="sw hosp" :class="{ on: prefs.accent === 'hospital' }" :title="t('สีของโรงพยาบาล (ตั้งที่หน้า AIA-GO)')" :aria-label="t('สีของโรงพยาบาล (ตั้งที่หน้า AIA-GO)')" :style="{ background: (prefs.mode === 'light' ? hospitalColor.light : hospitalColor.dark) || '#0b6b8f' }" @click="prefs.accent = 'hospital'">H</button>
          <button v-for="(c, k) in ACCENTS" :key="k" type="button" class="sw" :class="{ on: prefs.accent === k }" :title="t(c.name)" :style="{ background: prefs.mode === 'light' ? `linear-gradient(135deg, ${c.la}, ${c.lb})` : `linear-gradient(135deg, ${c.a}, ${c.b})` }" @click="prefs.accent = k"></button>
        </div>
      </div>
    </span>
    <span class="status" :title="online ? 'เชื่อมต่อเรียลไทม์' : 'ขาดการเชื่อมต่อ'">
      <span class="live-dot" :class="{ off: !online }"></span>
      <span class="mono">{{ online ? 'LIVE' : 'OFFLINE' }}</span>
    </span>
  </header>
  <router-view v-slot="{ Component }">
    <transition name="fade" mode="out-in"><component :is="Component" /></transition>
  </router-view>
  <div v-if="stale && !unattended" class="newver" role="status">
    <span>{{ t('มีเวอร์ชันใหม่แล้ว') }} <b class="mono">{{ serverVersion }}</b> — {{ t('กดอัปเดตเพื่อใช้งานต่อ') }}</span>
    <button type="button" class="btn primary sm" @click="reloadNow">{{ t('อัปเดตเลย') }}</button>
  </div>
  <ConfirmDialog />
</template>

<style scoped>
.topbar {
  position: sticky; top: 0; z-index: 20;
  display: flex; align-items: center; gap: 20px; padding: 12px 20px;
  background: var(--topbar-bg, rgba(5, 8, 15, 0.7)); color: var(--topbar-fg, var(--text));
  border-bottom: 1px solid var(--line);
}
/* the top bar is filled with the hospital colour: everything in it takes the bar's own text colour */
.topbar .brand, .topbar .bth, .topbar .status, .topbar nav a, .topbar .settings > button, .topbar .pbtn { color: var(--topbar-fg, var(--text)); }
.topbar .bth, .topbar .status { opacity: .85; }
.brand { display: flex; align-items: center; gap: 10px; color: var(--text); font-family: var(--display); font-weight: 700; font-size: 21px; }
.brand b { color: inherit; }
.bwrap { display: flex; flex-direction: column; line-height: 1; }
.bth { font-size: 11px; letter-spacing: .2em; color: var(--muted); margin-top: 2px; font-family: var(--font); font-weight: 500; padding-left: 1px; }
.qdot { font-style: normal; color: #fbbf24; }
.logo {
  display: grid; place-items: center; width: 34px; height: 34px; border-radius: 10px; color: var(--accent);
  background: var(--topbar-fg, #fff);
}
nav { display: flex; gap: 4px; flex: 1; overflow-x: auto; scrollbar-width: none; align-items: center; }
.settings { position: relative; }
.settings > button { color: var(--muted); padding: 8px 12px; border-radius: 10px; white-space: nowrap; font-size: 14.5px; background: none; border: 0; cursor: pointer; font-family: inherit; }
.settings > button:hover { color: var(--text); background: rgba(255,255,255,.04); }
.topbar .settings > button.router-link-active { color: var(--topbar-bg, var(--text)); background: var(--topbar-fg, var(--accent)); font-weight: 600; }
.prefs { position: relative; display: flex; gap: 4px; align-items: center; }
.pbtn { background: none; border: 1.5px solid color-mix(in srgb, var(--topbar-fg, #fff) 55%, transparent); color: var(--text); border-radius: 10px; min-width: 40px; height: 40px; padding: 0 12px; cursor: pointer; font-size: 13px; font-family: inherit; display: inline-grid; place-items: center; }
.pbtn.moon { padding: 0; width: 40px; }
.pbtn.ver { font-size: 12px; padding: 0 8px; }
.pbtn.ver.stale { background: var(--warn, #f59e0b); border-color: var(--warn, #f59e0b); color: #111; font-weight: 700; }
.prefs .vmenu { position: fixed; gap: 10px; padding: 12px; z-index: 45; }
.vmenu .prow span { white-space: nowrap; }
.vmenu .prow { display: flex; justify-content: space-between; gap: 10px; }
.vnew { color: var(--warn, #f59e0b); font-weight: 600; }
.vok { color: var(--ok, #22c55e); }
.newver { width: max-content; max-width: calc(100vw - 24px); position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); z-index: 80; display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-radius: 12px; background: var(--panel-solid, #0f182b); border: 1px solid var(--warn, #f59e0b); box-shadow: 0 10px 30px rgba(0,0,0,.4); color: var(--text); max-width: calc(100vw - 24px); }
.pbtn:hover { background: color-mix(in srgb, var(--topbar-fg, #fff) 15%, transparent); }
.pmenu { right: 0; left: auto; top: 100%; position: absolute; min-width: 240px; gap: 10px; padding: 12px; }
.prow { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px; color: var(--muted); }
.prow > span:first-child { width: 64px; }
.prow button { border: 1px solid var(--line); background: none; color: var(--text); border-radius: 8px; padding: 4px 10px; cursor: pointer; font-family: inherit; }
.prow button.on { outline: 2px solid var(--accent); }
.prow .sw { width: 24px; height: 24px; padding: 0; border-radius: 50%; }
.prow .sw.hosp { color: #fff; font-size: 11px; font-weight: 700; }
.menu { position: fixed; z-index: 40; margin-top: 6px; padding: 6px; display: flex; flex-direction: column; min-width: 230px; background: var(--panel-solid, #0f1b2d); border: 1px solid var(--line-strong, #345); border-radius: 12px; box-shadow: 0 14px 40px rgba(0,0,0,.4); }
.menu a { padding: 8px 12px; border-radius: 8px; color: var(--text) !important; }
.menu a:hover { background: var(--tint) !important; }
.menu a.router-link-active { background: var(--accent) !important; color: var(--on-accent) !important; }
.pmenu .prow, .pmenu .prow button { color: var(--text); }
.menu { max-height: calc(100vh - 80px); overflow-y: auto; }
.mgroup { padding: 10px 12px 4px; font-size: 11px; letter-spacing: .08em; color: var(--muted); opacity: .75; border-top: 1px solid var(--line); margin-top: 4px; }
.mgroup:first-child { border-top: 0; margin-top: 0; }
/* the settings panel: groups flow into columns (one column on a phone) */
.spanel { display: flex; flex-direction: column; gap: 2px; padding: 8px; max-height: calc(100vh - 90px); }
.sgroup { padding-bottom: 4px; }
.spanel .mgroup { display: flex; align-items: center; gap: 8px; }
.stp { flex: none; display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--accent); color: var(--on-accent); font-size: 12px; font-weight: 700; letter-spacing: 0; }
.spanel .mgroup { margin: 0; border: 0; padding: 8px 10px 6px; font-size: 12px; font-weight: 600; letter-spacing: .04em; opacity: 1; }
.spanel .sitem { display: flex; gap: 12px; align-items: center; padding: 0 12px; min-height: 44px; border-radius: 10px; }
.spanel .sitem b { font-weight: 500; font-size: 14.5px; line-height: 1.3; }
.spanel .sitem.router-link-active b { font-weight: 600; }
.sico { flex: none; color: var(--accent); }
.stext { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.stext b { font-weight: 600; font-size: 14.5px; line-height: 1.3; }
.stext small { font-size: 12.5px; line-height: 1.35; color: var(--muted); }
.spanel .sitem.router-link-active .sico, .spanel .sitem.router-link-active small { color: var(--on-accent); }
nav a { color: var(--muted); padding: 8px 12px; border-radius: 10px; white-space: nowrap; font-size: 14.5px; }
nav a:hover { color: var(--text); background: rgba(255,255,255,.04); }
.topbar nav a.router-link-active { color: var(--topbar-bg, var(--text)); background: var(--topbar-fg, var(--accent)); font-weight: 600; }
nav a, .settings > button { border-radius: 8px !important; }
.topbar nav a:hover, .topbar .settings > button:hover { background: color-mix(in srgb, var(--topbar-fg, #fff) 14%, transparent); color: var(--topbar-fg, var(--text)); }
.status { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); letter-spacing: .1em; }
@media (max-width: 1280px) { .topbar { padding: 6px 12px; gap: 10px; } nav a { padding: 6px 10px; } }
@media (max-width: 900px) { .topbar .status { display: none; } nav a { padding: 6px 8px; } }
@media (max-width: 720px) {
  .topbar { flex-wrap: wrap; gap: 8px 12px; }
  nav { order: 3; flex-basis: 100%; }
  .status { margin-left: auto; }
}
</style>
