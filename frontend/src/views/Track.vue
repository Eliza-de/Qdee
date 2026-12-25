<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, socket, STATUS, chime, fmtTime } from '../api.js'
import { applyTrackTheme, clearTrackTheme, applyTrackStyle, showOf, orderOf, DEFAULT_ITEMS } from '../trackTheme.js'
import { serverUrl } from '../config.js'
import { placeOf, waitWords, roomName, roomParts, boardWords } from '../waitPlace.js'

const route = useRoute()
const router = useRouter()
// a link from a slip carries the hospital code: /track/24191/AB12CD (without it: the only hospital of this site)
const hospital = ref(route.params.hospital || localStorage.getItem('myHospital') || '')
const code = ref((route.params.code || localStorage.getItem('myTicket') || '').toUpperCase())
const input = ref('')
const ticket = ref(null)
const err = ref('')
// the hospitals of this site (names): shown on the card, and offered when a patient searches by hand
const hospitals = ref([])
const defaultHospital = ref('')
const pick = ref(hospital.value)
const hospFilter = ref('')
const hospitalName = computed(() => hospitals.value.find(h => h.code === (hospital.value || defaultHospital.value))?.name || '')
const shownHospitals = computed(() => {
  const q = hospFilter.value.trim().toLowerCase()
  return q ? hospitals.value.filter(h => (h.name + ' ' + (h.nameEn || '') + ' ' + h.code).toLowerCase().includes(q)) : hospitals.value
})
const siteTheme = ref('') // the hospital server's own /track page: its admin's colours
const siteStyle = ref('') // ... and its admin's look
async function loadHospitals () {
  try {
    const r = await api.hospitals()
    hospitals.value = r.hospitals || []; defaultHospital.value = r.default || ''; rateOn.value = r.rating === true; siteTheme.value = r.theme || ''; siteStyle.value = r.trackStyle || ''
    if (!pick.value && hospitals.value.length === 1) pick.value = hospitals.value[0].code
  } catch { /* offline: the page works without the names */ }
}
// One box: the 6-character code of the slip, an HN or an ID card number (no slip at hand). A code is tried first; six digits can be a code or an HN
// typed without its slash (696097), so a code that is not found is then looked up as an HN.
const foundList = ref([]) // more than one queue today (several clinics): the patient picks one
const looking = ref(false)
async function search () {
  err.value = ''; foundList.value = []
  if (hospitals.value.length > 1 && !pick.value) { err.value = 'กรุณาเลือกโรงพยาบาลก่อน'; return }
  if (pick.value) hospital.value = pick.value
  const q = input.value.trim()
  if (!q) return
  looking.value = true
  try {
    if (/^[0-9A-Fa-f]{6}$/.test(q)) {
      await track(q)
      if (ticket.value?.code === q.toUpperCase() || offline.value || !/^\d+$/.test(q)) return
      err.value = ''
    }
    const r = await api.lookup(hospital.value, q)
    const list = r.tickets || []
    if (list.length === 1) { input.value = ''; await track(list[0].code); return }
    foundList.value = list
  } catch (e) { err.value = e.message } finally { looking.value = false }
}
// ---- stars after paying (1-5): only on the online site (its /hospitals says rating), once the payment step is done; may be changed the same day
const rateOn = ref(false)
const isPayStep = (s) => s?.id === 'FIN' || /การเงิน|ชำระ|cashier/i.test(String(s?.name || ''))
const canRate = computed(() => {
  const t = ticket.value
  if (!rateOn.value || !t?.steps) return false
  const pay = t.steps.find(isPayStep)
  return pay ? pay.state === 'done' : t.status === 'done' && (t.stepIndex ?? 0) >= t.steps.length - 1
})
const rateKey = computed(() => `qdeeRated:${hospital.value || defaultHospital.value}:${ticket.value?.code || ''}`)
const rated = ref(0); const hoverStar = ref(0); const rateBusy = ref(false); const rateErr = ref('')
watch(rateKey, (k) => {
  let stars = 0
  try { const v = localStorage.getItem(k) || ''; stars = v.startsWith('{') ? JSON.parse(v).stars || 0 : Number(v) || 0 } catch { /* private mode, or nothing saved */ }
  rated.value = stars; rateErr.value = ''
}, { immediate: true })
const STAR_WORDS = ['', 'ควรปรับปรุง', 'พอใช้', 'ดี', 'ดีมาก', 'ประทับใจมาก']
async function giveStars (n) {
  if (rateBusy.value) return
  rateBusy.value = true; rateErr.value = ''
  try {
    await api.rate(hospital.value || defaultHospital.value, ticket.value.code, n)
    rated.value = n
    try { localStorage.setItem(rateKey.value, String(n)) } catch { /* private mode */ }
  } catch (e) { rateErr.value = e.message || 'ส่งคะแนนไม่สำเร็จ ลองใหม่อีกครั้ง' } finally { rateBusy.value = false }
}
// the suggestion (ticked on the admin page): topics to tap + a few words, sent with the stars already given (the last one of a visit counts)
const items = computed(() => (Array.isArray(ticket.value?.rateItems) ? ticket.value.rateItems : DEFAULT_ITEMS.filter(x => x.on))) // the tick boxes this hospital switched on
const topics = ref([]); const comment = ref(''); const sugBusy = ref(false); const sugDone = ref(false); const sugErr = ref('')
const toggleTopic = (id) => { topics.value = topics.value.includes(id) ? topics.value.filter(x => x !== id) : [...topics.value, id]; sugDone.value = false }
async function sendSuggest () {
  if (sugBusy.value || !rated.value) return
  sugBusy.value = true; sugErr.value = ''
  try { await api.rate(hospital.value || defaultHospital.value, ticket.value.code, rated.value, comment.value.trim(), topics.value); sugDone.value = true } catch (e) { sugErr.value = e.message || 'ส่งไม่สำเร็จ ลองใหม่อีกครั้ง' } finally { sugBusy.value = false }
}
const pickFound = (t) => { foundList.value = []; input.value = ''; track(t.code) }
// ---- alerts: Web Push (lock screen, page closed), a spoken alert and a screen that stays on while this page is open
const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true
const pushOk = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const pushState = ref(pushOk ? (Notification.permission === 'denied' ? 'denied' : 'idle') : (isIos && !standalone ? 'ios-install' : 'unsupported'))
const pushMsg = ref('')
const flag = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v === '1' } catch { return d } }
const voiceOn = ref(flag('qdeeVoice', true))
const keepAwake = ref(flag('qdeeAwake', true))
const saveOpts = () => { try { localStorage.setItem('qdeeVoice', voiceOn.value ? '1' : '0'); localStorage.setItem('qdeeAwake', keepAwake.value ? '1' : '0') } catch { /* private mode */ } }
const swUrl = import.meta.env.BASE_URL + 'sw.js'
// ---- install to the home screen: iPhone only gives lock-screen alerts to an installed page, Android works without but is steadier installed.
// Not forced (a patient who just wants to look is never blocked): a banner above the ticket, which "later" hides for good on this phone.
const inAppBrowser = /Line\/|FBAN|FBAV|Instagram|MicroMessenger/i.test(navigator.userAgent) // opened inside another app: cannot install from there
const installHidden = ref((() => { try { const v = localStorage.getItem('qdeeInstallHide'); return Date.now() - Number(v) < 86400_000 } catch { return false } })()) // "later" lasts one day
const hideInstall = () => { installHidden.value = true; try { localStorage.setItem('qdeeInstallHide', String(Date.now())) } catch { /* private mode */ } }
const installEvt = ref(null) // Android / Chrome: the browser offers its own install dialog
const onInstallPrompt = (e) => { e.preventDefault(); installEvt.value = e }
async function installApp () {
  const e = installEvt.value
  if (!e) return
  try { e.prompt(); await e.userChoice } catch { /* dismissed */ }
  installEvt.value = null
}
const showIosInstall = computed(() => isIos && !standalone && !installHidden.value)
const showAndroidInstall = computed(() => !!installEvt.value && !standalone && !installHidden.value)
// The home-screen icon opens the page that was on screen when it was added (so the ticket is still there). Best effort: the fixed manifest stays when this fails.
let manifestUrl = null
function setTicketManifest () {
  if (standalone || !code.value) return
  try {
    const origin = location.origin
    const base = origin + import.meta.env.BASE_URL
    const start = origin + router.resolve(`/track/${hospital.value ? hospital.value + '/' : ''}${code.value}`).href
    const m = { name: 'Qdee คิวดี', short_name: 'Qdee', description: 'ติดตามคิวของคุณบนมือถือ', start_url: start, scope: base, display: 'standalone', background_color: '#05080f', theme_color: '#05080f', lang: 'th', icons: [{ src: base + 'favicon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }] }
    const link = document.querySelector('link[rel="manifest"]')
    if (!link) return
    const next = URL.createObjectURL(new Blob([JSON.stringify(m)], { type: 'application/manifest+json' }))
    link.setAttribute('href', next)
    if (manifestUrl) URL.revokeObjectURL(manifestUrl)
    manifestUrl = next
  } catch { /* keep the fixed manifest */ }
}
const b64ToBytes = (s) => { const p = '='.repeat((4 - s.length % 4) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map(c => c.charCodeAt(0))) }

// The spoken alerts are recorded clips of a FEMALE voice that ship with the page (public/voice-track): never the phone's own voice, which is a
// male one on many PCs and phones. One audio element, unlocked by the patient's first tap (browsers play sound only after a tap).
const CLIPS = { near2: 'near2', near1: 'near1', next: 'next', called: 'called', pre: 'pre' }
const clipUrl = (kind) => `${import.meta.env.BASE_URL}voice-track/${CLIPS[kind]}.mp3`
const voiceEl = typeof Audio === 'undefined' ? null : new Audio()
let playing = 0 // a newer alert stops the one still being said
function playAll (urls) {
  if (!voiceOn.value || !voiceEl || !urls.length) return
  const run = ++playing
  const next = (i) => {
    if (run !== playing || i >= urls.length) return
    try {
      voiceEl.muted = false; voiceEl.src = urls[i]
      // the speed set for the call-out voice at /staff/voice (the same as the display), without changing the pitch
      const rate = Math.min(Math.max(Number(ticket.value?.voiceRate) || 1, 0.6), 1.6)
      voiceEl.preservesPitch = true; voiceEl.defaultPlaybackRate = rate; voiceEl.playbackRate = rate // a new src resets the speed to the default one
      voiceEl.onended = () => next(i + 1)
      voiceEl.play().catch(() => {})
    } catch { /* no sound on this phone */ }
  }
  next(0)
}
const speak = (kind) => { if (CLIPS[kind]) playAll([clipUrl(kind)]) }
// "ถึงคิวของคุณแล้ว กรุณาไปที่" + the room in the same female voice ("จุดลงทะเบียน หนึ่ง ค่ะ"); without the room's voice (no clip, no internet):
// the page's own "...กรุณาไปที่ห้องที่แสดงบนหน้าจอ"
async function speakCalled (t) {
  const step = t.steps?.[t.stepIndex]
  let urls = []
  try {
    const r = await Promise.race([api.placeVoice(hospital.value, t.code, step?.counterLabel || t.counterLabel || t.counter, t.departmentId), new Promise((resolve) => setTimeout(() => resolve(null), 5000))])
    urls = (r?.urls || []).map(u => serverUrl(u))
  } catch { /* the plain sentence below */ }
  playAll(urls.length ? [clipUrl('pre'), ...urls] : [clipUrl('called')])
}
let voiceUnlocked = false
const unlockVoice = () => {
  if (voiceUnlocked || !voiceEl) return
  voiceUnlocked = true
  try { voiceEl.muted = true; voiceEl.src = `${import.meta.env.BASE_URL}voice-track/next.mp3`; voiceEl.play().then(() => { voiceEl.pause(); voiceEl.muted = false }).catch(() => { voiceUnlocked = false; voiceEl.muted = false }) } catch { voiceUnlocked = false }
}

async function currentSub () {
  const reg = await navigator.serviceWorker.getRegistration(swUrl) || await navigator.serviceWorker.getRegistration()
  return reg ? reg.pushManager.getSubscription() : null
}
async function enablePush () {
  unlockVoice(); pushMsg.value = ''
  if (!code.value) return
  try {
    if (await Notification.requestPermission() !== 'granted') { pushState.value = 'denied'; return }
    const k = await api.push.key()
    if (!k.enabled) { pushMsg.value = 'ระบบแจ้งเตือนยังไม่เปิดใช้งานที่เซิร์ฟเวอร์'; return }
    const reg = await navigator.serviceWorker.register(swUrl)
    await navigator.serviceWorker.ready
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(k.key) })
    await api.push.subscribe(hospital.value, code.value, sub.toJSON())
    pushState.value = 'on'
  } catch (e) { pushMsg.value = e.offline ? e.message : 'เปิดการแจ้งเตือนไม่สำเร็จ ลองใหม่อีกครั้ง' }
}
async function disablePush () {
  try { const sub = await currentSub(); if (sub) { await api.push.unsubscribe(hospital.value, code.value, sub.endpoint).catch(() => {}); await sub.unsubscribe() } } catch { /* ignore */ }
  pushState.value = 'idle'
}
// this browser already allowed alerts: tell the server about the visit now on screen (a new visit has a new code)
async function resumePush () {
  if (!pushOk || Notification.permission !== 'granted' || !code.value) return
  try { const sub = await currentSub(); if (sub) { await api.push.subscribe(hospital.value, code.value, sub.toJSON()); pushState.value = 'on' } } catch { /* the button is still there */ }
}

let wake = null
const wantAwake = () => keepAwake.value && ticket.value && ['waiting', 'called', 'serving'].includes(ticket.value.status)
async function holdAwake () {
  if (!wantAwake() || !('wakeLock' in navigator) || document.visibilityState !== 'visible' || wake) return
  try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null }) } catch { wake = null }
}
const releaseAwake = () => { try { wake && wake.release() } catch { /* ignore */ } wake = null }
const onVisible = () => { if (document.visibilityState === 'visible') { holdAwake(); if (code.value) track(code.value) } } // back on screen: fetch now (a call while the phone slept is announced)
watch([ticket, keepAwake], () => { if (wantAwake()) holdAwake(); else releaseAwake() })

