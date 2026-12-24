// The public tracking site (hosted online): the tracking page and nothing else.
export default [
  { path: '/track/report', component: () => import('../views/RatingReport.vue'), meta: { title: 'รายงานความพึงพอใจ' } }, // the monthly stars of each branch (needs a report key)
  { path: '/track/:hospital(\\w{1,10})/:code([0-9A-Fa-f]{6})', component: () => import('../views/Track.vue'), meta: { title: 'ติดตามคิว' } }, // /track/<hospital code>/<tracking code>
  { path: '/track/:code?', component: () => import('../views/Track.vue'), meta: { title: 'ติดตามคิว' } },
  { path: '/:rest(.*)*', redirect: '/track' }
]
