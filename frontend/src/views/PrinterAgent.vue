<script setup>
import { ref, computed, watch, nextTick, watchEffect, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import QRCode from 'qrcode'
import { api, socket } from '../api.js'
import { appUrl, serverUrl } from '../config.js'
import SlipCustom from '../components/SlipCustom.vue'
import { guideSlip } from '../slipLayout.js'

// Runs on the PC beside the thermal printer: claims print jobs from the server and prints each slip.
// Open it in Chrome with --kiosk-printing (see kiosk/printer-kiosk.bat) so window.print() goes straight to the default printer.
const route = useRoute()
const id = route.params.id
const printer = ref(null)
const slip = ref(null)
const qr = ref('')
const log = ref([]) // newest first
// /printer/<id>?mini=1 (what printer-kiosk.bat opens): a small box in the corner of the screen that only says what is printing
const mini = new URLSearchParams(location.search).get('mini') === '1'
// the printer program that started this hidden station window says its version (tv) and the start of its file's hash (th): passed on to the server
const qs = new URLSearchParams(location.search)
const agentInfo = mini ? `?agent=1${/^[0-9.]{1,20}$/.test(qs.get('tv') || '') ? '&tv=' + qs.get('tv') : ''}${/^[0-9A-Fa-f]{8,64}$/.test(qs.get('th') || '') ? '&th=' + qs.get('th') : ''}` : ''
// ?role=guide: the second browser of the printer program: it prints the guide slips only, to the Windows printer GUIDE (the printer has its own guide printer)
const guideRole = qs.get('role') === 'guide'
const panel = new URLSearchParams(location.search).get('panel') === '1' // the control window opened from the tray icon: group, auto / by hand, queues to print; it never prints itself
const st = ref({ printer: { group: '', zone: '', auto: true, locked: false, kind: '' }, groups: [], zones: [], queues: [] })
const zonesOfGroup = computed(() => (st.value.zones || []).filter(z => !st.value.printer.group || !z.groups?.length || z.groups.includes(st.value.printer.group))) // the zones of the chosen group
async function loadStation () { try { st.value = await api.stationInfo(id) } catch { /* the page below shows the connection state */ } runFind() } // the search results follow too (a reprint shows as printed)
async function saveStation (patch) { try { await api.saveStation(id, patch); await loadStation(); note(patch.locked !== undefined ? (patch.locked ? 'ล็อกการตั้งค่าแล้ว' : 'ปลดล็อกแล้ว') : patch.zone !== undefined ? 'เลือกโซนแล้ว' : patch.group !== undefined ? 'เลือกกลุ่มแล้ว' : patch.auto ? 'พิมพ์อัตโนมัติ' : 'กดพิมพ์เอง') } catch (e) { note(e.message, false); await loadStation() } }
// issue a queue by hand at the print point (an appointment visit has no REG event): look it up in HIS by HN / VN, then issue it and the slip prints here at once
const mOpen = ref(false)
const mQ = ref('')
const mRows = ref(null)
const mMsg = ref('')
const mBusy = ref(false)
async function mFind () {
  const q = mQ.value.trim()
  if (q.replace(/\W/g, '').length < 3) { mMsg.value = 'พิมพ์ HN หรือ VN อย่างน้อย 3 ตัว'; return }
  mBusy.value = true; mMsg.value = ''
  try { mRows.value = (await api.stationHisFind(id, q)).rows; if (!mRows.value.length) mMsg.value = 'ไม่พบใบลงทะเบียนของวันนี้ใน HIS' } catch (e) { mMsg.value = '⚠ ' + e.message } finally { mBusy.value = false }
}
async function mIssue (r) {
  if (!confirm(`ออกคิวให้ HN ${r.hn} ${r.patientName || ''} (VN ${r.visitNum || '-'}) และพิมพ์บัตร?`)) return
  mBusy.value = true; mMsg.value = ''
  try { const x = await api.stationHisIssue(id, r.ocmNum); note(`ออกคิว ${x.number} แล้ว กำลังพิมพ์`); await mFind(); await loadStation() } catch (e) { mMsg.value = '⚠ ' + e.message } finally { mBusy.value = false }
}
async function printByHand (q) { try { await api.stationPrint(id, q.number); note(`สั่งพิมพ์ ${q.number} แล้ว`) } catch (e) { note(`พิมพ์ ${q.number} ไม่สำเร็จ: ${e.message}`, false) } }
// Which printer this PC is. The tray program on this PC listens on 127.0.0.1 (ports 47631-47634); the control window asks it to switch to another printer.
const AGENT_PORTS = [47631, 47632, 47633, 47634]
const agent = ref(null) // { port } when this PC's tray program answers for this printer
const printers = ref([])
async function findAgent () {
  for (const port of AGENT_PORTS) {
    try {
      const d = await (await fetch(`http://127.0.0.1:${port}/info`, { signal: AbortSignal.timeout(900) })).json()
      if (d?.agent === 'mediq-printer' && d.printer === id) { agent.value = { port }; printers.value = await api.printerList().catch(() => []); return }
    } catch { /* not this port */ }
  }
}
// What the Windows print queue is doing, from the tray program of this PC (null = no tray program: the page cannot check and trusts the hand-off)
let lastSpool = { at: 0, s: null } // the last answer, so a slip that starts right after poll() looked does not ask again
async function spool (maxAge = 0) {
  if (maxAge && lastSpool.s && Date.now() - lastSpool.at < maxAge) return lastSpool.s
  if (!agent.value) await findAgent()
  if (!agent.value) return null
  // a slow answer is not "no answer": Windows can take a few seconds to say how a printer is, so it is waited for and asked a second time before giving up
  for (let i = 0; i < 2; i++) {
    try {
      const s = await (await fetch(`http://127.0.0.1:${agent.value.port}/spool${guideRole ? '?printer=guide' : ''}`, { signal: AbortSignal.timeout(4000) })).json()
      lastSpool = { at: Date.now(), s }
      return s
    } catch { await new Promise(r => setTimeout(r, 400)) }
  }
  return null
}
// Before a slip is sent the printer must be ready. A printer that is not (or a tray program that did not answer) is asked again for a few seconds: one slow
// answer must not fail the slip, and the slips behind it wait their turn so the order stays.
async function ready () {
  let why = ''
  for (let i = 0; i < 4; i++) {
    const pre = await spool(i ? 0 : 1500)
    if (!agent.value) return // no tray program on this PC: nothing to ask
    if (pre && !pre.blocked) return
    why = pre ? `เครื่องพิมพ์ ${pre.printer} ไม่พร้อม (${pre.status})` : 'ติดต่อโปรแกรมพิมพ์ในเครื่องนี้ไม่ได้ จึงยังไม่พิมพ์ (กันงานไปออกเครื่องพิมพ์อื่น)'
    await new Promise(r => setTimeout(r, 2000))
  }
  throw new Error(why)
}
// After a slip is sent: wait until it has left the Windows queue. A stuck / errored job, a printer that is off or out of paper = not printed, so the next
// queue does not start and this one stays on the list to print again.
async function confirmPrinted () {
  const until = Date.now() + 30000
  while (Date.now() < until) {
    const s = await spool()
    if (!s) return // cannot check
    if (s.bad > 0) throw new Error('เครื่องพิมพ์มีปัญหา: ' + (s.badStatus || s.status))
    if (s.jobs === 0) return // out of the queue = printed
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error('เครื่องพิมพ์ยังไม่พิมพ์ภายใน 30 วินาที (ตรวจกระดาษ / สาย / เครื่องพิมพ์)')
}
async function switchPrinter (to) {
  if (!agent.value || !to || to === id) return
  try {
    const r = await fetch(`http://127.0.0.1:${agent.value.port}/switch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ printer: to }) })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) { note(d.error || 'เปลี่ยนเครื่องพิมพ์ไม่ได้', false); return }
    note('เปลี่ยนเครื่องพิมพ์แล้ว'); setTimeout(() => { location.href = location.pathname.replace(/[^/]+$/, encodeURIComponent(to)) + '?panel=1' }, 600)
  } catch { note('ติดต่อโปรแกรมพิมพ์ของเครื่องนี้ไม่ได้', false) }
}
// leave the printing program of this PC (the tray program stops the printing browser and this window too)
async function quitStation () {
  if (!agent.value) return
  if (!confirm('ออกจากโปรแกรมพิมพ์ในเครื่องนี้?\nบัตรคิวจะไม่ออกจนกว่าจะเปิดโปรแกรมพิมพ์ใหม่ (ไอคอน Qdee Printer)')) return
  try { await fetch(`http://127.0.0.1:${agent.value.port}/exit`, { method: 'POST' }) } catch { /* it may already be gone */ }
  setTimeout(() => window.close(), 400)
}
// the list is what still has to be printed (a queue leaves it when its slip has really come out); a search finds any queue of today, printed or not, to print it again
const search = ref('')
const toPrint = computed(() => (st.value.queues || []).filter(q => !q.printedAt))
// a search (a queue number, or an HN typed as HN/year) is answered by the server: it looks through every queue of today, not only the ones listed here
const found = ref(null) // null = no answer yet (the list on hand is filtered meanwhile)
const findNotes = ref([]) // a VN the HIS has but that has no queue: why
let findTimer
async function runFind () {
  const t = search.value.trim()
  if (!t) { found.value = null; findNotes.value = []; return }
  try { const r = await api.stationFind(id, t); if (search.value.trim() === t) { found.value = r.found || []; findNotes.value = r.notes || [] } } catch { /* keeps what is shown */ }
}
watch(search, () => { clearTimeout(findTimer); if (!search.value.trim()) { found.value = null; findNotes.value = []; return } findTimer = setTimeout(runFind, 250) })
const queueList = computed(() => { const t = search.value.trim().toLowerCase(); return t ? (found.value ?? (st.value.queues || []).filter(q => q.number.toLowerCase().includes(t))) : toPrint.value })
const timeOf = (ms) => new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false })
const printingNow = ref('') // the queue number being printed now
// a new version of this page (an update on the server) is loaded by start.js, but never in the middle of a slip
let printingSlips = 0
window.__qdeeBusy = () => printingSlips > 0 || !!printingNow.value
const lastDone = ref(null) // { number, at } the last slip that went out
const online = ref(socket.connected)
const err = ref('')
const blocked = ref('') // the Windows printer's state while it cannot print ('' = fine or not known)
// the window's title says what the station is doing: the tray program on the PC reads it for its icon's tooltip and its "printing A6" pop-up
watchEffect(() => {
  const name = (printer.value?.name || id) + (guideRole ? ' (ใบนำทาง)' : '')
  if (panel) { document.title = `ควบคุมเครื่องพิมพ์ — ${name}`; return }
  document.title = printingNow.value ? `กำลังพิมพ์ ${printingNow.value} · ${name}` : err.value ? `⚠ เชื่อมต่อไม่ได้ · ${name}` : blocked.value ? `⚠ เครื่องพิมพ์ไม่พร้อม (${blocked.value}) · ${name}` : printer.value && !printer.value.enabled ? `ปิดใช้งานอยู่ · ${name}` : !online.value ? `ขาดการเชื่อมต่อ · ${name}` : `พร้อมพิมพ์ · ${name}${lastDone.value ? ' · ล่าสุด ' + lastDone.value.number : ''}`
})
const org = ref({ th: '', en: '' }) // the hospital's name for the top of the slip (set at "สื่อบนจอ"), Thai and English
let timer
const handled = new Set()
let chain = Promise.resolve() // slips are printed one after another

const stamp = () => new Date().toLocaleTimeString('th-TH', { hour12: false })
const note = (text, ok = true) => { log.value = [{ at: stamp(), text, ok }, ...log.value].slice(0, 12) }

// The slip is laid out in one of two ways: tall (72 mm wide, one column: for a roll) or wide (100 mm wide, number on the left and the QR code on the right:
// for squarer paper). For this printer's paper (width x height in mm, set on the printers page) both are measured, scaled to fit the page, and the one that
// ends up bigger is printed, so the slip fills the paper (e.g. 50 x 50, 80 x 80 or 120 x 120 mm). A roll (height 0) always uses the tall one.
const MARGIN = 2 // mm
// What is being printed now: the queue slip (the printer's own layout and paper) or the guide slip ("ใบนำทาง": its own layout and paper, set per printer;
// one never saved is the hospital's one on an 80 mm roll). Everything below that lays out the slip reads pp, so the guide is laid out like any slip.
const asGuide = ref(false)
const pp = computed(() => (asGuide.value && printer.value
  ? { ...printer.value, slip: { ...(printer.value.guide || guideSlip()), on: true, free: true }, paperW: printer.value.guideW || 80, paperH: printer.value.guideH || 0, perSheet: 1 }
  : printer.value))
// a layout the staff arranged for this printer (set at "เครื่องพิมพ์บัตรคิว"): drawn as set, at the paper's own width, instead of choosing between the two built-in ones
const customOn = computed(() => pp.value?.slip?.on === true)
const customWidth = computed(() => Math.min(Math.max(Number(pp.value?.paperW) || 80, 30), 300) - 2 * MARGIN)
const freeOn = computed(() => customOn.value && pp.value?.slip?.free === true) // blocks placed by hand: the sheet is the printable area, as set in the editor
const freeHeight = computed(() => Number(pp.value?.paperH) > 0 ? Number(pp.value.paperH) - 2 * MARGIN - 1.5 : 0)
// two slips on one sheet (set per printer): side by side on a sheet wider than tall, otherwise one above the other
const perSheet = computed(() => pp.value?.perSheet === 2 ? 2 : 1)
const sideBySide = computed(() => perSheet.value === 2 && Number(pp.value?.paperH) > 0 && Number(pp.value?.paperW) > Number(pp.value?.paperH))
const GAP = 4 // mm between the two slips
const LAYOUTS = [{ wide: false, base: 72 }, { wide: true, base: 100 }, { wide: true, base: 90 }, { wide: true, base: 80 }] // a narrower wide slip comes out bigger when the paper is short
// does any part of the slip go beyond its left or right edge (text wider than its column)?
function spills (el) {
  const box = el.getBoundingClientRect()
  for (const c of el.querySelectorAll('*')) {
    const r = c.getBoundingClientRect()
    if (r.width && (r.left < box.left - 1 || r.right > box.right + 1)) return true
    if (c.scrollWidth > c.clientWidth + 1 && c.clientWidth) return true // text wider than its own box
  }
  return false
}
function fitToPaper () {
  const trial = new URLSearchParams(location.search).get('test') === 'print' ? (new URLSearchParams(location.search).get('paper') || '').split('x').map(Number) : [] // ?test=print&paper=120x120 tries a size without saving it
  const w = Math.min(Math.max(trial[0] || Number(pp.value?.paperW) || 80, 30), 300)
  const h = trial.length === 2 ? (trial[1] > 0 ? trial[1] : 0) : Number(pp.value?.paperH) > 0 ? Number(pp.value.paperH) : 0
  let st = document.getElementById('paper-size')
  if (!st) { st = document.createElement('style'); st.id = 'paper-size'; document.head.appendChild(st) }
  const el = document.querySelector('.slip')
  if (!el) return
  const n = perSheet.value
  const side = n === 2 && h > 0 && w > h
  const availW = side ? (w - 2 * MARGIN - GAP - 3) / 2 : w - 2 * MARGIN // the width one slip may take
  const availH = h > 0 ? (n === 2 && !side ? (h - 2 * MARGIN - 1.5 - GAP - 3) / 2 : h - 2 * MARGIN - 1.5) : 0 // the height one slip may take
  let best = null
  const tried = [] // what was measured, kept on the element (data-fit) so a layout can be checked later
  for (const L of (customOn.value ? [{ wide: false, base: customWidth.value }] : h ? LAYOUTS : LAYOUTS.slice(0, 1))) {
    el.classList.toggle('wide', L.wide)
    el.style.cssText = `display:${L.wide ? 'grid' : 'block'};position:absolute;visibility:hidden;width:${L.base}mm;zoom:1` // measure it at its natural size
    if (!customOn.value && spills(el)) { tried.push(`${L.wide ? 'wide' : 'tall'}${L.base}:spills`); continue } // something in it sticks out of the sides of this layout
    const naturalMm = Math.max(el.offsetHeight, el.scrollHeight) / (96 / 25.4) // scrollHeight: blocks placed by hand do not give the slip a height of their own
    let scale = availW / L.base
    if (h && naturalMm > 0) scale = Math.min(scale, availH / naturalMm)
    tried.push(`${L.wide ? 'wide' : 'tall'}${L.base}:x${scale.toFixed(2)}`)
    if (!best || scale > best.scale) best = { ...L, scale, naturalMm }
  }
  if (!best) best = { ...(customOn.value ? { wide: false, base: customWidth.value } : LAYOUTS[0]), scale: customOn.value ? 1 : availW / LAYOUTS[0].base, naturalMm: 0 } // nothing measured as fitting: the plain tall one
  el.classList.toggle('wide', best.wide)
  el.style.cssText = `display:${best.wide ? 'grid' : 'block'};position:absolute;visibility:hidden;width:${best.base}mm;zoom:1`
  best.naturalMm = best.naturalMm || Math.max(el.offsetHeight, el.scrollHeight) / (96 / 25.4)
  for (const s of document.querySelectorAll('.slip')) { // every slip on the sheet gets the same size
    s.classList.toggle('wide', best.wide)
    s.style.cssText = `width:${best.base}mm;${freeOn.value ? `height:${best.naturalMm.toFixed(2)}mm;` : ''}zoom:${best.scale.toFixed(3)}` // the width of the layout chosen, or the print style would give it its default one
  }
  el.dataset.fit = tried.join(' ')
  const pageH = h || Math.ceil((best.naturalMm * best.scale) * (n === 2 ? 2 : 1) + (n === 2 ? GAP : 0) + 2 * MARGIN + 2) // a roll: as long as the slips
  // fixed paper: the slip sits in the middle of the page
  st.textContent = `@page { size: ${w}mm ${pageH}mm; margin: 0; } @media print { ${h ? `html, body { max-height: ${pageH - 0.6}mm !important; overflow: hidden !important; }` : ''} .sheet { display: flex !important; flex-direction: ${side ? 'row' : 'column'}; align-items: center; justify-content: center; gap: ${GAP}mm; } .sheet > :nth-child(2) { ${side ? 'border-left' : 'border-top'}: 1px dashed #888; ${side ? 'padding-left' : 'padding-top'}: ${GAP / 2}mm; } body { padding: ${MARGIN}mm !important; box-sizing: border-box; ${h ? `display: flex !important; justify-content: center; align-items: center; height: ${pageH - 0.6}mm !important;` : ''} } }`
}

// asked once a minute (not for every slip and every copy): the hospital code of the link (the online site tells hospitals apart by it) and the names of zones / groups
let known = { at: 0, hosp: '', routing: null }
async function lookups () {
  if (Date.now() - known.at > 60000) {
    const [h, r] = await Promise.all([api.hospital().catch(() => ({ code: '' })), api.queueRouting().catch(() => null)])
    known = { at: Date.now(), hosp: h.code || '', routing: r }
  }
  return known
}
// the slip is drawn once and printed `copies` times
async function printSlip (data, copies = 1, only = '') {
  // slipMode (per printer): 'queue' = the queue slip only, 'guide' = the guide slip only, 'both' = one guide slip first, then the queue slip(s)
  // (copies and two-per-sheet apply to the queue slip). A guide is printed only for a queue that has a patient (an HN, i.e. from the HIS): a queue from
  // the kiosk gets its queue slip whatever the mode.
  const mode = only === 'guide' ? 'guide' : only === 'queue' ? 'queue' : printer.value?.slipMode || 'queue' // a job made for a zone's own guide / queue printer says which slip it is
  const guide = mode !== 'queue' && !!data.hn
  printingSlips++
  try {
    if (guide) await printOne(data, 1, true)
    if (guide && mode !== 'guide') await settle() // the guide must be out of the browser before the page turns into the queue slip
    if (!(guide && mode === 'guide')) await printOne(data, copies, false)
  } finally { printingSlips-- }
}
// One slip after another: with --kiosk-printing window.print() hands the page over and returns while the browser is still rendering it for the printer.
// A second print sent then (another copy, or the queue slip after the guide, which also changes the page) came out as a blank slip. So each print waits
// for the browser's "afterprint", then for the Windows queue to empty (the tray program says so; without it, a fixed pause) before the next one starts.
const afterPrint = () => new Promise(resolve => {
  const done = () => { clearTimeout(t); window.removeEventListener('afterprint', done); resolve() }
  const t = setTimeout(done, 4000)
  window.addEventListener('afterprint', done)
})
async function settle () {
  if (agent.value) { await confirmPrinted(); await new Promise(r => setTimeout(r, 300)); return }
  await new Promise(r => setTimeout(r, 1500))
}
// the new slip is drawn before it is printed. The printing browser of a station is hidden, and a hidden page gets no animation frames at all, so a timer
// ends the wait too (waiting for a frame alone hung there: nothing was printed).
const painted = () => new Promise(r => {
  let done = false
  const end = () => { if (!done) { done = true; r() } }
  setTimeout(end, 300)
  try { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(end, 150))) } catch { /* no frames: the timer ends it */ }
})
async function printOne (data, copies, isGuide) {
  asGuide.value = isGuide
  slip.value = data
  const { hosp } = await lookups()
  qr.value = data.code ? await QRCode.toDataURL(appUrl('patient', `/track/${hosp ? hosp + '/' : ''}${data.code}`), { margin: 0, width: 200 }) : '' // a guide slip with no queue has no tracking link
  await nextTick()
  await new Promise(r => setTimeout(r, 120)) // let the QR image paint
  fitToPaper()
  await painted()
  for (let c = 0; c < copies; c++) {
    const after = afterPrint()
    window.print()
    await after
    if (c < copies - 1) { await settle(); await painted() }
  }
}

