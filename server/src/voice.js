// Offline call-out voice: the announcement is put together from short recorded clips (letters, digits, a few phrases),
// the way the production Smart-Que does it. The clips live in data/voice/ and are served by this server, so the display
// speaks with no internet at all. Clips are made once with `npm run voice` (see voiceBuild.js), with whichever voice you choose.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { counterEn } from './counterEn.js'

export const VOICE_DIR = process.env.VOICE_DIR || path.resolve('data/voice')
export const CLIP_DIR = path.join(VOICE_DIR, 'clips')
export const MANIFEST_FILE = path.join(VOICE_DIR, 'manifest.json')

// How each thing is said. Queue numbers are read one character at a time ("A007" = เอ ศูนย์ ศูนย์ เจ็ด).
export const LETTERS = {
  A: 'เอ', B: 'บี', C: 'ซี', D: 'ดี', E: 'อี', F: 'เอฟ', G: 'จี', H: 'เอช', I: 'ไอ', J: 'เจ', K: 'เค', L: 'แอล', M: 'เอ็ม',
  N: 'เอ็น', O: 'โอ', P: 'พี', Q: 'คิว', R: 'อาร์', S: 'เอส', T: 'ที', U: 'ยู', V: 'วี', W: 'ดับเบิลยู', X: 'เอ็กซ์', Y: 'วาย', Z: 'แซด'
}
export const DIGITS = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า']
const TEN = 'สิบ'
const TWENTY = 'ยี่สิบ'
const ONE_AS_LAST = 'เอ็ด' // 11, 21, 31 ... (หนึ่ง becomes เอ็ด after a tens word)
const HUNDRED = 'ร้อย'
import { ROOM_WORDS } from './roomWords.js'
export { ROOM_WORDS }
export const PHRASES = { invite: 'ขอเชิญหมายเลข', at: 'ที่', cashier: 'การเงิน', pharmacy: 'รับยา', channel: 'ช่อง', end: 'ค่ะ' }

// 1..999 in Thai words, as the pieces we have clips for
export function numberPieces (n) {
  if (!Number.isInteger(n) || n < 0 || n > 999) return [String(n)]
  if (n < 10) return [DIGITS[n]]
  const out = []
  const hundreds = Math.floor(n / 100)
  const rest = n % 100
  if (hundreds) out.push(DIGITS[hundreds], HUNDRED)
  const tens = Math.floor(rest / 10)
  const units = rest % 10
  if (tens === 1) out.push(TEN)
  else if (tens === 2) out.push(TWENTY)
  else if (tens > 2) out.push(DIGITS[tens], TEN)
  if (units) out.push(units === 1 && (tens || hundreds) ? ONE_AS_LAST : DIGITS[units])
  return out
}

// "ห้องตรวจ 12" -> ["ห้องตรวจ", "สิบ", "สอง"]   (a label without a trailing number is one piece)
function counterPieces (label) {
  const m = String(label).trim().match(/^(.*?)\s*(\d+)$/)
  if (!m) return [String(label).trim()]
  return [...(m[1] ? [m[1]] : []), ...numberPieces(Number(m[2]))]
}

// The sentence as a list of pieces; every piece is a text that has (or needs) one clip.
export function piecesFor ({ number, counter, departmentId }) {
  const spoken = String(number).toUpperCase().split('').map(c => LETTERS[c] ?? (/\d/.test(c) ? DIGITS[Number(c)] : c))
  let where
  if (departmentId === 'FIN') where = [PHRASES.at, PHRASES.cashier, ...counterPieces(counter)]
  else if (departmentId === 'PHA') where = [PHRASES.pharmacy, PHRASES.at, ...counterPieces(String(counter).replace('ช่องรับยา', 'ช่อง'))]
  else where = [PHRASES.at, ...counterPieces(counter)]
  return [PHRASES.invite, ...spoken, ...where, PHRASES.end]
}

// ---- English: same idea, keys are "en:" + the text so they never clash with the Thai clips
export const EN_LETTERS = {
  A: 'ay', B: 'bee', C: 'see', D: 'dee', E: 'ee', F: 'eff', G: 'gee', H: 'aitch', I: 'eye', J: 'jay', K: 'kay', L: 'ell', M: 'em',
  N: 'en', O: 'oh', P: 'pee', Q: 'cue', R: 'are', S: 'ess', T: 'tee', U: 'you', V: 'vee', W: 'double you', X: 'ex', Y: 'why', Z: 'zee'
}
export const EN_DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
const EN_TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
export const EN_PHRASES = { calling: 'Calling number', proceed: 'Please proceed to' }

// 0..99 as words ("twenty one" = two clips), anything bigger one digit at a time
export function enNumberPieces (n) {
  if (!Number.isInteger(n) || n < 0) return [String(n)]
  if (n < 10) return [EN_DIGITS[n]]
  if (n < 20) return [EN_TEENS[n - 10]]
  if (n < 100) return [EN_TENS[Math.floor(n / 10)], ...(n % 10 ? [EN_DIGITS[n % 10]] : [])]
  return String(n).split('').map(d => EN_DIGITS[Number(d)])
}

// "Exam Room 12" -> ["Exam Room", "twelve"]
function enPlacePieces (text) {
  const m = String(text).trim().match(/^(.*?)\s*(\d+)$/)
  if (!m) return text ? [String(text).trim()] : []
  return [...(m[1] ? [m[1]] : []), ...enNumberPieces(Number(m[2]))]
}

export function piecesForEn ({ number, counter, departmentId, deptNameEn }) {
  const spoken = String(number).toUpperCase().split('').map(c => EN_LETTERS[c] ?? (/\d/.test(c) ? EN_DIGITS[Number(c)] : c))
  const place = counterEn(counter, departmentId, deptNameEn) || deptNameEn || 'the counter'
  return [EN_PHRASES.calling, ...spoken, EN_PHRASES.proceed, ...enPlacePieces(place)]
}

