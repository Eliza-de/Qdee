const page = (path, component, title) => ({ path, component, meta: { title } })

export default [
  page('/staff/departments', () => import('../views/StaffDepartments.vue'), 'แผนกและห้อง'),
  page('/staff/room-master', () => import('../views/StaffRoomMaster.vue'), 'ห้องและจุดบริการ'),
  page('/staff/routing', () => import('../views/StaffRouting.vue'), 'กลุ่ม โซน และช่อง'),
  page('/staff/displays', () => import('../views/StaffDisplays.vue'), 'จอเรียกคิว'),
  page('/staff/media', () => import('../views/StaffMedia.vue'), 'สื่อบนจอ'),
  page('/staff/report', () => import('../views/StaffReport.vue'), 'รายงาน'),
  page('/staff/printers', () => import('../views/StaffPrinters.vue'), 'เครื่องพิมพ์บัตรคิว'),
  page('/staff/doctors', () => import('../views/StaffDoctors.vue'), 'แพทย์และห้องตรวจ'),
  page('/staff/users', () => import('../views/StaffUsers.vue'), 'ผู้ใช้และสิทธิ์'),
  page('/staff/his-stations', () => import('../views/StaffHisStations.vue'), 'จับคู่หน่วยงาน HIS'),
  page('/staff/locations', () => import('../views/StaffLocations.vue'), 'Location และ Agent'),
  page('/staff/online-sync', () => import('../views/StaffOnlineSync.vue'), 'AIA-GO · หน้าคิวออนไลน์'),
  page('/staff/rooms', () => import('../views/StaffRooms.vue'), 'ลิงก์ประจำห้อง'),
  { path: '/staff/call', component: () => import('../views/StaffCall.vue'), meta: { title: 'เรียกคิวจากโปรแกรมอื่น', bare: true } },
  page('/staff/:dept/:room', () => import('../views/Staff.vue'), 'เจ้าหน้าที่'),
  page('/staff', () => import('../views/Staff.vue'), 'เจ้าหน้าที่'),
  { path: '/:rest(.*)*', redirect: '/staff' }
]
