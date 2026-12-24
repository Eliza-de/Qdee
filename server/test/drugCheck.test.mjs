// drugCheck: after the nurse sends / finishes, the visit waits for the drugs to be confirmed by HN (all VNs), then goes to the cashier. Switch off = straight to the cashier.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-drug-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const feat = await import('../src/features.js')
const dept = store.DEPARTMENTS.find(d => d.entry && !d.addon)
const room = dept.counters[0]
const mk = (hn) => store.createTicket({ departmentId: dept.id, hn, patientName: 'ทดสอบ ' + hn })
const examDone = (t) => { store.callNext(dept.id, room, t.id, true); return store.completeStep(t.id, []) }
const fin = (code) => store.stepsOf(code).find(x => x.departmentId === 'FIN')

test('default: off, the visit goes to the cashier on release', () => {
  assert.equal(feat.featureOn('drugCheck'), false)
  feat.saveFeatures({ nurseHold: true })
  const t = mk('H-OFF'); examDone(t)
  const out = store.releaseHold(t.id, [])
  assert.equal(out.departmentId, 'FIN')
  assert.equal(store.drugWaiting().length, 0)
})

test('on: waits, and the HN confirms every VN at once', () => {
  feat.saveFeatures({ nurseHold: true, drugCheck: true })
  const a = mk('H-ONE'); const b = mk('H-ONE'); const c = mk('H-OTHER')
  for (const t of [a, b, c]) { examDone(t); store.releaseHold(t.id, []) }
  assert.equal(store.drugWaiting().length, 3)
  assert.equal(fin(a.code), undefined)
  assert.equal(store.heldForNurse(dept.id).length, 0) // no longer on the nurse's list
  assert.equal(store.heldForDrug(dept.id).length, 3)
  const moved = store.drugReceived({ hn: 'h-one ' })
  assert.equal(moved.length, 2)
  assert.ok(moved.every(t => t.departmentId === 'FIN' && t.status === 'waiting'))
  assert.ok(fin(a.code) && fin(b.code))
  assert.equal(fin(c.code), undefined) // another HN is still waiting
  assert.equal(store.drugWaiting().length, 1)
  assert.equal(store.drugReceived({ hn: 'H-ONE' }).length, 0) // nothing twice
})

test('by hand, and everything goes on when the switch is turned off', () => {
  const c = store.drugWaiting()[0]
  const d = mk('H-MANUAL'); examDone(d); store.releaseHold(d.id, [])
  assert.equal(store.drugReceived({ id: d.id }).length, 1)
  feat.saveFeatures({ drugCheck: false })
  assert.equal(store.drugReceived({ all: true }).length, 1)
  assert.ok(fin(c.code))
  assert.equal(store.drugWaiting().length, 0)
})

test('มียา: ห้องยาจัดยา (ไม่ถูกเรียก) → การเงิน → กลับห้องยาจ่ายยา → จบ', () => {
  feat.saveFeatures({ nurseHold: true, drugCheck: true })
  const t = mk('H-DRUG'); examDone(t); store.releaseHold(t.id, [])
  const [prep] = store.drugReceived({ hn: 'H-DRUG', hasDrug: true })
  assert.equal(prep.departmentId, 'PHA'); assert.equal(prep.phaPrep, true)
  assert.deepEqual(store.findTicket(t.code).journey, [dept.id, 'PHA', 'FIN', 'PHA'])
  assert.equal(store.waitingList('PHA').some(x => x.code === t.code), false) // not in the line the pharmacy calls
  assert.equal(store.prepList().some(x => x.code === t.code), true)
  const fin1 = store.prepDone(prep.id)
  assert.equal(fin1.departmentId, 'FIN'); assert.equal(fin1.status, 'waiting')
  assert.equal(store.prepList().some(x => x.code === t.code), false)
  const finRoom = store.getDept('FIN').counters[0]
  store.callNext('FIN', finRoom, fin1.id, true)
  store.updateStatus(fin1.id, 'done')
  const pha = store.waitingList('PHA').find(x => x.code === t.code)
  assert.ok(pha && !pha.phaPrep, 'back at the pharmacy to hand the drugs over')
  const phaRoom = store.getDept('PHA').counters[0]
  store.callNext('PHA', phaRoom, pha.id, true)
  store.updateStatus(pha.id, 'done')
  assert.equal(store.findTicket(t.code).status, 'done')
  assert.equal(store.stepsOf(t.code).length, 4)
})

