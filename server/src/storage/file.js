// JSON-file storage: the original demo behaviour (no database needed).
import fs from 'node:fs'
import path from 'node:path'
import { backgroundFile } from '../backgroundFile.js'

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
  #files = new Map() // file -> its background writer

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
        for (const [file, d] of [[DEPT_FILE, data.departments], [DOCTORS_FILE, data.doctors], [DATA_FILE, data.state]]) this.#writeIfChanged(file, d)
      } else {
        this.#writeIfChanged(AREA_FILES[name], data)
      }
    }
    await Promise.all([...this.#files.values()].map(f => f.done()))
    await this.#auditDone()
  }

  #writeIfChanged (file, data) {
    const json = JSON.stringify(data)
    if (json === this.#written[file]) return
    this.#written[file] = json
    if (!this.#files.has(file)) this.#files.set(file, backgroundFile(file, { failed: (e) => { delete this.#written[file]; console.error(`[save] ${path.basename(file)}:`, e.message) } })) // not saved: tried again at the next change
    this.#files.get(file).save(JSON.stringify(data, null, 2))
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

  // audit trail: one JSON object per line. Written in the background, one batch after the other so the lines keep their order: every change made by a person is
  // logged, and a disk (or a virus scanner) that is slow for a second must not stop the server from answering everybody else meanwhile.
  #auditLines = []
  #auditWriting = null
  appendAudit (entry) {
    this.#auditLines.push(JSON.stringify(entry) + '\n')
    this.#writeAudit()
  }

  #writeAudit () {
    if (this.#auditWriting || !this.#auditLines.length) return
    const text = this.#auditLines.splice(0).join('')
    this.#auditWriting = fs.promises.mkdir(path.dirname(AUDIT_FILE), { recursive: true }).then(() => fs.promises.appendFile(AUDIT_FILE, text))
      .catch(e => console.error('[audit] could not save:', e.message)) // auditing must never break a request
      .then(() => { this.#auditWriting = null; this.#writeAudit() })
  }

  async #auditDone () { while (this.#auditWriting) await this.#auditWriting }

  async readAudit (limit) {
    await this.#auditDone()
    try {
      const lines = fs.readFileSync(AUDIT_FILE, 'utf8').trim().split('\n').filter(Boolean)
      return lines.slice(-limit).reverse().map(l => JSON.parse(l))
    } catch { return [] }
  }

  status () { return { kind: 'file', ok: true } }
}
