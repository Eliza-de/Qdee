// Runs on the AIA-GO side. Pulls GET <FEED_URL>/api/public-feed?after=<version> from one hospital's Server Q and writes what it gets into
// AIA-GO (procedure MediQ.UpsertPublicQueueVisit, which keeps the newest version of each visit, so re-pulling is harmless).
// Nothing is kept on disk: after a restart it asks from 0 and gets today's visits again.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sql from 'mssql'

try { // .env next to this file; values already set in the real environment win
  for (const line of fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
} catch { /* no .env: settings come from the environment */ }

const env = process.env
const feedUrl = (env.FEED_URL || '').replace(/\/$/, '')
const hospital = env.HOSPITAL_CODE || ''
const schema = /^[A-Za-z0-9_]+$/.test(env.AIAGO_SQL_SCHEMA || '') ? env.AIAGO_SQL_SCHEMA : 'MediQ'
const pollMs = (Number(env.POLL_SECONDS) || 2) * 1000
const BACKOFF_MAX_MS = 60000
if (!feedUrl || !env.FEED_KEY || !/^[A-Za-z0-9]{1,10}$/.test(hospital) || !env.AIAGO_SQL_SERVER) {
  console.error('ตั้ง FEED_URL, FEED_KEY, HOSPITAL_CODE และ AIAGO_SQL_SERVER ใน .env ก่อน')
  process.exit(1)
}

let pool = null
async function db () {
  if (pool) return pool
  const p = new sql.ConnectionPool({
    server: env.AIAGO_SQL_SERVER, port: env.AIAGO_SQL_PORT ? Number(env.AIAGO_SQL_PORT) : undefined, database: env.AIAGO_SQL_DATABASE || 'AIAGO',
    user: env.AIAGO_SQL_USER, password: env.AIAGO_SQL_PASSWORD,
    options: { encrypt: env.AIAGO_SQL_ENCRYPT === 'true', trustServerCertificate: env.AIAGO_SQL_TRUST_CERT !== 'false' },
    pool: { max: 2, min: 0, idleTimeoutMillis: 30000 }, connectionTimeout: 10000, requestTimeout: 15000
  })
  p.on('error', () => { pool = null })
  await p.connect()
  pool = p
  return pool
}

let after = 0
let backoffMs = 0

async function pullOnce () { // returns true when there is more waiting
  const res = await fetch(`${feedUrl}/api/public-feed?after=${after}&limit=500`, {
    headers: { authorization: `Bearer ${env.FEED_KEY}` },
    signal: AbortSignal.timeout(10000)
  })
  if (!res.ok) throw new Error(`feed answered ${res.status}`)
  const feed = await res.json()
  if (feed.hospitalCode !== hospital) throw new Error(`feed is for hospital ${feed.hospitalCode}, expected ${hospital}`)
  if (!feed.visits.length) return false
  try {
    const p = await db()
    await p.request().input('hospitalCode', sql.VarChar(10), hospital).input('visitsJson', sql.NVarChar(sql.MAX), JSON.stringify(feed.visits)).execute(`${schema}.UpsertPublicQueueVisit`)
  } catch (e) { pool?.close().catch(() => {}); pool = null; throw e }
  after = Math.max(after, ...feed.visits.map(v => v.snapshotVersion)) // only move on once AIA-GO has it
  console.log(`${new Date().toISOString()} pulled ${feed.visits.length} visit(s), up to version ${after}`)
  return feed.more
}

async function loop () {
  for (;;) {
    let wait = pollMs
    try {
      if (await pullOnce()) wait = 0
      backoffMs = 0
    } catch (e) {
      backoffMs = Math.min(backoffMs ? backoffMs * 2 : 2000, BACKOFF_MAX_MS)
      wait = backoffMs
      console.error(`${new Date().toISOString()} ${e.message} (retry in ${wait / 1000}s)`)
    }
    await new Promise(r => setTimeout(r, wait))
  }
}

console.log(`pulling ${feedUrl} for hospital ${hospital} into ${env.AIAGO_SQL_SERVER}/${env.AIAGO_SQL_DATABASE || 'AIAGO'}.${schema}`)
loop()
