// Does what was typed name this HN? The HIS keeps an HN as groups of digits, the year then the running number ("69  6097", spaces and all, or "46123856"
// when the number fills the 8 characters). Staff type it as HN/year ("6097/69"), year HN with one space, any separator, or only the running number.
// The groups are compared as numbers (leading zeros dropped), in any order. The same rule as the server's (index.js hnMatches) for the printer page.
const digitGroups = (s) => (String(s || '').match(/\d+/g) || []).map(x => x.replace(/^0+(?=\d)/, ''))
export function hnMatches (typed, hn) {
  const a = digitGroups(typed)
  const raw = String(hn || '').trim()
  // an 8-digit HN with no space: its year is the first 2 digits
  const b = /^\d{8}$/.test(raw) ? [raw.slice(0, 2), raw.slice(2).replace(/^0+(?=\d)/, '')] : digitGroups(raw)
  if (!a.length || !b.length || /[a-zก-๙]/i.test(String(typed))) return false // letters = a queue number (A12) or a name, not an HN
  if (a.length === 1) return b.includes(a[0]) || b.join('') === a[0] || [...b].reverse().join('') === a[0] || raw.replace(/\s+/g, '') === a[0]
  if (a.length === b.length) return [...a].sort().join('/') === [...b].sort().join('/')
  return b.length === 1 && (a.join('') === b[0] || [...a].reverse().join('') === b[0])
}
// a search box over queues: the queue number, the name (spaces do not matter) or the HN typed any way above
export function ticketMatches (typed, t) {
  const k = String(typed || '').trim().toLowerCase()
  if (!k) return true
  const squash = (s) => String(s || '').toLowerCase().replace(/\s+/g, '')
  return squash(t.number).includes(squash(k)) || squash(t.patientName).includes(squash(k)) || hnMatches(k, t.hn)
}
// a VN: whole or its last digits (at least 3), as on the slip
export const vnMatches = (typed, t) => { const k = String(typed || '').replace(/\s+/g, ''); return /^\d{3,}$/.test(k) && (t.vns || []).some(v => String(v).replace(/\s+/g, '').endsWith(k)) }
// what a search box shows: when the digits are the end of a VN of a queue in the list, only those queues (the same digits also end a queue number,
// or are some HN, which is not what was meant); else number / name / HN
export function searchTickets (typed, list, get = (x) => x) {
  if (!String(typed || '').trim()) return list
  const byVn = list.filter(x => vnMatches(typed, get(x)))
  return byVn.length ? byVn : list.filter(x => ticketMatches(typed, get(x)))
}