// a guide slip from a guide-only HIS station: no queue number, so only the patient's part of the slip (the label the server sends) is filled
async function printGuideOnly (job) {
  const l = job.label || {}
  const now = new Date(job.createdAt || Date.now())
  printingSlips++
  try {
    await printOne({
      number: '', where: '', code: '', route: '', current: '', first: false, ahead: 0, wait: 0,
      hn: l.hn || '', name: l.name || '', fullName: l.fullName || '', ins: l.ins || '', age: l.age || '', birth: l.birth || '', hnRaw: l.hnRaw || '', idNo: l.idNo || '',
      flags: l.flags || {}, dept: l.dept || '', doctor: l.doctor || '', zone: '', clinic: l.clinic || '', vn: l.vn || '', visits: '',
      time: now.toLocaleString('th-TH', { hour12: false }),
      date: now.toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      clock: now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }),
      reprint: false
    }, 1, true)
  } finally { printingSlips-- }
}
async function handle (job) {
  try { await api.claimPrintJob(id, job.id) } catch { return } // another agent took it
  printingNow.value = job.number
  try {
    await ready() // the printer must be ready before anything is sent
    if (job.guideOnly) { await printGuideOnly(job); await confirmPrinted(); await api.completePrintJob(id, job.id, { ok: true }); lastDone.value = { number: 'ใบนำทาง', at: stamp() }; note('พิมพ์ใบนำทาง (ไม่ออกคิว) แล้ว'); return }
    const t = await api.ticket(job.code)
    // the zone and patient group of a ticket (HIS tickets have them): printed under the number; names come from the public routing setup
    let where = ''
    let zoneName = ''
    if (t.zone || t.group) {
      const r = (await lookups()).routing
      zoneName = r?.zones.find(z => z.id === t.zone)?.name || t.zone || ''
      where = [r?.zones.find(z => z.id === t.zone)?.name || t.zone, r?.groups.find(g => g.id === t.group)?.name || t.group].filter(Boolean).join(' · ')
    }
    const copies = Math.min(Math.max(Number(job.reg ? printer.value?.copiesReg : printer.value?.copies) || 1, 1), 5) // set per printer on the printers page: registration queues and exam-room queues have their own number of slips
    await printSlip({
      number: t.number,
      where: [where, job.label?.changed].filter(Boolean).join(' · '), // a queue that replaced another says so
      hn: job.label?.hn || '',
      name: job.label?.name || '',
      code: t.code,
      route: t.steps.map(s => s.name).join(' → '),
      current: t.departmentName,
      first: t.stepIndex === 0 && t.status === 'waiting',
      ahead: t.position - 1,
      wait: t.estimatedWaitMinutes,
      time: new Date(t.createdAt).toLocaleString('th-TH', { hour12: false }),
      // a guide slip (fields set at "เครื่องพิมพ์บัตรคิว"): the server sends these only to a printer whose layout prints them
      fullName: job.label?.fullName || '',
      ins: job.label?.ins || '',
      age: job.label?.age || '',
      birth: job.label?.birth || '',
      hnRaw: job.label?.hnRaw || '',
      idNo: job.label?.idNo || '',
      flags: job.label?.flags || {},
      dept: job.label?.dept || '',
      doctor: job.label?.doctor || '',
      zone: zoneName,
      clinic: job.label?.clinic || '',
      vn: job.label?.vn || '',
      visits: job.label?.visits || '', // "2 Visit: ..." when one queue has more visits ('' = one)
      date: new Date(t.createdAt).toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      clock: new Date(t.createdAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }),
      reprint: job.reason === 'reprint'
    }, copies, guideRole ? 'guide' : job.only || '')
    await confirmPrinted()
    await api.completePrintJob(id, job.id, { ok: true })
    lastDone.value = { number: job.number, at: stamp() }
    note(`พิมพ์ ${job.number}${job.reason === 'reprint' ? ' (พิมพ์ซ้ำ)' : ''}${copies > 1 ? ` ${copies} ใบ` : ''} แล้ว`)
  } catch (e) {
    note(`พิมพ์ ${job.number} ไม่สำเร็จ: ${e.message}`, false)
    api.completePrintJob(id, job.id, { ok: false, error: e.message }).catch(() => {})
  } finally { printingNow.value = '' }
}

