// Build the apps one by one: node scripts/build-all.mjs [app ...] [--standalone]
//   (no names)    all six apps into dist/<app>, served together by the queue server under /_apps/<app>/
//   --standalone  into dist-standalone/<app> with assets at the site root, to host an app on its own (see serve-app.mjs)
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ALL = ['kiosk', 'display', 'staff', 'printer', 'patient', 'dashboard', 'track']
const standalone = process.argv.includes('--standalone')
const names = process.argv.slice(2).filter(a => !a.startsWith('--'))
const bad = names.filter(n => !ALL.includes(n))
if (bad.length) { console.error(`Unknown app: ${bad.join(', ')}. Choose from: ${ALL.join(', ')}`); process.exit(1) }

for (const app of names.length ? names : ALL) {
  console.log(`\n▶ ${app}${standalone ? ' (standalone)' : ''}`)
  const env = { ...process.env, APP: app }
  if (standalone) { env.APP_BASE = '/'; env.OUT_DIR = path.join(root, 'dist-standalone', app) }
  const r = spawnSync(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], { cwd: root, stdio: 'inherit', env })
  if (r.status) process.exit(r.status)
}
