// A station put in another zone (or a patient moved to one): the waiting queue is cancelled and a new number issued in the new zone, both stamped; a saved
// station mapping takes effect after its delay. Run with `npm test` in server/ (a temporary data folder, no SQL Server, no HIS).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-stn-'))
process.chdir(dir) // every data file defaults to ./data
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
  // the fake zones are not in the routing settings: kept on the ticket by hand
  create: ({ replaces, zone, slip, ...data }) => {
    const t = store.createTicket({ ...data, zone: '' })
    t.zone = zone
    if (replaces) store.replaceTicket(replaces.code, t, { station: replaces.station, reason: replaces.reason })
    made.push(t)
    return t
  }
}
const row = (ocm, station) => ({ ocmNum: ocm, visitNum: `V${ocm}`, hn: `69 ${ocm}`, station, trig: 'REG', workedAt: '209901010800' })
const poll = () => his.pollOnce(deps)

his._reset()
his.saveStationMap({ '01': `${dept.id}@A`, '02': `${dept.id}@B` })
await poll() // the baseline of the day
deps.rows = [row('1', '01'), row('2', '01')]
await poll()

test('a station put in another zone: waiting queues are replaced and stamped, called ones are left', async () => {
  assert.equal(made.length, 2)
  const [first, second] = made
  second.status = 'called'
  his.saveStationMap({ '01': `${dept.id}@B`, '02': `${dept.id}@B` })
  await poll()
  assert.equal(made.length, 3)
  const next = made[2]
  assert.equal(first.status, 'cancelled')
  assert.equal(next.zone, 'B')
  assert.notEqual(next.number, first.number)
  assert.equal(first.stationChange.toCode, next.code)
  assert.equal(next.stationChange.fromNumber, first.number)
  assert.equal(his.ticketCodeForVn('V1'), next.code)
  assert.equal(second.status, 'called')
  await poll()
  assert.equal(made.length, 3) // once only
})

test('a zone corrected by hand is not undone, a patient moved to a station of another zone is replaced', async () => {
  const mine = made[2]
  mine.zone = 'C'
  await poll()
  assert.equal(made.length, 3)
  his.saveStationMap({ '01': `${dept.id}@B`, '02': `${dept.id}@A` })
  deps.rows = [row('1', '02'), row('2', '01')]
  await poll()
  assert.equal(made.length, 4)
  assert.equal(mine.status, 'cancelled')
  assert.equal(made[3].zone, 'A')
  assert.equal(made[3].stationChange.fromStation, '01')
})

test('the right changes in the same zone: a new number of the new kind; editing the rules renumbers nobody', async () => {
  his.saveInsRules([{ ins: '10', letter: 'S' }], 'letter')
  const start = made.length
  deps.rows = [{ ...row('5', '01'), insCod: '10' }]
  await poll()
  const sso = made[start]
  assert.match(sso.number, /^S/)
  deps.rows = [{ ...row('5', '01'), insCod: '11' }] // cash: no rule
  await poll()
  assert.equal(made.length, start + 2)
  const cash = made[start + 1]
  assert.equal(sso.status, 'cancelled')
  assert.equal(cash.zone, sso.zone)
  assert.doesNotMatch(cash.number, /^S/)
  assert.equal(cash.stationChange.reason, 'ins')
  deps.rows = [{ ...row('5', '01'), insCod: '12' }] // another right numbered the same way: kept
  await poll()
  his.saveInsRules([{ ins: '12', letter: 'E' }], 'letter') // the rules edited, nothing changed in the HIS: kept
  await poll()
  assert.equal(made.length, start + 2)
})

test('a saved mapping waits for its delay; saving the one in use cancels it', async () => {
  const now = his.getStationMap()
  const r = his.scheduleStationMap({ ...now, '03': '' }, 40)
  assert.ok(r.at)
  assert.equal(Object.hasOwn(his.getStationMap(), '03'), false)
  assert.equal(his.scheduleStationMap(now, 40).at, null)
  assert.equal(his.pendingStationMap(), null)
  his.scheduleStationMap({ ...now, '03': '' }, 20)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(his.getStationMap()['03'], '')
  assert.equal(his.pendingStationMap(), null)
})
