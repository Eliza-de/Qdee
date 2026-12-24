// English names for the counters the system ships with (rooms are named in Thai, e.g. "ห้องตรวจ 5"), so foreign visitors can read the screen
// and the English call-out can say where to go. A counter that matches none of these falls back to "<department in English> <number>".
import { roomWordEn } from './roomWords.js'

export function counterEn (counter, departmentId = '', deptNameEn = '') {
  const c = String(counter || '').trim()
  const known = roomWordEn(c)
  if (known) return known
  const n = c.match(/\d+$/)?.[0]
  if (departmentId === 'FIN') return n ? `Cashier Counter ${n}` : 'Cashier'
  if (!n) return ''
  return deptNameEn ? `${deptNameEn} ${n}` : `Counter ${n}`
}