// the English texts that need a clip, from the departments' rooms (the room words are exactly the ones the display shows)
export function neededTextsEn (departments) {
  const texts = new Set([...Object.values(EN_LETTERS), ...EN_DIGITS, ...EN_TEENS, ...EN_TENS.filter(Boolean), ...Object.values(EN_PHRASES), ...ROOM_WORDS.map(w => w[1])])
  for (const d of departments) {
    for (const c of d.spoken || d.counters || []) {
      for (const piece of enPlacePieces(counterEn(c, d.id, d.nameEn) || d.nameEn || '')) if (!/^\d+$/.test(piece)) texts.add(piece)
    }
  }
  return [...texts].sort()
}

// Every text we need a clip for, given the departments' rooms (used by the builder)
export function neededTexts (departments) {
  const texts = new Set([...Object.values(LETTERS), ...DIGITS, TEN, TWENTY, ONE_AS_LAST, HUNDRED, ...Object.values(PHRASES), ...ROOM_WORDS.map(w => w[0])])
  for (const d of departments) {
    for (const c of d.spoken || d.counters || []) {
      const label = d.id === 'PHA' ? String(c).replace('ช่องรับยา', 'ช่อง') : c
      for (const piece of counterPieces(label)) if (!/^\d+$/.test(piece)) texts.add(piece)
    }
  }
  return [...texts].sort((a, b) => a.localeCompare(b, 'th'))
}

export const clipFileName = (text, ext) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12) + ext

// ---- speed and pitch of the call-out, one setting for every screen (set at /staff/voice)
const SETTINGS_FILE = path.join(VOICE_DIR, 'settings.json')
const clamp = (v, lo, hi) => Math.min(Math.max(Number(v) || 1, lo), hi)
// repeat = how many times a call is said (1-3)
const times = (v) => Math.min(Math.max(Math.round(Number(v)) || 1, 1), 3)
const one = (j) => ({ rate: clamp(j?.rate, 0.6, 1.6), pitch: clamp(j?.pitch, 0.7, 1.4), repeat: times(j?.repeat) })
// zones / groups may have a voice of their own: { A: { rate, pitch, repeat } }; the rest use the main one
const overrides = (m) => Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).filter(([k, v]) => /^[A-Za-z0-9_:]{1,14}$/.test(k) && v && typeof v === 'object').map(([k, v]) => [k, one(v)]))
const chimeOf = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 30 ? n : 1 } // the sound before a call: 1-10 built in, 11-30 = the hospital's own files, 0 = none
const clean = (j) => ({ ...one(j), chime: chimeOf(j?.chime), zones: overrides(j?.zones), groups: overrides(j?.groups), areas: overrides(j?.areas) }) // areas: 'PHA:P1' = a service group of the pharmacy
export function getSettings () {
  try { return clean(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))) } catch { return clean({}) }
}
export function saveSettings (input = {}) {
  const s = clean(input)
  fs.mkdirSync(VOICE_DIR, { recursive: true })
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s))
  return s
}

// ---- the clip set on disk
let cache = { mtime: 0, manifest: null }
function manifest () {
  try {
    const mtime = fs.statSync(MANIFEST_FILE).mtimeMs
    if (mtime !== cache.mtime) cache = { mtime, manifest: JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) }
    return cache.manifest
  } catch { return null }
}

const url = (file) => `/api/voice/files/${file}`

export function status () {
  const m = manifest()
  if (!m) return { available: false }
  return { available: true, engine: m.engine, voice: m.voice, quality: m.quality, createdAt: m.createdAt, clipCount: Object.keys(m.clips).length, urls: [...new Set(Object.values(m.clips))].map(url) }
}

// Clip URLs for one announcement, or null when a piece has no clip (e.g. a room renamed since the clips were made):
// the display then falls back to the online / browser voice instead of announcing half a sentence.
export function plan (query) {
  const m = manifest()
  if (!m) return null
  const en = query.lang === 'en'
  const pieces = en ? piecesForEn(query).map(p => 'en:' + p) : piecesFor(query)
  const missing = pieces.filter(p => !m.clips[p])
  // partial: the clips of the pieces that have one, for a screen that has no female voice of its own (it then says what it can in the recorded
  // female voice instead of a male one; the screen shows the full text anyway)
  if (missing.length) return { available: true, urls: null, missing: [...new Set(missing)], partial: pieces.filter(p => m.clips[p]).map(p => url(m.clips[p])) }
  return { available: true, quality: m.quality, engine: m.engine, urls: pieces.map(p => url(m.clips[p])) }
}

// The room alone, for the patient's phone ("ถึงคิวของคุณแล้ว กรุณาไปที่" is a clip of the page itself, then this): "จุดลงทะเบียน 1" ->
// จุดลงทะเบียน หนึ่ง ค่ะ, in the same recorded female voice as the display. Words without a clip are left out (never another voice).
export function placePlan ({ counter, departmentId }) {
  const m = manifest()
  if (!m || !counter) return { urls: [] }
  let pieces
  if (departmentId === 'FIN') pieces = [PHRASES.cashier, ...counterPieces(counter)]
  else if (departmentId === 'PHA') pieces = [PHRASES.pharmacy, ...counterPieces(String(counter).replace('ช่องรับยา', 'ช่อง'))]
  else pieces = counterPieces(counter)
  pieces.push(PHRASES.end)
  const have = pieces.filter(p => m.clips[p])
  return { urls: have.length > 1 ? have.map(p => url(m.clips[p])) : [], missing: pieces.filter(p => !m.clips[p]) }
}
