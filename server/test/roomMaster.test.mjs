// The room master: a room may serve several zones, a room can be closed, and rooms can be added / renamed / removed with the setup following.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-rooms-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const routing = await import('../src/routing.js')

const gen = () => store.getDept('GEN')
const ZONES = [{ id: 'X', name: 'โซน X', prefix: 'X', digits: 3, groups: [] }, { id: 'Y', name: 'โซน Y', prefix: 'Y', digits: 3, groups: [] }, { id: 'Z', name: 'โซน Z', prefix: 'Z', digits: 3, groups: [] }]
const save = (patch) => {
  const cfg = JSON.parse(JSON.stringify(routing.routingConfig()))
  return routing.saveRouting({ ...cfg, zones: ZONES, ...patch }, store.getDept, store.DEPARTMENTS, [])
}

test('a room of two zones takes the tickets of both, a room of one zone only its own', () => {
  const [r1, r2] = gen().counters
  save({ counterZone: { GEN: { [r1]: 'X', [r2]: 'Y' } }, counterZones: { GEN: { [r1]: ['X', 'Y'] } } })
  assert.deepEqual(routing.zonesOfCounter('GEN', r1), ['X', 'Y'])
  assert.deepEqual(routing.zonesOfCounter('GEN', r2), ['Y'])
  assert.equal(routing.routingConfig().counterZone.GEN[r1], 'X', 'the first zone is what older pages read')
  const a = store.createTicket({ departmentId: 'GEN', zone: 'X' })
  const b = store.createTicket({ departmentId: 'GEN', zone: 'Y' })
  assert.equal(routing.counterAccepts('GEN', r1, a), true)
  assert.equal(routing.counterAccepts('GEN', r1, b), true)
  assert.equal(routing.counterAccepts('GEN', r2, a), false)
  assert.equal(routing.counterAccepts('GEN', r2, b), true)
})

test('an older page that gives the room one zone ends the sharing', () => {
  const [r1] = gen().counters
  save({ counterZone: { GEN: { [r1]: 'Z' } } }) // counterZones still lists X, Y for this room, but the old page sent C
  assert.deepEqual(routing.zonesOfCounter('GEN', r1), ['Z'])
})

test('a closed room takes no calls and the setting stays', () => {
  const [r1, r2] = gen().counters
  routing.setRoomOpen('GEN', r1, false)
  assert.equal(routing.isRoomClosed('GEN', r1), true)
  store.createTicket({ departmentId: 'GEN' })
  assert.throws(() => store.callNext('GEN', r1), /ปิดอยู่/)
  assert.ok(store.callNext('GEN', r2))
  save({}) // a save of the rest of the setup keeps it
  assert.equal(routing.isRoomClosed('GEN', r1), true)
  routing.setRoomOpen('GEN', r1, true)
  assert.equal(routing.isRoomClosed('GEN', r1), false)
})

test('renaming and removing rooms: the setup follows', () => {
  const [r1, r2, r3] = gen().counters
  save({ counterZone: { GEN: { [r1]: 'X', [r2]: 'Y' } }, counterGroup: { GEN: { [r1]: 'CSH' } } })
  routing.renameRoom('GEN', r1, 'ห้องใหม่')
  assert.equal(routing.routingConfig().counterZone.GEN['ห้องใหม่'], 'X')
  assert.equal(routing.routingConfig().counterGroup.GEN['ห้องใหม่'], 'CSH')
  assert.equal(routing.routingConfig().counterZone.GEN[r1], undefined)
  store.saveDepartment('GEN', { counters: ['ห้องใหม่', r3] }) // r2 is gone
  routing.pruneRooms('GEN', ['ห้องใหม่', r3])
  assert.equal(routing.routingConfig().counterZone.GEN[r2], undefined)
  save({}) // still a valid setup
})
