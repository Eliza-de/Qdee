// A VN the HIS holds now is found even when the queue was issued under an earlier (reserved) VN; a VN without a queue says why.
// Run with `npm test` in server/ (a temporary data folder, no SQL Server, no HIS).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-vn-'))) // every data file defaults to ./data
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k] // never a real database
const store = await import('../src/store.js')
const his = await import('../src/hisQueue.js')
assert.equal(await store.init(), 'file')

const dept = store.DEPARTMENTS.find(d => d.entry)
const made = []
const deps = {
  rows: [],
  fetch: async () => deps.rows,
  departmentForZone: () => dept.id,
  isEntryDepartment: (id) => id === dept.id,
  replaceable: (code) => store.replaceableTicket(code),
  setChange: (c) => store.setTicketChange(c),
  create: ({ replaces, zone, slip, ...data }) => { const t = store.createTicket({ ...data, zone: '' }); t.zone = zone; made.push(t); return t }
}
const row = (ocm, station, visitNum) => ({ ocmNum: ocm, visitNum, hn: `69 ${ocm}`, station, trig: 'NRS', workedAt: '209901010800' })

his._reset()
his.saveStationMap({ '05': `${dept.id}@A` })
await his.pollOnce(deps) // the baseline of the day

test('the queue issued under a reserved VN is found by the VN the HIS holds now', async () => {
  deps.rows = [row('7', '05', '88001')]
  await his.pollOnce(deps)
  assert.equal(made.length, 1)
  deps.rows = [row('7', '05', '313')] // the visit is opened from the appointment: the HIS gives it its VN
  await his.pollOnce(deps)
  assert.equal(made.length, 1) // no second queue for the same visit
  assert.deepEqual(his.vnsOfTicket(made[0].code), ['313'])
  const hit = his.hisVnLookup('313')
  assert.equal(hit.length, 1)
  assert.equal(hit[0].code, his.ticketCodeForOcm('7'))
  assert.ok(made.some(t => t.code === hit[0].code)) // the queue found is one that was issued for this registration
})

test('a VN of a station that is not mapped has no queue: the note says why', async () => {
  deps.rows = [row('8', '99', '4242')]
  await his.pollOnce(deps)
  const hit = his.hisVnLookup('4242')
  assert.equal(hit.length, 1)
  assert.equal(hit[0].code, null)
  assert.match(hit[0].why, /จับคู่/)
  assert.deepEqual(his.hisVnLookup('12'), []) // fewer than 3 digits: nothing
})