const offline = ref(false) // the server cannot be reached: the page stays, says so and tries again by itself
const startPos = ref(null)
const alerted = ref({ ahead: [], called: false }) // which "n turns left" alerts of this step were given (2, 1, 0)
const AHEAD_AT = [2, 1, 0]


// ---- the place the patient waits for: estimated wait, when the turn should come, and what each room of the zone is doing now.
// The point is to keep the hall less crowded: a long wait says plainly that there is no need to sit at the door (the phone alerts at 2 turns left).
const now = ref(Date.now())
let clock = null
const board = computed(() => ticket.value?.steps?.[ticket.value.stepIndex]?.board || null)
const ahead = computed(() => Math.max((ticket.value?.position || 1) - 1, 0))
const waitMin = computed(() => Math.max(0, Number(ticket.value?.estimatedWaitMinutes) || 0))
const noRoomOpen = computed(() => !!board.value && board.value.open === 0)
// what the rooms of this step are called (waitPlace.js); rooms with different names, only a number or no room at all: the step's own name.
// The board holds only the rooms of the patient's zone, so the rooms are named first.
const placeName = computed(() => placeOf(ticket.value).name || ticket.value?.departmentName || 'จุดบริการ')
const words = computed(() => waitWords(ticket.value))
const inBoard = computed(() => boardWords(ticket.value))
const waitText = computed(() => {
  const m = waitMin.value
  if (ahead.value === 0) return 'คิวถัดไป'
  if (m < 5) return 'ไม่ถึง 5 นาที'
  if (m < 60) return `ประมาณ ${Math.round(m / 5) * 5} นาที`
  const h = Math.floor(m / 60); const r = Math.round((m % 60) / 15) * 15
  return r && r < 60 ? `ประมาณ ${h} ชม. ${r} นาที` : `ประมาณ ${r === 60 ? h + 1 : h} ชม.`
})
const etaText = computed(() => {
  if (ahead.value === 0 || noRoomOpen.value) return ''
  const d = new Date(now.value + waitMin.value * 60_000)
  d.setMinutes(Math.round(d.getMinutes() / 5) * 5, 0, 0) // to 5 minutes: the estimate is not more exact than that
  return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }).replace(':', '.') // 12.30 น., as Thai writes the time
})
// what to do now: near = come to the door; long = go and come back; else stay around
const advice = computed(() => {
  if (noRoomOpen.value) return { tone: 'info', icon: '🕒', title: `${placeName.value}ยังไม่เปิดให้บริการ`, text: 'ยังประมาณเวลารอไม่ได้ ระบบจะอัปเดตทันทีที่เริ่มเรียกคิว' }
  if (ahead.value <= 2) return { tone: 'near', icon: '🚶', title: ahead.value === 0 ? 'ถัดไปคือคิวของคุณ' : `อีก ${ahead.value} คิวจะถึงคุณ`, text: words.value.near }
  if (waitMin.value >= 20) return { tone: 'free', icon: '☕', title: words.value.away, text: `ไปพักหรือทำธุระใกล้ ๆ ได้ ควรกลับมาก่อน ${etaText.value} น. และเปิดแจ้งเตือนไว้ ระบบจะเตือนเมื่อเหลือ 2 คิว` }
  return { tone: 'soon', icon: '⏳', title: 'อีกไม่นานจะถึงคิว', text: words.value.soon }
})
// where the patient goes after this step (the visit's next step), while the visit is still going on
const nextStep = computed(() => {
  const t = ticket.value
  if (!t || !['waiting', 'called', 'serving'].includes(t.status)) return null
  return t.steps?.[(t.stepIndex ?? 0) + 1] || null
})
const openRooms = computed(() => (board.value?.rooms || []).filter(r => r.open))
const isMine = (r) => !!r.number && r.number === ticket.value?.number

