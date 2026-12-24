// Content shown on the TV displays: hospital name + logo, announcement ticker, promo videos.
// Settings live in data/media.json, uploaded files in data/media/ (served at /api/media/files/<file>).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { httpError, getStorage } from './store.js'

const DIR = process.env.MEDIA_DIR || path.resolve('data/media')
export const FILES_DIR = DIR

// svg is left out on purpose: it can carry scripts and would be served from the app's own origin
const TYPES = {
  video: { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/ogg': '.ogv', max: 500 * 1024 * 1024 },
  logo: { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', max: 5 * 1024 * 1024 }
}

let media = { orgName: '', announcements: [], logo: null, videos: [] }

// Idle promo: after this many minutes with no call the display shows the promo video on half of the screen (0 = never).
// Kept in its own small file so it needs no change in the database.
const IDLE_FILE = process.env.DISPLAY_IDLE_FILE || path.resolve('data/display-idle.json')
let idleMinutes = 0
try { idleMinutes = Math.max(0, Math.min(240, Math.floor(Number(JSON.parse(fs.readFileSync(IDLE_FILE, 'utf8')).idleMinutes) || 0))) } catch { /* not set yet */ }
// the name is stored as "ไทย | English" in the one name field
const splitOrg = (s) => { const [th, ...rest] = String(s || '').split(' | '); return { th: th.trim(), en: rest.join(' ').trim() } }

export async function initMedia () {
  const storage = getStorage()
  media = { ...media, ...((await storage.loadArea('media')) ?? {}) }
  storage.register('media', () => media)
}

const persist = () => getStorage().touch()

const url = (file) => `/api/media/files/${file}`

// What a TV needs (public)
export function publicMedia () {
  return {
    orgName: splitOrg(media.orgName).th,
    orgNameEn: splitOrg(media.orgName).en,
    announcements: media.announcements.filter(a => a.active).map(a => a.text),
    idleMinutes,
    logoUrl: media.logo ? url(media.logo.file) : null,
    videos: media.videos.filter(v => v.active).map(v => ({ id: v.id, name: v.name, url: url(v.file) }))
  }
}

// Everything, for the admin page
export const staffMedia = () => ({
  orgName: splitOrg(media.orgName).th,
  orgNameEn: splitOrg(media.orgName).en,
  idleMinutes,
  announcements: media.announcements.map(a => ({ id: a.id, text: splitOrg(a.text).th, textEn: splitOrg(a.text).en, active: a.active })), // stored as "ไทย | English" in the one text field
  logo: media.logo && { ...media.logo, url: url(media.logo.file) },
  videos: media.videos.map(v => ({ ...v, url: url(v.file) }))
})

export function saveSettings ({ orgName, orgNameEn, announcements, idleMinutes: idle } = {}) {
  if (idle !== undefined) {
    idleMinutes = Math.max(0, Math.min(240, Math.floor(Number(idle) || 0)))
    try { fs.mkdirSync(path.dirname(IDLE_FILE), { recursive: true }); fs.writeFileSync(IDLE_FILE, JSON.stringify({ idleMinutes })) } catch (e) { console.error('display idle setting not saved:', e.message) }
  }
  if (orgName !== undefined || orgNameEn !== undefined) {
    const now = splitOrg(media.orgName)
    const clean = (v) => String(v).replace(/\s*\|\s*/g, ' ').trim()
    const th = orgName !== undefined ? clean(orgName) : now.th
    const en = orgNameEn !== undefined ? clean(orgNameEn) : now.en
    media.orgName = (en ? `${th} | ${en}` : th).slice(0, 100)
  }
  if (Array.isArray(announcements)) {
    media.announcements = announcements
      .map(a => {
        const bar = (v, n) => String(v || '').replace(/\s*\|\s*/g, ' ').trim().slice(0, n)
        const th = bar(a.text, 140)
        const en = bar(a.textEn, 150)
        return { id: a.id || crypto.randomUUID(), text: th && en ? `${th} | ${en}` : th, active: a.active !== false }
      })
      .filter(a => a.text)
      .slice(0, 30)
  }
  persist()
}

const removeFile = (file) => fs.promises.rm(path.join(DIR, file), { force: true }).catch(() => {})

// Stream the request body to disk (videos can be hundreds of MB, so never buffer them)
export async function saveUpload (req, { kind, name }) {
  const rule = TYPES[kind]
  if (!rule) throw httpError(400, 'ชนิดไฟล์ไม่ถูกต้อง')
  const mime = String(req.get('content-type') || '').split(';')[0].trim()
  const ext = rule[mime]
  if (!ext) throw httpError(415, kind === 'video' ? 'รองรับวิดีโอ MP4, WebM, OGG' : 'รองรับรูป PNG, JPG, WEBP, GIF')
  if (Number(req.get('content-length')) > rule.max) throw httpError(413, `ไฟล์ใหญ่เกิน ${rule.max / 1024 / 1024} MB`)

  fs.mkdirSync(DIR, { recursive: true })
  const id = crypto.randomUUID()
  const file = id + ext
  const dest = fs.createWriteStream(path.join(DIR, file))
  let size = 0
  try {
    await new Promise((resolve, reject) => {
      req.on('data', chunk => {
        size += chunk.length
        if (size > rule.max) { reject(httpError(413, `ไฟล์ใหญ่เกิน ${rule.max / 1024 / 1024} MB`)); req.destroy() }
      })
      req.on('error', reject)
      req.on('aborted', () => reject(httpError(400, 'อัปโหลดถูกยกเลิก')))
      dest.on('error', reject)
      dest.on('finish', resolve)
      req.pipe(dest)
    })
  } catch (e) {
    dest.destroy()
    await removeFile(file)
    throw e
  }
  if (!size) { await removeFile(file); throw httpError(400, 'ไฟล์ว่าง') }

  if (kind === 'logo') {
    if (media.logo) await removeFile(media.logo.file)
    media.logo = { file }
    persist()
    return media.logo
  }
  const item = { id, file, name: String(name || 'วิดีโอ').slice(0, 80), size, active: true }
  media.videos.push(item)
  persist()
  return item
}

export async function removeMedia (id) {
  if (id === 'logo' && media.logo) { await removeFile(media.logo.file); media.logo = null; persist(); return }
  const i = media.videos.findIndex(v => v.id === id)
  if (i < 0) throw httpError(404, 'ไม่พบไฟล์')
  await removeFile(media.videos[i].file)
  media.videos.splice(i, 1)
  persist()
}

// the new play order: every video id exactly once (hidden ones included)
export function reorderVideos (ids) {
  const current = media.videos.map(v => v.id)
  if (!Array.isArray(ids) || ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every(id => current.includes(id))) {
    throw httpError(400, 'รายการวิดีโอไม่ตรงกับที่มีอยู่ (ลองรีเฟรชหน้า)')
  }
  media.videos = ids.map(id => media.videos.find(v => v.id === id))
  persist()
}

export function setVideoActive (id, active) {
  const v = media.videos.find(v => v.id === id)
  if (!v) throw httpError(404, 'ไม่พบไฟล์')
  v.active = !!active
  persist()
}
