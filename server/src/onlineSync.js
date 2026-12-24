// One-way sync of what patients may see (see publicTicket.js) from the hospital to the online tracking site.
//
//   - The hospital pushes out over HTTPS; nothing is ever opened inbound.
//   - A visit is "pending" as soon as its public view changed (new ticket, called, next step, or its place in the line moved).
//     Pending visits live in the storage (table OnlineSyncPendingVisit), so they survive a restart and an internet outage.
//   - Sending is batched, signed (HMAC-SHA256 over timestamp + body) and retried with back-off. Each visit carries a version
//     that only grows; the online site keeps the newest and ignores anything older, so retries and re-sends are harmless.
//   - If the internet is down nothing else is affected: queue calling never waits for this.
//
// Two ways to send (the rest — pending list, batches, versions, retries — is the same):
//   HTTPS  ONLINE_SYNC_URL + ONLINE_SYNC_SECRET: signed POST to the online site.
//   SQL    AIAGO_SQL_SERVER / _DATABASE / _USER / _PASSWORD: the batch is written into the AIA-GO staging database (procedure MediQ.UpsertPublicQueueVisit)
//          and the online site PULLS it from there; the online site never connects to the hospital. The login can only call that procedure, and only for
//          this hospital's code (ONLINE_SYNC_SITE, e.g. 24191), see server/sql/009 and 010.
//   FEED   ONLINE_FEED_KEY + ONLINE_FEED_ALLOW: nothing is sent; AIA-GO comes and PULLS GET /api/public-feed?after=<version> on its own port
//          (ONLINE_FEED_PORT), see feedServer below. Needs the API key AND the caller's address in the allow list.
// ONLINE_SYNC_SITE is the hospital / branch code. Without any way configured nothing is sent.
import crypto from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import sql from 'mssql'
import { getStorage, visitHeads, onChange } from './store.js'
import { publicTicket } from './publicTicket.js'
import { trackShowChanged, trackOrderChanged, trackItemsChanged } from './trackTheme.js'
import { patientInfoOf } from './hisQueue.js'
import { lookupKey } from './lookupKey.js'
import { loadSettings, writeSettings, seal, open } from './onlineSyncSettings.js'

const BATCH_SIZE = 50
const BACKOFF_START_MS = 2000
const BACKOFF_MAX_MS = 60000

// Saved on the "เชื่อมต่อ AIA-GO" page (onlineSyncSettings.js): then it decides everything. Never saved: the ONLINE_* / AIAGO_* variables of .env.
let saved = loadSettings()
const config = () => {
  if (saved) {
    const sqlOn = saved.mode === 'sql'
    const feedOn = saved.mode === 'feed'
    return {
      url: '', secret: '', site: saved.site || 'hospital',
      feedKey: feedOn ? open(saved.feed?.key) : '', feedPort: saved.feed?.port || 3200, feedAllow: feedOn ? (saved.feed?.allow || []) : [],
      sqlServer: sqlOn ? (saved.sql?.server || '') : '', sqlPort: saved.sql?.port || undefined, sqlDatabase: saved.sql?.database || 'AIAGO', sqlSchema: 'MediQ',
      sqlUser: saved.sql?.user || '', sqlPassword: open(saved.sql?.password), sqlEncrypt: !!saved.sql?.encrypt
    }
  }
  return {
    url: (process.env.ONLINE_SYNC_URL || '').replace(/\/$/, ''), secret: process.env.ONLINE_SYNC_SECRET || '', site: process.env.ONLINE_SYNC_SITE || 'hospital',
    feedKey: process.env.ONLINE_FEED_KEY || '', feedPort: Number(process.env.ONLINE_FEED_PORT) || 3200,
    feedAllow: (process.env.ONLINE_FEED_ALLOW || '').split(',').map(x => x.trim()).filter(Boolean),
    sqlServer: process.env.AIAGO_SQL_SERVER || '', sqlPort: process.env.AIAGO_SQL_PORT ? Number(process.env.AIAGO_SQL_PORT) : undefined,
    sqlDatabase: process.env.AIAGO_SQL_DATABASE || 'AIAGO', sqlUser: process.env.AIAGO_SQL_USER || '', sqlPassword: process.env.AIAGO_SQL_PASSWORD || '',
    sqlEncrypt: process.env.AIAGO_SQL_ENCRYPT === 'true',
    sqlSchema: /^[A-Za-z0-9_]+$/.test(process.env.AIAGO_SQL_SCHEMA || '') ? process.env.AIAGO_SQL_SCHEMA : 'MediQ'
  }
}
const sqlPool = (c) => new sql.ConnectionPool({
  server: c.sqlServer, port: c.sqlPort, database: c.sqlDatabase, user: c.sqlUser, password: c.sqlPassword,
  options: { encrypt: c.sqlEncrypt, trustServerCertificate: process.env.AIAGO_SQL_TRUST_CERT !== 'false' },
  pool: { max: 2, min: 0, idleTimeoutMillis: 30000 }, connectionTimeout: 10000, requestTimeout: 15000
})
let aiagoPool = null
async function aiago () { // one connection pool to the AIA-GO server, made on first use and again after a drop
  if (aiagoPool) return aiagoPool
  const p = sqlPool(config())
  p.on('error', () => { aiagoPool = null })
  await p.connect()
  aiagoPool = p
  return aiagoPool
}