// the station changed: this queue was cancelled and a new one issued. The page goes to the new one by itself (once the server has it).
async function follow (t) {
  const next = t.stationChange?.toCode
  if (!next) return false
  try { await api.ticket(next, hospital.value) } catch { setTimeout(() => { if (code.value === t.code) track(t.code) }, 5000); return false }
  await track(next)
  return true
}
function onTicket (t) {
  if (t.code !== code.value) return
  if (t.stationChange?.toCode && ticket.value?.status !== 'cancelled') follow(t)
  if (ticket.value && ticket.value.stepIndex !== t.stepIndex) {
    // moved on to the next step of the visit -> alerts and progress start over
    alerted.value = { ahead: [], called: false }
    startPos.value = null
  }
  const before = ticket.value?.status
  ticket.value = t
  if (startPos.value === null && t.status === 'waiting') startPos.value = t.position
  // "2 turns left", "1 turn left", "next is yours": each once per step (jumping from 3 left to 1 left tells once)
  if (t.status === 'waiting') {
    const left = t.position - 1
    const due = AHEAD_AT.filter(m => m >= left && !alerted.value.ahead.includes(m))
    if (left >= 0 && due.length) {
      alerted.value.ahead.push(...due)
      const title = left === 0 ? 'ถัดไปคือคิวของคุณ' : 'ใกล้ถึงคิวของคุณแล้ว'
      const text = left === 0 ? `คิว ${t.number} เป็นคิวถัดไป ${waitWords(t).near}` : `คิว ${t.number} เหลืออีก ${left} คิว กรุณาเตรียมตัว`
      speak(left === 0 ? 'next' : left === 1 ? 'near1' : 'near2')
      alertUser(title, text)
    }
  }
  // staff pressed "call" and straight away "start", or the site missed the short "called" status: the page that was waiting still tells the patient
  if ((t.status === 'called' || (t.status === 'serving' && before === 'waiting')) && !alerted.value.called) {
    alerted.value.called = true
    alerted.value.ahead = [...AHEAD_AT]
    speakCalled(t)
    alertUser(`ถึงคิว ${t.number} แล้ว!`, `กรุณาไปที่ ${t.floor ? t.floor + ' · ' : ''}${t.counterGroup ? t.counterGroup + ' · ' : ''}${roomName(t.counterLabel || t.counter, t.departmentName)}`)
  }
}

function alertUser (title, body) {
  chime()
  navigator.vibrate?.([300, 120, 300, 120, 600])
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification(title, { body }) } catch { /* mobile requires SW */ }
  }
}

