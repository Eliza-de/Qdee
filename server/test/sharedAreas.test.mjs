// A cashier / pharmacy room may stand in several service groups, and a registration desk in several floors.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-areas-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const routing = await import('../src/routing.js')

const ZONES = [{ id: 'X', name: 'โซน X', prefix: 'X', digits: 3, groups: [] }, { id: 'Y', name: 'โซน Y', prefix: 'Y', digits: 3, groups: [] }, { id: 'R1', name: 'ชั้น 1', prefix: 'R', digits: 3, groups: [], kind: 'reg' }, { id: 'R2', name: 'ชั้น 2', prefix: 'S', digits: 3, groups: [], kind: 'reg' }]
const save = (patch) => routing.saveRouting({ ...JSON.parse(JSON.stringify(routing.routingConfig())), zones: ZONES, ...patch }, store.getDept, store.DEPARTMENTS, [])

test('a pharmacy room in two groups takes the visits of both; a room in none takes only visits that go to no group', () => {
  const [c1, c2, c3] = (() => { const d = store.getDept('PHA'); return [...d.counters, 'ช่องรับยา 9'] })()
  save({
    areas: { PHA: [{ id: 'P1', name: 'ห้องยา ชั้น 1', floor: 'ชั้น 1', counters: [c1] }, { id: 'P2', name: 'ห้องยา ชั้น 2', floor: 'ชั้น 2', counters: [c1, c2] }, { id: 'P3', name: 'ว่าง', floor: '', counters: [] }] },
    map: [{ zone: 'X', group: '', areas: { PHA: 'P1' } }, { zone: 'Y', group: '', areas: { PHA: 'P2' } }]
  })
  const toP1 = { zone: 'X', group: '' }
  const toP2 = { zone: 'Y', group: '' }
  assert.equal(routing.counterAccepts('PHA', c1, toP1), true)
  assert.equal(routing.counterAccepts('PHA', c1, toP2), true)
  assert.equal(routing.counterAccepts('PHA', c2, toP1), false)
  assert.equal(routing.counterAccepts('PHA', c2, toP2), true)
  assert.equal(routing.routingConfig().areas.PHA.find(a => a.id === 'P3').counters.length, 0, 'an empty group is kept')
  assert.ok(c3)
})

test('a registration desk of two floors', () => {
  const desks = store.getDept('REG').counters
  save({ counterZone: { REG: { [desks[0]]: 'R1', [desks[1]]: 'R2' } }, counterZones: { REG: { [desks[0]]: ['R1', 'R2'] } } })
  assert.deepEqual(routing.zonesOfCounter('REG', desks[0]), ['R1', 'R2'])
  assert.deepEqual(routing.zonesOfCounter('REG', desks[1]), ['R2'])
  const a = store.createTicket({ departmentId: 'REG', zone: 'R1' })
  const b = store.createTicket({ departmentId: 'REG', zone: 'R2' })
  assert.equal(routing.counterAccepts('REG', desks[0], a), true)
  assert.equal(routing.counterAccepts('REG', desks[0], b), true)
  assert.equal(routing.counterAccepts('REG', desks[1], a), false)
  assert.equal(routing.counterAccepts('REG', desks[1], b), true)
  assert.ok(a.number.startsWith('R') && b.number.startsWith('S'), 'the two floors keep their own letters')
})
