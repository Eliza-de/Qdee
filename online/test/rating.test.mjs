import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
process.env.ONLINE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-rate-'))
const r = await import('../src/rating.js')
const steps = (...st) => st.map(([id, name, state]) => ({ id, name, state }))

test('stars only after the payment step is done', () => {
  assert.equal(r.canRate({ status: 'waiting', stepIndex: 1, steps: steps(['OPD', 'ตรวจ', 'done'], ['FIN', 'การเงิน', 'current'], ['RX', 'ห้องยา', 'pending']) }), false)
  assert.equal(r.canRate({ status: 'waiting', stepIndex: 2, steps: steps(['OPD', 'ตรวจ', 'done'], ['FIN', 'การเงิน', 'done'], ['RX', 'ห้องยา', 'current']) }), true)
  assert.equal(r.canRate({ status: 'done', stepIndex: 0, steps: steps(['C9', 'ชำระเงิน', 'done']) }), true) // named like it
})
test('no payment step: once the whole visit is done', () => {
  assert.equal(r.canRate({ status: 'done', stepIndex: 0, steps: steps(['OPD', 'ตรวจ', 'done'], ['RX', 'ยา', 'pending']) }), false)
  assert.equal(r.canRate({ status: 'done', stepIndex: 1, steps: steps(['OPD', 'ตรวจ', 'done'], ['RX', 'ยา', 'done']) }), true)
})
test('saved, changed, one per visit in the month', () => {
  r.saveRating('11854', 'AAAAAA', 3, 'การเงิน')
  r.saveRating('11854', 'AAAAAA', 5, 'การเงิน')
  r.saveRating('11854', 'BBBBBB', 2, 'การเงิน')
  assert.equal(r.givenStars('11854', 'AAAAAA'), 5)
  const month = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7)
  const rows = r.readMonth('11854', month)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(x => x.stars).sort(), [2, 5])
  const line = fs.readFileSync(path.join(r.DIR, `11854-${month}.jsonl`), 'utf8').split('\n')[0]
  assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ['at', 'code', 'date', 'hospital', 'stars', 'step']) // nothing about the patient
})

test('the monthly report: counts, average, satisfied, topics, suggestions', () => {
  r.saveRating('40750', 'C00001', 5, 'การเงิน', 'บริการดีมาก', ['staff', 'fast?'])
  r.saveRating('40750', 'C00002', 2, 'การเงิน', r.cleanComment('รอนานมาก โทรกลับ 0812345678'), ['wait', 'wait'])
  r.saveRating('40750', 'C00003', 4, 'การเงิน')
  const month = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7)
  const s = r.summarize('40750', month)
  assert.equal(s.count, 3)
  assert.equal(s.avg, 3.67)
  assert.equal(s.satisfied, 66.7)
  assert.deepEqual(s.dist, [0, 1, 0, 1, 1])
  assert.deepEqual({ good: s.topics.staff.good, poor: s.topics.staff.poor }, { good: 1, poor: 0 })
  assert.deepEqual({ good: s.topics.wait.good, poor: s.topics.wait.poor }, { good: 0, poor: 1 })
  assert.equal(s.comments.length, 2)
  assert.ok(!s.comments.some(c => /\d{6}/.test(c.text)), 'no phone number kept')
  assert.ok(r.hospitalsOf(month).includes('40750'))
})

test('a tick box the hospital added itself is accepted (its text kept), one it does not have is not', () => {
  const allowed = r.itemNames({ rateItems: [{ id: 'x1abc', text: 'ที่จอดรถสะดวก' }] })
  assert.deepEqual(r.cleanTopics(['x1abc', 'zzz', 'wait'], allowed), ['x1abc', 'wait'])
  r.saveRating('40751', 'D00001', 5, 'การเงิน', '', ['x1abc'], allowed)
  const month = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7)
  const s = r.summarize('40751', month)
  assert.equal(s.topics.x1abc.name, 'ที่จอดรถสะดวก')
  assert.equal(s.topics.x1abc.good, 1)
})