async function track (c) {
  err.value = ''
  if (!c) return
  try {
    const t = await api.ticket(c, hospital.value)
    offline.value = false
    if (t.stationChange?.toCode && await follow(t)) return
    // another queue on screen (a new search, "ติดตามคิวอื่น", a link): its alerts start over. They were kept from the queue before, so a page that had
    // already said "ถึงคิวของคุณแล้ว" for one queue stayed silent when the next queue it followed was called.
    const same = ticket.value?.code === t.code
    if (!same) alerted.value = { ahead: [], called: false }
    code.value = t.code
    resumePush()
    localStorage.setItem('myTicket', t.code)
    if (hospital.value) localStorage.setItem('myHospital', hospital.value)
    // the same queue fetched again (back online, the phone woke up, the socket reconnected): it goes through the alerts like a live update, so a call
    // that happened while the page was asleep is still announced
    if (same) onTicket(t)
    else {
      ticket.value = t
      startPos.value = t.status === 'waiting' ? t.position : null
    }
    setTicketManifest()
    socket.emit('track', { hospital: hospital.value, code: t.code })
    if (route.params.code !== t.code) router.replace(`/track/${hospital.value ? hospital.value + '/' : ''}${t.code}`)
  } catch (e) {
    err.value = e.message
    if (e.offline) { offline.value = true; return } // keep what is on the screen
    ticket.value = null
  }
}

function forget () {
  socket.emit('untrack', { hospital: hospital.value, code: code.value })
  localStorage.removeItem('myTicket'); localStorage.removeItem('myHospital'); ticket.value = null; alerted.value = { ahead: [], called: false }; code.value = ''; hospital.value = ''; router.replace('/track')
}


const reconnect = () => { if (code.value) { socket.emit('track', { hospital: hospital.value, code: code.value }); if (offline.value) track(code.value) } }
const lost = () => { offline.value = true }
let retry = null
// the colours chosen by the hospital's admin: from the ticket being followed, else from the hospital being picked / this site's default
const themeOfPage = computed(() => ticket.value?.theme || hospitals.value.find(h => h.code === (pick.value || hospital.value || defaultHospital.value))?.theme || siteTheme.value || '')
watch(themeOfPage, (id) => { if (id) applyTrackTheme(id) })
// what the admin ticked to show (defaults when nothing was chosen)
const sh = (id) => showOf(ticket.value?.show, id)
// the order of the blocks the hospital set (CSS order: the card and the stack below it are flex columns)
const oi = (id) => ({ order: orderOf(ticket.value?.order).indexOf(id) + 1 })
// the look (A / B / C / D) the admin chose, the same way
const look = ref(applyTrackStyle())
const styleOfPage = computed(() => ticket.value?.trackStyle || hospitals.value.find(h => h.code === (pick.value || hospital.value || defaultHospital.value))?.trackStyle || siteStyle.value || '')
watch(styleOfPage, (id) => { if (id) look.value = applyTrackStyle(id) })
onMounted(async () => {
  applyTrackTheme()
  socket.on('ticket:update', onTicket)
  socket.on('connect', reconnect)
  socket.on('disconnect', lost)
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('pointerdown', unlockVoice, { once: true })
  window.addEventListener('beforeinstallprompt', onInstallPrompt)
  loadHospitals()
  retry = setInterval(() => { if (offline.value && code.value) track(code.value) }, 15000)
  clock = setInterval(() => { now.value = Date.now() }, 30000)
  if (code.value) track(code.value)
})
onUnmounted(() => { clearTrackTheme(); clearInterval(clock); releaseAwake(); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('pointerdown', unlockVoice); window.removeEventListener('beforeinstallprompt', onInstallPrompt); clearInterval(retry); socket.off('ticket:update', onTicket); socket.off('connect', reconnect); socket.off('disconnect', lost) })
watch(() => route.params.code, c => { if (c && c !== code.value) { hospital.value = route.params.hospital || hospital.value; track(c) } })
</script>

