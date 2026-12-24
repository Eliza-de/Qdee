import test from 'node:test'
import assert from 'node:assert/strict'
const { classifyLab } = await import('../src/hisQueue.js')

test('lab result: nothing yet -> null', () => { assert.equal(classifyLab([], 2), null) })
test('lab result: only some of the ordered tests are out -> null', () => { assert.equal(classifyLab([{ cod: 'A', val: '5', hi: '10', lo: '1' }], 2), null) })
test('lab result: all out and in range -> ok', () => { assert.equal(classifyLab([{ cod: 'A', val: '5', hi: '10', lo: '1' }, { cod: 'B', val: '7', hi: '9', lo: '2' }], 2), 'ok') })
test('lab result: above the high or below the low -> bad, even before all are out', () => {
  assert.equal(classifyLab([{ cod: 'A', val: '11', hi: '10', lo: '1' }], 3), 'bad')
  assert.equal(classifyLab([{ cod: 'A', val: '0.5', hi: '10', lo: '1' }], 3), 'bad')
})
test('lab result: text values and missing ranges are not abnormal', () => {
  assert.equal(classifyLab([{ cod: 'A', val: 'Negative', hi: '10', lo: '1' }, { cod: 'B', val: '5', hi: null, lo: null }], 2), 'ok')
  assert.equal(classifyLab([{ cod: 'A', val: '5', hi: '0', lo: '0' }], 1), 'ok')
})

test('a result inside one of several reference ranges (male / female) is not abnormal', async () => {
  const { classifyLab } = await import('../src/hisQueue.js')
  const rows = [{ cod: 'GLU', val: '95', hi: '110', lo: '70' }, { cod: 'HB', val: '13.5', hi: '17', lo: '13' }, { cod: 'HB', val: '13.5', hi: '15', lo: '12' }, { cod: 'HB', val: '13.5', hi: '14', lo: '17' }]
  assert.equal(classifyLab(rows, 2), 'ok')
  assert.equal(classifyLab([{ cod: 'HB', val: '9', hi: '17', lo: '13' }, { cod: 'HB', val: '9', hi: '15', lo: '12' }], 1), 'bad')
})

test('lab result: the reference range (R) decides, the wide panic range (P) does not hide an abnormal value', async () => {
  const { classifyLab } = await import('../src/hisQueue.js')
  // creatinine 0.59 with R 0.6-1.3 (valid today) and P 0.1-10: abnormal
  assert.equal(classifyLab([{ cod: 'LC003', val: '0.59', hi: '10', lo: '0.1', pcs: 'P' }, { cod: 'LC003', val: '0.59', hi: '1.3', lo: '0.6', pcs: 'R' }], 1), 'bad')
  assert.equal(classifyLab([{ cod: 'LC003', val: '0.8', hi: '10', lo: '0.1', pcs: 'P' }, { cod: 'LC003', val: '0.8', hi: '1.3', lo: '0.6', pcs: 'R' }], 1), 'ok')
  // only a panic range: used
  assert.equal(classifyLab([{ cod: 'X', val: '50', hi: '10', lo: '0.1', pcs: 'P' }], 1), 'bad')
})
