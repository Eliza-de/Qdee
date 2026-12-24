// JSON-file storage: the original demo behaviour (no database needed).
import fs from 'node:fs'
import path from 'node:path'

const DATA_FILE = process.env.DATA_FILE || path.resolve('data/queue.json')
const DOCTORS_FILE = process.env.DOCTORS_FILE || path.resolve('data/doctors.json')
const HISTORY_DIR = process.env.HISTORY_DIR || path.resolve('data/history')
const DEPT_FILE = process.env.DEPT_FILE || path.resolve('data/departments.json')
const AUDIT_FILE = process.env.AUDIT_FILE || path.resolve('data/audit.jsonl')

// one JSON file per "area" (the modules that own the data register them; see register())
export const AREA_FILES = {
  users: process.env.USERS_FILE || path.resolve('data/users.json'),
  sessions: process.env.SESSIONS_FILE || path.resolve('data/sessions.json'),
  printing: process.env.PRINTING_FILE || path.resolve('data/printing.json'),
  displays: process.env.DISPLAYS_FILE || path.resolve('data/displays.json'),
  routing: process.env.ROUTING_FILE || path.resolve('data/routing.json'),
  onlineSync: process.env.ONLINE_SYNC_FILE || path.resolve('data/online-sync.json'),
  media: path.join(path.dirname(process.env.MEDIA_DIR || path.resolve('data/media')), 'media.json')
}

export const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
export const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data, null, 2))
}

export class FileStorage {
  kind = 'file'
  #timer = null
  #sources = new Map()
  #written = {} // last JSON written/loaded per file: untouched data is never rewritten (defaults stay defaults)

  async load ({ today, defaultDepartments }) {
    const savedDepartments = readJson(DEPT_FILE)
    const savedDoctors = readJson(DOCTORS_FILE)
    const raw = readJson(DATA_FILE)
    let state = null
    if (raw) {
      if (raw.date === today) state = { assignments: {}, ...raw }
      else this.archiveDay(raw) // server was down over midnight: keep yesterday for the reports
    }
    const departments = Array.isArray(savedDepartments) && savedDepartments.length ? savedDepartments : defaultDepartments.map(d => ({ ...d }))
    const doctors = Array.isArray(savedDoctors) ? savedDoctors : []
    this.#written = { [DEPT_FILE]: JSON.stringify(departments), [DOCTORS_FILE]: JSON.stringify(doctors) }
    return { departments, doctors, state }
  }

  // users / sessions / printing / displays / media: whatever was saved, or null
  async loadArea (name) {
    const data = readJson(AREA_FILES[name])
    if (data !== null) this.#written[AREA_FILES[name]] = JSON.stringify(data)
    return data
  }

  // `getData` returns the area's current data; touch() later writes it if it changed. 'core' = { departments, doctors, state }.
  register (name, getData) { this.#sources.set(name, getData) }

  touch () {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.flush(), 200)
  }

  async flush () {
    clearTimeout(this.#timer)
    this.#timer = null
    for (const [name, getData] of this.#sources) {
      const data = getData()
      if (name === 'core') {
        for (const [file, d] of [[DEPT_FILE, data.departments], [DOCTORS_FILE, data.doctors]]) this.#writeIfChanged(file, d)
        writeJson(DATA_FILE, data.state)
      } else {
        this.#writeIfChanged(AREA_FILES[name], data)
      }
    }
  }

  #writeIfChanged (file, data) {
    const json = JSON.stringify(data)
    if (json !== this.#written[file]) { writeJson(file, data); this.#written[file] = json }
  }

  archiveDay (day) {
    if (!day?.tickets?.length) return
    fs.mkdirSync(HISTORY_DIR, { recursive: true })
    fs.writeFileSync(path.join(HISTORY_DIR, `${day.date}.json`), JSON.stringify(day.tickets))
  }

  async resetDay () { /* the next save overwrites the file with the empty day */ }

  async ticketsOn (dates) {
    return new Map(dates.map(date => [date, readJson(path.join(HISTORY_DIR, `${date}.json`)) || []]))
  }

  // audit trail: one JSON object per line
  appendAudit (entry) {
    try {
      fs.mkdirSync(path.dirname(AUDIT_FILE), { recursive: true })
      fs.appendFileSync(AUDIT_FILE, JSON.stringify(entry) + '\n')
    } catch { /* auditing must never break a request */ }
  }

  async readAudit (limit) {
    try {
      const lines = fs.readFileSync(AUDIT_FILE, 'utf8').trim().split('\n').filter(Boolean)
      return lines.slice(-limit).reverse().map(l => JSON.parse(l))
    } catch { return [] }
  }

  status () { return { kind: 'file', ok: true } }
}