test('ไม่มียา: ไปการเงินเลย ไม่ผ่านห้องยา และจบที่การเงิน', () => {
  const t = mk('H-NODRUG'); examDone(t); store.releaseHold(t.id, [])
  const [fin] = store.drugReceived({ hn: 'H-NODRUG', hasDrug: false })
  assert.equal(fin.departmentId, 'FIN'); assert.equal(fin.status, 'waiting')
  assert.deepEqual(store.findTicket(t.code).journey, [dept.id, 'FIN'])
  store.callNext('FIN', store.getDept('FIN').counters[0], fin.id, true)
  store.updateStatus(fin.id, 'done')
  assert.equal(store.stepsOf(t.code).length, 2)
  assert.equal(store.waitingList('PHA').some(x => x.code === t.code), false)
  assert.equal(store.findTicket(t.code).status, 'done')
})

test('Qdee ตรวจรายการยาใน HIS เอง: ไม่มี = การเงินเลย, มี = ห้องยาจัดยา (ไม่มีโปรแกรมที่สอง) หรือรอโปรแกรมที่สอง', () => {
  feat.saveFeatures({ nurseHold: true, drugCheck: true, drugCheckSql: true })
  const a = mk('H-AUTO-NONE'); examDone(a)
  const fin = store.releaseHold(a.id, [], null, { drug: 'none' })
  assert.equal(fin.departmentId, 'FIN'); assert.equal(store.drugWaiting().some(x => x.code === a.code), false)
  const b = mk('H-AUTO-HAS'); examDone(b)
  const waiting = store.releaseHold(b.id, [], null, { drug: 'has', drugCodes: ['D01'] }) // the second program still has to confirm
  assert.equal(waiting.status, 'done'); assert.equal(store.drugWaiting().some(x => x.code === b.code), true)
  feat.saveFeatures({ drugCheckSql: false })
  const c = mk('H-AUTO-HAS2'); examDone(c)
  const prep = store.releaseHold(c.id, [], null, { drug: 'has' })
  assert.equal(prep.departmentId, 'PHA'); assert.equal(prep.phaPrep, true)
  feat.saveFeatures({ drugCheck: false }); store.drugReceived({ all: true })
})

test('noteDrugOrder keeps the HIS drug codes for the badge', async () => {
  const store = await import('../src/store.js')
  const t = store.createTicket({ departmentId: 'GEN', patientName: 'ป้าย', hn: 'HNB1' })
  assert.equal(store.hisDrugOf(t.code), null)
  store.noteDrugOrder(t.code, ['D1', 'D2'])
  assert.deepEqual(store.hisDrugOf(t.code), ['D1', 'D2'])
})

test('estimateWait counts only the queues of the same letter, like the number the patient is told', async () => {
  const store = await import('../src/store.js')
  for (let i = 0; i < 6; i++) store.createTicket({ departmentId: 'GEN', patientName: 'x' + i })
  const t = store.createTicket({ departmentId: 'GEN', patientName: 'me' })
  const inLetter = store.ticketPositionInLetter(t) - 1
  const avgs = store.estimateWait(t)
  assert.ok(avgs <= inLetter * 60, 'minutes follow the same-letter count')
})

test('markDrugKnown: a waiting visit found to have drugs is marked (no buttons for the nurse)', async () => {
  const store = await import('../src/store.js')
  const t = store.createTicket({ departmentId: 'GEN', patientName: 'รู้ว่ามียา', hn: 'HNK1' })
  store.markDrugKnown(t.code, ['D1'])
  assert.equal(store.findTicket(t.id).drugKnown, 'has')
})
