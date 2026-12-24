// What another program sees of the pharmacy (rows) and can do (marks): same fields as the pharmacy page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-phaext-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')

test('rows show the stage and the prep mark; marks follow the pharmacy page rules', () => {
  const dept = store.DEPARTMENTS.find(d => d.entry)
  const a = store.createTicket({ departmentId: dept.id, hn: '69 8001' })
  store.callNext(dept.id, dept.counters[0], a.id)
  store.completeStep(a.id, [])
  let row = store.pharmacyRows().find(r => r.code === a.code)
  assert.equal(row.stage, 'CASHIER')
  const r = store.receiveDocument('69 8001', 'x')
  store.setPrepExternal(r.ticket.id, 'prep', 'PH01')
  row = store.pharmacyRows().find(r2 => r2.code === a.code)
  assert.equal(row.prep, 'prep'); assert.match(row.statusText, /กำลังจัดเตรียมยา/)
  store.setPrepExternal(r.ticket.id, 'hard', 'PH01')
  assert.equal(store.pharmacyRows().find(r2 => r2.code === a.code).prep, 'hard')
  store.setPrepExternal(r.ticket.id, 'ready', 'PH01')   // ticks the job itself
  row = store.pharmacyRows().find(r2 => r2.code === a.code)
  assert.equal(row.prep, 'ready'); assert.ok(row.readyAt)
  const fin = store.findTicket(a.code)
  store.callNext('FIN', store.getDept('FIN').counters[0], fin.id)
  store.updateStatus(fin.id, 'done')
  row = store.pharmacyRows().find(r2 => r2.code === a.code)
  assert.equal(row.stage, 'PHA_WAIT'); assert.equal(row.prep, 'ready')
  const pha = store.findTicket(a.code)
  store.callNext('PHA', store.getDept('PHA').counters[0], pha.id)
  assert.equal(store.pharmacyRows().find(r2 => r2.code === a.code).stage, 'CALLED')
  store.updateStatus(pha.id, 'recall')
  assert.equal(store.pharmacyRows().find(r2 => r2.code === a.code).recalls, 1)
  store.updateStatus(pha.id, 'skip')
  assert.equal(store.pharmacyRows().find(r2 => r2.code === a.code).stage, 'SKIPPED')
  assert.ok(store.pharmacyCounters().length > 0)
})
