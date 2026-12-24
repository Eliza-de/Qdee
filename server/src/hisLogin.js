// Sign in with the hospital's own user list: the stored procedure Getuid (Smart-Que / HIS side), instead of MediQ passwords.
//
//   - The server calls the procedure itself and compares the username and password here; the list never goes to a browser.
//   - The database login used for this should be able to EXECUTE that one procedure and nothing else (server/sql/006_*.sql).
//   - The procedure returns every user, so the result is kept for a few seconds (a login is not a query storm on the HIS server).
//   - Passwords are never stored or logged by MediQ; a signed-in HIS user becomes a MediQ account with no password of its own.
//
// Two ways to read the list: the procedure Getuid, or (HIS_LOGIN_USER_TABLE, e.g. [BITHIS].[dbo].[UidMst], with HIS_LOGIN_PWD_FUNC) the HIS table itself.
// Turned on by HIS_LOGIN_SERVER (+ HIS_LOGIN_USER / HIS_LOGIN_PASSWORD). Without it nothing here runs and only MediQ accounts sign in.
import crypto from 'node:crypto'
import sql from 'mssql'

const config = () => ({
  server: process.env.HIS_LOGIN_SERVER || '',
  database: process.env.HIS_LOGIN_DATABASE || 'Que_lcb',
  user: process.env.HIS_LOGIN_USER || '',
  password: process.env.HIS_LOGIN_PASSWORD || '',
  proc: process.env.HIS_LOGIN_PROC || 'dbo.Getuid'
})

// Either a direct database login (HIS_LOGIN_SERVER) or the Smart-Que API that already serves this list (HIS_LOGIN_URL, e.g. http://host:port/api/Select/uid)
const apiUrl = () => (process.env.HIS_LOGIN_URL || '').trim()
export const hisLoginEnabled = () => !!config().server || !!apiUrl()

const list = (v) => String(v || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean)
// "PHA:PHA,XRAY:XRY,D111:DEN,EDPS:*,X:GEN+PED" = Getuid's UidDepCod -> MediQ department id(s): join several with +, * = every department.
// HIS_LOGIN_DEPT_DEFAULT (e.g. GEN+PED) is used for UidDepCod codes that are not listed; without it an unlisted code is used as it is.
const deptMap = () => Object.fromEntries(list(process.env.HIS_LOGIN_DEPT_MAP).map(p => p.split(':').map(x => x.trim())).filter(p => p.length === 2))

const CACHE_MS = 10_000
const TIMEOUT_MS = 8_000
let pool = null
let cache = { at: 0, rows: null }
let loading = null

async function connect () {
  if (pool) return pool
  const c = config()
  const p = new sql.ConnectionPool({
    server: c.server, database: c.database, user: c.user, password: c.password,
    requestTimeout: TIMEOUT_MS, connectionTimeout: TIMEOUT_MS,
    pool: { max: 2, min: 0, idleTimeoutMillis: 30_000 },
    options: { encrypt: process.env.HIS_LOGIN_ENCRYPT === 'true', trustServerCertificate: true }
  })
  p.on('error', () => { pool = null })
  await p.connect()
  pool = p
  return pool
}

// one row per user, lower-cased column names (Uidcod, UidNam, Uidpwd, UidDepCod, UidExpDte, UidPrtCod ...)
// stale: a list read a moment ago is good enough (is this user a doctor? asked at every queue request of the staff page): it is answered at once and read
// again in the background, so the page never waits on the HIS for it. A sign-in always waits for a fresh list (a password just changed).
async function users ({ stale = false } = {}) {
  if (cache.rows && Date.now() - cache.at < CACHE_MS) return cache.rows
  if (stale && cache.rows && Date.now() - cache.at < 10 * 60_000) { users().catch(() => {}); return cache.rows }
  loading ??= (async () => {
    try {
      let recordset
      if (apiUrl()) {
        const r = await fetch(apiUrl(), { headers: process.env.HIS_LOGIN_URL_TOKEN ? { Authorization: `Bearer ${process.env.HIS_LOGIN_URL_TOKEN}` } : {}, signal: AbortSignal.timeout(TIMEOUT_MS) })
        if (!r.ok) throw new Error(`HIS user API answered ${r.status}`)
        recordset = await r.json()
        if (!Array.isArray(recordset)) throw new Error('HIS user API did not return a list')
      } else if (process.env.HIS_LOGIN_USER_TABLE) {
        // straight from the HIS user table (no Smart-Que objects): the same columns and expiry rule Getuid returns
        const ident = (name) => { const v = process.env[name] || ''; if (!/^[A-Za-z0-9_.[\]]*$/.test(v)) throw new Error(`${name} has characters that are not allowed`); return v }
        const table = ident('HIS_LOGIN_USER_TABLE')
        const fn = ident('HIS_LOGIN_PWD_FUNC') // optional: HIS function that turns the stored value into the password, e.g. [BITHIS].[dbo].[GetUserPassword]
        const pwd = fn ? `${fn}(Uidcod, Uidpwd)` : 'Uidpwd'
        recordset = (await (await connect()).request().query(`SELECT Uidcod, UidNam, UidEngNam, ${pwd} AS Uidpwd, UidDepCod, UidExpDte, UidDtrYon, UidPrtCod FROM ${table} WITH (NOLOCK)`)).recordset || [] // expiry is checked below (expired()): a stray text value in UidExpDte must not break the whole list
      } else recordset = (await (await connect()).request().execute(config().proc)).recordset || []
      const rows = recordset.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), typeof v === 'string' ? v.trim() : v])))
      cache = { at: Date.now(), rows }
      return rows
    } catch (e) {
      pool = null
      throw e
    } finally { loading = null }
  })()
  return loading
}

