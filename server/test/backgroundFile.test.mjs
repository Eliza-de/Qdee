// Files saved in the background: the newest content ends up on the disk, whole, and the caller never waits for it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { backgroundFile } from '../src/backgroundFile.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-file-'))

test('the newest content wins, and done() waits for it', async () => {
  const file = path.join(dir, 'new', 'a.json') // its folder is made too
  const written = []
  const f = backgroundFile(file, { saved: (t) => written.push(t) })
  for (let i = 0; i < 50; i++) f.save(JSON.stringify({ i }))
  assert.equal(fs.existsSync(file), false) // nothing was written while the caller went on
  await f.done()
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { i: 49 })
  assert.ok(written.length < 5, 'what was replaced while waiting is not written')
  f.save('"again"')
  await f.done()
  assert.equal(fs.readFileSync(file, 'utf8'), '"again"')
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['a.json']) // no half file left behind
})

test('a slow disk holds nobody up; what is saved meanwhile follows', async (t) => {
  const file = path.join(dir, 'slow.json')
  const real = fs.promises.writeFile
  let release
  t.mock.method(fs.promises, 'writeFile', async (...a) => { if (!release) await new Promise(resolve => { release = resolve }); return real(...a) })
  const f = backgroundFile(file)
  f.save('1')
  await new Promise(resolve => setTimeout(resolve, 30)) // the first write hangs, and this line is reached all the same
  f.save('2'); f.save('3')
  assert.equal(fs.existsSync(file), false)
  release()
  await f.done()
  assert.equal(fs.readFileSync(file, 'utf8'), '3')
})

test('a write that fails is told, and the next one works', async (t) => {
  const file = path.join(dir, 'fails.json')
  const errors = []
  const f = backgroundFile(file, { failed: (e) => errors.push(e.message) })
  const m = t.mock.method(fs.promises, 'writeFile', async () => { throw new Error('disk full') })
  f.save('1')
  await f.done()
  m.mock.restore()
  assert.deepEqual(errors, ['disk full'])
  f.save('2')
  await f.done()
  assert.equal(fs.readFileSync(file, 'utf8'), '2')
})
