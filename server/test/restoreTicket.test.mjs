// A queue cancelled by mistake goes back to waiting with its number and place; one replaced by a new number, or whose patient has another queue, does not.
// Run with `npm test` in server/ (a temporary data folder, no SQL Server).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-restore-'))) // every data file defaults to ./data
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k] // never a real database
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')

const departmentId = store.DEPARTMENTS.find(d => d.entry).id
const issue = (hn) => store.createTicket({ departmentId, hn })
const waiting = () => store.waitingList(departmentId).map(t => t.number)

test('a cancelled queue comes back with the same number in the same place', () => {
  const [a, b, c] = [issue('1'), issue('2'), issue('3')]
  const before = waiting()
  store.updateStatus(b.id, 'cancel')
  assert.deepEqual(store.cancelledInZone(departmentId).map(t => t.id), [b.id])
  store.restoreTicket(b.id)
  assert.deepEqual(waiting(), before)
  assert.equal(b.status, 'waiting')
  assert.equal(b.doneAt, null)
  assert.equal(store.cancelledInZone(departmentId).length, 0)
  assert.throws(() => store.restoreTicket(a.id), { status: 409 })
  assert.equal(c.status, 'waiting')
})

test('not when the patient has another queue by now, nor one replaced by a new number', () => {
  const old = issue('4')
  store.updateStatus(old.id, 'cancel')
  const manual = issue('4')
  assert.throws(() => store.restoreTicket(old.id), { status: 409 })
  store.updateStatus(manual.id, 'cancel')
  store.restoreTicket(old.id)

  const from = issue('5')
  const to = issue('5')
  store.replaceTicket(from.code, to, { station: '01' })
  store.updateStatus(to.id, 'cancel')
  assert.throws(() => store.restoreTicket(from.code), { status: 409 })
})
