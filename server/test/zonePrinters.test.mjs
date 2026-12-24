// A zone may name one printer for its queue slip and another for its guide slip; an older setup (one printer id per zone) keeps working.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-zoneprn-')))
for (const k of Object.keys(process.env)) if (/^(MEDIQ_SQL|HIS_)/.test(k)) delete process.env[k]
const store = await import('../src/store.js')
assert.equal(await store.init(), 'file')
const printing = await import('../src/printing.js')
await printing.initPrinting()

test('zone printers: one id (as before) or queue + guide', () => {
  printing.savePrinter('q1', { name: 'ใบคิว โซน A' })
  printing.savePrinter('g1', { name: 'ใบนำทาง โซน A' })
  printing.saveRouting({ zonePrinters: { A: 'q1', B: { queue: 'q1', guide: 'g1' }, C: { queue: '', guide: 'g1' } } })
  assert.equal(printing.zonePrinter('A').id, 'q1')
  assert.equal(printing.zoneGuidePrinter('A'), null, 'one id = no printer of its own for the guide')
  assert.equal(printing.zonePrinter('B').id, 'q1')
  assert.equal(printing.zoneGuidePrinter('B').id, 'g1')
  assert.equal(printing.zonePrinter('C'), null)
  assert.equal(printing.zoneGuidePrinter('C').id, 'g1')
  assert.throws(() => printing.saveRouting({ zonePrinters: { A: { queue: 'nope' } } }), /ไม่พบเครื่องพิมพ์/)
  printing.saveRouting({ zonePrinters: { A: 'q1', B: { queue: 'q1', guide: 'g1' } } })
})

test('a job can say which slip it is, and removing a printer takes it out of the zones', () => {
  const job = printing.createJob({ number: 'A001', code: 'X1', printerId: 'g1', only: 'guide' })
  assert.equal(job.only, 'guide')
  assert.equal(printing.createJob({ number: 'A002', code: 'X2', printerId: 'q1' }).only, undefined)
  printing.removePrinter('g1')
  assert.equal(printing.zoneGuidePrinter('B'), null)
  assert.equal(printing.zonePrinter('B').id, 'q1')
})

test('a station may name one printer for the queue slip and another for the guide slip (older: one id)', async () => {
  const q = await import('../src/hisQueue.js')
  printing.savePrinter('q2', { name: 'ใบคิว SOC', auto: true })
  printing.savePrinter('g2', { name: 'ใบนำทาง SOC', auto: true })
  q.saveStationPrinters({ '03': 'q2', '04': { queue: 'q2', guide: 'g2' }, '05': { queue: 'q2', guide: 'q2' }, '06': { queue: '', guide: 'g2' } })
  assert.equal(q.stationQueueId('03'), 'q2'); assert.equal(q.stationGuideId('03'), '')
  assert.equal(q.stationQueueId('04'), 'q2'); assert.equal(q.stationGuideId('04'), 'g2')
  assert.equal(q.stationGuideId('05'), '', 'the same printer = one id')
  assert.equal(q.stationQueueId('06'), undefined, 'no queue printer = nothing bound')
  const via = printing.printerForHisVia({ trigger: 'NRS', stationPrinterId: q.stationQueueId('04') })
  assert.equal(via.via, 'station'); assert.equal(via.printer.id, 'q2')
  assert.equal(printing.enabledPrinter(q.stationGuideId('04')).id, 'g2')
  assert.equal(printing.enabledPrinter(''), null)
})