<template>
  <main class="container narrow" :class="'look-' + look">
    <p v-if="offline" class="offline">⚠ {{ err || 'การเชื่อมต่อขาดหาย' }} <span class="muted">(ข้อมูลที่เห็นอาจไม่ล่าสุด)</span></p>
    <template v-if="ticket">
      <section v-if="ticket.status === 'waiting' && (showIosInstall || showAndroidInstall)" class="install glass">
        <template v-if="showIosInstall">
          <b>📲 iPhone: เพิ่มหน้านี้ไว้ที่หน้าจอโฮม เพื่อให้เตือนเมื่อใกล้ถึงคิว</b>
          <p v-if="inAppBrowser" class="warn">ตอนนี้เปิดอยู่ในแอปอื่น (เช่น LINE) กรุณากดเมนู ⋯ แล้วเลือก "เปิดใน Safari" ก่อน</p>
          <ol>
            <li>กดปุ่มแชร์ ⬆︎ ที่แถบด้านล่างของ Safari</li>
            <li>เลือก "เพิ่มไปยังหน้าจอโฮม" แล้วกด "เพิ่ม"</li>
            <li>เปิดจากไอคอน Qdee บนหน้าจอโฮม แล้วกด "เปิดแจ้งเตือน"</li>
          </ol>
        </template>
        <template v-else>
          <b>📲 ติดตั้ง Qdee ไว้ที่หน้าจอ เพื่อแจ้งเตือนได้เสถียรขึ้น</b>
          <button class="btn primary" @click="installApp">ติดตั้ง</button>
        </template>
        <button class="link" @click="hideInstall">ไว้ทีหลัง</button>
      </section>
      <section class="card glass" :class="ticket.status" :style="{ '--c': ticket.color }">
        <div v-if="hospitalName" class="hosp">🏥 {{ hospitalName }}</div>
        <div class="head">
          <span class="muted">{{ ticket.departmentName }}</span>
          <span class="chip" :class="STATUS[ticket.status].tone">{{ STATUS[ticket.status].label }}</span>
        </div>

        <!-- the number in the Qdee shape: leaf green while waiting, coral when it is your turn -->
        <div class="hero blob" :class="{ go: ticket.status === 'called' || ticket.status === 'serving' }" :data-stub="`#${ticket.code}   ${fmtTime(ticket.createdAt)}`">
          <small>หมายเลขคิว</small>
          <h1 class="num mono">{{ ticket.number }}</h1>
          <p v-if="ticket.status === 'waiting' && sh('ahead')" class="ahead" aria-live="polite">
            <template v-if="ahead === 0"><b>คิวถัดไป</b></template>
            <template v-else>อีก <b class="mono">{{ ahead }}</b> คิว</template>
          </p>
        </div>

        <p v-if="ticket.stationChange" class="changed" role="status" :style="oi('notices')">
          <b>คิวนี้มีการเปลี่ยน{{ ticket.stationChange.reason === 'ins' ? 'สิทธิ์' : 'สถานี' }}</b>
          <span v-if="ticket.stationChange.toCode">คิวเดิม {{ ticket.stationChange.fromNumber }} ยกเลิกแล้ว คิวใหม่ของคุณคือ {{ ticket.stationChange.toNumber }}</span>
          <span v-else>คิวเดิม {{ ticket.stationChange.fromNumber }} ยกเลิกแล้ว กรุณารอเรียกด้วยเลขใหม่นี้</span>
        </p>

        <p v-if="ticket.screening" class="changed" role="status" :style="oi('notices')">
          <b>🩺 เชิญซักประวัติ / วัดความดัน</b>
          <span>กรุณาไปที่ {{ ticket.screening.floor ? ticket.screening.floor + ' · ' : '' }}{{ ticket.screening.room }} คิวเข้าห้องตรวจของคุณยังอยู่ตามเดิม</span>
        </p>
        <p v-if="ticket.prepState === 'ready' && sh('pharmacy')" class="changed" role="status" :style="oi('notices')">
          <b>✅ ยาของคุณพร้อมแล้ว</b>
          <span>ห้องยาจัดยาเสร็จแล้ว กรุณาทำเรื่องที่การเงินให้เรียบร้อย แล้วรอเรียกคิวรับยา</span>
        </p>
        <p v-else-if="ticket.prepState === 'hard' && sh('pharmacy')" class="changed" role="status" :style="oi('notices')">
          <b>🔴 ยาของคุณจัดเตรียมยากกว่าปกติ</b>
          <span>ห้องยากำลังจัดยาให้ อาจใช้เวลานานกว่าปกติเล็กน้อย กรุณารอเรียกคิว</span>
        </p>
        <p v-else-if="ticket.preparing && sh('pharmacy')" class="changed" role="status" :style="oi('notices')">
          <b>⏳ กำลังรอจัดเตรียมยา</b>
          <span>ห้องยารับเอกสารของคุณแล้ว{{ ticket.docReceivedAt ? ' เมื่อ ' + new Date(ticket.docReceivedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.' : '' }} กำลังจัดเตรียมยา กรุณารอเรียกคิว</span>
        </p>
        <p v-else-if="ticket.docReceivedAt && ticket.status === 'waiting' && sh('pharmacy')" class="muted doc" :style="oi('notices')">📄 ห้องยารับเอกสารแล้ว {{ new Date(ticket.docReceivedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) }} น.</p>

        <p v-if="ticket.requestedDoctorName && sh('doctor')" class="muted doc" :style="oi('doctor')">👨‍⚕️ แพทย์ที่เลือก: {{ ticket.requestedDoctorName }}</p>

        <!-- the moment the patient needs one thing: WHERE to go. The room is as big as the number; floor and zone under it -->
        <div v-if="ticket.status === 'called' || ticket.status === 'serving'" class="callout go" role="status" :style="oi('status')">
          <div class="big">{{ ticket.status === 'serving' ? 'กำลังรับบริการ' : 'ถึงคิวของคุณแล้ว' }}</div>
          <div class="go-label">{{ ticket.status === 'serving' ? 'ที่' : 'กรุณาไปที่' }}</div>
          <div class="go-room"><span v-for="(p, i) in roomParts(ticket.counterLabel || ticket.counter, ticket.departmentName)" :key="i">{{ p }}</span></div>
          <div v-if="ticket.floor || ticket.counterGroup" class="go-where">{{ [ticket.floor, ticket.counterGroup].filter(Boolean).join(' · ') }}</div>
          <div v-if="ticket.doctorName && sh('doctor')" class="go-doc">{{ ticket.doctorName }}</div>
        </div>

        <template v-else-if="ticket.status === 'waiting'">
          <div class="stats" :style="oi('status')">
            <div v-if="sh('wait')" class="stat"><small class="muted">เวลารอโดยประมาณ</small><b>{{ noRoomOpen ? 'ยังไม่ทราบ' : waitText }}</b><small v-if="etaText" class="muted">ถึงคิวราว {{ etaText }} น.</small></div>
          </div>
          <div v-if="sh('advice')" class="advice" :class="advice.tone" :style="oi('status')">
            <span class="a-icon">{{ advice.icon }}</span>
            <div><b>{{ advice.title }}</b><span>{{ advice.text }}</span></div>
          </div>
        </template>

        <div v-else class="callout muted" :style="oi('status')">{{ ticket.status === 'done' ? 'ขอบคุณที่ใช้บริการ' : 'คิวนี้ไม่ได้ใช้งานแล้ว' }}</div>

        <p v-if="nextStep && sh('next')" class="next" :style="oi('next')">
          <span class="muted">{{ ticket.status === 'waiting' ? `หลังเสร็จที่${ticket.steps[ticket.stepIndex]?.name || 'ขั้นตอนนี้'} จะไปต่อที่` : 'เสร็จแล้ว ไปต่อที่' }}</span>
          <b><span class="n-icon" aria-hidden="true">{{ nextStep.icon }}</span> {{ nextStep.name }}</b>
        </p>
        <ol v-if="sh('steps')" class="steps" :style="{ '--n': ticket.steps.length, ...oi('steps') }">
          <li v-for="s in ticket.steps" :key="s.id" :class="s.state">
            <span class="dot">{{ s.state === 'done' ? '✓' : '' }}</span>
            <span class="s-icon">{{ s.icon }}</span>
            <span class="s-name">{{ s.name }}</span>
            <span v-if="s.calledAt" class="s-time mono">เรียก {{ fmtTime(s.calledAt) }}</span>
            <span v-if="s.counterLabel && s.calledAt" class="s-room">{{ s.counterLabel }}</span>
          </li>
        </ol>

        <div class="foot muted" style="order: 99">
          <span>รับบัตรเมื่อ {{ fmtTime(ticket.createdAt) }}</span>
          <span class="mono">#{{ ticket.code }}</span>
        </div>
      </section>
      <!-- the rooms of the zone: only while waiting with a room open (no room open is said once, by the advice box; once called, the room is the page) -->
      <div class="below">
      <section v-if="sh('board') && board && board.rooms.length && board.open > 0 && ticket.status === 'waiting'" class="board glass" :style="{ '--c': ticket.color, ...oi('board') }">
        <div class="b-head">
          <b>{{ ticket.departmentName }} ตอนนี้</b>
          <span class="muted">เปิด {{ board.open }} {{ inBoard.unit }}</span>
        </div>
        <ul v-if="openRooms.length" class="rooms">
          <li v-for="r in openRooms" :key="r.floor + r.label" :class="{ mine: isMine(r), idle: !r.number }">
            <span class="r-name">{{ r.label }}<small v-if="r.floor" class="muted"> · {{ r.floor }}</small></span>
            <span class="r-num mono">{{ r.number || 'ว่าง' }}</span>
            <small class="r-state">{{ isMine(r) ? 'คิวของคุณ' : r.number ? inBoard.busy : 'รอเรียกคิวถัดไป' }}</small>
          </li>
        </ul>
        <p v-else class="muted b-empty">ยังไม่มีห้องที่เปิดเรียกคิว</p>
        <p class="b-foot muted">{{ inBoard.average }}คนละประมาณ {{ board.avgMinutes }} นาที</p>
      </section>
      <section v-if="canRate && sh('rate')" class="rate glass" aria-labelledby="rate-h" :style="oi('rate')">
        <b id="rate-h">{{ rated ? 'ขอบคุณสำหรับคะแนนครับ/ค่ะ' : 'ชำระเงินเรียบร้อยแล้ว ให้คะแนนการบริการวันนี้' }}</b>
        <div class="stars" role="radiogroup" aria-label="ให้คะแนน 1 ถึง 5 ดาว" @mouseleave="hoverStar = 0">
          <button v-for="n in 5" :key="n" type="button" class="star" role="radio" :aria-checked="rated === n" :aria-label="`${n} ดาว ${STAR_WORDS[n]}`"
            :class="{ on: n <= (hoverStar || rated) }" :disabled="rateBusy" @mouseenter="hoverStar = n" @focus="hoverStar = n" @blur="hoverStar = 0" @click="giveStars(n)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z" /></svg>
          </button>
        </div>
        <small class="r-word" aria-live="polite">{{ STAR_WORDS[hoverStar || rated] || 'แตะดาวเพื่อให้คะแนน' }}</small>
        <small v-if="rated" class="muted">เปลี่ยนคะแนนได้ โดยแตะดาวใหม่</small>
        <p v-if="rateErr" class="err">{{ rateErr }}</p>
        <div v-if="sh('suggest') && rated && (items.length || sh('comment'))" class="suggest">
          <small class="muted">{{ rated >= 4 ? 'ประทับใจเรื่องอะไร' : 'อยากให้ปรับปรุงเรื่องอะไร' }} (แตะเลือกได้หลายข้อ)</small>
          <div class="tp"><label v-for="it in items" :key="it.id" class="tick" :class="{ on: topics.includes(it.id) }"><input type="checkbox" :checked="topics.includes(it.id)" @change="toggleTopic(it.id)" /> {{ it.text }}</label></div>
          <textarea v-if="sh('comment')" class="input" v-model="comment" rows="3" maxlength="300" placeholder="ข้อเสนอแนะ (ไม่ต้องใส่ชื่อ เบอร์โทร หรือ HN)" @input="sugDone = false"></textarea>
          <button class="btn primary" type="button" :disabled="sugBusy || (!comment.trim() && !topics.length)" @click="sendSuggest">ส่งข้อเสนอแนะ</button>
          <small v-if="sugDone" class="ok">✔ ขอบคุณสำหรับข้อเสนอแนะ</small>
          <small v-if="sugErr" class="err">{{ sugErr }}</small>
        </div>
      </section>
      <section v-if="ticket && ticket.status === 'waiting' && sh('alerts')" class="alerts glass" :style="oi('alerts')">
        <b>🔔 แจ้งเตือนเมื่อใกล้ถึงคิว</b>
        <p v-if="pushState === 'on'" class="ok">เปิดแจ้งเตือนแล้ว เครื่องนี้จะเด้งเตือนแม้พับหน้าจอ <button class="link" @click="disablePush">ปิด</button></p>
        <p v-else-if="pushState === 'ios-install'" class="muted">บน iPhone ต้อง "เพิ่มลงหน้าจอโฮม" ก่อน: กดปุ่มแชร์ ⬆︎ ของ Safari แล้วเลือก "เพิ่มไปยังหน้าจอโฮม" จากนั้นเปิดจากไอคอน Qdee แล้วกดเปิดแจ้งเตือน</p>
        <p v-else-if="pushState === 'unsupported'" class="muted">เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือนตอนพับหน้าจอ เปิดหน้านี้ค้างไว้ได้ ระบบจะไม่ให้จอดับและมีเสียงเตือน</p>
        <p v-else-if="pushState === 'denied'" class="muted">การแจ้งเตือนของเว็บนี้ถูกปิดไว้ในเบราว์เซอร์ เปิดได้ที่การตั้งค่าเว็บไซต์ (ไอคอนแม่กุญแจข้างที่อยู่เว็บ)</p>
        <button v-else class="btn primary" @click="enablePush">🔔 เปิดแจ้งเตือน (ใช้ได้แม้พับหน้าจอ)</button>
        <p v-if="pushMsg" class="err">{{ pushMsg }}</p>
        <label class="opt"><input type="checkbox" v-model="voiceOn" @change="saveOpts(); unlockVoice()" /> 🔊 เสียงพูด "ใกล้ถึงคิว / ถึงคิวแล้ว" (เมื่อเปิดหน้านี้ไว้)</label>
        <label class="opt"><input type="checkbox" v-model="keepAwake" @change="saveOpts()" /> 📱 ไม่ให้หน้าจอดับระหว่างรอ</label>
      </section>
      </div>
      <div class="row">
        <button class="btn ghost" @click="forget">ติดตามคิวอื่น</button>
      </div>
      <p class="muted hint">หน้านี้อัปเดตอัตโนมัติแบบเรียลไทม์ เปิดทิ้งไว้ได้เลย ระบบจะสั่นและส่งเสียงเมื่อใกล้ถึงคิว</p>
    </template>

    <template v-else>
      <section class="glass card">
        <h2>ติดตามคิวของคุณ</h2>
        <p class="muted">สแกน QR บนบัตรคิว หรือกรอกรหัส 6 ตัวบนบัตร ถ้าไม่มีบัตรคิว กรอก HN หรือเลขบัตรประชาชนได้เลย</p>
        <form class="searchform" @submit.prevent="search">
          <template v-if="hospitals.length > 1">
            <input v-if="hospitals.length > 8" class="input" v-model="hospFilter" placeholder="ค้นหาชื่อโรงพยาบาล" />
            <select class="input" v-model="pick" required>
              <option value="" disabled>เลือกโรงพยาบาล</option>
              <option v-for="h in shownHospitals" :key="h.code" :value="h.code">{{ h.name }}</option>
            </select>
          </template>
          <label class="q-label" for="track-q">รหัสบนบัตร / HN / เลขบัตรประชาชน</label>
          <input id="track-q" class="input mono q-input" v-model="input" autocomplete="off" inputmode="text" placeholder="เช่น 5F123F" style="text-transform:uppercase" />
          <small class="muted q-eg">ตัวอย่าง: 5F123F · 6097/69 · 1234567890123</small>
          <button class="btn primary q-btn" :disabled="looking">{{ looking ? 'กำลังค้นหา…' : 'ค้นหา' }}</button>
        </form>
        <div v-if="foundList.length" class="found">
          <p class="muted">วันนี้มี {{ foundList.length }} คิว เลือกคิวที่ต้องการติดตาม</p>
          <button v-for="t in foundList" :key="t.code" type="button" class="found-row" @click="pickFound(t)">
            <b class="mono">{{ t.number }}</b><span>{{ t.departmentName }}</span><span class="muted">{{ STATUS[t.status]?.label || t.status }}</span>
          </button>
        </div>
      </section>

    </template>
    <p v-if="err && !offline" class="err">{{ err }}</p>
  </main>
</template>

<style scoped>
/* the department colour as TEXT: mixed with the theme's text colour, so it stays readable (4.5:1 or more) on every theme the admin may pick; fills and borders keep the pure colour */
.card, .board { --c-text: color-mix(in srgb, var(--c) 40%, var(--text)); }
.changed { display: flex; flex-direction: column; gap: 2px; text-align: center; padding: 12px 14px; border-radius: 12px; border: 1px solid color-mix(in srgb, var(--warn) 50%, transparent); background: color-mix(in srgb, var(--warn) 10%, transparent); font-size: 16px; line-height: 1.6; }
.changed b { color: var(--warn); }
.hosp { font-size: 15px; color: var(--muted); margin: 0 0 6px; }
.searchform { display: flex; flex-direction: column; gap: 10px; }
/* what to type is a visible label above the box (a placeholder is cut off on a phone and disappears on typing); the button takes the full width below */
.q-label { font-size: 15px; font-weight: 600; margin-bottom: -4px; }
.q-input { font-size: 18px; letter-spacing: .04em; }
.q-input::placeholder { font-family: inherit; letter-spacing: 0; text-transform: none; }
.q-eg { font-size: 15px; margin-top: -4px; }
.q-btn { font-size: 16px; padding: 13px 18px; }
.found { display: flex; flex-direction: column; gap: 8px; }
.found-row { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: center; text-align: left; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line-strong); background: var(--tint); color: var(--text); font: inherit; cursor: pointer; }
.found-row b { font-size: 20px; }

.install { padding: 14px 16px; border-radius: 16px; display: flex; flex-direction: column; gap: 8px; font-size: 16px; line-height: 1.6; border: 1px solid var(--line-strong); }
.install ol { margin: 0; padding-left: 20px; line-height: 1.7; color: var(--muted); }
.install .warn { margin: 0; color: var(--warn); line-height: 1.5; }
.install .link { align-self: flex-start; background: none; border: 0; color: var(--accent); cursor: pointer; text-decoration: underline; font: inherit; min-height: 44px; padding: 8px 2px; }
.alerts { margin: 12px 0; padding: 14px 16px; border-radius: 16px; display: flex; flex-direction: column; gap: 6px; font-size: 16px; }
.alerts p { margin: 0; line-height: 1.6; } .alerts .ok { color: var(--ok); }
.alerts .opt { display: flex; align-items: center; gap: 12px; min-height: 48px; color: var(--text); font-size: 16px; line-height: 1.45; cursor: pointer; }
.alerts .opt input { width: 24px; height: 24px; flex: none; margin: 0; }
.alerts .link { background: none; border: 0; color: var(--accent); cursor: pointer; text-decoration: underline; font: inherit; min-height: 44px; padding: 8px 10px; }
.offline { margin: 0 0 12px; padding: 10px 14px; border-radius: 12px; background: color-mix(in srgb, var(--warn) 12%, transparent); border: 1px solid color-mix(in srgb, var(--warn) 45%, transparent); color: var(--warn); font-size: 16px; line-height: 1.6; }
.narrow { max-width: 520px; display: flex; flex-direction: column; gap: 16px; }
.card { padding: 24px; display: flex; flex-direction: column; gap: 14px; }
.below { display: flex; flex-direction: column; gap: 14px; }
.tick { display: flex; gap: 10px; align-items: center; min-height: 44px; padding: 6px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--tint); cursor: pointer; font-size: 15px; }
.tick input { width: 20px; height: 20px; flex: none; }
.tick.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.card h2 { font-size: 22px; }
.card p { margin: 0; }
.head { display: flex; justify-content: space-between; align-items: center; }
.hero { margin: 2px 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 20px 16px 18px; }
.hero small { font-size: 15px; font-weight: 600; color: var(--muted); }
.num { font-family: var(--display); font-size: clamp(56px, 18vw, 76px); font-weight: 700; line-height: 1.05; margin: 2px 0 0; letter-spacing: 0; color: var(--accent); }
.ahead { margin: 6px 0 0; font-size: 19px; font-weight: 600; }
.ahead b { font-family: var(--display); font-size: 28px; }
.hero.go { background: var(--signal); color: var(--on-signal); border-color: var(--signal); }
.hero.go small, .hero.go .num { color: var(--on-signal); }
.hero.go .num { font-size: clamp(44px, 13vw, 56px); }
.called .hero.go { animation: beat 1.6s ease-in-out infinite; }
@keyframes beat { 50% { transform: scale(1.02); } }
.stats { display: grid; grid-template-columns: 1fr; gap: 10px; }
.stat { display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border-radius: 12px; background: var(--tint); min-width: 0; }
.stat b { font-size: 26px; line-height: 1.2; }
.stat small { font-size: 16px; }
.advice { display: flex; gap: 12px; align-items: flex-start; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line-strong); font-size: 16px; line-height: 1.6; }
.advice > div { display: flex; flex-direction: column; gap: 2px; }
.advice b { font-size: 18px; }
.advice .a-icon { font-size: 22px; line-height: 1.2; }
.advice.free { background: color-mix(in srgb, var(--ok) 9%, transparent); border-color: color-mix(in srgb, var(--ok) 40%, transparent); }
.advice.free b { color: var(--ok); }
.advice.near { background: color-mix(in srgb, var(--warn) 10%, transparent); border-color: color-mix(in srgb, var(--warn) 50%, transparent); }
.advice.near b { color: var(--warn); }
.advice.soon, .advice.info { background: var(--tint); }
.rate { padding: 16px; border-radius: 16px; display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center; }
.rate > b { font-size: 17px; }
.suggest { width: 100%; display: flex; flex-direction: column; gap: 8px; margin-top: 8px; text-align: left; }
.suggest .tp { display: flex; flex-direction: column; gap: 6px; }
.suggest .chip { font: inherit; font-size: 14px; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--line-strong); background: transparent; color: var(--text); cursor: pointer; }
.suggest .chip.on { background: var(--accent); border-color: var(--accent); color: var(--on-accent, #fff); }
.suggest textarea { width: 100%; resize: vertical; font: inherit; }
.stars { display: flex; gap: 4px; }
.star { width: 52px; height: 52px; padding: 6px; border: 0; background: none; cursor: pointer; border-radius: 12px; color: var(--line-strong); transition: transform .12s, color .12s; }
.star svg { width: 100%; height: 100%; fill: currentColor; }
.star.on { color: #f5a524; }
.star:active { transform: scale(.9); }
.star:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.r-word { font-size: 15px; font-weight: 600; min-height: 1.4em; }
@media (prefers-reduced-motion: reduce) { .star { transition: none; } }
.board { padding: 16px; border-radius: 16px; display: flex; flex-direction: column; gap: 12px; }
.b-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.b-head b { font-size: 17px; }
.b-head span { font-size: 15px; }
.rooms { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
.rooms li { display: flex; flex-direction: column; gap: 2px; padding: 10px 12px; border-radius: 12px; background: var(--tint); border: 1px solid var(--line); min-width: 0; }
.rooms .r-name { font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rooms .r-num { font-size: 24px; font-weight: 700; color: var(--c-text); }
.rooms .r-state { font-size: 15px; color: var(--muted); }
.rooms li.idle .r-num { font-size: 18px; color: var(--muted); font-weight: 500; }
.rooms li.mine { border: 2px solid var(--accent); background: var(--accent); color: var(--on-accent); } /* your room: filled with the hospital colour, no glow */
.rooms li.mine .r-state, .rooms li.mine .r-num, .rooms li.mine .muted { color: var(--on-accent); font-weight: 600; }
.b-empty { margin: 0; font-size: 16px; }
.b-foot { margin: 0; font-size: 15px; line-height: 1.6; }
.b-foot b { color: var(--text); }
@media (max-width: 380px) { .stats { grid-template-columns: 1fr; } }
.callout { text-align: center; padding: 14px; border-radius: 14px; background: color-mix(in srgb, var(--c) 12%, transparent); font-size: 18px; }
.callout .big { font-family: var(--display); font-size: 24px; font-weight: 700; color: var(--text); }
/* called: the room takes over, the ring steps back */
.callout.go { padding: 18px 14px 20px; border: 2px solid var(--accent); background: var(--panel); display: flex; flex-direction: column; align-items: center; gap: 2px; border-radius: 16px; }
.go-label { font-size: 16px; color: var(--muted); margin-top: 6px; }
.go-room { font-family: var(--display); font-size: clamp(36px, 12vw, 50px); font-weight: 700; line-height: 1.15; color: var(--text); overflow-wrap: anywhere; }
.go-room span { display: inline-block; max-width: 100%; }
.go-where { font-size: 18px; font-weight: 600; color: var(--muted); }
.go-doc { font-size: 16px; color: var(--muted); margin-top: 4px; }
.next { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: center; gap: 4px 8px; font-size: 16px; line-height: 1.6; text-align: center; }
.next b { font-size: 18px; }
.n-icon { font-size: 18px; }
/* ---- the admin's looks (B "clean" is the default above) ---- */
/* A: cream paper, the number in an organic shape, coral when it is your turn */
.look-cream .hero { background: var(--blob); color: var(--on-blob); border: 0; width: min(270px, 78vw); aspect-ratio: 1 / .9; margin: 2px auto; border-radius: 58% 42% 55% 45% / 52% 46% 54% 48%; }
.look-cream .hero small, .look-cream .hero .num { color: var(--on-blob); }
.look-cream .hero.go { background: var(--signal); width: min(210px, 60vw); border-radius: 45% 55% 50% 50% / 55% 48% 52% 45%; }
.look-cream .hero.go small, .look-cream .hero.go .num { color: var(--on-signal); }
.look-cream .callout.go { border: 2.5px solid var(--accent); border-radius: 24px; }
.look-cream .card, .look-cream .board, .look-cream .alerts { border-radius: 24px; }
/* C: the queue slip itself, perforated, with printer-style numbers */
.look-ticket .hero { position: relative; border: 0; border-radius: 12px; background: var(--panel); box-shadow: 0 2px 0 var(--line-strong); padding-bottom: 44px; }
.look-ticket .hero::after { content: ''; position: absolute; left: 14px; right: 14px; bottom: 30px; border-top: 2px dashed var(--line-strong); }
.look-ticket .hero::before { content: attr(data-stub); position: absolute; left: 16px; right: 16px; bottom: 8px; font-family: ui-monospace, 'Consolas', monospace; font-size: 13px; color: var(--muted); text-align: left; }
.look-ticket .num { font-family: ui-monospace, 'Consolas', var(--mono), monospace; letter-spacing: .04em; color: var(--accent); }
.look-ticket .hero small { color: var(--accent); letter-spacing: .06em; }
.look-ticket .hero.go { background: var(--signal); }
.look-ticket .hero.go small, .look-ticket .hero.go .num, .look-ticket .hero.go::before { color: var(--on-signal); }
.look-ticket .callout.go { border: 2px dashed var(--accent); border-radius: 12px; }
.look-ticket .card { border-radius: 14px; }
/* D: the hospital colour across the top of the card, the number large in white on it */
.look-band .card { padding-top: 0; overflow: hidden; }
.look-band .head { order: -2; margin: 0 -24px; padding: 14px 24px 0; background: var(--accent); color: var(--on-accent); }
.look-band .head .muted { color: var(--on-accent); opacity: .9; }
.look-band .head .chip { color: var(--on-accent); border-color: var(--on-accent); }
.look-band .hosp { order: -3; margin: 0 -24px; padding: 14px 24px 0; background: var(--accent); color: var(--on-accent); }
.look-band .hero { order: -1; margin: -14px -24px 0; border: 0; border-radius: 0 0 28px 28px; background: var(--accent); color: var(--on-accent); padding: 10px 16px 30px; }
.look-band .hero small, .look-band .hero .num, .look-band .hero .ahead, .look-band .hero .ahead b { color: var(--on-accent); }
.look-band .hero.go { background: #c2410c; }
.look-band .hero.go small, .look-band .hero.go .num { color: #ffffff; }
.look-band .head .chip { background: transparent; }

@supports not (color: color-mix(in srgb, red 50%, blue)) {
  .card, .board { --c-text: var(--text); }
  .offline { background: var(--tint); border-color: var(--warn); }
  .advice.free { background: var(--tint); border-color: var(--ok); }
  .advice.near { background: var(--tint); border-color: var(--warn); }
  .rooms li.mine { background: var(--tint); box-shadow: none; }
  .callout { background: var(--tint); }
}
@media (prefers-reduced-motion: reduce) { .called .hero.go { animation: none; } }
.steps { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); font-size: 15px; line-height: 1.4; color: var(--muted); text-align: center; }
.steps li { position: relative; min-width: 0; padding: 0 2px; overflow-wrap: anywhere; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.steps li::before { content: ''; position: absolute; top: 7px; left: -50%; width: 100%; height: 2px; background: var(--line); z-index: -1; }
.steps li:first-child::before { display: none; }
.steps .dot { width: 16px; height: 16px; border-radius: 50%; background: var(--panel-solid); border: 2px solid var(--line-strong); font-size: 10px; line-height: 12px; color: #04101c; }
.steps .s-icon { font-size: 18px; }
.steps .s-time { font-size: 14px; color: var(--accent); }
.steps .s-room { font-size: 14px; color: var(--muted); }
.steps li.done { color: var(--text); }
.steps li.done .dot { background: var(--c); border-color: var(--c); }
.steps li.done::before, .steps li.current::before { background: var(--c); }
.steps li.current { color: var(--text); font-weight: 600; }
.steps li.current .dot { border-color: var(--accent); background: var(--accent); width: 18px; height: 18px; }
.doc { text-align: center; }
.foot { display: flex; justify-content: space-between; gap: 10px; font-size: 15px; }
.row { display: flex; gap: 10px; }
.row > * { flex: 1; }
.hint { font-size: 16px; line-height: 1.6; text-align: center; margin: 0; }
.err { color: var(--danger); text-align: center; }
</style>
