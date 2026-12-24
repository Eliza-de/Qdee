// "Who did what": the activity log of the signed-in staff shows up in the report (called by / closed by / per person).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-activity-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const log = await import('../src/activityLog.js')

test('request -> log line -> report columns', async () => {
  const dept = store.DEPARTMENTS.find(d => d.entry)
  const a = store.createTicket({ departmentId: dept.id, hn: '69 8001' })
  const called = store.callNext(dept.id, dept.counters[0], a.id)
  const user = { id: 'nurse1', name: 'พยาบาล หนึ่ง' }
  const e1 = log.fromRequest(user, { body: { departmentId: dept.id, counter: dept.counters[0] } }, '/api/staff/call-next', null, { number: called.number, code: called.code, departmentId: dept.id, stepIndex: 0, counter: called.counter })
  assert.equal(e1.a, 'call-next')
  log.record(e1)
  const e2 = log.fromRequest({ id: 'doc2', name: 'หมอ สอง' }, { body: {} }, `/api/staff/tickets/${called.id}/done`, { number: called.number, code: called.code, d: dept.id, s: 0, k: called.counter }, { number: called.number })
  assert.equal(e2.a, 'tickets/:id/done')
  log.record(e2)
  assert.equal(log.fromRequest(user, { body: {} }, '/api/staff/features', null, { ok: true }), null, 'a setting is not a queue action')
  await new Promise(r => setTimeout(r, 200)) // the log is appended asynchronously
  const today = log.dayOf(Date.now())
  const rep = await store.report({ from: today, to: today })
  const row = rep.rows.find(r => r.number === called.number && r.departmentId === dept.id)
  assert.equal(row.calledBy, 'nurse1') // reports show the staff code, not the name
  assert.equal(row.closedBy, 'doc2')
  assert.equal(row.closedAction, 'เสร็จสิ้น')
  const nurse = rep.byUser.find(u => u.user === 'nurse1')
  assert.equal(nurse.calls, 1)
  assert.equal(rep.byUser.find(u => u.user === 'doc2').finished, 1)
})
