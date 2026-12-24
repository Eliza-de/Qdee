// Stars (1-5) a patient gives on the tracking page once the payment step is done.
// Kept on this server only (the online database login is read-only): data/ratings/<hospital>-<YYYY-MM>.jsonl, one line per rating.
// Nothing about the patient: hospital code, the day, the visit's tracking code (to keep one rating per visit), the stars, the time, the topics picked
// and the suggestion typed (long numbers in it, e.g. a phone, an ID card or an HN, are blanked before it is kept).
import fs from 'node:fs'
import path from 'node:path'

export const DIR = path.join(path.resolve(process.env.ONLINE_DATA_DIR || './data'), 'ratings')

// the payment step of a visit: the cashier department (FIN) or a step named like it
export const isPayStep = (s) => s?.id === 'FIN' || /การเงิน|ชำระ|cashier/i.test(String(s?.name || ''))
// stars may be given once the payment step is done (a visit without one: once the whole visit is done)
export function canRate (t) {
  if (!t || !Array.isArray(t.steps)) return false
  const pay = t.steps.find(isPayStep)
  if (pay) return pay.state === 'done'
  return t.status === 'done' && (t.stepIndex ?? 0) >= t.steps.length - 1
}

const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10) // Bangkok
const fileOf = (hospital, day) => path.join(DIR, `${hospital}-${day.slice(0, 7)}.jsonl`)

// what was given today: "hospital|code" -> stars (read back at start, so a restart still knows; older days are not needed)
let mem = { day: '', given: new Map() }
function loadToday () {
  const day = today()
  if (mem.day === day) return mem.given
  mem = { day, given: new Map() }
  try {
    for (const f of fs.readdirSync(DIR)) {
      if (!f.endsWith(`-${day.slice(0, 7)}.jsonl`)) continue
      for (const line of fs.readFileSync(path.join(DIR, f), 'utf8').split('\n')) {
        try { const r = JSON.parse(line); if (r.date === day) mem.given.set(`${r.hospital}|${r.code}`, r.stars) } catch { /* a broken line */ }
      }
    }
  } catch { /* no ratings yet */ }
  return mem.given
}

export const givenStars = (hospital, code) => loadToday().get(`${hospital}|${code}`) || 0

// the topics a patient can tap: praised (4-5 stars) or to improve (1-3 stars). The report counts each one
export const TOPICS = { wait: 'การรอคิว', staff: 'การพูดจาและการดูแลของเจ้าหน้าที่', clear: 'ขั้นตอนและป้ายบอกทาง', clean: 'ความสะอาด', place: 'สถานที่และที่จอดรถ', cost: 'ค่าใช้จ่าย' }
// allowed = the tick boxes this hospital has switched on (id -> text), sent with its visits; the fixed ones are always accepted
export const cleanTopics = (t, allowed = {}) => (Array.isArray(t) ? [...new Set(t.filter(x => typeof x === 'string' && (TOPICS[x] || allowed[x])))] : [])
export const itemNames = (t) => Object.fromEntries((t?.rateItems || []).map(x => [x.id, x.text]))
// a suggestion: one paragraph, at most 300 characters, without a phone / ID card / HN number in it (6 digits or more, with or without - / . spaces)
export function cleanComment (c) {
  if (typeof c !== 'string') return ''
  return c.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\d(?:[\s\-/.]?\d){5,}/g, '[ลบตัวเลข]').replace(/\s+/g, ' ').trim().slice(0, 300)
}

// a new rating, or a changed one (the last line of a visit counts)
export function saveRating (hospital, code, stars, step, comment = '', topics = [], names = {}) {
  const given = loadToday()
  const day = mem.day
  fs.mkdirSync(DIR, { recursive: true })
  fs.appendFileSync(fileOf(hospital, day), JSON.stringify({ date: day, at: new Date().toISOString(), hospital, code, stars, step: String(step || '').slice(0, 60), ...(topics.length ? { topics, tn: Object.fromEntries(topics.filter(x => names[x]).map(x => [x, String(names[x]).slice(0, 40)])) } : {}), ...(comment ? { comment } : {}) }) + '\n')
  given.set(`${hospital}|${code}`, stars)
}

// every rating of a month, the last one of each visit
export function readMonth (hospital, month) {
  const last = new Map()
  try {
    for (const line of fs.readFileSync(path.join(DIR, `${hospital}-${month}.jsonl`), 'utf8').split('\n')) {
      try { const r = JSON.parse(line); if (r.stars >= 1 && r.stars <= 5) last.set(`${r.date}|${r.code}`, r) } catch { /* a broken line */ }
    }
  } catch { /* none that month */ }
  return [...last.values()]
}

// the report of one hospital for one month: how many, the average, each star, each day, the topics and the suggestions
export function summarize (hospital, month) {
  const rows = readMonth(hospital, month)
  const dist = [0, 0, 0, 0, 0]
  const days = new Map()
  const topics = Object.fromEntries(Object.entries(TOPICS).map(([k, name]) => [k, { name, good: 0, poor: 0 }]))
  for (const r of rows) {
    dist[r.stars - 1]++
    const d = days.get(r.date) || { date: r.date, n: 0, sum: 0 }; d.n++; d.sum += r.stars; days.set(r.date, d)
    for (const t of new Set((Array.isArray(r.topics) ? r.topics : []).filter(x => typeof x === 'string' && /^[a-z0-9]{1,10}$/.test(x)))) {
      topics[t] ||= { name: r.tn?.[t] || t, good: 0, poor: 0 }
      if (r.tn?.[t]) topics[t].name = r.tn[t]
      topics[t][r.stars >= 4 ? 'good' : 'poor']++
    }
  }
  const n = rows.length
  const sum = rows.reduce((a, r) => a + r.stars, 0)
  return {
    count: n,
    avg: n ? Math.round(sum * 100 / n) / 100 : 0,
    satisfied: n ? Math.round((dist[3] + dist[4]) * 1000 / n) / 10 : 0, // % of 4-5 stars
    dist,
    byDay: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map(d => ({ date: d.date, n: d.n, avg: Math.round(d.sum * 100 / d.n) / 100 })),
    topics,
    comments: rows.filter(r => r.comment).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500).map(r => ({ date: r.date, stars: r.stars, text: r.comment, topics: (Array.isArray(r.topics) ? r.topics : []).filter(x => typeof x === 'string' && /^[a-z0-9]{1,10}$/.test(x)).map(x => r.tn?.[x] || TOPICS[x] || x) }))
  }
}
// the hospital codes that have ratings in a month
export function hospitalsOf (month) {
  try { return fs.readdirSync(DIR).filter(f => f.endsWith(`-${month}.jsonl`)).map(f => f.slice(0, -`-${month}.jsonl`.length)).filter(h => /^[A-Za-z0-9]{1,10}$/.test(h)) } catch { return [] }
}
