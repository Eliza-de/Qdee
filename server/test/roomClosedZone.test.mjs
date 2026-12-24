// Closing a room for one zone does not close it for the other zones that share it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-closedzone-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const routing = await import('../src/routing.js')

const ZONES = [{ id: 'X', name: 'โซน X', prefix: 'X', digits: 3, groups: [] }, { id: 'Y', name: 'โซน Y', prefix: 'Y', digits: 3, groups: [] }]
const save = (patch) => routing.saveRouting({ ...JSON.parse(JSON.stringify(routing.routingConfig())), zones: ZONES, ...patch }, store.getDept, store.DEPARTMENTS, [])
const dept = 'GEN'
const room = store.getDept(dept).counters[0]

test('closed in zone X only: still open in Y', () => {
  save({ counterZone: { [dept]: { [room]: 'X' } }, counterZones: { [dept]: { [room]: ['X', 'Y'] } } })
  routing.setRoomOpen(dept, room, false, 'X')
  assert.equal(routing.isRoomClosed(dept, room, 'X'), true)
  assert.equal(routing.isRoomClosed(dept, room, 'Y'), false)
  assert.equal(routing.isRoomClosed(dept, room), false, 'no zone asked = the room itself is not closed for everybody')
  routing.setRoomOpen(dept, room, true, 'X')
  assert.equal(routing.isRoomClosed(dept, room, 'X'), false)
  assert.deepEqual(routing.routingConfig().closedZone, {})
})

test('closed for everybody, opened in one zone: the other zones stay closed', () => {
  routing.setRoomOpen(dept, room, false)
  assert.equal(routing.isRoomClosed(dept, room, 'X'), true)
  assert.equal(routing.isRoomClosed(dept, room, 'Y'), true)
  routing.setRoomOpen(dept, room, true, 'Y')
  assert.equal(routing.isRoomClosed(dept, room, 'Y'), false)
  assert.equal(routing.isRoomClosed(dept, room, 'X'), true)
  routing.setRoomOpen(dept, room, true) // open everywhere clears the zone entries too
  assert.equal(routing.isRoomClosed(dept, room, 'X'), false)
  assert.deepEqual(routing.routingConfig().closedZone, {})
})

test('the zone closing survives a save of the setup, and goes when the zone or the room goes', () => {
  routing.setRoomOpen(dept, room, false, 'Y')
  save({})
  assert.equal(routing.isRoomClosed(dept, room, 'Y'), true)
  save({ zones: [ZONES[0]], counterZone: { [dept]: { [room]: 'X' } }, counterZones: {} })
  assert.equal(routing.isRoomClosed(dept, room, 'Y'), false, 'a zone that is gone takes its closing with it')
})
