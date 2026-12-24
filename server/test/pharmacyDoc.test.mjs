// The pharmacy scans the paper order (HN / queue number / tracking link): the time is kept once; visits can be marked "drugs being prepared".
// Run with `npm test` in server/ (a temporary data folder, no SQL Server, no HIS).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-pha-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const { publicTicket } = await import('../src/publicTicket.js')

const dept = store.DEPARTMENTS.find(d => d.entry)
const a = store.createTicket({ departmentId: dept.id, hn: '69 1234' })
const b = store.createTicket({ departmentId: dept.id, hn: '70 555' })

test('a scan finds the visit by HN (any spacing), queue number or link and keeps the first time', () => {
  const r = store.receiveDocument('69-1234', 'เภสัช')
  assert.equal(r.ticket.code, a.code)
  assert.equal(r.already, false)
  const again = store.receiveDocument(a.number)
  assert.equal(again.already, true)
  assert.equal(again.at, r.at)
  assert.equal(store.receiveDocument(`https://x.example/track/24191/${b.code}`).ticket.code, b.code)
  assert.throws(() => store.receiveDocument('99 9999'), /ไม่พบ/)
  assert.ok(publicTicket(store.findTicket(a.code)).docReceivedAt)
})

test('marking a visit as preparing shows it in the list until it is called or taken off', () => {
  store.setPreparing(a.id, true, 'เภสัช')
  assert.deepEqual(store.preparingList().map(t => t.code), [a.code])
  assert.equal(publicTicket(store.findTicket(a.code)).preparing, true)
  store.setPreparing(a.id, false)
  assert.equal(store.preparingList().length, 0)
})
