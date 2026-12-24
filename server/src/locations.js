// Locations: a place (a floor, a room) that has ONE printer and several PCs. A small agent on each PC says "HIS user X is sitting here now";
// the queue X registers is printed at the printer of that location.
//
//   - one user is at one PC at a time: when X identifies on another PC the first PC is released (it is told on its next beat)
//   - one PC has one user at a time: a new user identifying there replaces the old one
//   - a PC that stops sending beats for AGENT_TTL_SEC (default 120) no longer counts
//   - the agent proves itself with the location's key (shown once when the location is made; only its hash is kept)
// Sessions live in memory only (they are rebuilt by the agents' beats after a restart).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const FILE = process.env.LOCATIONS_FILE || path.resolve('data/locations.json')
const TTL_MS = Math.max(20, Number(process.env.AGENT_TTL_SEC) || 120) * 1000
const fail = (status, message) => Object.assign(new Error(message), { status })

let locations = null
const load = () => { if (!locations) { try { locations = JSON.parse(fs.readFileSync(FILE, 'utf8')).locations || [] } catch { locations = [] } } return locations }
function save () {
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, JSON.stringify({ locations }, null, 1))
}
const hash = (key) => crypto.createHash('sha256').update(String(key)).digest('hex')
const newKey = () => crypto.randomBytes(24).toString('hex')
const pub = ({ keyHash, ...l }) => l

export const listLocations = () => load().map(pub)
export const getLocation = (id) => load().find(l => l.id === id) || null

export function createLocation ({ name, printerId }) {
  const nm = String(name || '').trim().slice(0, 60)
  if (!nm) throw fail(400, 'ใส่ชื่อ Location')
  if (load().some(l => l.name === nm)) throw fail(409, `ชื่อ ${nm} ซ้ำ`)
  const key = newKey()
  const location = { id: `loc-${crypto.randomBytes(3).toString('hex')}`, name: nm, printerId: String(printerId || ''), keyHash: hash(key) }
  locations.push(location); save()
  return { location: pub(location), key } // the key is shown once
}
export function updateLocation (id, { name, printerId }) {
  const l = getLocation(id)
  if (!l) throw fail(404, 'ไม่พบ Location')
  if (name !== undefined) {
    const nm = String(name).trim().slice(0, 60)
    if (!nm) throw fail(400, 'ใส่ชื่อ Location')
    if (locations.some(x => x.id !== id && x.name === nm)) throw fail(409, `ชื่อ ${nm} ซ้ำ`)
    l.name = nm
  }
  if (printerId !== undefined) l.printerId = String(printerId || '')
  save()
  return pub(l)
}
export function regenerateKey (id) {
  const l = getLocation(id)
  if (!l) throw fail(404, 'ไม่พบ Location')
  const key = newKey(); l.keyHash = hash(key); save()
  return { location: pub(l), key }
}
export function deleteLocation (id) {
  const i = load().findIndex(l => l.id === id)
  if (i < 0) throw fail(404, 'ไม่พบ Location')
  locations.splice(i, 1); save()
  for (const [uid, s] of byUid) if (s.locationId === id) dropSession(uid)
}

export function locationForKey (key) {
  if (!key) return null
  const h = Buffer.from(hash(key))
  return load().find(l => { const k = Buffer.from(l.keyHash); return k.length === h.length && crypto.timingSafeEqual(k, h) }) || null
}

// ---- who sits where ----
const byUid = new Map() // UID -> { uid, name, locationId, clientId, host, ip, since, lastSeen }
const byClient = new Map() // clientId -> UID
const released = new Map() // clientId -> { uid, at, host }: told on its next beat that the user went to another PC
const fresh = (s) => s && Date.now() - s.lastSeen < TTL_MS

function dropSession (uid) {
  const s = byUid.get(uid)
  if (!s) return
  byUid.delete(uid)
  if (byClient.get(s.clientId) === uid) byClient.delete(s.clientId)
}

export function identify (location, { clientId, host = '', ip = '', uid, name = '' }) {
  const id = String(uid || '').trim().toUpperCase()
  const cid = String(clientId || '').trim().slice(0, 64)
  if (!id) throw fail(400, 'ใส่รหัสผู้ใช้')
  if (!cid) throw fail(400, 'ไม่พบรหัสเครื่อง')
  const now = Date.now()
  const old = byUid.get(id)
  if (old && old.clientId !== cid) { released.set(old.clientId, { uid: id, at: now, host: String(host).slice(0, 60) }); dropSession(id) } // the user moved: free the first PC
  const prev = byClient.get(cid)
  if (prev && prev !== id) dropSession(prev) // another user was at this PC
  released.delete(cid)
  byUid.set(id, { uid: id, name: String(name).slice(0, 60), locationId: location.id, clientId: cid, host: String(host).slice(0, 60), ip: String(ip).slice(0, 45), since: now, lastSeen: now })
  byClient.set(cid, id)
  return { uid: id, name, location: location.name }
}
export function signOut (clientId) {
  const uid = byClient.get(String(clientId))
  if (uid) dropSession(uid)
  released.delete(String(clientId))
}
// the agent's heartbeat: tells it who it is signed in as, or that the user went to another PC
export function beat (location, clientId) {
  const cid = String(clientId || '')
  const uid = byClient.get(cid)
  const s = uid && byUid.get(uid)
  if (s && s.locationId === location.id) { s.lastSeen = Date.now(); return { uid: s.uid, name: s.name, location: location.name } }
  const r = released.get(cid)
  if (r) { if (Date.now() - r.at > 10 * 60_000) released.delete(cid); return { uid: null, location: location.name, released: { uid: r.uid, host: r.host } } }
  return { uid: null, location: location.name }
}

// the printer of the location where this user is sitting now (null = no PC has reported this user lately)
export function printerIdForUid (uid) {
  const s = byUid.get(String(uid || '').trim().toUpperCase())
  if (!fresh(s)) return null
  return getLocation(s.locationId)?.printerId || null
}
export function sessionsView () {
  return [...byUid.values()].map(s => ({ ...s, location: getLocation(s.locationId)?.name || '', online: fresh(s), idleSec: Math.round((Date.now() - s.lastSeen) / 1000) })).sort((a, b) => a.location.localeCompare(b.location) || a.uid.localeCompare(b.uid))
}
// for tests only
export const _reset = () => { byUid.clear(); byClient.clear(); released.clear(); locations = [] }
