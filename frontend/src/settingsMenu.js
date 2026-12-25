// The settings pages: ONE list, used by the menu beside every settings page (components/SettingsFrame.vue), the top bar (App.vue) and the start page (Home.vue).
// One page = one subject. The same pages can be found in two ways, switched above the menu and remembered on this computer:
//   by work       GROUPS: what the person is trying to do (daily work first, then the set-up of a branch)
//   by the way    STOPS: where the patient is (registration -> ticket -> ... -> pharmacy); a page may stand at several stops, it is still one page with one set of values
// find = extra words the search box finds the page by.
import { reactive, ref, watch } from 'vue'

export const GROUPS = [
  { id: 'today', name: 'งานวันนี้', icon: 'sun' },
  { id: 'site', name: 'โครงสร้างสาขา', icon: 'building' },
  { id: 'rules', name: 'กติกาคิว', icon: 'route' },
  { id: 'seen', name: 'สิ่งที่ผู้ป่วยเห็นและได้ยิน', icon: 'eye' },
  { id: 'conn', name: 'เครื่องและการเชื่อมต่อ', icon: 'plug' },
  { id: 'people', name: 'ผู้ใช้และบันทึก', icon: 'users' }
]

export const SETTINGS = [
  { id: 'open', group: 'today', label: 'เปิดห้องและแพทย์', hint: 'เปิดหรือปิดห้อง และเลือกแพทย์ของแต่ละห้อง', path: '/staff/room-master/today', perm: 'doctor.assign', find: 'หมอ วันนี้ ปิดห้อง' },
  { id: 'prints', group: 'today', label: 'พิมพ์ซ้ำและงานพิมพ์', hint: 'พิมพ์บัตรใบเดิมอีกครั้ง และดูว่าใบไหนพิมพ์ไม่ออก', path: '/staff/printers/today', perm: ['queue.call', 'master.manage'], find: 'บัตรคิว ปริ้น reprint' },
  { id: 'report', group: 'today', label: 'รายงาน', hint: 'เวลารอ เวลาบริการ รายผู้ป่วย รายเจ้าหน้าที่ ดาวน์โหลด CSV', path: '/staff/report', perm: 'report.view', find: 'สถิติ excel' },

  { id: 'depts', group: 'site', label: 'แผนก', hint: 'ชื่อ สี ประเภท และเวลาบริการเฉลี่ยของแต่ละแผนก', path: '/staff/departments', perm: 'master.manage', find: 'ไอคอน' },
  { id: 'rooms', group: 'site', label: 'ห้องและจุดบริการ', hint: 'ชื่อห้อง และโซน ชั้น หรือกลุ่มที่ห้องนั้นรับ', path: '/staff/room-master', perm: 'master.manage', find: 'ช่อง ห้องตรวจ กลุ่มผู้ป่วยของห้อง' },
  { id: 'doctors', group: 'site', label: 'ทะเบียนแพทย์', hint: 'เพิ่ม แก้ไข หรือปิดใช้งานแพทย์ และแผนกที่ตรวจ', path: '/staff/doctors', perm: 'master.manage', find: 'หมอ' },
  { id: 'qr', group: 'site', label: 'ลิงก์และ QR ประจำห้อง', hint: 'เปิดหน้าเรียกคิวของห้องนั้นได้ทันที พิมพ์ QR ไปติดหน้าเครื่องได้', path: '/staff/rooms', perm: 'master.manage', find: 'คิวอาร์ bookmark' },

  { id: 'zones', group: 'rules', label: 'โซนและเลขคิว', hint: 'ตัวอักษร จำนวนหลัก และตัวอย่างเลขคิวของแต่ละโซนและแต่ละชั้นของเวชระเบียน', path: '/staff/routing/zones', perm: 'master.manage', find: 'ตัวอักษร เวชระเบียน ชั้น' },
  { id: 'rights', group: 'rules', label: 'กลุ่มผู้ป่วยและสิทธิ์', hint: 'กลุ่มผู้ป่วย โซนที่รับกลุ่มนั้น และเลขคิวตามสิทธิ์จาก HIS', path: '/staff/routing/rights', perm: 'master.manage', find: 'ประกันสังคม เงินสด บัตรทอง' },
  { id: 'dest', group: 'rules', label: 'ปลายทางหลังตรวจ', hint: 'ผู้ป่วยแต่ละโซนไปการเงิน ห้องยา แล็บ เอกซเรย์ ที่ไหน', path: '/staff/routing/dest', perm: 'master.manage', find: 'กลุ่มช่อง ชั้น การเงิน ห้องยา' },
  { id: 'steps', group: 'rules', label: 'ขั้นตอนเสริม', hint: 'เปิดเฉพาะขั้นตอนที่สาขานี้ใช้ แยกตามจุดบริการ', path: '/staff/steps', perm: 'master.manage', find: 'ฟีเจอร์ ซักประวัติ ตรวจยา แล็บ พยาบาล' },

  { id: 'slip', group: 'seen', label: 'แบบบัตรคิวและใบนำทาง', hint: 'ตำแหน่ง ขนาดตัวอักษร และ QR บนกระดาษของแต่ละเครื่องพิมพ์', path: '/staff/printers/slips', perm: 'master.manage', find: 'หน้าตาใบคิว' },
  { id: 'voice', group: 'seen', label: 'เสียงเรียกคิว', hint: 'เสียงก่อนเรียก ความเร็ว โทนเสียง และจำนวนรอบ', path: '/staff/routing/voice', perm: 'master.manage', find: 'ประกาศ ลำโพง' },
  { id: 'phone', group: 'seen', label: 'หน้าคิวบนมือถือ', hint: 'รูปแบบ สี สิ่งที่แสดง ความพึงพอใจ และเสียงบนมือถือผู้ป่วย', path: '/staff/online-sync/look', perm: 'master.manage', find: 'ธีม ติดตามคิว ดาว' },
  { id: 'displays', group: 'seen', label: 'จอเรียกคิว', hint: 'สร้างจอ เลือกรูปแบบและโทนสี', path: '/staff/displays', perm: 'master.manage', find: 'ทีวี' },
  { id: 'media', group: 'seen', label: 'สื่อบนจอ', hint: 'โลโก้ ข้อความวิ่ง วิดีโอ', path: '/staff/media', perm: 'master.manage', find: 'ทีวี โฆษณา' },

  { id: 'printers', group: 'conn', label: 'เครื่องพิมพ์', hint: 'สถานะเครื่อง ขนาดกระดาษ จำนวนใบ และเปิดหรือปิดใช้งาน', path: '/staff/printers', perm: 'master.manage', find: 'ปริ้นเตอร์' },
  { id: 'where', group: 'conn', label: 'บัตรพิมพ์ที่ไหน', hint: 'กติกาเลือกเครื่องพิมพ์ทั้งหมดในหน้าเดียว พร้อมช่องทดสอบ', path: '/staff/print-rules', perm: 'master.manage', find: 'ip จุดพิมพ์ เครื่องหลัก' },
  { id: 'agents', group: 'conn', label: 'เครื่องหน้างาน', hint: 'จุดที่ติดตั้งโปรแกรม รหัสติดตั้ง และใครนั่งเครื่องไหน', path: '/staff/locations', perm: 'master.manage', find: 'location agent' },
  { id: 'his', group: 'conn', label: 'HIS', hint: 'ออกคิวเมื่อไร และหน่วยงานไหนใน HIS ไปโซนไหน', path: '/staff/his-stations', perm: 'master.manage', find: 'หน่วยงาน สถานี จับคู่ reg nrs' },
  { id: 'online', group: 'conn', label: 'AIA-GO', hint: 'วิธีส่งข้อมูลคิวออกไปหน้าติดตามคิวออนไลน์', path: '/staff/online-sync/conn', perm: 'master.manage', find: 'ออนไลน์ เชื่อมต่อ' },

  { id: 'users', group: 'people', label: 'ผู้ใช้และสิทธิ์', hint: 'บัญชี บทบาท และแผนกที่ทำงานได้', path: '/staff/users', perm: 'users.manage', find: 'รหัสผ่าน' },
  { id: 'audit', group: 'people', label: 'บันทึกการใช้งาน', hint: 'ใครทำอะไรเมื่อไร', path: '/staff/users/audit', perm: 'users.manage', find: 'ประวัติ log' }
]

