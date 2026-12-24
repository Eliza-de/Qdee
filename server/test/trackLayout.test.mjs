// The order of the blocks and the tick boxes of the tracking page (set by the admin, sent to the patients' page and the online site).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.TRACK_THEME_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-tl-')), 'track-theme.json')
const t = await import('../src/trackTheme.js')

test('defaults: nothing differs, so nothing travels to the online site', () => {
  assert.deepEqual(t.trackOrder(), t.DEFAULT_ORDER)
  assert.equal(t.trackOrderChanged(), null)
  assert.equal(t.trackItemsChanged(), null)
  assert.equal(t.trackItems().filter(x => x.on).length, 4)
})

test('an order with unknown / missing blocks is repaired; the changed order travels', () => {
  t.saveTrackLayout({ order: ['steps', 'nope', 'steps', 'rate'] })
  const o = t.trackOrder()
  assert.equal(o[0], 'steps'); assert.equal(o[1], 'rate')
  assert.deepEqual([...o].sort(), [...t.DEFAULT_ORDER].sort())
  assert.deepEqual(t.trackOrderChanged(), o)
})

test('tick boxes: add, rename, switch off, delete; bad rows are dropped; the list is capped', () => {
  t.saveTrackLayout({ items: [{ id: 'wait', text: 'พอใจคิว', on: true }, { id: 'zz', text: ' ที่จอดรถ <b>ดี</b> ', on: false }, { text: '' }, { id: 'wait', text: 'ซ้ำ', on: true }] })
  const items = t.trackItems()
  assert.equal(items.length, 3) // the empty one is dropped; the duplicate id gets a new one
  assert.equal(new Set(items.map(x => x.id)).size, 3)
  assert.ok(!items.some(x => /[<>]/.test(x.text)))
  assert.deepEqual(t.trackItemsChanged(), [{ i: 'wait', t: 'พอใจคิว' }, { i: items[2].id, t: 'ซ้ำ' }])
  t.saveTrackLayout({ items: Array.from({ length: 20 }, (_, i) => ({ text: 'ข้อ ' + i })) })
  assert.equal(t.trackItems().length, 12)
  t.saveTrackLayout({ items: [] })
  assert.deepEqual(t.trackItemsChanged(), []) // all switched off / deleted: the patients see none
})
