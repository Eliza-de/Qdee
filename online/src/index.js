// Qdee Online — the internet-facing patient tracking site.
//
//   hospital ──(signed HTTPS push)──▶ POST /api/ingest/visits ──▶ MediQ_Online ──▶ GET /api/tickets/<code> + realtime ──▶ patient's phone
//
// It only ever receives what patients may see (no name, HN or phone) and never talks back to the hospital.
import './env.js'
import * as push from './push.js'
import express from 'express'
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Server } from 'socket.io'
import * as db from './db.js'
import { keyOfTyped, normHn, normId } from './lookupKey.js'
import * as rating from './rating.js'

const PORT = process.env.PORT || 3100
// Every hospital / branch that may send data, with its own secret: ONLINE_HOSPITALS="24191:<secret>,40750:<secret>" (hospital code : secret).
// The old single-hospital settings (ONLINE_SYNC_SITE + ONLINE_SYNC_SECRET) still work as one hospital.
const HOSPITALS = new Map()
for (const pair of String(process.env.ONLINE_HOSPITALS || '').split(',')) {
  const i = pair.indexOf(':')
  const code = pair.slice(0, i).trim()
  const secret = pair.slice(i + 1).trim()
  if (i > 0 && /^[A-Za-z0-9]{1,10}$/.test(code)) HOSPITALS.set(code, secret)
}
if (!HOSPITALS.size && process.env.ONLINE_SYNC_SECRET) HOSPITALS.set(process.env.ONLINE_SYNC_SITE || 'hospital', process.env.ONLINE_SYNC_SECRET)
const HOSPITAL_CODE = /^[A-Za-z0-9]{1,10}$/
// the code a link without a hospital in it belongs to: only when exactly one hospital sends here
const onlyHospital = HOSPITALS.size === 1 ? [...HOSPITALS.keys()][0] : (process.env.ONLINE_DEFAULT_HOSPITAL && HOSPITAL_CODE.test(process.env.ONLINE_DEFAULT_HOSPITAL) ? process.env.ONLINE_DEFAULT_HOSPITAL : null)
const ALLOW_NUMBER_LOOKUP = process.env.ALLOW_NUMBER_LOOKUP === 'true'
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000 // a signed request older than this is refused (replay protection)
const STATUSES = ['waiting', 'called', 'serving', 'done', 'skipped', 'cancelled']

if ([...HOSPITALS.values()].some(s => s.length < 16)) {
  console.error('Each secret in ONLINE_HOSPITALS="<hospital code>:<secret>,..." must be a long random value (at least 16 characters).')
  process.exit(1)
}
// Without any hospital listed this site only READS what the hospitals have parked in the AIA-GO database (ONLINE_SQL_SCHEMA=MediQ, a read-only login):
// nobody can send to it, and every hospital code that has rows there is served.
console.log(HOSPITALS.size ? `🏥 hospitals allowed to send by HTTPS: ${[...HOSPITALS.keys()].join(', ')}` : '🏥 read-only: serving what the hospitals park in the database (no HTTPS ingest)')

// the site starts even when the database cannot be reached yet (AIA-GO not ready, network down): /api/health says so, and it connects by itself when it can
db.connect().then(() => console.log(`🌐 Qdee Online: connected to ${process.env.ONLINE_SQL_SERVER}/${process.env.ONLINE_SQL_DATABASE || 'MediQ_Online'}`), e => console.error('[online] database not reachable yet:', e.message))

const app = express()
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1)
app.disable('x-powered-by')
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' })
  next()
})

