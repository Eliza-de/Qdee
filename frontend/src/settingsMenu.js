// THE ORDER IS THE ORDER OF SETTING UP A NEW SITE: each step needs the one before it (rooms need the departments and zones, the HIS
// mapping and the call/print machines need the rooms and printers, users are scoped to departments). รายงาน is for every day, after set-up.
// the settings pages, grouped by what the person is trying to do. Used by the ⚙ ตั้งค่า menu (App.vue)
// and by the frame every settings page sits in (components/SettingsFrame.vue), so the two always match.
// each item has a line icon (ICONS) and a one-line hint; pages the signed-in user may not open are left out by the caller.
// is the rail open (names shown)? It stays as the person left it (kept on this computer) until they fold it themselves
import { ref, watch } from 'vue'
export const railOpen = ref((() => { try { return localStorage.getItem('qdee.settingsRail') === '1' } catch { return false } })())
watch(railOpen, v => { try { localStorage.setItem('qdee.settingsRail', v ? '1' : '0') } catch { /* private mode */ } })

// the step number of each group (shown in front of the group's name); a group without one is not a set-up step
export const STEPS = { 'คิวและเส้นทาง': 1, 'จอ เสียง และเครื่องพิมพ์': 2, 'เชื่อมต่อระบบ': 3, 'ผู้ใช้': 4 }
export const SETTINGS = [
  { group: 'คิวและเส้นทาง', icon: 'building', label: 'แผนกและห้อง', hint: 'แผนก จุดบริการ เส้นทางผู้ป่วย', path: '/staff/departments', perm: 'master.manage' },
  { group: 'คิวและเส้นทาง', icon: 'route', label: 'กลุ่ม โซน และช่อง', hint: 'สิทธิ์ผู้ป่วย โซน ช่องการเงิน/ห้องยา', path: '/staff/routing', perm: 'master.manage' },
  { group: 'คิวและเส้นทาง', icon: 'building', label: 'ห้องและจุดบริการ', hint: 'มาสเตอร์ห้อง ผูกโซน เปิด/ปิดห้อง แพทย์วันนี้', path: '/staff/room-master', perm: 'doctor.assign' },
  { group: 'จอ เสียง และเครื่องพิมพ์', icon: 'printer', label: 'เครื่องพิมพ์บัตรคิว', hint: 'สถานะเครื่อง และรูปแบบบัตร', path: '/staff/printers', perm: 'master.manage' },
  { group: 'จอ เสียง และเครื่องพิมพ์', icon: 'tv', label: 'จอเรียกคิว', hint: 'สร้างจอ เลือกรูปแบบและโทนสี', path: '/staff/displays', perm: 'master.manage' },
  { group: 'จอ เสียง และเครื่องพิมพ์', icon: 'image', label: 'สื่อบนจอ', hint: 'โลโก้ ข้อความวิ่ง วิดีโอ', path: '/staff/media', perm: 'master.manage' },
  { group: 'เชื่อมต่อระบบ', icon: 'pin', label: 'Location และ Agent', hint: 'เครื่องหน้างานและโปรแกรมเรียกคิว', path: '/staff/locations', perm: 'master.manage' },
  { group: 'เชื่อมต่อระบบ', icon: 'link2', label: 'จับคู่หน่วยงาน HIS', hint: 'หน่วยงานใน HIS ไปโซนไหน', path: '/staff/his-stations', perm: 'master.manage' },
  { group: 'เชื่อมต่อระบบ', icon: 'globe', label: 'AIA-GO · หน้าคิวออนไลน์', hint: 'ส่งคิวออนไลน์ รูปแบบ สี เสียงมือถือ', path: '/staff/online-sync', perm: 'master.manage' },
  { group: 'ผู้ใช้', icon: 'users', label: 'ผู้ใช้และสิทธิ์', hint: 'บัญชี สิทธิ์ และบันทึกการใช้งาน', path: '/staff/users', perm: 'users.manage' },
  { group: 'งานประจำวัน', icon: 'chart', label: 'รายงาน', hint: 'รายละเอียดทีละคิว ดาวน์โหลด CSV', path: '/staff/report', perm: 'report.view' }
]

// 24px line icons, drawn with the accent colour
export const ICONS = {
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  chart: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6',
  building: 'M4 21V5l8-2v18M12 7l8 2v12M3 21h18M8 9h.01M8 13h.01M8 17h.01M16 13h.01M16 17h.01',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 17h6a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h6',
  tv: 'M3 5h18v12H3zM8 21h8M12 17v4',
  image: 'M4 5h16v14H4zM4 16l4.5-4.5 4 4L15 13l5 5M15.5 9.5h.01',
  speaker: 'M4 10v4h4l5 4V6L8 10zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11',
  printer: 'M7 8V3h10v5M7 17H4v-7h16v7h-3M7 14h10v7H7z',
  link2: 'M4 7h6v10H4zM14 7h6v10h-6zM10 12h4',
  pin: 'M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5A6 6 0 0 1 21 20'
}

// the items under their group headings, in menu order
export function groupSettings (items) {
  const out = []
  for (const i of items) { let g = out.find(x => x.name === i.group); if (!g) out.push(g = { name: i.group, items: [] }); g.items.push(i) }
  return out
}
