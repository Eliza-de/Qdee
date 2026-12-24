// Per-person login, roles and permissions. Everything is checked on the server; the browser only holds a session token.
//  - passwords: scrypt with a per-user salt, compared in constant time
//  - sessions: random token, only its sha256 is stored, sliding expiry
//  - audit: every change a signed-in user makes is appended to the audit trail
// Users, sessions and the audit trail live in the storage (SQL Server tables, or JSON files in demo mode).
import crypto from 'node:crypto'
import { httpError, getDept, getDoctor, getStorage } from './store.js'
import { hisLoginEnabled, checkHisLogin } from './hisLogin.js'

const SESSION_MS = (Number(process.env.SESSION_DAYS) || 7) * 86400000
// SESSION_IDLE_MINUTES: a session with no request for this long is signed out (0 = only SESSION_DAYS applies). SINGLE_SESSION (default on): signing in
// again (on another PC) signs the older session of the same person out; SINGLE_SESSION=false lets one account be open on several PCs (e.g. a shared admin)
const IDLE_MS = Math.max(0, Number(process.env.SESSION_IDLE_MINUTES) || 0) * 60000
const SINGLE_SESSION = String(process.env.SINGLE_SESSION ?? 'true').toLowerCase() !== 'false'
const MAX_FAILS = 5
const LOCK_MS = 10 * 60 * 1000

export const PERMISSIONS = {
  'queue.call': 'เรียกคิว / ให้บริการ',
  'doctor.assign': 'กำหนดแพทย์ประจำห้อง',
  'report.view': 'ดูรายงาน',
  'master.manage': 'ตั้งค่าระบบ (แผนก แพทย์ จอ สื่อ เครื่องพิมพ์)',
  'queue.reset': 'รีเซ็ตคิวของวัน',
  'users.manage': 'จัดการผู้ใช้'
}

export const ROLES = {
  admin: { label: 'ผู้ดูแลระบบ', permissions: Object.keys(PERMISSIONS) },
  supervisor: { label: 'หัวหน้างาน', permissions: ['queue.call', 'doctor.assign', 'report.view', 'master.manage'] },
  staff: { label: 'เจ้าหน้าที่', permissions: ['queue.call', 'doctor.assign', 'report.view'] }, // report.view: only their own departments (see /api/staff/report)
  reporter: { label: 'ดูรายงานเท่านั้น', permissions: ['report.view'] }
}

// An account that signs in with the hospital (HIS) user list has no password of its own: its salt carries this marker
// (stored in the same column as every salt, so it survives a restart on either storage).
const HIS_SALT = 'his'.padEnd(32, '0')
const isHisUser = (u) => u?.salt === HIS_SALT

let users = []
let sessions = {} // sha256(token) -> { userId, expires }

export async function initAuth () {
  const storage = getStorage()
  users = (await storage.loadArea('users')) ?? []
  sessions = (await storage.loadArea('sessions')) ?? {}
  storage.register('users', () => users)
  storage.register('sessions', () => sessions)
}

const persistUsers = () => getStorage().touch()
const persistSessions = () => getStorage().touch()

// ---------- passwords ----------
function hashPassword (password) {
  const salt = crypto.randomBytes(16).toString('hex')
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') }
}

function passwordMatches (user, password) {
  const given = crypto.scryptSync(String(password), user.salt, 64)
  const stored = Buffer.from(user.hash, 'hex')
  return given.length === stored.length && crypto.timingSafeEqual(given, stored)
}

function checkPasswordStrength (password, username) {
  if (String(password).length < 8) throw httpError(400, 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร')
  if (String(password).toLowerCase() === username) throw httpError(400, 'รหัสผ่านต้องไม่เหมือนชื่อผู้ใช้')
}

// ---------- views ----------
export const permissionsOf = (user) => ROLES[user.role]?.permissions || []

export const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  role: u.role,
  roleLabel: ROLES[u.role]?.label || u.role,
  deptIds: u.deptIds || [],
  doctorId: u.doctorId || null,
  isDoctor: !!u.isDoctor,
  active: u.active,
  source: isHisUser(u) ? 'his' : 'local',
  mustChangePassword: !!u.mustChangePassword,
  lastLoginAt: u.lastLoginAt || null
})

export const can = (user, permission) => !!user && permissionsOf(user).includes(permission)
// deptIds empty = every department; admins are never limited
export const canDept = (user, departmentId) => !!user && (user.role === 'admin' || !user.deptIds?.length || user.deptIds.includes(departmentId))

// ---------- bootstrap ----------
// First start: create "admin". Its password is the old STAFF_KEY if one is set, otherwise a default, and must be changed at first login.
export function ensureAdmin (initialPassword) {
  if (users.length) return false
  const { salt, hash } = hashPassword(initialPassword)
  users.push({ id: 'admin', name: 'ผู้ดูแลระบบ', role: 'admin', deptIds: [], doctorId: null, active: true, salt, hash, mustChangePassword: true, createdAt: Date.now() })
  persistUsers()
  return true
}

