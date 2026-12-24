export default [
  { path: '/dashboard', component: () => import('../views/Dashboard.vue'), meta: { title: 'แดชบอร์ด' } },
  { path: '/:rest(.*)*', redirect: '/dashboard' }
]