// The page may live on another origin (Cloudflare Pages) while this server is only the API: ONLINE_CORS_ORIGINS="https://queonline.smartaspd.com" (comma separated).
// Only these origins may read the public GET endpoints from a browser; the page served by this server itself needs nothing.
const CORS_ORIGINS = (process.env.ONLINE_CORS_ORIGINS || '').split(',').map(x => x.trim().replace(/\/$/, '')).filter(Boolean)
if (CORS_ORIGINS.length) {
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin')
    if (origin && CORS_ORIGINS.includes(origin)) {
      res.set({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Methods': req.path.startsWith('/push/') || req.path === '/lookup' || req.path === '/rate' ? 'GET, POST, OPTIONS' : 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Report-Key, X-Report-Branch', 'Access-Control-Max-Age': '600' })
      if (req.method === 'OPTIONS') return res.sendStatus(204)
    }
    next()
  })
}

const server = http.createServer(app)
const io = new Server(server, CORS_ORIGINS.length ? { cors: { origin: CORS_ORIGINS } } : undefined) // same origin as the page: no CORS needed

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)

// ---------- a small per-address rate limit for the public endpoints ----------
function rateLimit (max, windowMs) {
  const hits = new Map()
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k) }, windowMs).unref()
  return (req, res, next) => {
    const now = Date.now()
    const h = hits.get(req.ip)
    if (!h || h.reset < now) { hits.set(req.ip, { count: 1, reset: now + windowMs }); return next() }
    if (++h.count > max) return res.status(429).json({ error: 'ส่งคำขอถี่เกินไป กรุณารอสักครู่' })
    next()
  }
}

// ---------- ingest: the only way data comes in ----------
class BadPayload extends Error {}

const str = (v, max, { required = true, pattern } = {}) => {
  if (v === null || v === undefined || v === '') { if (required) throw new BadPayload('missing field'); return null }
  if (typeof v !== 'string' || v.length > max || (pattern && !pattern.test(v))) throw new BadPayload('invalid field')
  return v
}
const int = (v, min, max) => { if (!Number.isInteger(v) || v < min || v > max) throw new BadPayload('invalid number'); return v }
const when = (v, required = true) => str(v, 23, { required, pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?$/ })

