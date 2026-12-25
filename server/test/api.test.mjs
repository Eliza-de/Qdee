// The server itself, started on a free port in a temporary folder (JSON files, no SQL Server, no HIS): what only shows when the routes and the timers run together.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.js')
let server, base, token, env
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-api-'))
let log = ''
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms))
async function call (method, url, body) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: await r.json() }
}

async function start () {
  server = spawn(process.execPath, [entry], { cwd, env })
  for (const s of [server.stdout, server.stderr]) s.on('data', d => { log += d })
  for (let i = 0; ; i++) { try { await fetch(base + '/health'); break } catch (e) { if (i > 100) throw new Error('the server did not start: ' + log); await wait(100) } }
}
before(async () => {
  const port = await new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
  // every setting of a real site is emptied (an empty value also wins over server/.env): never a real database, never a real HIS
  env = { ...process.env, PORT: String(port), STAFF_KEY: 'first-pass-1234', HIS_ORDER_INTERVAL: '3600' }
  for (const k of ['MEDIQ_SQL_SERVER', 'HIS_QUEUE_ENABLED', 'HIS_QUEUE_SERVER', 'HIS_QUEUE_PRINTER', 'HIS_LOGIN_SERVER', 'HIS_LOGIN_URL', 'ONLINE_SYNC_URL', 'ONLINE_FEED_KEY', 'AIAGO_SQL_SERVER', 'HTTPS_CERT']) env[k] = ''
  base = `http://127.0.0.1:${port}/api`
  await start()
  token = (await call('POST', '/auth/login', { username: 'admin', password: 'first-pass-1234' })).body.token
  const changed = await call('POST', '/auth/change-password', { oldPassword: 'first-pass-1234', newPassword: 'Second-Pass-5678' })
  token = changed.body.token || token
})
after(() => { server?.kill() })

test('the list of the HIS queues of today answers (it used to be registered after the 404 of /api)', async () => {
  const r = await call('GET', '/staff/his-routing')
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.routed, [])
  assert.equal((await call('GET', '/staff/no-such-service')).status, 404)
})

test('a page opened before somebody else saved is refused, nothing is overwritten', async () => {
  const old = (await call('GET', '/routing')).body
  const fresh = structuredClone(old)
  fresh.zones[1].name = 'แก้จากอีกเครื่อง'
  const first = await call('PUT', '/staff/routing', fresh)
  assert.equal(first.status, 200)
  assert.notEqual(first.body.rev, old.rev)
  const stale = await call('PUT', '/staff/routing', old)
  assert.equal(stale.status, 409)
  assert.equal(stale.body.code, 'stale')
  assert.equal((await call('PUT', '/staff/rooms', { rooms: { DEN: ['ยูนิต 1'] }, rev: old.rev })).body.code, 'stale')
  const now = (await call('GET', '/routing')).body
  assert.equal(now.zones[1].name, 'แก้จากอีกเครื่อง')
  // opening or closing a room is daily work: it must not lock out somebody who is editing the setup
  await call('PUT', '/staff/rooms/open', { departmentId: 'GEN', counter: 'ห้องตรวจ 2', open: false })
  const after = (await call('GET', '/routing')).body
  assert.equal(after.rev, now.rev)
  assert.ok(after.closedAt.GEN['ห้องตรวจ 2'] > 0)
  await call('PUT', '/staff/rooms/open', { departmentId: 'GEN', counter: 'ห้องตรวจ 2', open: true })
  assert.equal((await call('GET', '/routing')).body.closedAt.GEN['ห้องตรวจ 2'], undefined)
})

test('the desks of medical records stay as they were when the setup sent with them is refused', async () => {
  const cfg = (await call('GET', '/routing')).body
  const desks = async () => (await call('GET', '/departments')).body.find(d => d.id === 'REG').counters
  const had = await desks()
  const bad = await call('PUT', '/staff/routing', { ...cfg, groups: [], regCounters: ['จุดลงทะเบียน 1'] })
  assert.equal(bad.status, 400)
  assert.deepEqual(await desks(), had)
  assert.equal((await call('PUT', '/staff/routing', { ...cfg, regCounters: had.slice(0, 2) })).status, 200)
  assert.deepEqual(await desks(), had.slice(0, 2))
})