// the places a patient passes, and what can be set at each of them
export const STOPS = [
  { id: 'reg', name: 'ลงทะเบียน', icon: 'pen', pages: ['zones', 'his', 'agents'] },
  { id: 'ticket', name: 'ออกบัตรคิว', icon: 'ticket', pages: ['rights', 'slip', 'where', 'printers'] },
  { id: 'screen', name: 'ซักประวัติ', icon: 'pulse', pages: ['steps', 'rooms'] },
  { id: 'exam', name: 'ห้องตรวจ', icon: 'door', pages: ['open', 'rooms', 'doctors', 'depts', 'voice', 'qr'] },
  { id: 'lab', name: 'แล็บ เอกซเรย์', icon: 'flask', pages: ['dest', 'steps', 'rooms'] },
  { id: 'cash', name: 'การเงิน', icon: 'cash', pages: ['dest', 'steps', 'rooms'] },
  { id: 'pha', name: 'ห้องยา', icon: 'pill', pages: ['dest', 'steps', 'rooms'] },
  { id: 'mobile', name: 'มือถือผู้ป่วย', icon: 'phone', pages: ['phone', 'online'] },
  { id: 'all', name: 'ทั้งสาขา', icon: 'building', pages: ['report', 'prints', 'displays', 'media', 'users', 'audit'] }
]

