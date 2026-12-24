// Registration (REG) calls in the order the queues were taken; the type (appointment, senior/pregnant/wheelchair) is only shown to the staff.
// Other departments still call by type first. Run with `npm test` in server/ (a temporary data folder, no SQL Server, no HIS).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-reg-'))
process.chdir(dir) // every data file defaults to ./data
delete process.env.MEDIQ_SQL_SERVER // never the real database
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')

test('registration: queue order, not type', () => {
  const a = store.createTicket({ departmentId: store.REG_ID })
  const b = store.createTicket({ departmentId: store.REG_ID, priority: 'appointment' })
  const c = store.createTicket({ departmentId: store.REG_ID, priority: 'elderly' })
  assert.deepEqual(store.waitingList(store.REG_ID).map(t => t.id), [a.id, b.id, c.id])
  assert.equal(c.priority, 'elderly') // still kept, so the staff page shows it
})

test('the label names wheelchair after pregnant', () => {
  assert.match(store.PRIORITIES.elderly.label, /ตั้งครรภ์ \/ รถนั่ง$/)
})

test('another department still calls by type first', () => {
  const other = store.DEPARTMENTS.find(d => d.id !== store.REG_ID && !d.addon)
  if (!other) return
  const a = store.createTicket({ departmentId: other.id })
  const c = store.createTicket({ departmentId: other.id, priority: 'elderly' })
  const list = store.waitingList(other.id).map(t => t.id)
  assert.ok(list.indexOf(c.id) < list.indexOf(a.id))
})
