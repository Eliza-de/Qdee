// History taking / blood pressure before the exam room, and the on / off switches. Run with `npm test` in server/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-scr-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const feat = await import('../src/features.js')
const { publicTicket } = await import('../src/publicTicket.js')

const dept = store.DEPARTMENTS.find(d => d.entry)
const a = store.createTicket({ departmentId: dept.id, hn: '69 1' })
const b = store.createTicket({ departmentId: dept.id, hn: '69 2' })

test('off by default: nobody is offered to a screening point', () => {
  assert.equal(feat.featureOn('screening'), false)
  assert.equal(store.screenCandidates().length, 0)
  assert.equal(publicTicket(store.findTicket(a.code)).screening, null)
})

test('switching it on makes the screening department; a call keeps the exam queue place', () => {
  feat.saveFeatures({ screening: true })
  const d = store.ensureScreenDept()
  assert.equal(d.id, 'SCR')
  assert.ok(!d.entry)
  assert.equal(store.ensureScreenDept().prefix, d.prefix) // made once
  assert.deepEqual(store.screenCandidates().map(t => t.code), [a.code, b.code])
  const t = store.screenCall(a.id, d.counters[0], 'พยาบาล')
  assert.equal(t.status, 'waiting')
  assert.equal(store.findTicket(a.code).departmentId, dept.id)
  assert.deepEqual(store.screeningList().map(x => x.code), [a.code])
  const pub = publicTicket(store.findTicket(a.code))
  assert.ok(pub.screening && pub.screening.room)
  assert.throws(() => store.screenCall(a.id, 'ไม่มีห้องนี้'), /ไม่พบจุด/)
})

test('finishing returns the patient to the exam wait and out of the screening list', () => {
  store.screenFinish(a.id, true, 'พยาบาล')
  assert.equal(store.screeningList().length, 0)
  assert.deepEqual(store.screenCandidates().map(t => t.code), [b.code]) // already screened: not offered again
  assert.equal(publicTicket(store.findTicket(a.code)).screening, null)
  const d = store.getDept('SCR')
  store.screenCall(b.id, d.counters[0])
  store.screenFinish(b.id, false) // taken back: nothing is recorded
  assert.equal(store.screeningList().length, 0)
  assert.deepEqual(store.screenCandidates().map(t => t.code), [b.code])
})

test('a zone can be left out while screening is on', () => {
  assert.equal(feat.screeningFor('A'), true)
  feat.saveFeatures({ screenOffZones: ['A'] })
  assert.equal(feat.screeningFor('A'), false)
  assert.equal(feat.screeningFor('B'), true)
  feat.saveFeatures({ screening: false })
  assert.equal(feat.screeningFor('B'), false)
})

test('the pharmacy switches hide what the patient sees', () => {
  store.setPreparing(a.id, true)
  store.receiveDocument(a.number)
  assert.equal(publicTicket(store.findTicket(a.code)).preparing, true)
  feat.saveFeatures({ pharmacyPrep: false, pharmacyReceive: false })
  const p = publicTicket(store.findTicket(a.code))
  assert.equal(p.preparing, false)
  assert.equal(p.docReceivedAt, null)
})

test('a zone that uses screening holds its patients away from the exam room until screened or skipped', () => {
  feat.saveFeatures({ screening: true })
  const room = dept.counters[0]
  const c = store.createTicket({ departmentId: dept.id, hn: '69 3' })
  const d2 = store.createTicket({ departmentId: dept.id, hn: '69 4' })
  const ids = () => store.waitingForRoom(dept.id, room).map(t => t.number)
  assert.ok(!ids().includes(c.number), 'not screened: not in the exam list')
  assert.ok(store.heldList(dept.id, room).some(t => t.number === c.number), 'but listed as held')
  assert.throws(() => store.callNext(dept.id, room, c.id), /ซักประวัติ/)
  store.screenCall(c.id, store.getDept('SCR').counters[0])
  store.screenFinish(c.id, true)
  assert.ok(ids().includes(c.number), 'screened: now in the exam list')
  store.screenSkip(d2.id, 'doctor')
  assert.ok(ids().includes(d2.number), 'skipped: now in the exam list')
  assert.throws(() => store.screenSkip(d2.id), /ไม่ได้รอซักประวัติ/)
  assert.equal(store.screenCandidates().some(t => t.number === d2.number), false, 'a skipped visit is no longer offered to the screening point')
  feat.saveFeatures({ screening: false })
  assert.ok(store.waitingForRoom(dept.id, room).some(t => t.number === a.number), 'screening off: nothing is held')
})
