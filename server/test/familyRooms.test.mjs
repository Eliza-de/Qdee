// The exam rooms and the procedure rooms are one place: a patient called into a procedure room shows in the exam page's "in room" list, and a hold made there is released from it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-family-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')

test('a patient called into a procedure room is listed with the exam department\'s in-room patients, and not with other departments', () => {
  const t = store.createTicket({ departmentId: 'GEN' })
  const called = store.callNext('DEN', store.getDept('DEN').counters[0], t.id, true)
  assert.equal(called.departmentId, 'DEN')
  assert.ok(store.inRoomList('GEN').some(x => x.id === t.id), 'seen from the exam department')
  assert.ok(store.inRoomList('DEN').some(x => x.id === t.id))
  assert.ok(!store.inRoomList('PHA').some(x => x.id === t.id))
})

test('a procedure room with no station takes the zone\'s exam visit that came from an HIS station kept by exam rooms', async () => {
  const routing = await import('../src/routing.js')
  const gen = store.getDept('GEN'); const den = store.getDept('DEN')
  routing.saveRouting({ ...JSON.parse(JSON.stringify(routing.routingConfig())), counterStation: { GEN: { [gen.counters[0]]: ['S1'] } } }, store.getDept, store.DEPARTMENTS, [{ code: 'S1' }])
  const t = store.createTicket({ departmentId: 'GEN', station: 'S1' })
  assert.equal(routing.counterAccepts('GEN', gen.counters[0], t), true)
  assert.equal(routing.counterAccepts('DEN', den.counters[0], t), true, 'cross-department: the station of the exam room does not block')
  assert.equal(routing.counterAccepts('GEN', gen.counters[1], t), false, 'inside its own department the station rule stays')
})

test('a visit with no zone is offered to the procedure rooms too', () => {
  const t = store.createTicket({ departmentId: 'GEN' }) // no zone
  const den = store.getDept('DEN')
  assert.ok(store.waitingForRoom('DEN', den.counters[0]).some(x => x.id === t.id))
  assert.ok(store.callNext('DEN', den.counters[0], t.id))
})

test('the nurse is not asked for the zone when the room the patient was seen in knows it', async () => {
  const routing = await import('../src/routing.js')
  const feat = await import('../src/features.js')
  feat.saveFeatures({ nurseHold: true })
  const gen = store.getDept('GEN'); const room = gen.counters[2]
  const fin = store.getDept('FIN')
  const cfg = JSON.parse(JSON.stringify(routing.routingConfig()))
  routing.saveRouting({ ...cfg, zones: [{ id: 'X', name: 'โซน X', prefix: 'X', digits: 3, groups: [] }], counterZone: { GEN: { [room]: 'X' } }, areas: { FIN: [{ id: 'F1', name: 'ก', floor: '', counters: [...fin.counters] }] }, map: [{ zone: 'X', group: '', areas: { FIN: 'F1' } }] }, store.getDept, store.DEPARTMENTS, [])
  const t = store.createTicket({ departmentId: 'GEN' }) // no zone
  assert.equal(t.zone || '', '')
  store.callNext('GEN', room, t.id, true)
  store.completeStep(t.id, [])
  const out = store.releaseHold(t.id, [])
  assert.equal(store.findTicket(t.code).zone, 'X')
  assert.ok(out)
})