let enabled = false
const feed = new Map() // key -> snapshot with snapshotVersion: what AIA-GO may pull (today's visits only)
let feedDate = null
let pending = {} // `${date}|${code}` -> { date, code, version, markedAt, attempts, lastAttemptAt, lastError }
const lastSeen = new Map() // key -> { sig, final }: what we last saw (not what the online site has)
let versionCounter = 0
let scanTimer = null
let sending = false
let nextTryAt = 0
let backoffMs = 0
let lastOkAt = null
let lastError = null

// versions grow with the clock, so they keep growing across restarts without storing a counter
const nextVersion = () => Date.now() * 1000 + (versionCounter++ % 1000)
const stamp = (ms) => (ms == null ? null : new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 23)) // Bangkok wall time, as the online database stores it
const isFinal = (t) => ['skipped', 'cancelled'].includes(t.status) || (t.status === 'done' && (t.stepIndex ?? 0) >= (t.journey?.length ?? 1) - 1)

// Finding the visit online by HN or ID card number: keyed hashes only (lookupKey.js), on the first step (the steps travel as one JSON value through every
// way to the online site, so no database there needs a new column). Sent only when QDEE_LOOKUP_SECRET is set (the online site has the same value).
// The admin's colours of the tracking page travel the same way, on the first step.
// The speed of the voice (vr) too, so the online page speaks as fast as the hospital's display, and the stamp of a station change (sc).
// sh = the page's check boxes that differ from the defaults; pp = the drugs are being prepared; dr = when the pharmacy got the paper order
function withLookup (stepsIn, ticket, theme, vr, ts, sc, extra = {}) {
  const sh = extra.sh && Object.keys(extra.sh).length ? extra.sh : null
  const od = Array.isArray(extra.od) ? extra.od : null
  const ri = Array.isArray(extra.ri) ? extra.ri : null
  const sr = extra.sr && extra.sr.room ? { room: String(extra.sr.room).slice(0, 40), floor: String(extra.sr.floor || '').slice(0, 20), at: Number(extra.sr.at) || 0 } : null
  const more = { ...(sh ? { sh } : {}), ...(extra.pp ? { pp: { prep: 1, hard: 2, ready: 3 }[extra.pp] || 1 } : {}), ...(extra.dr ? { dr: extra.dr } : {}), ...(sr ? { sr } : {}), ...(od ? { od } : {}), ...(ri ? { ri } : {}) }
  const steps = theme || vr || ts || sc || sh || extra.pp || extra.dr || sr || od || ri ? stepsIn.map((s, i) => (i === 0 ? { ...s, ...(theme ? { theme } : {}), ...(vr && vr !== 1 ? { vr } : {}), ...(ts && ts !== 'clean' ? { ts } : {}), ...(sc ? { sc } : {}), ...more } : s)) : stepsIn
  const secret = process.env.QDEE_LOOKUP_SECRET || ''
  if (!secret || !ticket.hn) return steps
  const site = config().site
  const info = patientInfoOf(ticket.hn) // the ID card number comes from the HIS a moment after the queue; the HN key goes at once
  const lk = [lookupKey(secret, site, 'hn', ticket.hn), info ? lookupKey(secret, site, 'id', info.id) : null].filter(Boolean)
  return lk.length ? steps.map((s, i) => (i === 0 ? { ...s, lk } : s)) : steps
}

