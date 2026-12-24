export default [
  { path: '/display/:id?', component: () => import('../views/Display.vue'), meta: { title: 'จอเรียกคิว', bare: true } },
  { path: '/:rest(.*)*', redirect: '/display' }
]