// what the signed-in person may open (can = the permission check of api.js)
export const allowed = (can) => SETTINGS.filter(i => [].concat(i.perm).some(can))
// the page of a path: the longest match (/staff/printers/today is not the page /staff/printers)
export const pageOf = (path) => SETTINGS.filter(i => path === i.path || path.startsWith(i.path + '/')).sort((a, b) => b.path.length - a.path.length)[0] || null

// how this person likes the menu, kept on this computer
const KEY = 'qdee.settingsNav'
const kept = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {} } catch { return {} } })()
export const nav = reactive({ by: kept.by === 'way' ? 'way' : 'work', stop: STOPS.some(s => s.id === kept.stop) ? kept.stop : 'exam' })
watch(nav, () => { try { localStorage.setItem(KEY, JSON.stringify(nav)) } catch { /* private mode */ } })
export const openGroup = ref('') // the group that is unfolded
// how many things still have to be put right on a page (id -> number), shown next to its name; filled by settingsHealth.js and by the pages themselves
export const todo = reactive({})

// 24px line icons
export const ICONS = {
  sun: 'M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  building: 'M4 21V5l8-2v18M12 7l8 2v12M3 21h18M8 9h.01M8 13h.01M8 17h.01M16 13h.01M16 17h.01',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 17h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  plug: 'M4 7h6v10H4zM14 7h6v10h-6zM10 12h4',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.5a6.5 6.5 0 0 1 3.5 5.5',
  pen: 'M4 20h4L19 9l-4-4L4 16z',
  ticket: 'M4 7h16v4a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4zM14 7v11',
  pulse: 'M3 12h4l2-6 4 12 2-6h6',
  door: 'M6 21V4h12v17M4 21h16M14 12h.01',
  flask: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M7.5 15h9',
  cash: 'M3 6h18v12H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  pill: 'M10 20.5a5 5 0 0 1-7-7L13.5 3a5 5 0 0 1 7 7zM8.5 8.5l7 7',
  phone: 'M7 2h10v20H7zM11 18h2',
  sliders: 'M4 7h10M18 7h2M14 5v4M4 17h2M10 17h10M8 15v4',
  more: 'M9 6l6 6-6 6',
  menu: 'M4 7h16M4 12h16M4 17h16'
}