function snapshotOf (date, ticket) {
  const p = publicTicket(ticket)
  return {
    serviceDate: date,
    visitCode: p.code,
    queueNumber: p.number,
    currentStepIndex: p.stepIndex,
    stepCount: p.steps.length,
    currentDepartmentName: p.departmentName,
    currentStatusCode: p.status,
    currentCounterName: p.counter ?? null,
    calledDoctorName: p.doctorName,
    requestedDoctorName: p.requestedDoctorName,
    colorHexCode: p.color,
    queuePosition: p.position,
    estimatedWaitMinutes: p.estimatedWaitMinutes,
    journeySteps: withLookup(p.steps, ticket, p.theme, p.voiceRate, p.trackStyle, p.stationChange, { sh: trackShowChanged(), pp: p.prepState, dr: p.docReceivedAt, sr: p.screening, od: trackOrderChanged(), ri: trackItemsChanged() }),
    visitCreatedAt: stamp(p.createdAt),
    calledAt: stamp(p.calledAt)
  }
}

// Find the visits whose public view changed since we last looked and mark them pending.
function scan (all = false) {
  scanTimer = null
  if (!enabled) return
  const { date, heads } = visitHeads()
  const { feedKey, url, secret, sqlServer } = config()
  const push = !!(sqlServer || (url && secret))
  if (feedDate !== date) { feed.clear(); feedDate = date } // a new day starts an empty feed
  let marked = 0
  if (feedKey) { // a visit that is gone (day reset) leaves the feed
    const alive = new Set(heads.map(t => `${date}|${t.code}`))
    for (const key of feed.keys()) if (!alive.has(key)) feed.delete(key)
  }
  for (const ticket of heads) {
    const key = `${date}|${ticket.code}`
    const seen = lastSeen.get(key)
    if (!all && seen?.final && isFinal(ticket)) continue // finished and already reported (one put back or called again is not final any more)
    const sig = JSON.stringify(snapshotOf(date, ticket))
    if (!all && seen?.sig === sig) continue
    lastSeen.set(key, { sig, final: isFinal(ticket) })
    const version = nextVersion()
    if (feedKey) feed.set(key, { ...snapshotOf(date, ticket), snapshotVersion: version })
    if (push) pending[key] = { date, code: ticket.code, version, markedAt: Date.now(), attempts: 0, lastAttemptAt: null, lastError: null }
    marked++
  }
  if (push && marked) getStorage().touch()
  if (push && (marked || Object.keys(pending).length)) kick()
}

const scheduleScan = () => { if (enabled && !scanTimer) scanTimer = setTimeout(scan, 300) }

function kick () { setImmediate(() => send().catch(() => {})) }

