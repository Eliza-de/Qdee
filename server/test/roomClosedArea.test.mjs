// A room that stands in two service areas (floors) is opened / closed per area.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-closedarea-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const routing = await import('../src/routing.js')

const dept = 'FIN'
const [r1, r2] = store.getDept(dept).counters
const save = (patch) => routing.saveRouting({ ...JSON.parse(JSON.stringify(routing.routingConfig())), ...patch }, store.getDept, store.DEPARTMENTS, [])
const AREAS = { [dept]: [{ id: 'F1', name: 'ชั้น 1', floor: '1', counters: [r1, r2] }, { id: 'F2', name: 'ชั้น 2', floor: '2', counters: [r1] }] }

test('closed on floor 2 only: still open on floor 1', () => {
  save({ areas: AREAS })
  routing.setRoomOpen(dept, r1, false, '@F2')
  assert.equal(routing.isRoomClosed(dept, r1, '', 'F2'), true)
  assert.equal(routing.isRoomClosed(dept, r1, '', 'F1'), false)
  assert.equal(routing.isRoomClosed(dept, r1), false, 'open in one floor = it still takes calls')
  routing.setRoomOpen(dept, r1, true, '@F2')
  assert.equal(routing.isRoomClosed(dept, r1, '', 'F2'), false)
})

test('closed on every floor it stands in = closed for calls; a room of one floor follows that floor', () => {
  routing.setRoomOpen(dept, r1, false, '@F1')
  routing.setRoomOpen(dept, r1, false, '@F2')
  assert.equal(routing.isRoomClosed(dept, r1), true)
  assert.equal(routing.isRoomClosed(dept, r2), false)
  routing.setRoomOpen(dept, r1, true, '@F1')
  assert.equal(routing.isRoomClosed(dept, r1), false)
  assert.equal(routing.isRoomClosed(dept, r1, '', 'F2'), true, 'floor 2 stays closed')
  routing.setRoomOpen(dept, r1, true)
  assert.deepEqual(routing.routingConfig().closedZone, {})
})

test('the closing survives a save of the settings; a floor that is gone drops it', () => {
  routing.setRoomOpen(dept, r1, false, '@F2')
  save({})
  assert.equal(routing.isRoomClosed(dept, r1, '', 'F2'), true)
  save({ areas: { [dept]: [AREAS[dept][0]] } })
  assert.equal(routing.isRoomClosed(dept, r1, '', 'F2'), false)
})