async function loadOrg () {
  try {
    const m = await api.media()
    const logo = m.logoUrl ? serverUrl(m.logoUrl) : ''
    if (logo) new Image().src = logo // loaded now, so it is there when a slip is printed
    org.value = { th: m.orgName || '', en: m.orgNameEn || '', logo }
  } catch { /* the slip falls back to the default heading */ }
}

async function poll () {
  try {
    const r = await api.printerPending(id, agentInfo + (guideRole ? (agentInfo ? '&' : '?') + 'role=guide' : ''))
    printer.value = r.printer
    err.value = ''
    // The Windows printer cannot print now (off / out of paper / door open): the new jobs are NOT taken, so none of them fails. They stay pending on the
    // server and are printed by the next poll once the printer is ready again (the server drops a job that has waited 10 minutes: a stale pile of slips).
    if (r.jobs.some(j => !handled.has(j.id)) || blocked.value) {
      const pre = await spool()
      const was = blocked.value
      blocked.value = pre?.blocked ? String(pre.status || 'ไม่พร้อม') : ''
      if (blocked.value && !was) note(`เครื่องพิมพ์ไม่พร้อม (${blocked.value}) งานรออยู่ จะพิมพ์ให้เองเมื่อเครื่องพร้อม`, false)
      if (!blocked.value && was) note('เครื่องพิมพ์พร้อมแล้ว กำลังพิมพ์งานที่รออยู่')
      if (blocked.value) return
    }
    for (const job of r.jobs) {
      if (handled.has(job.id)) continue
      handled.add(job.id)
      chain = chain.then(() => handle(job))
    }
  } catch (e) { err.value = e.message }
}