async function send () {
  const { url, secret, site, sqlServer, sqlSchema } = config()
  if (!enabled || sending || Date.now() < nextTryAt || !(sqlServer || (url && secret))) return
  const entries = Object.entries(pending).sort((a, b) => a[1].version - b[1].version).slice(0, BATCH_SIZE)
  if (!entries.length) return
  sending = true
  try {
    const { date: today, heads } = visitHeads()
    const byCode = new Map(heads.map(t => [t.code, t]))
    const visits = []
    const sent = []
    for (const [key, entry] of entries) {
      const ticket = entry.date === today ? byCode.get(entry.code) : null
      if (!ticket) { delete pending[key]; lastSeen.delete(key); continue } // the day is gone (reset or rolled over): nothing left to show
      visits.push({ ...snapshotOf(entry.date, ticket), snapshotVersion: entry.version })
      sent.push([key, entry.version])
    }
    if (visits.length && sqlServer) { // into the AIA-GO staging database
      try {
        const pool = await aiago()
        await pool.request().input('hospitalCode', sql.VarChar(10), site).input('visitsJson', sql.NVarChar(sql.MAX), JSON.stringify(visits)).execute(`${sqlSchema}.UpsertPublicQueueVisit`)
      } catch (e) { aiagoPool?.close().catch(() => {}); aiagoPool = null; throw e }
      for (const [key, version] of sent) if (pending[key]?.version === version) delete pending[key]
    } else if (visits.length) {
      const body = JSON.stringify({ site, sentAt: Date.now(), visits })
      const timestamp = String(Date.now())
      const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
      const res = await fetch(`${url}/api/ingest/visits`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mediq-site': site, 'x-mediq-timestamp': timestamp, 'x-mediq-signature': signature },
        body,
        signal: AbortSignal.timeout(10000)
      })
      if (!res.ok) throw new Error(`online site answered ${res.status}: ${(await res.text()).slice(0, 120)}`)
      for (const [key, version] of sent) if (pending[key]?.version === version) delete pending[key] // re-marked while sending? keep it
    }
    lastOkAt = Date.now()
    lastError = null
    backoffMs = 0
    nextTryAt = 0
    getStorage().touch()
    if (Object.keys(pending).length) kick()
  } catch (e) {
    lastError = e.message
    backoffMs = Math.min(backoffMs ? backoffMs * 2 : BACKOFF_START_MS, BACKOFF_MAX_MS)
    nextTryAt = Date.now() + backoffMs
    for (const [key] of entries) if (pending[key]) { pending[key].attempts++; pending[key].lastAttemptAt = Date.now(); pending[key].lastError = e.message.slice(0, 300) }
    getStorage().touch()
    setTimeout(() => kick(), backoffMs)
  } finally {
    sending = false
  }
}

const clientAddress = (req) => (req.socket.remoteAddress || '').replace(/^::ffff:/, '')
const sameKey = (given, wanted) => { // constant time, whatever the lengths
  const a = crypto.createHash('sha256').update(String(given)).digest()
  const b = crypto.createHash('sha256').update(String(wanted)).digest()
  return crypto.timingSafeEqual(a, b)
}

// A tiny server of its own (not the staff / kiosk app): the only thing AIA-GO can reach is this one read-only list.
let feedServer = null
function startFeedServer () {
  const { feedKey, feedPort, feedAllow, site } = config()
  const server = feedServer = http.createServer((req, res) => {
    const reply = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
    if (!feedAllow.includes(clientAddress(req))) return reply(403, { error: 'forbidden' })
    const url = new URL(req.url, 'http://x')
    if (req.method !== 'GET' || url.pathname !== '/api/public-feed') return reply(404, { error: 'not found' })
    const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
    if (!bearer || !sameKey(bearer, feedKey)) return reply(401, { error: 'unauthorized' })
    const after = Number(url.searchParams.get('after')) || 0
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 500, 1), 1000)
    const newer = [...feed.values()].filter(v => v.snapshotVersion > after).sort((a, b) => a.snapshotVersion - b.snapshotVersion)
    const visits = newer.slice(0, limit)
    reply(200, { hospitalCode: site, serviceDate: feedDate, now: Date.now(), more: newer.length > visits.length, visits })
  })
  server.on('error', e => { lastError = 'feed server: ' + e.message; console.error('[onlineSync] ' + lastError); if (feedServer === server) feedServer = null })
  server.listen(feedPort, () => console.log(`[onlineSync] feed for AIA-GO on port ${feedPort} (allowed: ${feedAllow.join(', ')})`))
}

let hooked = false // the storage area and the change listener are registered once, however often the settings change
async function start () {
  const { url, secret, site, sqlServer, feedKey, feedAllow } = config()
  enabled = !!(sqlServer || (url && secret) || feedKey)
  lastError = null
  const badSite = !/^[A-Za-z0-9]{1,10}$/.test(site) || site === 'hospital'
  if (sqlServer && badSite) { // the code is what keeps the hospitals apart: no default
    lastError = 'ตั้งรหัสโรงพยาบาล (เช่น 24191) ก่อนส่งเข้า AIA-GO'
    enabled = false
  } else if (feedKey && (feedKey.length < 24 || !feedAllow.length || badSite)) { // key, caller address and hospital code are all required
    lastError = 'ตั้งคีย์ (24 ตัวอักษรขึ้นไป), IP ของ AIA-GO และรหัสโรงพยาบาลให้ครบก่อนเปิดฟีด'
    enabled = false
  }
  if (lastError) console.error('[onlineSync] ' + lastError)
  if (!enabled) return
  const storage = getStorage()
  if (!hooked) {
    pending = (await storage.loadArea('onlineSync')) ?? {}
    storage.register('onlineSync', () => pending)
    onChange(scheduleScan)
    hooked = true
  }
  if (feedKey) startFeedServer()
  scan(true) // after a start-up nobody knows what the online site has: report every visit of today again (it keeps the newest)
}

