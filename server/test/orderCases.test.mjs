// The test cases: 2 patients with lab + X-ray, 2 without, 1 patient with two visits (two queues). Run with `npm test` in server/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-cases-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const feat = await import('../src/features.js')
feat.saveFeatures({ hisOrderLab: true, hisOrderXray: true, orderBadge: true, mergeVisits: true })
const dept = store.DEPARTMENTS.find(d => d.entry && !d.addon)
const room = dept.counters[0]
const mk = (hn) => store.createTicket({ departmentId: dept.id, hn, patientName: 'ทดสอบ ' + hn })
const exam = (t) => { store.callNext(dept.id, room, t.id, true); return store.completeStep(t.id, []) }
const stage = (code) => store.stepsOf(code).sort((a, b) => b.stepIndex - a.stepIndex)[0]

const A = mk('A-LABXRAY-1'); const B = mk('B-LABXRAY-2'); const C = mk('C-NONE-1'); const D = mk('D-NONE-2')
const E1 = mk('E-TWOVN'); const E2 = mk('E-TWOVN') // the same patient, a second visit = a second queue

test('A, B: lab + X-ray orders put the patient in the lab and X-ray queues at once, C, D: none', () => {
  for (const t of [A, B]) { assert.ok(store.noteOrder(t.code, 'lab')); assert.ok(store.noteOrder(t.code, 'xray')); assert.equal(store.noteOrder(t.code, 'lab'), null) }
  const lab = store.waitingList('LAB'); const xr = store.waitingList('XRY')
  assert.deepEqual(lab.map(t => t.hn), ['A-LABXRAY-1', 'B-LABXRAY-2'])
  assert.deepEqual(xr.map(t => t.hn), ['A-LABXRAY-1', 'B-LABXRAY-2'])
  assert.equal(lab[0].orderFrom.number, A.number)
  assert.notEqual(lab[0].number, A.number) // its own number
  for (const t of [A, B]) assert.deepEqual(store.findTicket(t.code).journey, [dept.id, 'FIN', 'PHA']) // the exam visit is untouched
  for (const t of [C, D]) { assert.equal(store.orderStates(t.code), null) }
  assert.equal(store.waitingList('LAB').some(t => t.hn.startsWith('C-') || t.hn.startsWith('D-')), false)
})

test('the lab calls A before the exam: the badge turns done, and the exam is still waiting', () => {
  assert.deepEqual(store.orderStates(A.code), { lab: 'wait', xray: 'wait' })
  const labA = store.waitingList('LAB').find(t => t.hn === 'A-LABXRAY-1')
  store.callNext('LAB', store.getDept('LAB').counters[0], labA.id, true)
  assert.deepEqual(store.orderStates(A.code), { lab: 'done', xray: 'wait' })
  assert.equal(store.findTicket(A.code).status, 'waiting')
  assert.deepEqual(store.orderStates(B.code), { lab: 'wait', xray: 'wait' })
})

test('after the exam: everyone goes on to the cashier (the lab / X-ray were separate queues)', () => {
  for (const t of [A, B, C, D]) exam(t)
  for (const t of [A, B, C, D]) assert.equal(stage(t.code).departmentId, 'FIN')
})

test('E: two queues of one patient: seen from each other, called together at the cashier', () => {
  exam(E1); exam(E2)
  const f1 = stage(E1.code); const f2 = stage(E2.code)
  assert.equal(f1.departmentId, 'FIN')
  assert.deepEqual(store.siblingsOf(f1).map(x => x.number), [E2.number])
  assert.deepEqual(store.siblingsOf(f2).map(x => x.number), [E1.number])
  assert.equal(store.siblingsOf(stage(C.code)).length, 0) // C has one queue
  const c = store.callNext('FIN', store.getDept('FIN').counters[0], f1.id, false, true)
  assert.equal(c.mergedCount, 1)
  store.updateStatus(f1.id, 'done')
  assert.equal(stage(E1.code).departmentId, 'PHA'); assert.equal(stage(E2.code).departmentId, 'PHA')
})

test('the order codes (OdrCod) are kept, shown on the lab queue too, and a later one is added', () => {
  const x = mk('H-CODES')
  const lab = store.noteOrder(x.code, 'lab', ['LM007'])
  store.noteOrder(x.code, 'xray', ['XFCH25'])
  assert.deepEqual(store.orderCodesOf(store.findTicket(x.code)), { lab: ['LM007'], xray: ['XFCH25'] })
  assert.deepEqual(store.orderCodesOf(store.findTicket(lab.code)), { lab: ['LM007'] })
  assert.equal(store.noteOrder(x.code, 'lab', ['LM007', 'LM010']), null) // already known: only the codes grow
  assert.deepEqual(store.orderCodesOf(store.findTicket(x.code)).lab, ['LM007', 'LM010'])
})