// the rooms of the step the patient waits for: room name, floor, the queue number in it now (no patient data), how many open / wait, minutes per patient
function cleanBoard (b) {
  if (typeof b !== 'object' || !Array.isArray(b.rooms) || b.rooms.length > 24) throw new BadPayload('invalid board')
  return {
    open: int(b.open, 0, 100), waiting: int(b.waiting, 0, 100000), avgMinutes: int(b.avgMinutes, 0, 1000),
    rooms: b.rooms.map(r => ({
      label: str(r?.label, 40), floor: str(r?.floor ?? '', 20, { required: false }) ?? '',
      number: r?.number == null ? null : str(r.number, 10, { pattern: /^[A-Za-z0-9]{1,10}$/ }),
      open: r?.open === true
    }))
  }
}
// keyed hashes for finding the visit by HN / ID card + birth date (lookupKey.js): never the values themselves
function cleanKeys (k) {
  if (!Array.isArray(k) || k.length > 4 || !k.every(x => typeof x === 'string' && /^[0-9a-f]{32}$/.test(x))) throw new BadPayload('invalid lookup')
  return k
}
// the queue was replaced because the station or the patient's right changed: the two queue numbers, and on the old queue the code of the new one
function cleanChange (c) {
  const number = (v) => str(v, 10, { pattern: /^[A-Za-z0-9]{1,10}$/ })
  return { fromNumber: number(c?.fromNumber), toNumber: number(c?.toNumber), reason: c?.reason === 'ins' ? 'ins' : 'station', ...(c?.toCode ? { toCode: str(c.toCode, 6, { pattern: /^[0-9A-F]{6}$/ }) } : {}) }
}
// Accept only exactly the fields a patient may see, whatever else the sender includes
function cleanVisit (v) {
  if (!v || typeof v !== 'object') throw new BadPayload('invalid visit')
  if (!Array.isArray(v.journeySteps) || v.journeySteps.length < 1 || v.journeySteps.length > 20) throw new BadPayload('invalid steps')
  if (!Number.isSafeInteger(v.snapshotVersion) || v.snapshotVersion < 1) throw new BadPayload('invalid version')
  const status = str(v.currentStatusCode, 12)
  if (!STATUSES.includes(status)) throw new BadPayload('invalid status')
  return {
    serviceDate: str(v.serviceDate, 10, { pattern: /^\d{4}-\d{2}-\d{2}$/ }),
    visitCode: str(v.visitCode, 6, { pattern: /^[0-9A-Fa-f]{6}$/ }).toUpperCase(),
    queueNumber: str(v.queueNumber, 10, { pattern: /^[A-Za-z0-9]{1,10}$/ }),
    snapshotVersion: v.snapshotVersion,
    currentStepIndex: int(v.currentStepIndex, 0, 50),
    stepCount: int(v.stepCount, 1, 50),
    currentDepartmentName: str(v.currentDepartmentName, 60),
    currentStatusCode: status,
    currentCounterName: str(v.currentCounterName, 40, { required: false }),
    calledDoctorName: str(v.calledDoctorName, 60, { required: false }),
    requestedDoctorName: str(v.requestedDoctorName, 60, { required: false }),
    colorHexCode: str(v.colorHexCode, 7, { pattern: /^#[0-9A-Fa-f]{6}$/ }),
    queuePosition: int(v.queuePosition, 0, 100000),
    estimatedWaitMinutes: int(v.estimatedWaitMinutes, 0, 100000),
    journeySteps: v.journeySteps.map(s => ({
      id: str(s?.id, 5), name: str(s?.name, 60), icon: str(s?.icon ?? '', 8, { required: false }) ?? '',
      state: (() => { if (!['done', 'current', 'pending'].includes(s?.state)) throw new BadPayload('invalid step'); return s.state })(),
      ...(s?.board ? { board: cleanBoard(s.board) } : {}),
      ...(s?.sc ? { sc: cleanChange(s.sc) } : {}),
      ...(s?.lk ? { lk: cleanKeys(s.lk) } : {}),
      ...(s?.theme ? { theme: str(s.theme, 12, { pattern: /^[a-z]{1,12}$/ }) } : {}),
      ...(s?.sh && typeof s.sh === 'object' ? { sh: Object.fromEntries(['ahead', 'wait', 'advice', 'doctor', 'next', 'steps', 'board', 'pharmacy', 'alerts', 'rate', 'suggest', 'comment'].filter(k => typeof s.sh[k] === 'boolean').map(k => [k, s.sh[k]])) } : {}),
      ...(Array.isArray(s?.od) ? { od: s.od.filter(x => ['notices', 'doctor', 'status', 'next', 'steps', 'board', 'rate', 'alerts'].includes(x)).slice(0, 8) } : {}),
      ...(Array.isArray(s?.ri) ? { ri: s.ri.slice(0, 12).map(x => ({ i: String(x?.i ?? '').replace(/[^a-z0-9]/g, '').slice(0, 10), t: String(x?.t ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 40) })).filter(x => x.i && x.t) } : {}),
      ...([1, 2, 3].includes(Number(s?.pp)) ? { pp: Number(s.pp) } : {}),
      ...(s?.sr && typeof s.sr === 'object' && s.sr.room ? { sr: { room: str(s.sr.room, 40), floor: str(s.sr.floor ?? '', 20, { required: false }) ?? '', at: Number(s.sr.at) > 0 ? Math.floor(Number(s.sr.at)) : 0 } } : {}),
      ...(Number.isFinite(Number(s?.dr)) && s?.dr != null && Number(s.dr) > 0 ? { dr: Math.floor(Number(s.dr)) } : {}),
      ...(s?.ts ? { ts: str(s.ts, 12, { pattern: /^[a-z]{1,12}$/ }) } : {}),
      ...(Number.isFinite(Number(s?.vr)) && s?.vr != null ? { vr: Math.min(Math.max(Number(s.vr), 0.6), 1.6) } : {})
    })),
    visitCreatedAt: when(v.visitCreatedAt),
    calledAt: when(v.calledAt, false)
  }
}

app.post('/api/ingest/visits', express.json({ limit: '2mb', verify: (req, res, buf) => { req.rawBody = buf } }), wrap(async (req, res) => {
  const timestamp = req.get('x-mediq-timestamp')
  const signature = req.get('x-mediq-signature') || ''
  const hospital = String(req.get('x-mediq-site') || '')
  const SECRET = HOSPITALS.get(hospital) // the hospital code says which secret to check; it is only trusted once the signature is right
  if (!SECRET || !timestamp || !req.rawBody) // (no hospitals listed = the read-only way: nothing is accepted here) return res.status(401).json({ error: 'unauthorized' })
  if (!(Math.abs(Date.now() - Number(timestamp)) <= MAX_CLOCK_SKEW_MS)) return res.status(401).json({ error: 'request too old or clock is wrong' })
  const expected = crypto.createHmac('sha256', SECRET).update(`${timestamp}.`).update(req.rawBody).digest()
  const given = Buffer.from(/^[0-9a-f]+$/i.test(signature) ? signature : '', 'hex')
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return res.status(401).json({ error: 'unauthorized' })

  let visits
  try {
    if (!Array.isArray(req.body?.visits) || req.body.visits.length > 200) throw new BadPayload('visits must be an array of at most 200')
    visits = req.body.visits.map(cleanVisit)
  } catch (e) {
    if (e instanceof BadPayload) return res.status(400).json({ error: e.message })
    throw e
  }
  const accepted = visits.length ? await db.upsertVisits(hospital, visits) : 0

  // realtime: tell whoever is watching one of these visits (read back, so they get exactly what is stored)
  const watched = visits.map(v => v.visitCode).filter(code => io.sockets.adapter.rooms.get(`ticket:${hospital}:${code}`)?.size)
  if (watched.length) for (const t of await db.findMany(hospital, [...new Set(watched)])) io.to(`ticket:${hospital}:${t.code}`).emit('ticket:update', t)

  res.json({ received: visits.length, accepted })
}))

// ---------- reading: patients, by their private tracking code ----------
const readLimit = rateLimit(60, 60_000)

// /api/tickets/<hospital code>/<tracking code>  (a link without the hospital code works only when one hospital sends here)
async function readTicket (hospital, rawKey) {
  const key = String(rawKey).trim()
  if (!hospital || !HOSPITAL_CODE.test(hospital)) return null
  if (/^[0-9A-Fa-f]{6}$/.test(key)) return db.findByCode(hospital, key.toUpperCase())
  if (ALLOW_NUMBER_LOOKUP && /^[A-Za-z0-9]{1,10}$/.test(key)) return db.findTodayByNumber(hospital, key.toUpperCase())
  return null
}
const notFound = (res) => res.status(404).json({ error: 'ไม่พบคิว กรุณาตรวจสอบรหัสติดตามบนบัตรคิว' })
app.get('/api/tickets/:hospital/:key', readLimit, wrap(async (req, res) => {
  const ticket = HOSPITAL_CODE.test(req.params.hospital) ? await readTicket(req.params.hospital, req.params.key) : null
  if (!ticket) return notFound(res)
  res.json(ticket)
}))
app.get('/api/tickets/:key', readLimit, wrap(async (req, res) => {
  const ticket = await readTicket(onlyHospital, req.params.key)
  if (!ticket) return notFound(res)
  res.json(ticket)
}))

// ---------- the room of a call, spoken on the patient's phone ----------
// The tracking page says "ถึงคิวของคุณแล้ว กรุณาไปที่" (a clip of its own) and then the room, e.g. "จุดลงทะเบียน 1 ค่ะ": made once per room name with
// the same female voice as the hospital's display (Google Translate voice, no key) and kept in data/voice-place. Only the room of a queue that is
// being followed can be asked for (no text from the visitor reaches Google): nothing about the patient is sent.
const PLACE_DIR = path.resolve(process.env.VOICE_PLACE_DIR || 'data/voice-place')
const placeMaking = new Map()
async function placeClip (label) {
  const file = crypto.createHash('sha1').update(label).digest('hex').slice(0, 16) + '.mp3'
  const full = path.join(PLACE_DIR, file)
  if (fs.existsSync(full)) return file
  if (!placeMaking.has(file)) {
    placeMaking.set(file, (async () => {
      const r = await fetch(`https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=th&q=${encodeURIComponent(label + ' ค่ะ')}`, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) })
      const buf = Buffer.from(await r.arrayBuffer())
      if (!r.ok || buf.length < 1000 || buf[0] === 0x3c) throw new Error('voice not made')
      fs.mkdirSync(PLACE_DIR, { recursive: true })
      fs.writeFileSync(full, buf)
      return file
    })().finally(() => placeMaking.delete(file)))
  }
  return placeMaking.get(file)
}
app.get('/api/voice/place', readLimit, wrap(async (req, res) => {
  const hospital = String(req.query.hospital || onlyHospital || '')
  const ticket = HOSPITAL_CODE.test(hospital) ? await readTicket(hospital, String(req.query.code || '')) : null
  const label = String(ticket?.steps?.[ticket.stepIndex]?.counterLabel || ticket?.counter || '').trim().slice(0, 40)
  if (!label || !['called', 'serving'].includes(ticket.status)) return res.json({ urls: [] })
  try { res.json({ urls: ['/api/voice/place-file/' + await placeClip(label)] }) } catch { res.json({ urls: [] }) } // no internet: the page says its own sentence
}))
app.get('/api/voice/place-file/:file', (req, res) => {
  if (!/^[0-9a-f]{16}\.mp3$/.test(req.params.file)) return res.status(404).end()
  res.sendFile(path.join(PLACE_DIR, req.params.file), { maxAge: '7d' }, (e) => { if (e) res.status(404).end() })
})

