// The sound before a call-out. The ten standard sounds (1-10) are built into the pages; the hospital uploads sounds of its own, numbered 11, 12, 13 …
// (data/voice/chimes/custom-<number>.<ext>, with the names in names.json).
import fs from 'node:fs'
import path from 'node:path'
import { VOICE_DIR } from './voice.js'

export const CHIME_DIR = path.join(VOICE_DIR, 'chimes')
export const MAX_BYTES = 1024 * 1024
export const FIRST_CUSTOM = 11
export const LAST_CUSTOM = 30
const NAMES_FILE = path.join(CHIME_DIR, 'names.json')
const FILE_RE = /^custom-(\d{2})\.(wav|mp3|ogg|m4a)$/

// what may be uploaded: the extension AND what the file really is (a renamed file of another kind is refused)
export const EXTS = { wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4' }
const looksLike = (ext, b) => {
  if (b.length < 16) return false
  if (ext === 'wav') return b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE'
  if (ext === 'mp3') return b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)
  if (ext === 'ogg') return b.toString('latin1', 0, 4) === 'OggS'
  if (ext === 'm4a') return b.toString('latin1', 4, 8) === 'ftyp'
  return false
}
const fail = (status, message) => Object.assign(new Error(message), { status })
const readNames = () => { try { return JSON.parse(fs.readFileSync(NAMES_FILE, 'utf8')) } catch { return {} } }

// [{ id, ext, size, v, name }]
export function customList () {
  try {
    const names = readNames()
    return fs.readdirSync(CHIME_DIR).map(f => FILE_RE.exec(f)).filter(Boolean).map(m => {
      const st = fs.statSync(path.join(CHIME_DIR, m[0])); const id = Number(m[1])
      return { id, ext: m[2], size: st.size, v: Math.round(st.mtimeMs), name: String(names[id] || `เสียง ${id}`) }
    }).sort((a, b) => a.id - b.id)
  } catch { return [] }
}
export const hasChime = (id) => id >= 1 && id <= 10 ? true : customList().some(c => c.id === id)

export function saveCustom (buf, ext, name) {
  ext = String(ext || '').toLowerCase().replace(/^\./, '')
  if (!EXTS[ext]) throw fail(400, 'รับเฉพาะไฟล์ .wav .mp3 .ogg .m4a')
  if (!Buffer.isBuffer(buf) || !buf.length) throw fail(400, 'ไม่พบไฟล์เสียง')
  if (buf.length > MAX_BYTES) throw fail(413, 'ไฟล์ใหญ่เกิน 1 MB')
  if (!looksLike(ext, buf)) throw fail(400, `ไฟล์นี้ไม่ใช่ไฟล์ .${ext} จริง`)
  const used = new Set(customList().map(c => c.id))
  let id = FIRST_CUSTOM
  while (used.has(id) && id <= LAST_CUSTOM) id++
  if (id > LAST_CUSTOM) throw fail(400, `เพิ่มได้ไม่เกิน ${LAST_CUSTOM - FIRST_CUSTOM + 1} เสียง ลบอันที่ไม่ใช้ก่อน`)
  fs.mkdirSync(CHIME_DIR, { recursive: true })
  fs.writeFileSync(path.join(CHIME_DIR, `custom-${id}.${ext}`), buf)
  const clean = String(name || '').replace(/\.[A-Za-z0-9]{1,4}$/, '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40) || `เสียง ${id}`
  fs.writeFileSync(NAMES_FILE, JSON.stringify({ ...readNames(), [id]: clean }))
  return customList().find(c => c.id === id)
}
export function removeCustom (id) {
  id = Number(id)
  const f = customList().find(c => c.id === id)
  if (!f) throw fail(404, 'ไม่พบเสียงนี้')
  fs.rmSync(path.join(CHIME_DIR, `custom-${id}.${f.ext}`), { force: true })
  const names = readNames(); delete names[id]
  fs.writeFileSync(NAMES_FILE, JSON.stringify(names))
}
