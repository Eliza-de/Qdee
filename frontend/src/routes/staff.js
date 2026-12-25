const page = (path, component, title) => ({ path, component, meta: { title } })

export default [
  page('/staff/departments', () => import('../views/StaffDepartments.vue'), 'แผนกและห้อง'),
  // one page = one subject (settingsMenu.js); several pages may share a view, which keeps what is being edited while the person goes from one to the other
  page('/staff/room-master/:sec(today)?', () => import('../views/StaffRoomMaster.vue'), 'ห้องและจุดบริการ'),
  { path: '/staff/routing', redirect: '/staff/routing/zones' },
  page('/staff/routing/:sec(zones|rights|dest|voice)', () => import('../views/StaffRouting.vue'), 'กติกาคิว'),
  page('/staff/steps', () => import('../views/StaffSteps.vue'), 'ขั้นตอนเสริม'),
  page('/staff/displays', () => import('../views/StaffDisplays.vue'), 'จอเรียกคิว'),
  page('/staff/media', () => import('../views/StaffMedia.vue'), 'สื่อบนจอ'),
  page('/staff/report', () => import('../views/StaffReport.vue'), 'รายงาน'),
  page('/staff/printers/:sec(slips|today)?', () => import('../views/StaffPrinters.vue'), 'เครื่องพิมพ์'),
  page('/staff/print-rules', () => import('../views/StaffPrintRules.vue'), 'บัตรพิมพ์ที่ไหน'),
  page('/staff/doctors', () => import('../views/StaffDoctors.vue'), 'ทะเบียนแพทย์'),
  page('/staff/users/:sec(audit)?', () => import('../views/StaffUsers.vue'), 'ผู้ใช้และสิทธิ์'),
  page('/staff/his-stations', () => import('../views/StaffHisStations.vue'), 'จับคู่หน่วยงาน HIS'),
  page('/staff/locations', () => import('../views/StaffLocations.vue'), 'Location และ Agent'),
  { path: '/staff/online-sync', redirect: '/staff/online-sync/look' },
  page('/staff/online-sync/:sec(look|conn)', () => import('../views/StaffOnlineSync.vue'), 'หน้าคิวออนไลน์'),
  page('/staff/rooms', () => import('../views/StaffRooms.vue'), 'ลิงก์ประจำห้อง'),
  { path: '/staff/call', component: () => import('../views/StaffCall.vue'), meta: { title: 'เรียกคิวจากโปรแกรมอื่น', bare: true } },
  page('/staff/:dept/:room', () => import('../views/Staff.vue'), 'เจ้าหน้าที่'),
  page('/staff', () => import('../views/Staff.vue'), 'เจ้าหน้าที่'),
  { path: '/:rest(.*)*', redirect: '/staff' }
]
