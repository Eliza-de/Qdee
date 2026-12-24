// Who did what on a queue: one line per action of a signed-in staff member (called, finished, skipped, cancelled, pharmacy, history taking),
// one file per day. The database keeps the times of a ticket but not the person, so the reports read this log for the "by whom" columns.
import fs from 'node:fs'
import path from 'node:path'

const DIR = process.env.ACTIVITY_DIR || path.resolve('data/activity')
const KEEP_DAYS = 400
export const dayOf = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' })
let ready = false

function prepare () {
  if (ready) return
  fs.mkdirSync(DIR, { recursive: true })
  const oldest = dayOf(Date.now() - KEEP_DAYS * 86400000)
  try { for (const f of fs.readdirSync(DIR)) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < oldest) fs.rmSync(path.join(DIR, f), { force: true }) } catch { /* the log is a convenience: never stop the queue for it */ }
  ready = true
}

// e = { u: user id, name, a: action, n: queue number, c: visit code, d: department, s: step, k: counter, x: extra }
export function record (e) {
  try {
    prepare()
    const at = e.at || Date.now()
    fs.appendFile(path.join(DIR, dayOf(at) + '.jsonl'), JSON.stringify({ ...e, at }) + '\n', (err) => { if (err) console.error('[activity-log] could not save:', err.message) })
  } catch (err) { console.error('[activity-log] could not save:', err.message) }
}

export function forDates (dates) {
  const out = []
  for (const d of dates) {
    let text = ''
    try { text = fs.readFileSync(path.join(DIR, d + '.jsonl'), 'utf8') } catch { continue }
    for (const line of text.split('\n')) { if (!line) continue; try { out.push({ ...JSON.parse(line), date: d }) } catch { /* a half-written last line */ } }
  }
  return out
}

// what an HTTP request of a staff member did to a ticket (null = not a queue action)
const QUEUE_PATH = /^(call-next|tickets\/[^/]+\/[a-z-]+|screening\/[^/]+\/(?:call|done|skip)|pharmacy\/receive|pharmacy\/[^/]+\/(?:task|prepare)|his-issue)$/
export function fromRequest (user, req, urlPath, before, out) {
  const p = urlPath.replace(/^\/api\/staff\//, '')
  if (!QUEUE_PATH.test(p)) return null
  const action = p.replace(/^(tickets|screening|pharmacy)\/(?!receive$)[^/]+\//, '$1/:id/')
  const tk = out?.ticket || out
  const number = tk?.number ?? before?.number
  if (!number) return null
  const b = req.body || {}
  const x = {}
  if (b.task) x.task = b.task
  if (b.done !== undefined) x.done = b.done !== false
  if (b.state) x.state = b.state
  if (b.drugs === false) x.drugs = false
  return { u: user.id, name: user.name || user.id, a: action, n: number, c: tk?.code ?? before?.code ?? '', d: before?.d ?? b.departmentId ?? tk?.departmentId ?? '', s: before?.s ?? tk?.stepIndex ?? 0, k: before?.k || tk?.counter || b.counter || '', ...(Object.keys(x).length ? { x } : {}) }
}
