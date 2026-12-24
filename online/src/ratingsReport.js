// The stars of a month, on this server: node src/ratingsReport.js [YYYY-MM] [hospital code]   (npm run ratings -- 2026-11)
import './env.js'
import fs from 'node:fs'
import { DIR, readMonth } from './rating.js'

const month = /^\d{4}-\d{2}$/.test(process.argv[2] || '') ? process.argv[2] : new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7)
const only = process.argv[3] || ''
let files = []
try { files = fs.readdirSync(DIR).filter(f => f.endsWith(`-${month}.jsonl`)) } catch { /* none */ }
const hospitals = files.map(f => f.slice(0, -`-${month}.jsonl`.length)).filter(h => !only || h === only)
if (!hospitals.length) console.log(`ยังไม่มีคะแนนเดือน ${month}`)
for (const h of hospitals) {
  const rows = readMonth(h, month)
  const count = [0, 0, 0, 0, 0, 0]
  for (const r of rows) count[r.stars]++
  const avg = rows.length ? rows.reduce((a, r) => a + r.stars, 0) / rows.length : 0
  console.log(`\nโรงพยาบาล ${h} เดือน ${month}: ${rows.length} คน เฉลี่ย ${avg.toFixed(2)} ดาว`)
  for (let s = 5; s >= 1; s--) console.log(`  ${'★'.repeat(s).padEnd(5, '☆')}  ${String(count[s]).padStart(5)}  ${rows.length ? Math.round(count[s] * 100 / rows.length) : 0}%`)
  const byDay = new Map()
  for (const r of rows) { const d = byDay.get(r.date) || { n: 0, sum: 0 }; d.n++; d.sum += r.stars; byDay.set(r.date, d) }
  for (const [d, x] of [...byDay].sort()) console.log(`  ${d}  ${String(x.n).padStart(4)} คน  เฉลี่ย ${(x.sum / x.n).toFixed(2)}`)
}
