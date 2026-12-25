// This computer's own choices for the staff screens: language (TH / EN), light or dark, and the accent colour. Kept in this browser only.
import { reactive, watch } from 'vue'

const KEY = 'qdeePrefs'
// a / b on the dark mode; la / lb on the light mode: deep shades, so white text on a primary button reads at 4.5:1 or more
export const ACCENTS = {
  cyan: { name: 'ฟ้าโรงพยาบาล (Qdee)', a: '#5cc3e8', b: '#e7eff4', la: '#0b6b8f', lb: '#0f2a3d' }, // the Qdee look's own (key kept for saved choices)
  blue: { name: 'น้ำเงิน', a: '#3b82f6', b: '#6366f1', la: '#1d4ed8', lb: '#4f46e5' },
  green: { name: 'เขียว', a: '#10b981', b: '#22d3ee', la: '#047857', lb: '#0e7490' },
  pink: { name: 'ชมพู', a: '#ec4899', b: '#a855f7', la: '#be185d', lb: '#7c3aed' },
  orange: { name: 'ส้ม', a: '#f59e0b', b: '#ef4444', la: '#b45309', lb: '#b91c1c' }
}
const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') } catch { return {} } }
const saved = read()
// The accent: 'hospital' (the default) = the hospital's own colour, chosen once by its admin at the page "AIA-GO · หน้าคิวออนไลน์", the same as the
// patients' phones and the TV screens. A computer can still pick one of ACCENTS with 🎨 (kept as "pick"). The older saved "accent" is not read any more:
// it kept a colour picked long ago (often green) on each computer, so the pages did not follow the hospital's colour.
export const prefs = reactive({
  lang: saved.lang === 'en' ? 'en' : 'th',
  mode: saved.mode === 'dark' ? 'dark' : 'light', // white by default (from the login page on); a computer that chose dark keeps it
  accent: ACCENTS[saved.pick] ? saved.pick : 'hospital'
})
// the hospital's colour for a light and a dark page (set by start.js from the server; the last one is kept so a reload starts in it, no flash)
const HOSP = 'qdeeHospitalAccent'
const hosp0 = (() => { try { return JSON.parse(localStorage.getItem(HOSP) || '{}') } catch { return {} } })()
export const hospitalColor = reactive({ light: hosp0.light || '', dark: hosp0.dark || '' })
export function setHospitalColor (light, dark) {
  hospitalColor.light = light || ''; hospitalColor.dark = dark || ''
  try { localStorage.setItem(HOSP, JSON.stringify({ light: hospitalColor.light, dark: hospitalColor.dark })) } catch { /* not remembered */ }
  applyPrefs()
}

// a page with a look of its own (the tracking page: the hospital's accent) takes over the painting; the 🌙 still switches it
export const look = { paint: null }
export function applyPrefs () {
  if (look.paint) return look.paint()
  const root = document.documentElement
  const c = ACCENTS[prefs.accent]
  root.dataset.theme = prefs.mode
  root.lang = prefs.lang
  const hc = prefs.accent === 'hospital' ? (prefs.mode === 'light' ? hospitalColor.light : hospitalColor.dark) : ''
  if (hc) { root.style.setProperty('--accent', hc); root.style.setProperty('--accent-2', hc) } // the hospital's colour
  else if (prefs.accent === 'cyan' || prefs.accent === 'hospital') { root.style.removeProperty('--accent'); root.style.removeProperty('--accent-2') } // the stylesheet's own, per mode
  else if (prefs.mode === 'light') { root.style.setProperty('--accent', c.la); root.style.setProperty('--accent-2', c.lb) }
  else { root.style.setProperty('--accent', c.a); root.style.setProperty('--accent-2', c.b) }
}
watch(prefs, () => { try { localStorage.setItem(KEY, JSON.stringify({ lang: prefs.lang, mode: prefs.mode, pick: prefs.accent === 'hospital' ? '' : prefs.accent })) } catch { /* not remembered */ } applyPrefs() }, { deep: true })

