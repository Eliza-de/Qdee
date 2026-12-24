// The pharmacy's times of every visit (paper order received, prepared, hard drugs prepared, drugs ready), kept in one JSON file.
// The database has no columns for them and the other days are read back from it, so without this file the pharmacy report could only show the day that is still in memory.
import fs from 'node:fs'
import path from 'node:path'

const FILE = process.env.PHARMACY_LOG_FILE || path.resolve('data/pharmacy-times.json')
const KEEP_DAYS = 400
let rows = null // 'date|code' -> { date, code, number, hn, patientName, zone, docAt, prepDoneAt, hardDoneAt, readyAt }
let timer = null

function load () {
  if (rows) return rows
  try { rows = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { rows = {} }
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) rows = {}
  const oldest = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10)
  for (const k of Object.keys(rows)) if (String(rows[k]?.date || '') < oldest) delete rows[k]
  return rows
}

export function flush () {
  clearTimeout(timer)
  timer = null
  if (!rows) return
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(rows))
    fs.renameSync(FILE + '.tmp', FILE)
  } catch (e) { console.error('[pharmacy-log] could not save:', e.message) }
}

// the current times of one visit (everything null = nothing to keep)
export function record (date, v) {
  const all = load()
  const key = `${date}|${v.code}`
  if (!v.docAt && !v.prepAt && !v.prepDoneAt && !v.hardDoneAt && !v.readyAt) delete all[key]
  else all[key] = { date, code: v.code, number: v.number || '', hn: v.hn || '', patientName: v.patientName || '', zone: v.zone || '', docAt: v.docAt || null, prepDoneAt: v.prepDoneAt || null, hardDoneAt: v.hardDoneAt || null, readyAt: v.readyAt || null }
  clearTimeout(timer)
  timer = setTimeout(flush, 500)
}

export const forDates = (dates) => { const set = new Set(dates); return Object.values(load()).filter(r => set.has(r.date)) }
