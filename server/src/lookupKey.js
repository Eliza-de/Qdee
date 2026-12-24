// Finding a queue without the slip: HN or ID card number (the hospital chose no birth date: one box, nothing more to type). Neither ever leaves the
// hospital: the hospital sends only a keyed hash of "hospital | HN or ID" (HMAC-SHA256 with QDEE_LOOKUP_SECRET, the same value on the hospital server and
// the online site), and the online site hashes what the patient types the same way and compares. The few tries per address keep numbers from being run through.
// THE SAME FILE is online/src/lookupKey.js: change both together.
import crypto from 'node:crypto'

const strip0 = (x) => x.replace(/^0+(?=\d)/, '')
// an HN as the HIS keeps it ("69  6097", or "46123856" when the number fills 8 characters) or as a patient types it ("6097/69", "69-6097", "696097"):
// year and running number, leading zeros dropped, in a fixed order. null = not an HN.
export function normHn (v) {
  const s = String(v ?? '').trim()
  if (!s || /[a-zก-๙]/i.test(s)) return null
  let g = s.match(/\d+/g) || []
  if (g.length === 1 && g[0].length >= 5 && g[0].length <= 10 && g[0].length !== 13) g = [g[0].slice(0, 2), g[0].slice(2)] // run together: the year is the first 2 digits
  if (g.length !== 2) return null
  return g.map(strip0).sort().join('/')
}
// a Thai ID card number: 13 digits, any spaces or dashes in between
export function normId (v) {
  const s = String(v ?? '').replace(/[\s-]/g, '')
  return /^\d{13}$/.test(s) ? s : null
}
// a birth date as yyyymmdd (Christian era): from the HIS ("25230415" Buddhist or "19800415") or typed (d/m/yyyy, Buddhist or Christian year)
export function normBirth (v) {
  const s = String(v ?? '').trim()
  let y, m, d
  const typed = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  if (typed) { d = Number(typed[1]); m = Number(typed[2]); y = Number(typed[3]) } else {
    const digits = s.replace(/\D/g, '')
    if (digits.length < 8) return null
    y = Number(digits.slice(0, 4)); m = Number(digits.slice(4, 6)); d = Number(digits.slice(6, 8))
  }
  if (y > 2400) y -= 543
  if (!(y > 1880 && y < 2200) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null
  return `${y}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}`
}
// the key of one way of finding a visit; null when something is missing
export function lookupKey (secret, hospital, kind, value) {
  const v = kind === 'id' ? normId(value) : normHn(value)
  if (!secret || !v) return null
  return crypto.createHmac('sha256', secret).update(`${String(hospital || '')}|${kind}|${v}`).digest('hex').slice(0, 32)
}
// what the patient typed: 13 digits = ID card, else an HN
export const keyOfTyped = (secret, hospital, typed) => lookupKey(secret, hospital, normId(typed) ? 'id' : 'hn', typed)
