// Lab / X-ray orders, the nurse hold, and calling one patient's queues together. Run with `npm test` in server/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-ohm-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const feat = await import('../src/features.js')
const dept = store.DEPARTMENTS.find(d => d.entry && !d.addon)
const room = dept.counters[0]
const call = (t) => store.callNext(dept.id, room, t.id, true)

test('all four switches are off by default', () => {
  for (const k of ['hisOrderLab', 'hisOrderXray', 'nurseHold', 'mergeVisits', 'orderBadge']) assert.equal(feat.featureOn(k), false, k)
})

test('an order gives the patient a queue in the lab, once', () => {
  const a = store.createTicket({ departmentId: dept.id, hn: '1' })
  const made = store.noteOrder(a.code, 'lab')
  assert.equal(made.departmentId, 'LAB')
  assert.equal(store.noteOrder(a.code, 'lab'), null)
  assert.deepEqual(store.findTicket(a.code).journey, [dept.id, 'FIN', 'PHA'])
  assert.deepEqual(store.orderStates(a.code), { lab: 'wait' })
  store.callNext('LAB', store.getDept('LAB').counters[0], made.id, true)
  assert.deepEqual(store.orderStates(a.code), { lab: 'done' })
})

test('nurse hold: finishing the exam does not send the visit on until the nurse does', () => {
  feat.saveFeatures({ nurseHold: true })
  const b = store.createTicket({ departmentId: dept.id, hn: '2' })
  call(b)
  store.completeStep(b.id, ['LAB'])
  assert.equal(store.stepsOf(b.code).length, 1) // nothing spawned
  assert.deepEqual(store.heldForNurse(dept.id).map(x => x.code), [b.code])
  const next = store.releaseHold(b.id, ['XRY'])
  assert.equal(next.departmentId, 'XRY') // the nurse's choice replaced the doctor's
  assert.deepEqual(store.findTicket(b.code).journey, [dept.id, 'XRY', 'FIN', 'PHA'])
  assert.equal(store.heldForNurse(dept.id).length, 0)
  assert.throws(() => store.releaseHold(b.id, []), /ไม่พบคิว/)
  feat.saveFeatures({ nurseHold: false })
})

test('one patient with two queues: both shown, called together, finished together', () => {
  feat.saveFeatures({ mergeVisits: true })
  const mk = () => { const t = store.createTicket({ departmentId: dept.id, hn: '3' }); call(t); store.completeStep(t.id, []); return store.stepsOf(t.code).find(x => x.departmentId === 'FIN') }
  const f1 = mk(); const f2 = mk()
  assert.notEqual(f1.code, f2.code)
  assert.deepEqual(store.siblingsOf(f1).map(x => x.code), [f2.code])
  const c = store.callNext('FIN', store.getDept('FIN').counters[0], f1.id, false, true)
  assert.equal(c.mergedCount, 1)
  assert.equal(store.findTicket(f2.id).status, 'called')
  assert.equal(store.nowServing().some(x => x.id === f2.id), false) // shown once
  store.updateStatus(f1.id, 'done')
  assert.equal(store.findTicket(f2.id).status, 'done')
  assert.equal(store.stepsOf(f2.code).some(x => x.departmentId === 'PHA'), true) // each goes on to its own pharmacy step
})

test('with the nurse hold on, an order waits for the nurse: the lab queue appears only when she sends the patient', () => {
  feat.saveFeatures({ nurseHold: true })
  const labBefore = store.waitingList('LAB').length
  const p = store.createTicket({ departmentId: dept.id, hn: 'N1' })
  store.noteOrder(p.code, 'lab', ['LM007'])
  assert.equal(store.waitingList('LAB').length, labBefore) // nothing at the lab yet
  assert.deepEqual(store.orderStates(p.code), { lab: 'wait' })
  store.callNext(dept.id, room, p.id, true)
  store.completeStep(p.id, [])
  const sent = store.releaseHold(p.id) // the nurse sends it on, the order ticked by default
  assert.equal(store.waitingList('LAB').length, labBefore + 1)
  assert.equal(store.waitingList('LAB').at(-1).orderFrom.code, p.code)
  assert.equal(sent.sentOrders.length, 1)
  assert.equal(sent.departmentId, 'FIN') // the exam visit goes on to the cashier
  // a nurse who does not tick it keeps it pending
  const xBefore = store.waitingList('XRY').length
  const q = store.createTicket({ departmentId: dept.id, hn: 'N2' })
  store.noteOrder(q.code, 'xray', ['XFCH25'])
  store.callNext(dept.id, room, q.id, true); store.completeStep(q.id, [])
  store.releaseHold(q.id, [])
  assert.equal(store.waitingList('XRY').length, xBefore)
  // the switch turned off: the pending order is made at the next look
  feat.saveFeatures({ nurseHold: false })
  assert.ok(store.noteOrder(q.code, 'xray', ['XFCH25']).orderFrom)
  assert.equal(store.waitingList('XRY').length, xBefore + 1)
})
