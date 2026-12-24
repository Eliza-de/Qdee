// What the "เชื่อมต่อ AIA-GO" page saves: how this hospital hands the public queue to AIA-GO (see onlineSync.js).
// Kept in data/online-sync.json. The SQL password and the feed key are encrypted (AES-256-GCM) with a key file next to it, so neither is readable
// in a copy of the settings file or in a backup that holds only that file; they are never sent back to the browser.
// Once saved, these settings decide everything (mode "off" really turns it off); with no file the ONLINE_* / AIAGO_* variables in .env apply as before.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const FILE = process.env.ONLINE_SYNC_SETTINGS_FILE || path.resolve('data/online-sync.json')
const KEY_FILE = path.join(path.dirname(FILE), 'online-sync.key')

function key () {
  try { return Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'hex') } catch { /* first save: make one */ }
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true })
  const k = crypto.randomBytes(32)
  fs.writeFileSync(KEY_FILE, k.toString('hex'), { mode: 0o600 })
  return k
}
export function seal (text) {
  if (!text) return ''
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv)
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()])
  return [iv, c.getAuthTag(), data].map(b => b.toString('base64')).join('.')
}
export function open (sealed) {
  if (!sealed) return ''
  try {
    const [iv, tag, data] = sealed.split('.').map(s => Buffer.from(s, 'base64'))
    const d = crypto.createDecipheriv('aes-256-gcm', key(), iv)
    d.setAuthTag(tag)
    return Buffer.concat([d.update(data), d.final()]).toString('utf8')
  } catch { return '' } // the key file was lost or the file was edited: treat as not set
}

// null = never saved (use .env)
export function loadSettings () {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { return null }
}
export function writeSettings (settings) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, JSON.stringify(settings, null, 1), { mode: 0o600 })
}