async function stop () { // before new settings take over: nothing of the old connection stays open
  enabled = false
  nextTryAt = 0
  backoffMs = 0
  lastSeen.clear()
  feed.clear()
  if (feedServer) { const s = feedServer; feedServer = null; await new Promise(r => s.close(r)) }
  if (aiagoPool) { const p = aiagoPool; aiagoPool = null; await p.close().catch(() => {}) }
}

export const initOnlineSync = start

// ---------- the settings page ----------
const validHost = (h) => /^[A-Za-z0-9._\\-]{1,200}$/.test(h) // host name, IP, or host\instance
const validPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535
const fail = (message) => Object.assign(new Error(message), { status: 400 })

// What the page shows: never the password or the key themselves, only whether one is set.
export function settingsView () {
  const c = config()
  const s = saved || { mode: c.sqlServer ? 'sql' : c.feedKey ? 'feed' : 'off', site: c.site === 'hospital' ? '' : c.site }
  return {
    source: saved ? 'page' : 'env', // 'env' = nothing saved yet: the form shows what .env says (the https way is only possible there)
    mode: s.mode, site: s.site || '',
    sql: {
      server: saved ? (saved.sql?.server || '') : c.sqlServer, port: (saved ? saved.sql?.port : c.sqlPort) || '', database: saved ? (saved.sql?.database || 'AIAGO') : c.sqlDatabase,
      user: saved ? (saved.sql?.user || '') : c.sqlUser, hasPassword: saved ? !!saved.sql?.password : !!c.sqlPassword, encrypt: saved ? !!saved.sql?.encrypt : c.sqlEncrypt
    },
    feed: { port: (saved ? saved.feed?.port : c.feedPort) || 3200, allow: saved ? (saved.feed?.allow || []) : c.feedAllow, hasKey: saved ? !!saved.feed?.key : !!c.feedKey },
    envMode: !saved && c.url ? 'https' : null,
    status: onlineSyncStatus()
  }
}