async function testPrint () {
  // a slip like a real one (zone, masked name, route, queue ahead) so the paper size can be judged; with made-up patient data, so a printer set to print the
  // guide slip prints that too (and its barcode can be tried with a scanner: HN 6655)
  const now = new Date()
  await printSlip({ number: 'A12', where: 'โซน A · ประกันสังคม', name: 'MISS YAxxx WAxxx', hn: '66 55', code: 'TEST00', route: 'ห้องตรวจ → การเงิน → ห้องยา', current: printer.value?.name || '', first: true, ahead: 3, wait: 10, time: now.toLocaleString('th-TH', { hour12: false }), reprint: false,
    fullName: 'นางทดสอบ ใบนำทาง', ins: 'ชำระเงินเอง', age: '63', birth: '01/01/2506', hnRaw: '66    55', clinic: 'คลินิกทดสอบ', vn: '123', idNo: '12XXXXXXX0123', dept: 'อายุรกรรมทั่วไป', doctor: 'นพ.ทดสอบ', zone: 'โซน A', visits: '2 Visit: คลินิกทดสอบ (VN 123), ตา (VN 124)', flags: { cku: 'CHECK', crn: '', vac: 'CHECK' }, date: now.toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' }), clock: now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }) })
  note('ทดสอบพิมพ์แล้ว')
}

const join = () => { online.value = true; socket.emit('printer:join', id); poll() }
const off = () => (online.value = false)

onMounted(() => {
  findAgent()
  document.documentElement.lang = 'th' // the station is Thai: no "translate this page?" pop-up
  const noTr = document.createElement('meta'); noTr.name = 'google'; noTr.content = 'notranslate'; document.head.appendChild(noTr)
  loadStation()
  const showPrinter = () => api.printerPending(id).then(r => { printer.value = r.printer; err.value = '' }).catch(e => { err.value = e.message }) // only the printer's name: a control window never takes print jobs
  if (panel) { showPrinter(); setInterval(() => { showPrinter(); loadStation() }, 4000); return } // a control window only shows and sets; the hidden station window does the printing
  loadOrg()
  socket.on('connect', join)
  socket.on('disconnect', off)
  socket.on('print:job', poll)
  if (socket.connected) join()
  if (new URLSearchParams(location.search).get('test') === 'print') poll().then(testPrint) // /printer/<id>?test=print prints the test slip once the page is ready
  timer = setInterval(() => { poll(); loadStation() }, 5000) // safety net if a socket message is missed
})
onUnmounted(() => {
  socket.off('connect', join); socket.off('disconnect', off); socket.off('print:job', poll)
  clearInterval(timer)
})
</script>

<template>
  <main class="agent" :class="{ 'is-mini': mini }">
    <div v-if="mini" class="mini">
      <span class="live-dot" :class="{ off: !online }"></span>
      <div class="mini-text">
        <b v-if="printingNow">🖨 กำลังพิมพ์ {{ printingNow }}</b>
        <b v-else-if="err" class="bad">⚠ เชื่อมต่อไม่ได้</b>
        <b v-else-if="blocked" class="bad">⚠ เครื่องพิมพ์ไม่พร้อม ({{ blocked }})</b>
        <b v-else-if="printer && !printer.enabled" class="bad">ปิดใช้งานอยู่</b>
        <b v-else-if="!online">ขาดการเชื่อมต่อ</b>
        <b v-else>พร้อมพิมพ์</b>
        <small class="muted">{{ printer?.name || id }}<template v-if="guideRole"> (ใบนำทาง)</template><template v-if="lastDone"> · ล่าสุด {{ lastDone.number }} {{ lastDone.at }}</template></small>
      </div>
    </div>
    <section v-else class="glass box">
      <div class="top">
        <div>
          <div class="mono brand"><b>Q</b>dee<em class="qdot">.</em> · เครื่องพิมพ์บัตรคิว</div>
          <h1>{{ printer?.name || id }}</h1>
          <p v-if="printer?.location" class="muted">{{ printer.location }}</p>
        </div>
        <span class="status"><span class="live-dot" :class="{ off: !online }"></span>{{ online ? 'พร้อมพิมพ์' : 'ขาดการเชื่อมต่อ' }}</span>
      </div>
      <p v-if="err" class="err">⚠ {{ err }}</p>
      <p v-else-if="blocked" class="err">⚠ เครื่องพิมพ์ไม่พร้อม ({{ blocked }}) ตรวจกระดาษ / สายไฟ / สาย USB งานที่ค้างจะพิมพ์ให้เองเมื่อเครื่องพร้อม (ภายใน 10 นาที)</p>
      <p v-else-if="printer && !printer.enabled" class="err">เครื่องพิมพ์นี้ถูกปิดใช้งานอยู่ ระบบจะไม่ส่งงานมา</p>
      <p v-if="!panel" class="muted">เปิดหน้านี้ทิ้งไว้ที่เครื่องข้างเครื่องพิมพ์ เมื่อมีคนกดบัตรคิวที่ตู้ จะพิมพ์ให้อัตโนมัติ (ถ้าเปิด Chrome แบบ <span class="mono">--kiosk-printing</span> จะไม่มีหน้าต่างถามพิมพ์)</p>
      <div class="station">
        <label v-if="panel && agent">เครื่องพิมพ์ของเครื่องคอมนี้
          <select class="input" :disabled="st.printer.locked" :value="id" @change="switchPrinter($event.target.value)">
            <option v-for="p in printers" :key="p.id" :value="p.id">{{ p.name }} [{{ p.id }}]</option>
          </select>
          <small v-if="st.printer.locked" class="muted">ล็อกอยู่ — ปลดล็อกก่อนจึงจะเปลี่ยนเครื่องพิมพ์ได้</small>
        </label>
        <div class="lockrow">
          <button class="btn sm" :class="{ primary: st.printer.locked }" @click="saveStation({ locked: !st.printer.locked })">{{ st.printer.locked ? '🔒 ล็อกอยู่ (กดเพื่อปลดล็อก)' : '🔓 ล็อกการตั้งค่า' }}</button>
          <small class="muted">{{ st.printer.locked ? 'กลุ่ม โซน และโหมด เปลี่ยนไม่ได้จนกว่าจะปลดล็อก' : 'ล็อกแล้วจะเปลี่ยนกลุ่ม โซน และโหมดไม่ได้' }}</small>
        </div>
        <label>คิวที่เครื่องนี้พิมพ์
          <select class="input" :disabled="st.printer.locked" :value="st.printer.kind" @change="saveStation({ kind: $event.target.value })">
            <option value="">คิวห้องตรวจ (จาก HIS)</option>
            <option value="reg">คิวลงทะเบียน (ผู้ป่วยกดเอง)</option>
          </select>
        </label>
        <label v-if="st.printer.kind !== 'reg'">กลุ่มผู้ป่วยที่เครื่องนี้พิมพ์
          <select class="input" :disabled="st.printer.locked" :value="st.printer.group" @change="saveStation({ group: $event.target.value })">
            <option value="">ทุกกลุ่ม</option>
            <option v-for="g in st.groups" :key="g.id" :value="g.id">{{ g.name }}</option>
          </select>
        </label>
        <label>{{ st.printer.kind === 'reg' ? 'ชั้น' : 'โซน' }}
          <select class="input" :disabled="st.printer.locked" :value="st.printer.zone" @change="saveStation({ zone: $event.target.value })">
            <option value="">{{ st.printer.kind === 'reg' ? 'ทุกชั้น' : 'ทุกโซน' + (st.printer.group ? 'ของกลุ่มนี้' : '') }}</option>
            <option v-for="z in zonesOfGroup" :key="z.id" :value="z.id">{{ z.name || z.id }}</option>
          </select>
        </label>
        <div class="modes">
          <label class="mode"><input type="radio" name="mode" :disabled="st.printer.locked" :checked="st.printer.auto" @change="saveStation({ auto: true })" /> พิมพ์อัตโนมัติ <small class="muted">(คิวใหม่ของกลุ่ม/โซนนี้พิมพ์เอง)</small></label>
          <label class="mode"><input type="radio" name="mode" :disabled="st.printer.locked" :checked="!st.printer.auto" @change="saveStation({ auto: false })" /> กดพิมพ์เอง <small class="muted">(เลือกคิวด้านล่าง)</small></label>
        </div>
        <div class="mbox">
          <button type="button" class="btn sm" @click="mOpen = !mOpen">➕ ออกคิวเอง (เคสนัด / ไม่มีคิวออกมา) {{ mOpen ? '▲' : '▼' }}</button>
          <template v-if="mOpen">
            <form class="mform" @submit.prevent="mFind">
              <input class="input" v-model="mQ" placeholder="HN หรือ VN ของวันนี้ (เช่น 6097/69 หรือ 313)" autocomplete="off" />
              <button class="btn primary sm" :disabled="mBusy || !mQ.trim()">🔍 ค้นหาใน HIS</button>
            </form>
            <p v-if="mMsg" class="muted">{{ mMsg }}</p>
            <ul v-if="mRows?.length" class="mlist">
              <li v-for="r in mRows" :key="r.ocmNum">
                <span class="mono">HN {{ r.hn }}</span> <span>{{ r.patientName }}</span> <span class="muted mono">VN {{ r.visitNum || '-' }} · สถานี {{ r.station || '-' }}</span>
                <span v-if="r.code" class="muted">มีคิวแล้ว {{ r.code }}</span>
                <span v-else-if="r.why" class="muted" :title="r.why">{{ r.why }}</span>
                <button v-else class="btn primary sm" :disabled="mBusy" @click="mIssue(r)">ออกคิว + พิมพ์</button>
              </li>
            </ul>
          </template>
        </div>
        <div class="qhead"><b>ยังไม่ได้พิมพ์ {{ toPrint.length }} คิว</b><input class="input find" v-model="search" placeholder="ค้นหาเลขคิว, HN/ปี หรือ VN (เช่น A12, 55/66)" /></div>
        <ul class="queues">
          <li v-for="q in queueList" :key="q.code" :class="{ done: q.printedAt, failed: q.failed }"><b class="mono">{{ q.number }}</b><span class="muted qwho">{{ q.zoneName || '-' }}<template v-if="q.hn"> · HN {{ q.hn }}</template><template v-if="q.vn"> · VN {{ q.vn }}</template><template v-if="q.name"> · {{ q.name }}</template></span><span class="mono muted" :title="q.failed || ''">{{ q.printedAt ? '✓ ' + timeOf(q.printedAt) : q.failed ? '⚠ ไม่สำเร็จ' : timeOf(q.createdAt) }}</span><button class="btn sm" :class="{ ghost: q.printedAt }" @click="printByHand(q)">{{ q.printedAt ? '🖨 พิมพ์ซ้ำ' : '🖨 พิมพ์' }}</button></li>
          <li v-for="n in (search ? findNotes : [])" :key="n" class="muted">⚠ {{ n }}</li>
          <li v-if="!queueList.length" class="muted">{{ search ? 'ไม่พบคิว HN หรือ VN นี้ในวันนี้' : (st.queues || []).length ? 'พิมพ์ครบทุกคิวแล้ว ✓ (ค้นหาเลขคิวด้านบนเพื่อพิมพ์ซ้ำ)' : 'ยังไม่มีคิววันนี้' + (st.printer.group || st.printer.zone ? 'ของกลุ่ม/โซนนี้' : '') }}</li>
        </ul>
      </div>
      <button v-if="!panel" class="btn" @click="testPrint">🖨 ทดสอบพิมพ์</button>
      <button v-if="panel && agent" class="btn ghost" @click="quitStation">⏻ ออกจากโปรแกรมพิมพ์</button>
      <ul class="log">
        <li v-for="(l, i) in log.slice(0, 1)" :key="i" :class="{ bad: !l.ok }"><span class="mono muted">{{ l.at }}</span> {{ l.text }}</li>
        <li v-if="!log.length" class="muted">ยังไม่มีงานพิมพ์</li>
      </ul>
    </section>

    <!-- the slip: hidden on screen, the only thing that prints -->
    <div v-if="slip" class="sheet" :class="{ side: sideBySide }">
    <template v-for="n in perSheet" :key="n">
    <SlipCustom v-if="customOn" :layout="pp.slip" :slip="slip" :qr="qr" :org="org" :width-mm="customWidth" :height-mm="freeOn ? freeHeight : 0" />
    <div v-else class="slip">
      <div v-if="org.th || org.en" class="s-head">
        <div v-if="org.th" class="s-org">{{ org.th }}</div>
        <div v-if="org.en" class="s-orgen">{{ org.en }}</div>
      </div>
      <div v-else class="s-head">QDEE HOSPITAL</div>
      <div class="s-num">{{ slip.number }}</div>
      <div v-if="slip.where" class="s-where">{{ slip.where }}</div>
      <div v-if="slip.name || slip.hn" class="s-who">{{ slip.name }}<template v-if="slip.name && slip.hn"> · </template><template v-if="slip.hn">HN {{ slip.hn }}</template></div>
      <div class="s-line">{{ slip.first ? 'เส้นทางของท่าน' : 'ขั้นตอนปัจจุบัน: ' + slip.current }}</div>
      <div class="s-route">{{ slip.route }}</div>
      <div v-if="slip.first" class="s-meta">
        <div>คิวก่อนหน้า <b>{{ slip.ahead }}</b></div>
        <div>รอประมาณ <b>~{{ slip.wait }}</b> นาที</div>
      </div>
      <img v-if="qr" :src="qr" class="s-qr" alt="" />
      <div class="s-hint">สแกนเพื่อติดตามคิวบนมือถือ</div>
      <div class="s-code">รหัส {{ slip.code }}</div>
      <div class="s-time">{{ slip.time }}</div>
    </div>
    </template>
    </div>
  </main>
</template>

<style scoped>
.agent { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.box { width: min(640px, 100%); padding: 28px; display: flex; flex-direction: column; gap: 14px; }
.top { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; }
.brand b { color: var(--accent); }
.qdot { font-style: normal; color: #fbbf24; }
h1 { margin: 6px 0 0; }
.status { display: flex; align-items: center; gap: 8px; font-size: 15px; white-space: nowrap; }
.err { color: var(--danger); margin: 0; }
p { margin: 0; }
.log { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
.log li { padding: 8px 10px; border-radius: 8px; background: rgba(255,255,255,.04); }
.log li.bad { color: var(--danger); }
.slip { display: none; }
.agent.is-mini { padding: 6px; }
.station { display: flex; flex-direction: column; gap: 10px; }
.station label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
.lockrow { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.station select:disabled, .station input:disabled { opacity: .55; cursor: not-allowed; }
.modes { display: flex; gap: 18px; flex-wrap: wrap; }
.modes .mode { flex-direction: row; align-items: center; gap: 6px; font-size: 14px; color: var(--text); }
.queues { list-style: none; margin: 0; padding: 0; max-height: 280px; overflow: auto; display: flex; flex-direction: column; gap: 6px; }
.find { max-width: 300px; flex: 1; padding: 6px 10px; }
.qwho { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.queues li.failed .muted { color: var(--danger); }
.qhead { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin: 6px 0; }
.queues li.done { opacity: .6; }
.queues li { display: grid; grid-template-columns: 70px 1fr auto auto; gap: 10px; align-items: center; padding: 6px 10px; border-radius: 8px; background: rgba(255,255,255,.04); }
.mini { display: flex; align-items: center; gap: 12px; width: 100%; padding: 10px 14px; border-radius: 12px; background: var(--panel-solid); border: 1px solid var(--line-strong); }
.mini-text { display: flex; flex-direction: column; min-width: 0; }
.mini-text b { font-size: 17px; }
.mini-text small { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini .bad { color: var(--danger); }
</style>

<style>
/* the ticket slip: it is hidden on screen, measured by fitToPaper(), and the only thing that prints */
@page { size: 80mm auto; margin: 3mm; }
@media print {
  body { background: #fff !important; }
  .agent > .box, .agent > .mini { display: none !important; }
  .agent { display: block !important; padding: 0 !important; min-height: 0 !important; }
  html, body { margin: 0 !important; padding: 0 !important; height: auto !important; }
  .slip { display: block !important; }
  .slip.wide { display: grid !important; }
}
.slip { width: 72mm; color: #000; background: #fff; text-align: center; font-family: 'Noto Sans Thai', 'Sarabun', Tahoma, sans-serif; }
.slip .s-head { font-size: 14px; font-weight: 700; letter-spacing: .08em; }
.slip .s-org { font-size: 15px; font-weight: 700; }
.slip .s-orgen { font-size: 11px; letter-spacing: .04em; }
.slip .s-tag { font-size: 13px; font-weight: 700; margin-top: 2px; }
.slip .s-num { font-size: 64px; font-weight: 800; line-height: 1.1; margin: 6px 0; font-family: Consolas, 'Courier New', monospace; }
.slip .s-where { font-size: 16px; font-weight: 700; margin-bottom: 2px; }
.slip .s-who { font-size: 14px; margin-bottom: 2px; }
.slip .s-line { font-size: 12px; }
.slip .s-route { font-size: 14px; font-weight: 700; margin: 2px 0 6px; }
.slip .s-meta { display: flex; justify-content: space-around; font-size: 13px; border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 4px 0; margin: 6px 0; }
.slip .s-qr { width: 34mm; height: 34mm; margin: 6px auto 0; display: block; }
.slip .s-hint { font-size: 11px; }
.slip .s-code { font-size: 14px; font-weight: 700; letter-spacing: .1em; margin-top: 2px; }
.slip .s-time { font-size: 10px; margin-top: 4px; }
/* wide: the heading across the top, number / who / route on the left, QR code / code / time on the right */
.slip.wide { width: 100mm; display: none; grid-template-columns: 1fr 38mm; column-gap: 3mm; align-items: center;
  grid-template-areas: "head head" "num qr" "where qr" "who hint" "line code" "meta time" "route route"; }
.slip.wide .s-head { grid-area: head; }
.slip.wide .s-num { grid-area: num; margin: 2px 0; }
.slip.wide .s-where { grid-area: where; }
.slip.wide .s-who { grid-area: who; }
.slip.wide .s-line { grid-area: line; }
.slip.wide .s-meta { grid-area: meta; margin: 2px 0; }
.slip.wide .s-route { grid-area: route; margin: 4px 0 0; }
.slip.wide .s-qr { grid-area: qr; width: 38mm; height: 38mm; margin: 0; }
.slip.wide .s-hint { grid-area: hint; }
.slip.wide .s-code { grid-area: code; }
.slip.wide .s-time { grid-area: time; margin-top: 0; }
</style>
