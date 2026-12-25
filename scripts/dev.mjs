// `npm run dev` at the root: the whole system in one window. Installs what is missing, starts the API (server/) and the web (frontend/) and stops both together.
// Uses nothing but Node itself, so it runs before anything is installed. online/ is not started: it is another server with a database of its own.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import readline from 'node:readline'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = { api: path.join(root, 'server'), web: path.join(root, 'frontend') }
const color = process.stdout.isTTY ? (n, s) => `\x1b[${n}m${s}\x1b[0m` : (n, s) => s
const say = (s) => console.log(color(1, s))
const giveUp = (s) => { console.error(color(31, `✖ ${s}`)); process.exit(1) }

// ---- ports. The API's is read the way server/src/env.js does (a real environment value wins over server/.env), because the web has to be told where it is.
function portInEnvFile () {
  try { return fs.readFileSync(path.join(dir.api, '.env'), 'utf8').match(/^\s*PORT\s*=\s*['"]?(\d+)/m)?.[1] } catch { return null }
}
const port = { api: Number(process.env.PORT || portInEnvFile() || 3000), web: Number(process.env.WEB_PORT || 5173) }
const url = { api: `http://localhost:${port.api}` }

const answers = (host, p) => new Promise((resolve) => {
  const s = net.connect({ host, port: p })
  const end = (yes) => { s.destroy(); resolve(yes) }
  s.once('connect', () => end(true)); s.once('error', () => end(false)); s.setTimeout(1500, () => end(false))
})
const inUse = async (p) => (await Promise.all(['127.0.0.1', '::1'].map(h => answers(h, p)))).some(Boolean)
const get = (u) => fetch(u, { signal: AbortSignal.timeout(3000) }).then(r => r.ok, () => false)

// The API never moves to another port by itself: a second copy would write the same data files as the first.
if (await inUse(port.api)) {
  const qdee = await fetch(url.api + '/api/health', { signal: AbortSignal.timeout(3000) }).then(r => r.json()).then(h => !!h.storage, () => false) // other programs have an /api/health too
  giveUp(qdee
    ? `Qdee รันอยู่แล้วที่พอร์ต ${port.api} ใช้ตัวนั้นได้เลย หรือปิดตัวเดิมก่อนแล้วรันใหม่`
    : `พอร์ต ${port.api} มีโปรแกรมอื่นใช้อยู่ ปิดโปรแกรมนั้น หรือเปลี่ยนพอร์ตของ API ด้วยตัวแปร PORT`)
}
// The web keeps no data, so it takes the next free port (5173 is what every Vite project starts with), unless a port was asked for.
const wanted = port.web
while (await inUse(port.web)) {
  if (process.env.WEB_PORT || ++port.web > wanted + 20) giveUp(`พอร์ต ${wanted} มีโปรแกรมอื่นใช้อยู่ ปิดโปรแกรมนั้น หรือเปลี่ยนพอร์ตของเว็บด้วยตัวแปร WEB_PORT`)
}
if (port.web !== wanted) say(`พอร์ต ${wanted} มีโปรแกรมอื่นใช้อยู่ เว็บจึงเปิดที่พอร์ต ${port.web} แทน`)
url.web = `http://localhost:${port.web}`

// ---- packages: installed the first time, and again when package-lock.json asks for something that is not there (after a git pull)
function lacksPackages (where) {
  try {
    const read = (f) => JSON.parse(fs.readFileSync(path.join(where, f), 'utf8')).packages
    const have = read('node_modules/.package-lock.json')
    return Object.entries(read('package-lock.json')).some(([name, p]) => name && !p.optional && have[name]?.version !== p.version)
  } catch { return true }
}
for (const where of Object.values(dir)) {
  if (!lacksPackages(where)) continue
  say(`ติดตั้งแพ็กเกจของ ${path.basename(where)}/ (ครั้งแรกหรือเมื่อรายการเปลี่ยน ต้องใช้อินเทอร์เน็ต)`)
  const args = ['install', '--no-audit', '--no-fund']
  const npm = process.env.npm_execpath // npm's own script: started with node, so no shell is needed (npm.cmd on Windows needs one)
  const r = /npm-cli\.c?js$/.test(npm || '')
    ? spawnSync(process.execPath, [npm, ...args], { cwd: where, stdio: 'inherit' })
    : spawnSync('npm ' + args.join(' '), { cwd: where, stdio: 'inherit', shell: true })
  if (r.status !== 0) giveUp(`ติดตั้งแพ็กเกจของ ${path.basename(where)}/ ไม่สำเร็จ ดูข้อความด้านบน ต่ออินเทอร์เน็ตแล้วรันใหม่`)
}

// ---- the two programs, every line marked with who said it
const running = new Map()
let stopping = false

function start (id, tint, args, env = {}) {
  const child = spawn(process.execPath, args, { cwd: dir[id], stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {}), ...env } })
  running.set(id, child)
  for (const from of ['stdout', 'stderr']) readline.createInterface({ input: child[from] }).on('line', (l) => { if (l.trim()) process[from].write(`${color(tint, `[${id}]`)} ${l}\n`) })
  child.on('exit', (code) => {
    running.delete(id)
    if (!stopping) { console.error(color(31, `✖ ${id} หยุดทำงาน (รหัส ${code}) จึงปิดทั้งระบบ ดูข้อความด้านบน`)); stop(1, true) }
  })
}

// Ctrl+C reaches both programs by itself (same console) and the API then writes what it still holds, so they get a moment before they are ended.
// On Windows ending `node --watch` alone would leave the API behind with its port taken: the whole tree is ended.
function stop (code, now = false) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  const end = () => { for (const c of running.values()) { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' }); else c.kill('SIGTERM') } }
  if (now) end(); else setTimeout(end, 4000).unref()
}
process.on('SIGINT', () => stop(0))
process.on('SIGHUP', () => stop(0))
process.on('SIGTERM', () => stop(0, true))

start('api', 36, ['--watch', '--watch-preserve-output', 'src/index.js'], { PORT: String(port.api) })
start('web', 35, ['node_modules/vite/bin/vite.js', '--port', String(port.web), '--strictPort', '--clearScreen', 'false'], { API_URL: process.env.API_URL || url.api })

const began = Date.now()
let warned = false
while (!stopping && !(await get(url.api + '/api/health') && await get(url.web + '/'))) {
  if (!warned && Date.now() - began > 30_000) { warned = true; console.error(color(33, 'ยังไม่พร้อมหลังรอ 30 วินาที ดูข้อความ [api] และ [web] ด้านบน แก้ไฟล์แล้วระบบจะลองใหม่เอง')) }
  await new Promise(resolve => setTimeout(resolve, 300))
}
if (!stopping) {
  say('\n✔ Qdee พร้อมใช้งาน')
  for (const [name, p] of [['ติดตามคิว', '/'], ['ตู้กดบัตร', '/kiosk'], ['เจ้าหน้าที่', '/staff'], ['จอเรียกคิว', '/display'], ['แดชบอร์ด', '/dashboard'], ['คู่มือ', '/manual']]) console.log(`  ${color(36, url.web + p)}  ${name}`)
  console.log('  กด Ctrl+C เพื่อหยุดทั้งระบบ\n')
}