// ---------- finding a queue without the slip: HN or ID card number ----------
// The site holds only keyed hashes (QDEE_LOOKUP_SECRET, the same value as on the hospital servers): what was typed is hashed the same way and compared.
// Strict limit per address so numbers cannot be run through.
const LOOKUP_SECRET = process.env.QDEE_LOOKUP_SECRET || ''
const lookupLimit = rateLimit(10, 10 * 60_000)
app.post('/api/lookup', lookupLimit, express.json({ limit: '2kb' }), wrap(async (req, res) => {
  if (!LOOKUP_SECRET) return res.status(503).json({ error: 'ยังไม่เปิดให้ค้นหาด้วย HN / เลขบัตรประชาชน' })
  const hospital = String(req.body?.hospital || onlyHospital || '')
  const typed = String(req.body?.id || '').slice(0, 30)
  if (!HOSPITAL_CODE.test(hospital)) return res.status(400).json({ error: 'กรุณาเลือกโรงพยาบาลก่อน' })
  if (!normId(typed) && !normHn(typed)) return res.status(400).json({ error: 'กรุณากรอกรหัสบนบัตรคิว HN (เช่น 6097/69) หรือเลขบัตรประชาชน 13 หลัก' })
  const key = keyOfTyped(LOOKUP_SECRET, hospital, typed)
  const found = key ? await db.findByLookupKey(hospital, key) : []
  if (!found.length) return res.status(404).json({ error: 'ไม่พบคิวของวันนี้ กรุณาตรวจสอบรหัสบนบัตรคิว HN หรือเลขบัตรประชาชน' })
  res.json({ tickets: found.map(t => ({ code: t.code, number: t.number, departmentName: t.departmentName, status: t.status })) })
}))