// Thai text -> English. A text that is not listed stays Thai, so a missing word never breaks a page.
const EN = {
  // the settings menu and frame (settingsMenu.js, components/SettingsFrame.vue)
  'งานวันนี้': "Today", 'โครงสร้างสาขา': "Branch structure", 'กติกาคิว': "Queue rules", 'สิ่งที่ผู้ป่วยเห็นและได้ยิน': "What patients see and hear", 'เครื่องและการเชื่อมต่อ': "Machines and connections", 'ผู้ใช้และบันทึก': "Users and log", 'เปิดห้องและแพทย์': "Open rooms and doctors", 'พิมพ์ซ้ำและงานพิมพ์': "Reprint and print jobs", 'แผนก': "Departments", 'ห้องและจุดบริการ': "Rooms and service points", 'ทะเบียนแพทย์': "Doctors", 'ลิงก์และ QR ประจำห้อง': "Room links and QR", 'โซนและเลขคิว': "Zones and queue numbers", 'กลุ่มผู้ป่วยและสิทธิ์': "Patient groups and rights", 'ปลายทางหลังตรวจ': "Where patients go next", 'ขั้นตอนเสริม': "Optional steps", 'แบบบัตรคิวและใบนำทาง': "Queue and guide slips", 'หน้าคิวบนมือถือ': "Mobile queue page", 'เครื่องพิมพ์': "Printers", 'บัตรพิมพ์ที่ไหน': "Where slips print", 'เครื่องหน้างาน': "Front-desk PCs", 'ผู้ใช้และสิทธิ์': "Users and permissions", 'บันทึกการใช้งาน': "Activity log", 'ซักประวัติ': "History taking", 'ออกบัตรคิว': "Ticket", 'แล็บ เอกซเรย์': "Lab, X-ray", 'การเงิน': "Cashier", 'มือถือผู้ป่วย': "Patient's phone", 'ทั้งสาขา': "Whole branch", 'เส้นทางผู้ป่วย': "Patient's way", 'เมนูตั้งค่า': "Settings menu", 'ค้นหา เช่น แพทย์ พิมพ์ซ้ำ': "Search, e.g. doctor, reprint", 'ค้นหาในตั้งค่า': "Search the settings", 'จัดเมนู': "Arrange the menu", 'ตามงาน': "By task", 'ตามเส้นทางผู้ป่วย': "By patient's way", 'ไม่พบ ลองคำอื่น เช่น ห้อง ยา สิทธิ์': "Nothing found, try another word", 'ต้องจัดการ': "To fix:", 'ตั้งค่าที่จุด': "Settings at", 'มีผลทันที': "Used at once", 'มีผลเมื่อกดบันทึก': "Used when saved", 'ยังไม่บันทึก': "Not saved:", 'บันทึก': "Save", 'ยกเลิกที่แก้': "Discard changes", 'ยังไม่ได้บันทึกที่แก้ไว้ จะทำอย่างไรก่อนไปหน้าอื่น': "You have unsaved changes. What should happen before leaving?", 'อยู่หน้านี้ต่อ': "Stay here", 'ทิ้งที่แก้': "Discard", 'แล้วไปต่อ': " and continue", 'เลิกทำ': "Undo", 'ปิด': "Close",
  'ลงทะเบียน': 'Register', 'ติดตามคิว': 'Track queue', 'จอเรียกคิว': 'Queue display', 'เจ้าหน้าที่': 'Staff', 'แดชบอร์ด': 'Dashboard',
  '⚙ ตั้งค่า': '⚙ Settings',
  '🔗 ลิงก์ประจำห้อง': '🔗 Room links', '⚙ ตั้งค่าแผนก/ห้อง': '⚙ Departments & rooms', '🧭 กลุ่ม/โซน/ช่อง': '🧭 Groups / zones / counters',
  '🏥 จับคู่หน่วยงาน HIS': '🏥 HIS station mapping', '📍 Location และ Agent': '📍 Locations & agents', '🌐 เชื่อมต่อ AIA-GO': '🌐 AIA-GO connection', '📺 จอเรียกคิว': '📺 Queue displays',
  'ลิงก์ประจำห้อง': 'Room links', 'ลิงก์และ QR ของแต่ละห้อง': 'Link and QR for each room', 'รายงาน': 'Reports', 'รายละเอียดทีละคิว ดาวน์โหลด CSV': 'Queue-by-queue detail, CSV download',
  'คิวและเส้นทาง': 'Queues & routes', 'แผนกและห้อง': 'Departments & rooms', 'แผนก จุดบริการ เส้นทางผู้ป่วย': 'Departments, service points, patient routes',
  'กลุ่ม โซน และช่อง': 'Groups, zones & counters', 'สิทธิ์ผู้ป่วย โซน ช่องการเงิน/ห้องยา': 'Patient schemes, zones, cashier / pharmacy counters',
  'จอ เสียง และเครื่องพิมพ์': 'Screens, voice & printers', 'สร้างจอ เลือกรูปแบบและโทนสี': 'Create screens, pick layout and look', 'สื่อบนจอ': 'Display media', 'โลโก้ ข้อความวิ่ง วิดีโอ': 'Logo, ticker, videos',
  'เสียงเรียกคิว': 'Call voice', 'เสียงประกาศ ชื่อห้อง ความเร็ว': 'Announcements, room names, speed', 'เครื่องพิมพ์บัตรคิว': 'Ticket printers', 'สถานะเครื่อง และรูปแบบบัตร': 'Printer status and slip layout',
  'จับคู่หน่วยงาน HIS': 'HIS station mapping', 'เปลี่ยนสถานี': 'Station changed', 'เปลี่ยนสิทธิ์': 'Coverage changed', 'หน่วยงานใน HIS ไปโซนไหน': 'Which zone each HIS station uses', 'Location และ Agent': 'Locations & agents', 'เครื่องหน้างานและโปรแกรมเรียกคิว': 'Front-desk machines and the call program',
  'AIA-GO · หน้าคิวออนไลน์': 'AIA-GO · online queue page', 'ส่งคิวออนไลน์ รูปแบบ สี เสียงมือถือ': 'Online sync, page style, colour, phone voice', 'บัญชี สิทธิ์ และบันทึกการใช้งาน': 'Accounts, roles and activity log',
  'ขั้นที่': 'Step', 'เปิดเมนู': 'Open menu', 'ปิดเมนู': 'Close menu', 'ตั้งค่า': 'Settings', 'งานประจำวัน': 'Daily work', 'โครงสร้างคิว': 'Queue structure', 'เชื่อมต่อระบบ': 'Integrations', 'จอและเสียง': 'Screens & voice', 'ผู้ใช้': 'Users',
  '🎬 สื่อบนจอ': '🎬 Display media', '🔊 เสียงเรียกคิว': '🔊 Call voice', '📊 รายงาน': '📊 Reports', '🖨 เครื่องพิมพ์': '🖨 Printers', '👥 ผู้ใช้และสิทธิ์': '👥 Users & roles',
  'รอเรียก': 'Waiting', 'กำลังเรียก': 'Calling', 'กำลังรับบริการ': 'In service', 'เสร็จสิ้น': 'Done', 'ข้ามคิว': 'Skipped', 'ยกเลิกแล้ว': 'Cancelled',
  'ภาษา': 'Language', 'โหมดสี': 'Mode', 'โหมดมืด': 'Dark mode', 'โหมดสว่าง': 'Light mode', 'มืด': 'Dark', 'สว่าง': 'Light', 'สีหลัก': 'Accent colour',
  'ฟ้าโรงพยาบาล (Qdee)': 'Hospital blue (Qdee)', 'สีของโรงพยาบาล (ตั้งที่หน้า AIA-GO)': 'The hospital\'s colour (set at AIA-GO)', 'น้ำเงิน': 'Blue', 'เขียว': 'Green', 'ชมพู': 'Pink', 'ส้ม': 'Orange',
  // the page another program opens (/staff/call)
  'กำลังโหลด…': 'Loading…', 'เรียก ไทย': 'Call in Thai', 'เรียก English': 'Call in English', 'เรียก ไทย + EN': 'Call in Thai + English',
  'ยังไม่ได้เลือกห้อง กดปุ่ม ⚙ มุมขวาล่างเพื่อเลือกห้องแล้วล็อก': 'No room chosen yet. Press ⚙ at the bottom right to choose and lock a room.',
  'เรียกจาก:': 'Calling from:', 'ตั้งค่าห้อง': 'Room settings', 'ปลดล็อก': 'Unlock', 'รหัสปลดล็อก': 'Unlock code', 'รหัสปลดล็อก (ไม่บังคับ)': 'Unlock code (optional)',
  'ล็อกห้องนี้': 'Lock this room', 'ล็อกช่องนี้': 'Lock this counter', 'ห้องตรวจ': 'Exam room', 'ห้องยา': 'Pharmacy', 'ห้องยา: เลือกกลุ่ม โซน ชั้น/พื้นที่ แล้วเลือกช่องบริการ': 'Pharmacy: pick the group, zone and floor / area, then the counter', 'เลือกชั้น/พื้นที่ก่อน': 'Pick the floor / area first', 'ยังไม่มีช่องบริการของห้องยา': 'The pharmacy has no counters yet', 'ล็อกอยู่ที่:': 'Locked to:', 'โซน': 'Zone', 'สถานะ:': 'Status:', 'เรียกคิว': 'Call',
  'ขั้นตอนต่อไป:': 'Next step:', 'ตรวจเสร็จ / ส่งต่อ': 'Finish / send on', 'ตรวจเสร็จ': 'Finish exam', 'ส่งต่อ': 'Send on', 'ยืนยัน:': 'Confirm:', 'ยกเลิก': 'Cancel',
  'ไม่เลือกอะไร = ตรวจเสร็จ คิวไปห้องยา/การเงิน · เลือกด้านล่าง = ไปเจาะเลือด/เอกซเรย์ก่อน': 'Nothing ticked = exam finished, the queue goes to pharmacy / cashier · tick below = blood draw / X-ray first',
  '— เลือกกลุ่มผู้ป่วย —': '— Patient group —', '— เลือกโซน —': '— Zone —',
  'ยังไม่มีห้องตรวจในโซนนี้': 'No exam room in this zone yet', 'รหัสปลดล็อกไม่ถูกต้อง': 'Wrong unlock code'
}
export const t = (th) => (prefs.lang === 'en' ? (EN[th] ?? th) : th)
