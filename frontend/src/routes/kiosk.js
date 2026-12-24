export default [
  { path: '/kiosk', component: () => import('../views/Kiosk.vue'), meta: { title: 'ตู้ลงทะเบียน', bare: true } },
  { path: '/:rest(.*)*', redirect: '/kiosk' }
]