// ---------- sessions ----------
const tokenKey = (token) => crypto.createHash('sha256').update(String(token)).digest('hex')

function createSession (userId) {
  const token = crypto.randomBytes(32).toString('base64url')
  sessions[tokenKey(token)] = { userId, expires: Date.now() + SESSION_MS, last: Date.now() }
  persistSessions()
  return token
}

export function userFromToken (token) {
  if (!token) return null
  const key = tokenKey(token)
  const s = sessions[key]
  if (!s) return null
  if (s.expires < Date.now() || (IDLE_MS && Date.now() - (s.last || 0) > IDLE_MS)) { delete sessions[key]; persistSessions(); return null }
  const user = users.find(u => u.id === s.userId)
  if (!user?.active) return null
  if (IDLE_MS && Date.now() - (s.last || 0) > 60000) { s.last = Date.now(); persistSessions() } // kept up to the minute without writing on every request
  if (s.expires - Date.now() < SESSION_MS / 2) { s.expires = Date.now() + SESSION_MS; persistSessions() } // sliding
  return user
}

export const tokenFromRequest = (req) => (req.get('authorization') || '').replace(/^Bearer\s+/i, '') || null
export const userFromRequest = (req) => userFromToken(tokenFromRequest(req))

const revokeSessions = (userId, exceptKey) => {
  for (const [k, s] of Object.entries(sessions)) if (s.userId === userId && k !== exceptKey) delete sessions[k]
  persistSessions()
}

export function logout (token) {
  delete sessions[tokenKey(token)]
  persistSessions()
}

// ---------- login (with a lock after repeated failures) ----------
const fails = new Map() // `${username}|${ip}` -> { count, until }

