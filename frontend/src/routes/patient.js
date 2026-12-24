export default [
  { path: '/', component: () => import('../views/Home.vue'), meta: { title: 'หน้าหลัก' } },
  { path: '/track/:code?', component: () => import('../views/Track.vue'), meta: { title: 'ติดตามคิว' } },
  { path: '/:rest(.*)*', redirect: '/' }
]