// ---------- Web Push: alerts on the lock screen even when the page is closed ----------
const pushLimit = rateLimit(30, 60_000)
app.get('/api/push/key', (req, res) => res.json({ enabled: push.enabled, key: push.publicKey() }))
const pushTarget = (req) => {
  const hospital = String(req.body?.hospital || onlyHospital || '')
  const code = String(req.body?.code || '').toUpperCase()
  return HOSPITAL_CODE.test(hospital) && /^[0-9A-F]{6}$/.test(code) ? { hospital, code } : null
}
app.post('/api/push/subscribe', pushLimit, express.json({ limit: '8kb' }), wrap(async (req, res) => {
  if (!push.enabled) return res.status(503).json({ error: 'ระบบแจ้งเตือนยังไม่เปิดใช้งาน' })
  const t = pushTarget(req)
  if (!t || !(await db.findByCode(t.hospital, t.code))) return notFound(res)
  if (!push.subscribe(t.hospital, t.code, req.body.subscription)) return res.status(400).json({ error: 'สมัครรับแจ้งเตือนไม่ได้' })
  res.json({ ok: true })
}))
app.post('/api/push/unsubscribe', pushLimit, express.json({ limit: '8kb' }), (req, res) => {
  const t = pushTarget(req)
  if (t && typeof req.body?.endpoint === 'string') push.unsubscribe(t.hospital, t.code, req.body.endpoint)
  res.json({ ok: true })
})