// body: { mode: 'off'|'sql'|'feed', site, sql: { server, port, database, user, password?, encrypt }, feed: { port, allow: [ip], newKey: bool } }
// Returns { generatedKey } only when a new feed key was made: that is the one moment it can be copied.
export async function saveSettings (body) {
  const mode = body?.mode
  if (!['off', 'sql', 'feed'].includes(mode)) throw fail('เลือกวิธีเชื่อมต่อ')
  const site = String(body.site || '').trim()
  const old = saved || {}
  const next = { mode, site, sql: { ...(old.sql || {}) }, feed: { ...(old.feed || {}) } }
  if (mode !== 'off' && (!/^[A-Za-z0-9]{1,10}$/.test(site) || site === 'hospital')) throw fail('รหัสโรงพยาบาลต้องเป็นตัวอักษร/ตัวเลข 1–10 ตัว (เช่น 24191)')
  if (body.sql) {
    const q = body.sql
    next.sql = {
      server: String(q.server || '').trim(), port: q.port ? Number(q.port) : 0, database: String(q.database || '').trim() || 'AIAGO', user: String(q.user || '').trim(),
      password: q.password ? seal(String(q.password)) : (old.sql?.password || ''), encrypt: !!q.encrypt
    }
  }
  if (mode === 'sql') {
    const q = next.sql
    if (!validHost(q.server)) throw fail('ชื่อหรือที่อยู่เซิร์ฟเวอร์ AIA-GO ไม่ถูกต้อง')
    if (q.port && !validPort(q.port)) throw fail('พอร์ตไม่ถูกต้อง')
    if (!/^[A-Za-z0-9_]+$/.test(q.database)) throw fail('ชื่อฐานข้อมูลไม่ถูกต้อง')
    if (!q.user) throw fail('ใส่ชื่อบัญชี (Login) ของ AIA-GO')
    if (!q.password) throw fail('ใส่รหัสผ่านของ AIA-GO')
    if (q.user.toLowerCase() === 'sa') throw fail('ไม่ควรใช้บัญชี sa: ใช้บัญชีที่ได้จากสคริปต์ sql/010 (เขียนได้เฉพาะรหัสโรงพยาบาลนี้)')
  }
  let generatedKey = null
  if (body.feed) {
    const f = body.feed
    const allow = (Array.isArray(f.allow) ? f.allow : String(f.allow || '').split(/[,\s]+/)).map(x => String(x).trim()).filter(Boolean)
    next.feed = { port: Number(f.port) || 3200, allow, key: old.feed?.key || '' }
    if (f.newKey || (mode === 'feed' && !next.feed.key)) { generatedKey = crypto.randomBytes(24).toString('base64url'); next.feed.key = seal(generatedKey) }
  }
  if (mode === 'feed') {
    if (!validPort(next.feed.port) || next.feed.port < 1024) throw fail('พอร์ตของฟีดต้องเป็น 1024–65535')
    if (next.feed.port === (Number(process.env.PORT) || 3000)) throw fail('พอร์ตของฟีดต้องไม่ซ้ำกับพอร์ตของระบบคิว')
    if (!next.feed.allow.length) throw fail('ใส่ IP ของเครื่อง AIA-GO ที่อนุญาตให้ดึง (อย่างน้อย 1 ที่อยู่)')
    if (next.feed.allow.some(a => !net.isIP(a))) throw fail('IP ที่อนุญาตไม่ถูกต้อง (ใส่เป็นเลข IP คั่นด้วยจุลภาค)')
  }
  await stop()
  writeSettings(next)
  saved = next
  await start()
  return { generatedKey }
}

// Tries a login with what is typed in the form (a blank password = the saved one) and looks for the procedure the hospital writes through.
export async function testSql (q = {}) {
  const c = config()
  const server = String(q.server || '').trim()
  const user = String(q.user || '').trim()
  const password = q.password ? String(q.password) : (saved?.sql?.password ? open(saved.sql.password) : c.sqlPassword)
  if (!validHost(server) || !user || !password) throw fail('กรอกเซิร์ฟเวอร์ บัญชี และรหัสผ่านก่อนทดสอบ')
  const pool = sqlPool({ sqlServer: server, sqlPort: q.port ? Number(q.port) : undefined, sqlDatabase: String(q.database || 'AIAGO'), sqlUser: user, sqlPassword: password, sqlEncrypt: !!q.encrypt })
  pool.on('error', () => {})
  try {
    await pool.connect()
    const r = await pool.request().query("SELECT OBJECT_ID(N'MediQ.UpsertPublicQueueVisit') AS procId, SUSER_SNAME() AS who")
    const row = r.recordset[0]
    return { ok: true, login: row.who, ready: !!row.procId, message: row.procId ? 'เชื่อมต่อได้ และพบ procedure ของ MediQ แล้ว' : 'เชื่อมต่อได้ แต่ยังไม่พบ MediQ.UpsertPublicQueueVisit: ให้ผู้ดูแล AIA-GO รันสคริปต์ sql/009 และ 010 ก่อน' }
  } catch (e) {
    return { ok: false, message: 'เชื่อมต่อไม่ได้: ' + String(e.message).slice(0, 200) }
  } finally { pool.close().catch(() => {}) }
}

// the code of this hospital for the tracking link on a slip: what the "เชื่อมต่อ AIA-GO" page saved (or ONLINE_SYNC_SITE); empty when none is set
export const siteCode = () => { const s = String(config().site || ''); return s && s !== 'hospital' ? s : '' }
export const onlineSyncStatus = () => ({ enabled, mode: config().sqlServer ? 'aiago-sql' : config().url ? 'https' : config().feedKey ? 'feed' : 'off', feedSize: feed.size, hospital: config().site, pending: Object.keys(pending).length, lastOkAt, lastError, retryInMs: Math.max(0, nextTryAt - Date.now()) })
// something outside the queue changed what is sent (the patient's details for the lookup arrived from the HIS)
export const rescan = () => scheduleScan()
