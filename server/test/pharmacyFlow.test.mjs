// The nurse brings the paper order to the pharmacy first (scan), then the patient pays, then comes back for the drugs:
// what the pharmacy stamped before the cashier must still be on the pharmacy step.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-phaflow-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const { publicTicket } = await import('../src/publicTicket.js')

test('scan and "preparing" set before the cashier are still there when the visit reaches the pharmacy', () => {
  const dept = store.DEPARTMENTS.find(d => d.entry)
  const a = store.createTicket({ departmentId: dept.id, hn: '69 7001' })
  store.callNext(dept.id, dept.counters[0], a.id)
  store.completeStep(a.id, [])            // -> cashier (waiting)
  const r = store.receiveDocument('69 7001', 'พยาบาล')      // the nurse's paper order reaches the pharmacy first
  store.setPreparing(r.ticket.id, true, 'เภสัช')
  assert.deepEqual(store.preparingList().map(t => t.code), [a.code]) // shown while the patient is at the cashier
  const fin = store.findTicket(a.code)
  assert.equal(fin.departmentId, 'FIN')
  assert.equal(store.canCallTicket(fin, store.getDept('FIN').counters[0]), false) // the cashier cannot call while the pharmacy is preparing
  assert.throws(() => store.callNext('FIN', store.getDept('FIN').counters[0], fin.id), /ห้องยากำลัง/)
  store.setPrepTask(r.ticket.id, 'normal', true, 'เภสัช')
  store.setPrepState(r.ticket.id, 'ready')
  assert.equal(store.canCallTicket(store.findTicket(a.code), store.getDept('FIN').counters[0]), true) // finished: the cashier may call
  store.callNext('FIN', store.getDept('FIN').counters[0], fin.id)
  store.updateStatus(fin.id, 'done')      // paid -> pharmacy step
  const pha = store.findTicket(a.code)
  assert.equal(pha.departmentId, 'PHA')
  assert.ok(pha.docAt, 'the time the pharmacy got the order is kept')
  assert.ok(pha.prepAt, 'the pharmacy marks are kept')
  assert.ok(publicTicket(pha).docReceivedAt)
  store.callNext('PHA', store.getDept('PHA').counters[0], pha.id) // the pharmacy calls it: it leaves the list
  assert.equal(store.preparingList().length, 0)
})

test('hard-to-prepare and ready states, and the received list', () => {
  const dept = store.DEPARTMENTS.find(d => d.entry)
  const b = store.createTicket({ departmentId: dept.id, hn: '69 7002' })
  store.callNext(dept.id, dept.counters[0], b.id)
  store.completeStep(b.id, [])
  const r = store.receiveDocument('69 7002')
  assert.ok(store.receivedList().some(t => t.code === b.code))
  assert.equal(store.receivedList().find(t => t.code === b.code).status, 'waiting')
  store.setPrepState(r.ticket.id, 'hard')
  assert.equal(store.prepStateOf(store.findTicket(b.code)), 'hard')
  assert.equal(store.preparingList().length, 1)
  assert.throws(() => store.setPrepState(r.ticket.id, 'ready'), /อย่างใดอย่างหนึ่ง/) // one of the two jobs must be chosen first
  store.setPrepTask(r.ticket.id, 'normal', true, 'เภสัช')
  store.setPrepTask(r.ticket.id, 'hard', true, 'เภสัช')   // choosing the other replaces the first
  assert.ok(store.findTicket(b.code).hardDoneAt && !store.findTicket(b.code).prepDoneAt)
  store.setPrepState(r.ticket.id, 'ready')
  assert.equal(store.prepStateOf(store.findTicket(b.code)), 'ready')
  assert.throws(() => store.setPrepTask(r.ticket.id, 'hard', false), /ล็อก/)   // finished = locked
  assert.throws(() => store.setPrepState(r.ticket.id, 'prep'), /ล็อก/)
  assert.equal(store.prepStateOf(store.findTicket(b.code)), 'ready')
  assert.equal(store.preparingList().length, 0)   // ready: off the "being prepared" strip
  assert.equal(publicTicket(store.findTicket(b.code)).prepState, 'ready')
  assert.ok(store.receivedList().some(t => t.code === b.code))    // still received, waiting for the pharmacy to call
})

test('the cashier says no drugs: the visit ends at the cashier', () => {
  const dept = store.DEPARTMENTS.find(d => d.entry)
  const c = store.createTicket({ departmentId: dept.id, hn: '69 7003' })
  store.callNext(dept.id, dept.counters[0], c.id)
  store.completeStep(c.id, [])
  const fin = store.findTicket(c.code)
  store.callNext('FIN', store.getDept('FIN').counters[0], fin.id)
  store.finishHere(fin.id)
  const cur = store.findTicket(c.code)
  assert.equal(cur.departmentId, 'FIN')
  assert.equal(cur.status, 'done')
  assert.deepEqual(cur.journey.slice(-1), ['FIN'])
  assert.ok(!store.stepsOf(c.code).some(x => x.departmentId === 'PHA'))
})

test('no drugs pressed by mistake: the visit can be sent on to the pharmacy again', () => {
  const dept = store.DEPARTMENTS.find(d => d.entry)
  const d = store.createTicket({ departmentId: dept.id, hn: '69 7004' })
  store.callNext(dept.id, dept.counters[0], d.id)
  store.completeStep(d.id, [])
  const fin = store.findTicket(d.code)
  store.callNext('FIN', store.getDept('FIN').counters[0], fin.id)
  store.finishHere(fin.id)
  const nt = store.addPharmacyStep(fin.id)
  assert.equal(nt.departmentId, 'PHA')
  assert.equal(nt.status, 'waiting')
  assert.deepEqual(store.findTicket(d.code).journey.slice(-2), ['FIN', 'PHA'])
  assert.throws(() => store.addPharmacyStep(fin.id), /409|ห้องยา|ไม่ได้จบ/)
})

test('pharmacy report: received -> prepared -> ready times and the gaps', async () => {
  const dept = store.DEPARTMENTS.find(d => d.entry)
  const d = store.createTicket({ departmentId: dept.id, hn: '69 7100' })
  store.callNext(dept.id, dept.counters[0], d.id)
  store.completeStep(d.id, [])
  const r = store.receiveDocument('69 7100')
  store.setPrepTask(r.ticket.id, 'normal', true)
  store.setPrepState(r.ticket.id, 'ready')
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' })
  const rep = await store.pharmacyReport({ from: today, to: today })
  const row = rep.rows.find(x => x.hn === '69 7100')
  assert.ok(row, 'the visit is in the report')
  assert.ok(row.docAt && row.prepDoneAt && row.readyAt)
  assert.ok(row.docToReadyMinutes >= 0 && row.docToPrepMinutes >= 0)
  assert.ok(rep.summary.visits >= 1 && rep.summary.ready >= 1)
  await assert.rejects(() => store.pharmacyReport({ from: 'x', to: today }))
})
