// The files of the Qdee station program (MediQ.exe) that update themselves: the program asks this server for the list (name + sha256) and
// downloads what differs. The files are put in the folder desktop-app (env DESKTOP_APP_DIR) next to the server; no folder = no update offered.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const DIR = process.env.DESKTOP_APP_DIR || path.resolve('desktop-app')
// only these files, only the program's own code (the Electron runtime and MediQ.exe itself are not replaced this way)
const NAMES = ['main.js', 'preload.js', 'pill.html', 'setup.html', 'mediq.ico', 'package.json']

let cache = { sig: '', value: { version: '', files: [] } }

export function manifest () {
  const found = NAMES.map(name => { try { const s = fs.statSync(path.join(DIR, name)); return s.isFile() ? { name, size: s.size, mtime: s.mtimeMs } : null } catch { return null } }).filter(Boolean)
  const sig = found.map(f => `${f.name}:${f.size}:${f.mtime}`).join('|')
  if (sig !== cache.sig) {
    const files = found.map(f => ({ name: f.name, size: f.size, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(DIR, f.name))).digest('hex') }))
    // main.js is required: without it nothing is offered (a half-filled folder must never replace a working program)
    const ok = files.some(f => f.name === 'main.js') && files.some(f => f.name === 'preload.js')
    const version = ok ? crypto.createHash('sha256').update(files.map(f => f.name + f.sha256).join('')).digest('hex').slice(0, 12) : ''
    cache = { sig, value: { version, files: ok ? files : [] } }
  }
  return cache.value
}

export const filePath = (name) => (NAMES.includes(name) && fs.existsSync(path.join(DIR, name)) ? path.join(DIR, name) : null)