// Qdee's own accounts (e.g. "admin") are checked here and always work, even when the HIS database is down.
// Every other name is checked against the hospital's user list when that is switched on (see hisLogin.js).
export async function login (username, password, ip) {
  const id = String(username || '').trim().toLowerCase()
  const key = `${id}|${ip}`
  const f = fails.get(key)
  if (f?.until > Date.now()) throw httpError(429, 'ลองผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่')
  const fail = (why) => {
    const count = (f?.count || 0) + 1
    fails.set(key, { count, until: count >= MAX_FAILS ? Date.now() + LOCK_MS : 0 })
    audit(id, 'login.failed', { ip, ...(why ? { why } : {}) })
    return httpError(401, 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง')
  }

  let user = users.find(u => u.id === id)
  if (user && !isHisUser(user)) {
    if (!passwordMatches(user, password) || !user.active) throw fail()
  } else if (hisLoginEnabled()) {
    let result
    try { result = await checkHisLogin(id, password) } catch (e) {
      console.error('[his-login] cannot read the hospital user list:', String(e?.message || e).slice(0, 300)) // SQL's own message; no password in it
      audit(id, 'login.his-error', { ip, error: String(e?.message || e).slice(0, 200) })
      throw httpError(503, 'เชื่อมต่อฐานข้อมูลผู้ใช้ของโรงพยาบาลไม่ได้ กรุณาลองใหม่ หรือใช้บัญชีผู้ดูแลระบบของ Qdee')
    }
    if (result.reason === 'expired') {
      if (user) { user.active = false; revokeSessions(user.id); persistUsers() }
      audit(id, 'login.expired', { ip })
      throw httpError(403, 'บัญชีนี้หมดอายุการใช้งานแล้ว กรุณาติดต่อผู้ดูแลระบบ')
    }
    if (!result.user) throw fail(result.why)
    user = syncHisUser(result.user, ip)
  } else {
    // hash even for unknown users so response time does not reveal which usernames exist
    crypto.scryptSync(String(password), 'x'.repeat(32), 64)
    throw fail()
  }
  fails.delete(key)
  user.lastLoginAt = Date.now()
  persistUsers()
  audit(user.id, 'login', { ip, source: isHisUser(user) ? 'his' : 'local' })
  if (SINGLE_SESSION) revokeSessions(user.id) // the person signed in somewhere else before: that session ends
  return { token: createSession(user.id), user }
}

// Make (or refresh) the Qdee account of a person who signed in with the hospital user list.
function syncHisUser (h, ip) {
  const id = h.code.toLowerCase()
  if (!/^[a-z0-9._-]{1,30}$/.test(id)) throw httpError(400, 'รหัสผู้ใช้นี้ใช้กับ Qdee ไม่ได้ กรุณาติดต่อผู้ดูแลระบบ')
  const deptIds = h.depts.includes('*') ? [] : [...new Set(h.depts)].filter(getDept) // '*' = every department
  // hundreds of HIS users must sign in without anyone adding them: no matching department = not limited to one (deptIds empty)
  if (h.role === 'staff' && !deptIds.length && !h.depts.includes('*')) audit(id, 'login.no-department', { ip })
  const existing = users.find(u => u.id === id)
  const next = { id, name: h.name, role: h.role, deptIds, doctorId: existing?.doctorId ?? null, isDoctor: !!h.isDoctor, active: true, salt: HIS_SALT, hash: existing?.hash || crypto.randomBytes(64).toString('hex'), mustChangePassword: false, createdAt: existing?.createdAt || Date.now() }
  if (existing) {
    if (!isHisUser(existing)) throw httpError(409, 'ชื่อผู้ใช้นี้ซ้ำกับบัญชีของ Qdee')
    Object.assign(existing, next)
    return existing
  }
  users.push(next)
  audit(id, 'user.created', { role: next.role, source: 'his' })
  return next
}

export function changePassword (user, token, oldPassword, newPassword) {
  if (isHisUser(user)) throw httpError(400, 'บัญชีนี้ใช้รหัสผ่านของระบบโรงพยาบาล เปลี่ยนรหัสผ่านที่ระบบนั้น')
  if (!passwordMatches(user, oldPassword)) throw httpError(401, 'รหัสผ่านเดิมไม่ถูกต้อง')
  checkPasswordStrength(newPassword, user.id)
  if (passwordMatches(user, newPassword)) throw httpError(400, 'รหัสผ่านใหม่ต้องต่างจากเดิม')
  Object.assign(user, hashPassword(newPassword), { mustChangePassword: false })
  persistUsers()
  revokeSessions(user.id, tokenKey(token)) // other devices must sign in again
  audit(user.id, 'password.changed')
}

// ---------- user admin ----------
export const listUsers = () => users.map(publicUser)

const activeAdmins = () => users.filter(u => u.role === 'admin' && u.active)

export function saveUser (actor, id, input = {}) {
  id = String(id).trim().toLowerCase()
  if (!/^[a-z0-9._-]{3,30}$/.test(id)) throw httpError(400, 'ชื่อผู้ใช้ใช้ a-z 0-9 . _ - ยาว 3–30 ตัว')
  const existing = users.find(u => u.id === id)
  if (isHisUser(existing) && input.password) throw httpError(400, 'บัญชีที่ล็อกอินด้วยระบบโรงพยาบาลไม่มีรหัสผ่านใน Qdee (ตั้งรหัสผ่านที่ระบบโรงพยาบาล)')
  const name = String(input.name ?? existing?.name ?? '').trim().slice(0, 60)
  if (!name) throw httpError(400, 'กรุณาใส่ชื่อที่แสดง')
  const role = input.role ?? existing?.role ?? 'staff'
  if (!ROLES[role]) throw httpError(400, 'บทบาทไม่ถูกต้อง')
  const deptIds = [...new Set(input.deptIds ?? existing?.deptIds ?? [])].filter(getDept)
  const doctorId = input.doctorId === undefined ? existing?.doctorId ?? null : (input.doctorId || null)
  if (doctorId && !getDoctor(doctorId)) throw httpError(400, 'ไม่พบแพทย์ที่ผูกไว้')
  const active = input.active ?? existing?.active ?? true

  if (existing && id === actor.id && (role !== existing.role || !active)) throw httpError(409, 'ไม่สามารถเปลี่ยนบทบาทหรือปิดบัญชีของตัวเองได้')
  const next = { ...(existing || { createdAt: Date.now() }), id, name, role, deptIds, doctorId, active }
  if (input.password) {
    checkPasswordStrength(input.password, id)
    Object.assign(next, hashPassword(input.password), { mustChangePassword: true }) // set by an admin -> the person picks their own
  } else if (!existing) {
    throw httpError(400, 'ผู้ใช้ใหม่ต้องตั้งรหัสผ่านเริ่มต้น')
  }
  const others = users.filter(u => u.id !== id)
  if (!others.some(u => u.role === 'admin' && u.active) && !(next.role === 'admin' && next.active)) throw httpError(409, 'ต้องมีผู้ดูแลระบบที่ใช้งานอยู่อย่างน้อย 1 คน')

  if (existing) Object.assign(existing, next)
  else users.push(next)
  persistUsers()
  if (input.password || !active || (existing && existing.role !== role)) revokeSessions(id)
  audit(actor.id, existing ? 'user.updated' : 'user.created', { target: id, role, passwordReset: !!input.password })
  return publicUser(users.find(u => u.id === id))
}

export function removeUser (actor, id) {
  const u = users.find(x => x.id === id)
  if (!u) throw httpError(404, 'ไม่พบผู้ใช้')
  if (id === actor.id) throw httpError(409, 'ไม่สามารถลบบัญชีของตัวเองได้')
  if (u.role === 'admin' && activeAdmins().length <= 1) throw httpError(409, 'ต้องมีผู้ดูแลระบบที่ใช้งานอยู่อย่างน้อย 1 คน')
  users = users.filter(x => x.id !== id)
  persistUsers()
  revokeSessions(id)
  audit(actor.id, 'user.deleted', { target: id })
}

// ---------- audit ----------
export function audit (userId, action, detail = {}) {
  getStorage()?.appendAudit({ at: Date.now(), user: userId, action, ...detail })
}

export const readAudit = (limit = 100) => getStorage().readAudit(limit)