const sameSecret = (a, b) => {
  const ha = crypto.createHash('sha256').update(String(a)).digest()
  const hb = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(ha, hb)
}

// UidExpDte as text: yyyymmdd (Buddhist or Christian year) or yyyy-mm-dd; empty / unreadable = does not expire
const todayBangkok = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '')
function expired (value) {
  const digits = String(value || '').replace(/\D/g, '')
  if (digits.length !== 8) return false
  let year = Number(digits.slice(0, 4))
  if (year > 2400) year -= 543
  return `${String(year).padStart(4, '0')}${digits.slice(4)}` < todayBangkok()
}

// Result: { user } on success, { reason } when the name/password are wrong, expired or not mapped to a role.
export async function checkHisLogin (username, password) {
  const code = String(username || '').trim().toUpperCase()
  const rows = await users() // throws when the database cannot be reached
  const row = rows.find(r => String(r.uidcod || '').toUpperCase() === code)
  const stored = row ? String(row.uidpwd ?? '') : ''
  // compare even when the user is unknown, so timing does not show which names exist
  // same rule as Smart-Que's login page: a user with no password in HIS signs in with an empty password field
  const given = String(password ?? '').trim()
  const ok = sameSecret(given, row ? stored : crypto.randomBytes(16).toString('hex')) && !!row
  // why it failed, for the audit trail only (never the password itself): no such code / HIS has a password and it differs / HIS has none but one was typed
  if (!ok) return { reason: 'wrong', why: !row ? 'unknown-code' : stored === '' ? 'his-has-no-password' : 'password-differs' }
  if (expired(row.uidexpdte)) return { reason: 'expired', code }

  const admins = list(process.env.HIS_LOGIN_ADMINS)
  const supervisors = list(process.env.HIS_LOGIN_SUPERVISORS)
  const dep = String(row.uiddepcod || '').trim().toUpperCase()
  const map = deptMap()
  const split = (v) => String(v).split('+').map(x => x.trim()).filter(Boolean)
  const depts = map[dep] ? split(map[dep]) : process.env.HIS_LOGIN_DEPT_DEFAULT ? split(list(process.env.HIS_LOGIN_DEPT_DEFAULT)[0]) : dep ? [dep] : []
  const name = String(row.uidnam || row.uidengnam || code).slice(0, 60)
  // admins: by user code (HIS_LOGIN_ADMINS) or by whole department code (HIS_LOGIN_ADMIN_DEPTS, e.g. EDPS)
  if (admins.includes(code) || list(process.env.HIS_LOGIN_ADMIN_DEPTS).includes(dep)) return { user: { code, name, role: 'admin', depts: [] } }
  if (supervisors.includes(code)) return { user: { code, name, role: 'supervisor', depts: [] } }
  return { user: { code, name, role: 'staff', depts, isDoctor: String(row.uidprtcod || '').toUpperCase() === 'DTR' } }
}

// Is this HIS user a doctor (user type DTR)? Read from the user list each time, so it does not depend on what an account remembered.
export async function isHisDoctor (username) {
  const code = String(username || '').trim().toUpperCase()
  const row = (await users({ stale: true })).find(r => String(r.uidcod || '').toUpperCase() === code)
  return !!row && String(row.uidprtcod || '').toUpperCase() === 'DTR'
}

// Does this HIS user code exist (and is it not expired)? For pages another program opens with ?uid=: no password, so nothing but the
// name is learned from it. null = unknown code. Throws when the HIS list cannot be read.
export async function lookupHisUser (username) {
  const code = String(username || '').trim().toUpperCase()
  const row = (await users()).find(r => String(r.uidcod || '').toUpperCase() === code)
  if (!row) return null
  return { code, name: String(row.uidnam || row.uidengnam || code).slice(0, 60), expired: expired(row.uidexpdte) }
}

export const forgetHisCache =() => { cache = { at: 0, rows: null } }
