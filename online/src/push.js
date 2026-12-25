// Web Push for the tracking page: a patient who allows notifications gets "nearly your turn" and "your turn" on the lock screen,
// even with the page closed / the phone asleep. Nothing personal is stored: only the push address the phone's browser made, tied to
// the (hospital code, tracking code) of the visit, in a small file next to the app. Without VAPID keys all of this is switched off.
//
//   ONLINE_VAPID_PUBLIC / ONLINE_VAPID_PRIVATE   made by:  node src/genVapid.js
//   ONLINE_VAPID_SUBJECT                          mailto:you@hospital.example (the push services ask for a contact)
//   ONLINE_PUSH_AT                                tell the patient when this many turns are left before theirs (default "2,1,0": two left, one left, next is yours)
//   ONLINE_DATA_DIR                               where push-subs.json lives (default ./data)
import fs from 'node:fs'
import path from 'node:path'
import webpush from 'web-push'
import { waitWords, roomName } from './waitPlace.js'

const PUBLIC = process.env.ONLINE_VAPID_PUBLIC || ''
const PRIVATE = process.env.ONLINE_VAPID_PRIVATE || ''
const SUBJECT = process.env.ONLINE_VAPID_SUBJECT || 'mailto:admin@example.com'
const AT = [...new Set(String(process.env.ONLINE_PUSH_AT || '2,1,0').split(',').map(x => Number(x.trim())).filter(x => Number.isInteger(x) && x >= 0 && x <= 20))].sort((a, b) => b - a)
const FIRST = AT.length ? AT[0] : -1 // the earliest alert: from here on the patient is "near"
const FILE = path.join(path.resolve(process.env.ONLINE_DATA_DIR || './data'), 'push-subs.json')
export const enabled = !!(PUBLIC && PRIVATE)
if (enabled) webpush.setVapidDetails(SUBJECT, PUBLIC, PRIVATE)
export const publicKey = () => (enabled ? PUBLIC : '')

const MAX_PER_TICKET = 3
const MAX_TOTAL = 20000
const GONE = new Set(['done', 'cancelled'])

let subs = {} // "hospital:code" -> [{ endpoint, keys:{p256dh,auth}, step, sentNear, sentCalled, at }]
try { subs = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { /* first run */ }
let saveTimer = null
const save = () => {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(subs)); fs.renameSync(FILE + '.tmp', FILE) } catch (e) { console.error('[push] could not save:', e.message) }
  }, 500)
  saveTimer.unref?.()
}
const total = () => Object.values(subs).reduce((n, l) => n + l.length, 0)

// what the phone's browser gave us: an https push address and the two keys
export function cleanSubscription (s) {
  const endpoint = s && typeof s.endpoint === 'string' ? s.endpoint : ''
  const p256dh = s?.keys?.p256dh, auth = s?.keys?.auth
  if (!/^https:\/\/[^\s]{10,500}$/.test(endpoint) || typeof p256dh !== 'string' || typeof auth !== 'string') return null
  if (!/^[A-Za-z0-9_-]{60,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,40}$/.test(auth)) return null
  return { endpoint, keys: { p256dh, auth } }
}

export function subscribe (hospital, code, subscription) {
  const sub = cleanSubscription(subscription)
  if (!enabled || !sub) return false
  const key = `${hospital}:${code}`
  // one phone follows one visit: the visits it opened before (a ticket from an earlier visit, a test, another hospital) stop alerting it
  for (const k of Object.keys(subs)) {
    if (k === key) continue
    subs[k] = subs[k].filter(x => x.endpoint !== sub.endpoint)
    if (!subs[k].length) delete subs[k]
  }
  const list = subs[key] || (subs[key] = [])
  const i = list.findIndex(x => x.endpoint === sub.endpoint)
  if (i >= 0) { list[i] = { ...list[i], keys: sub.keys }; save(); return true }
  if (list.length >= MAX_PER_TICKET || total() >= MAX_TOTAL) return false
  list.push({ ...sub, step: -1, sent: [], sentCalled: false, at: Date.now() })
  save()
  return true
}

export function unsubscribe (hospital, code, endpoint) {
  const key = `${hospital}:${code}`
  if (!subs[key]) return
  subs[key] = subs[key].filter(x => x.endpoint !== endpoint)
  if (!subs[key].length) delete subs[key]
  save()
}