test('the room master sets the patient group of a room', async () => {
  const r = await call('PUT', '/staff/rooms', { patientGroups: { GEN: { 'ห้องตรวจ 1': 'CSH', 'ห้องตรวจ 2': '', 'ไม่มีห้องนี้': 'CSH' } } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.routing.counterGroup.GEN, { 'ห้องตรวจ 1': 'CSH' })
  assert.deepEqual((await call('PUT', '/staff/rooms', { patientGroups: { GEN: {} } })).body.routing.counterGroup, {})
  assert.equal((await call('PUT', '/staff/rooms', { patientGroups: { GEN: { 'ห้องตรวจ 1': 'NOPE' } } })).status, 400)
})

test('the room master sets the HIS stations a room takes', async () => {
  const r = await call('PUT', '/staff/rooms', { stations: { GEN: { 'ห้องตรวจ 1': ['01', '08'], 'ห้องตรวจ 2': [], 'ไม่มีห้องนี้': ['02'] } } })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.routing.counterStation.GEN, { 'ห้องตรวจ 1': ['01', '08'] })
  // a save of something else leaves them alone; an empty list takes them away
  assert.deepEqual((await call('PUT', '/staff/rooms', { patientGroups: { GEN: {} } })).body.routing.counterStation.GEN, { 'ห้องตรวจ 1': ['01', '08'] })
  assert.deepEqual((await call('PUT', '/staff/rooms', { stations: { GEN: {} } })).body.routing.counterStation, {})
})

test('the log of what people did is complete and in order', async () => {
  const rooms = Array.from({ length: 12 }, (_, i) => `ห้องตรวจ ${i + 1}`)
  await Promise.all(rooms.map(counter => call('PUT', '/staff/rooms/open', { departmentId: 'GEN', counter, open: false })))
  for (const counter of rooms) await call('PUT', '/staff/rooms/open', { departmentId: 'GEN', counter, open: true })
  const log = (await call('GET', '/staff/audit?limit=200')).body
  assert.equal(log.filter(a => a.action === 'room.closed').length >= 12, true)
  assert.deepEqual(log.filter(a => a.action === 'room.opened').slice(0, 12).map(a => a.counter).reverse(), rooms) // newest first
})

test('where a queue would print: the first rule that fits wins', async () => {
  for (const id of ['main', 'station', 'kiosk', 'desk']) await call('PUT', '/staff/printers/' + id, { name: id, auto: true })
  const at = async (body) => { const r = (await call('POST', '/staff/printing/test', body)).body; return `${r.printerId}/${r.via}` }
  assert.equal(await at({ trigger: 'NRS', station: '08' }), 'main/main')
  const saved = await call('PUT', '/staff/his-printers', { printers: { '08': 'station' }, userPrinters: { reg01: 'kiosk' } })
  assert.deepEqual(saved.body, { stationPrinters: { '08': 'station' }, userPrinters: { REG01: 'kiosk' } })
  assert.equal(await at({ trigger: 'NRS', station: '08' }), 'station/station')
  assert.equal(await at({ trigger: 'REG', station: '08', uid: 'REG01' }), 'kiosk/user')
  const loc = (await call('POST', '/staff/locations', { name: 'โต๊ะ 1', printerId: 'desk' })).body
  const id = (loc.location || loc.locations?.[0]).id
  assert.equal(await at({ trigger: 'NRS', station: '08', locationId: id }), 'desk/location')
  assert.equal((await call('PUT', '/staff/his-printers', { printers: { '08': 'gone' } })).status, 400)
})

test('everything is still there after the server was stopped and started again', async () => {
  const cfg = (await call('GET', '/routing')).body
  cfg.zones[0].groups = [cfg.groups[0].id]
  const saved = (await call('PUT', '/staff/routing', cfg)).body
  const { number } = (await call('POST', '/tickets', { departmentId: 'PED', hn: 'T9' })).body
  await wait(800) // saved in the background, a moment after the change
  await new Promise(resolve => { server.once('exit', resolve); server.kill('SIGKILL') })
  await start()
  const now = (await call('GET', '/routing')).body // (still signed in: the session was kept too)
  assert.deepEqual(now.zones, saved.zones)
  assert.equal((await call('GET', '/tickets/' + number)).body.number, number)
  // a page that stayed open over the restart can still save: nobody changed anything
  assert.equal(now.rev, saved.rev)
  assert.equal((await call('PUT', '/staff/routing', saved)).status, 200)
})

test('a visit waiting for the drug check while the HIS cannot be read does not break the check of the others', async () => {
  await call('PUT', '/staff/features', { nurseHold: true, drugCheck: true, drugAuto: true })
  const cfg = (await call('GET', '/routing')).body
  await call('POST', '/tickets', { departmentId: 'GEN', hn: 'T1' })
  const called = (await call('POST', '/staff/call-next', { departmentId: 'GEN', counter: 'ห้องตรวจ 1' })).body
  const t = called.ticket || called
  const route = { addons: [], group: cfg.groups[0].id, zone: cfg.zones[0].id }
  await call('POST', `/staff/tickets/${t.id}/complete`, route)
  const sent = await call('POST', `/staff/tickets/${t.id}/release`, route)
  assert.ok(sent.body.drugWaitAt)
  await wait(5500) // the check runs every 5 s
  assert.doesNotMatch(log, /is not defined/)
})