// ---------- stars after paying: 1-5, once per visit (may be changed the same day) ----------
const rateLimitMw = rateLimit(20, 10 * 60_000)
app.post('/api/rate', rateLimitMw, express.json({ limit: '1kb' }), wrap(async (req, res) => {
  const hospital = String(req.body?.hospital || onlyHospital || '')
  const code = String(req.body?.code || '').toUpperCase()
  const stars = Number(req.body?.stars)
  if (!HOSPITAL_CODE.test(hospital) || !/^[0-9A-F]{6}$/.test(code)) return notFound(res)
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return res.status(400).json({ error: 'กรุณาเลือก 1 ถึง 5 ดาว' })
  const t = await db.findByCode(hospital, code)
  if (!t) return notFound(res)
  if (!rating.canRate(t)) return res.status(409).json({ error: 'ให้คะแนนได้หลังชำระเงินเสร็จ' })
  const comment = rating.cleanComment(req.body?.comment)
  rating.saveRating(hospital, code, stars, t.steps.find(rating.isPayStep)?.name || '', comment, rating.cleanTopics(req.body?.topics, rating.itemNames(t)), rating.itemNames(t))
  res.json({ ok: true, stars, comment })
}))

// ---------- the monthly report of the stars, per branch ----------
// Signing in = pick a branch + its password. ONLINE_REPORT_KEYS="11854:<password>,24191:<password>" (one per branch, sees that branch only);
// ONLINE_REPORT_KEY = the head office password (pick "ทุกสาขา": sees every branch; it also opens any single branch).
// The hospital code only says which branch: it is printed on every slip, so it is never the password. Passwords: at least 8 characters.
// A wrong password is counted per address: 10 wrong in 10 minutes = locked out for the rest of those minutes.
const REPORT_MIN = 8
const REPORT_ALL = (process.env.ONLINE_REPORT_KEY || '').length >= REPORT_MIN ? process.env.ONLINE_REPORT_KEY : ''
const REPORT_BRANCH = new Map() // hospital code -> password
for (const pair of String(process.env.ONLINE_REPORT_KEYS || '').split(',')) {
  const i = pair.indexOf(':'); const c = pair.slice(0, i).trim(); const k = pair.slice(i + 1).trim()
  if (i > 0 && HOSPITAL_CODE.test(c) && k.length >= REPORT_MIN && k !== c) REPORT_BRANCH.set(c, k)
}
const sameKey = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y) }
const reportFails = new Map() // address -> { n, reset }
setInterval(() => { const now = Date.now(); for (const [k, v] of reportFails) if (v.reset < now) reportFails.delete(k) }, 60_000).unref()
const reportLimit = rateLimit(120, 10 * 60_000)
const hospitalNames = async () => {
  if (Date.now() - hospitalsCache.at > 60_000) hospitalsCache = { at: Date.now(), list: await db.listHospitals() }
  return new Map(hospitalsCache.list.map(h => [h.code, h.name]))
}
// the branches that can sign in (names only, the same as the public list of hospitals) and whether the head office can
app.get('/api/report/branches', reportLimit, wrap(async (req, res) => {
  const names = await hospitalNames()
  res.json({ all: !!REPORT_ALL, branches: [...REPORT_BRANCH.keys()].map(code => ({ code, name: names.get(code) || code })).sort((a, b) => a.name.localeCompare(b.name, 'th')) })
}))
app.get('/api/report/ratings', reportLimit, wrap(async (req, res) => {
  if (!REPORT_ALL && !REPORT_BRANCH.size) return res.status(503).json({ error: 'ยังไม่ได้ตั้งรหัสผ่านดูรายงานบนเซิร์ฟเวอร์ (ONLINE_REPORT_KEYS)' })
  const f = reportFails.get(req.ip)
  if (f && f.n >= 10 && f.reset > Date.now()) return res.status(429).json({ error: `ใส่รหัสผ่านผิดหลายครั้ง ลองใหม่ในอีก ${Math.ceil((f.reset - Date.now()) / 60000)} นาที` })
  const key = String(req.get('x-report-key') || '').slice(0, 200)
  const want = String(req.get('x-report-branch') || '')
  const all = !want && !!REPORT_ALL && sameKey(key, REPORT_ALL)
  const one = want && HOSPITAL_CODE.test(want) && ((REPORT_BRANCH.has(want) && sameKey(key, REPORT_BRANCH.get(want))) || (REPORT_ALL && sameKey(key, REPORT_ALL))) ? want : null
  if (!all && !one) {
    const x = f && f.reset > Date.now() ? f : { n: 0, reset: Date.now() + 10 * 60_000 }
    x.n++; reportFails.set(req.ip, x)
    return res.status(401).json({ error: 'สาขาหรือรหัสผ่านไม่ถูกต้อง' })
  }
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month || '')) ? String(req.query.month) : new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7)
  const [y, m] = month.split('-').map(Number)
  const prev = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`
  const names = await hospitalNames()
  const codes = one ? [one] : [...new Set([...names.keys(), ...rating.hospitalsOf(month), ...rating.hospitalsOf(prev)])]
  const branches = codes.map(code => {
    const now = rating.summarize(code, month); const before = rating.summarize(code, prev)
    return { code, name: names.get(code) || code, ...now, prev: { count: before.count, avg: before.avg, satisfied: before.satisfied } }
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'th'))
  res.set('Cache-Control', 'no-store')
  res.json({ month, prevMonth: prev, scope: one ? 'branch' : 'all', topics: rating.TOPICS, branches })
}))

// the hospitals of this site (names for the card and the picker of the search form); cached for a minute
let hospitalsCache = { at: 0, list: [] }
app.get('/api/hospitals', readLimit, wrap(async (req, res) => {
  if (Date.now() - hospitalsCache.at > 60_000) hospitalsCache = { at: Date.now(), list: await db.listHospitals() }
  res.json({ default: onlyHospital || '', hospitals: hospitalsCache.list, rating: true }) // rating: this site takes the stars after paying
}))

app.get('/api/health', async (req, res) => {
  try { await db.ping(); res.json({ ok: true, time: Date.now() }) } catch (e) { res.status(503).json({ ok: false, error: 'database not reachable', detail: String(e.message).slice(0, 160) }) }
})

io.on('connection', socket => {
  const watching = new Set()
  // the page says { hospital, code } (a plain code = the only hospital)
  const parse = (arg) => {
    const hospital = String(typeof arg === 'object' && arg ? arg.hospital || onlyHospital || '' : onlyHospital || '')
    const code = String(typeof arg === 'object' && arg ? arg.code : arg || '').toUpperCase()
    return HOSPITAL_CODE.test(hospital) && /^[0-9A-F]{6}$/.test(code) ? { room: `ticket:${hospital}:${code}`, hospital, code } : null
  }
  socket.on('track', async (arg) => {
    const t = parse(arg)
    if (!t || (!watching.has(t.room) && watching.size >= 5)) return
    try {
      const ticket = await db.findByCode(t.hospital, t.code)
      if (!ticket) return
      watching.add(t.room)
      socket.join(t.room)
      socket.emit('ticket:update', ticket)
    } catch { /* the page keeps working from its own fetches */ }
  })
  socket.on('untrack', (arg) => { const t = parse(arg); if (t) { watching.delete(t.room); socket.leave(t.room) } })
})

// ---------- realtime for the PULL way: the hospital writes into the staging database, so the people watching a visit are served by looking again ----------
// (every few seconds, only for the visits somebody is watching, and only what changed is sent)
const lastSent = new Map() // room -> what was last sent
setInterval(async () => {
  try {
    const byHospital = new Map()
    for (const [room, members] of io.sockets.adapter.rooms) {
      if (!room.startsWith('ticket:') || !members.size) continue
      const [, hospital, code] = room.split(':')
      if (!byHospital.has(hospital)) byHospital.set(hospital, [])
      byHospital.get(hospital).push(code)
    }
    for (const room of [...lastSent.keys()]) if (!io.sockets.adapter.rooms.get(room)?.size) lastSent.delete(room)
    for (const [hospital, codes] of byHospital) {
      for (const t of await db.findMany(hospital, codes)) {
        const room = `ticket:${hospital}:${t.code}`
        const sig = JSON.stringify(t)
        if (lastSent.get(room) === sig) continue
        lastSent.set(room, sig)
        io.to(room).emit('ticket:update', t)
      }
    }
  } catch (e) { console.error('[online] watch poll failed:', e.message) }
}, Math.max(1000, Number(process.env.ONLINE_PULL_INTERVAL_MS) || 2000)).unref()

// the alerts are checked on their own (not only for people who have the page open)
if (push.enabled) {
  console.log('🔔 Web Push is on')
  setInterval(() => push.tick(db).catch(e => console.error('[push]', e.message)), Math.max(2000, Number(process.env.ONLINE_PULL_INTERVAL_MS) || 2000)).unref()
}

// ---------- the tracking page itself ----------
const dist = path.resolve(process.env.ONLINE_PUBLIC_DIST || '../frontend/dist-standalone/track')
if (fs.existsSync(path.join(dist, 'index.html'))) {
  app.use(express.static(dist, { index: false, maxAge: '1h' }))
  app.use('/_apps/track', express.static(dist, { index: false, maxAge: '1h' }))
  app.get(/^\/(?!api|socket\.io).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')))
} else {
  console.warn(`(no tracking page found in ${dist}: only the API is served. Build it with: cd ../frontend && npm run build:standalone -- track)`)
}

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' })
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too large' })
  console.error('[online]', err.message)
  res.status(500).json({ error: 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง' })
})

// the online copy lives one day: everything before today is dropped (at start and every hour)
const purge = () => db.purgeOld(0).then(n => n && console.log(`purged ${n} old visits`)).catch(e => console.error('[online] purge failed:', e.message))
purge()
setInterval(purge, 3600 * 1000).unref()

// HOST=127.0.0.1 when a reverse proxy (nginx) on the same machine is the only way in
const HOST = process.env.HOST || ''
const onListen = () => console.log(`🌐 Qdee Online listening on http://${HOST || 'localhost'}:${PORT}`)
if (HOST) server.listen(PORT, HOST, onListen); else server.listen(PORT, onListen)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await db.close(); process.exit(0) })