// the words of the two alerts (the same ones the page speaks)
export function messageFor (t) {
  const room = roomName(t.steps?.[t.stepIndex]?.counterLabel || t.counter, t.departmentName)
  if (t.status === 'called') return { kind: 'called', title: `ถึงคิว ${t.number} แล้ว!`, body: room ? `กรุณาไปที่ ${room}` : waitWords(t).go, urgent: true }
  if (t.status === 'waiting' && t.position >= 1 && t.position - 1 <= FIRST) {
    const left = t.position - 1
    if (left === 0) return { kind: 'ahead', left, title: 'ถัดไปคือคิวของคุณ', body: `คิว ${t.number} เป็นคิวถัดไป ${waitWords(t).near}`, urgent: true }
    return { kind: 'ahead', left, title: 'ใกล้ถึงคิวของคุณแล้ว', body: `คิว ${t.number} เหลืออีก ${left} คิว กรุณาเตรียมตัว`, urgent: false }
  }
  return null
}

// the staff pressed "call" and straight away "start": the site never saw the status "called", so tell the phone that was already
// following the visit before the call (a phone that subscribed later, or a call long ago, is left alone)
function lateCalled (t, e) {
  if (t.status !== 'serving' || e.sentCalled || !t.calledAt || e.at > t.calledAt || Date.now() - t.calledAt > 15 * 60_000) return null
  return messageFor({ ...t, status: 'called' })
}

let sender = (sub, payload, opts) => webpush.sendNotification(sub, payload, opts)
export const _setSender = (fn) => { sender = fn } // for the tests

async function pushTo (entry, hospital, code, msg) {
  const payload = JSON.stringify({ title: msg.title, body: msg.body, urgent: msg.urgent, tag: `qdee-${code}-${msg.kind}${msg.left ?? ''}`, url: `/track/${hospital}/${code}` })
  try {
    await sender({ endpoint: entry.endpoint, keys: entry.keys }, payload, { TTL: msg.kind === 'called' ? 900 : 600, urgency: 'high' })
    return true
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) return 'gone' // the phone forgot us: stop sending
    console.error('[push] send failed:', e.statusCode || e.message)
    return false
  }
}

// one pass: look at every ticket somebody asked to be told about, send what is due, forget the finished
export async function tick (db) {
  if (!enabled) return
  const byHospital = new Map()
  for (const key of Object.keys(subs)) { const [h, c] = key.split(':'); if (!byHospital.has(h)) byHospital.set(h, []); byHospital.get(h).push(c) }
  let changed = false
  for (const [hospital, codes] of byHospital) {
    let tickets
    try { tickets = await db.findMany(hospital, codes) } catch (e) { console.error('[push] read failed:', e.message); continue }
    const seen = new Set()
    for (const t of tickets) {
      seen.add(t.code)
      const key = `${hospital}:${t.code}`
      const list = subs[key] || []
      if (GONE.has(t.status)) { delete subs[key]; changed = true; continue }
      const msg = messageFor(t)
      for (const e of [...list]) {
        if (e.step !== t.stepIndex) { e.step = t.stepIndex; e.sent = []; e.sentCalled = false; changed = true } // the next step of the visit: tell again
        e.sent = e.sent || []
        const m = msg || lateCalled(t, e)
        const due = m && m.kind === 'ahead' ? AT.filter(x => x >= m.left && !e.sent.includes(x)) : []
        if (!m || (m.kind === 'called' && e.sentCalled) || (m.kind === 'ahead' && !due.length)) continue
        const r = await pushTo(e, hospital, t.code, m)
        if (r === 'gone') { subs[key] = subs[key].filter(x => x !== e); changed = true; continue }
        if (r) { if (m.kind === 'ahead') e.sent.push(...due); else { e.sentCalled = true; e.sent = [...AT] } changed = true }
      }
      if (subs[key] && !subs[key].length) delete subs[key]
    }
    // visits that disappeared (older than the site keeps) or subscriptions older than six hours
    for (const c of codes) if (!seen.has(c)) { const k = `${hospital}:${c}`; if (subs[k] && subs[k].every(x => Date.now() - x.at > 6 * 3600_000)) { delete subs[k]; changed = true } }
  }
  if (changed) save()
}

export const _state = () => subs
