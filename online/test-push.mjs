// node test-push.mjs   — checks the Web Push logic without any phone, push service or database
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import webpush from 'web-push'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-push-'))
const k = webpush.generateVAPIDKeys()
process.env.ONLINE_VAPID_PUBLIC = k.publicKey; process.env.ONLINE_VAPID_PRIVATE = k.privateKey; process.env.ONLINE_DATA_DIR = dir; process.env.ONLINE_PUSH_NEAR = '3'
const push = await import('./src/push.js')

const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys()
const b64 = (b) => Buffer.from(b).toString('base64url')
const sub = () => ({ endpoint: 'https://push.example.com/send/' + b64(crypto.randomBytes(24)), keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(crypto.randomBytes(16)) } })

// 1) what a browser gives us is accepted, anything else is not
assert.ok(push.enabled)
assert.equal(push.cleanSubscription({ endpoint: 'http://insecure.example.com/x', keys: {} }), null)
assert.equal(push.cleanSubscription({ endpoint: 'https://push.example.com/abc', keys: { p256dh: 'short', auth: 'x' } }), null)
const s1 = sub()
assert.ok(push.cleanSubscription(s1))
// 2) the payload can really be encrypted for that subscription (valid keys)
const details = webpush.generateRequestDetails(s1, JSON.stringify({ title: 't' }), { TTL: 60 })
assert.equal(details.headers['Content-Encoding'], 'aes128gcm')

// 3) alerts at 2 left, 1 left and "next is yours", each once per step; then "your turn"; the next step starts again; finished = forgotten
const sent = []
push._setSender(async (s, payload) => { sent.push(JSON.parse(payload)) })
let ticket = { code: 'AB12CD', number: 'A004', status: 'waiting', position: 6, stepIndex: 0, counter: null, steps: [{ counterLabel: null }] }
const db = { findMany: async () => [ticket] }
assert.ok(push.subscribe('24191', 'AB12CD', s1))
await push.tick(db); assert.equal(sent.length, 0, 'far away: nothing yet')
ticket = { ...ticket, position: 4 }; await push.tick(db); assert.equal(sent.length, 0, '3 left: not yet (the first alert is at 2 left)')
ticket = { ...ticket, position: 3 }; await push.tick(db); assert.equal(sent.length, 1); assert.equal(sent[0].title, 'ใกล้ถึงคิวของคุณแล้ว'); assert.match(sent[0].body, /เหลืออีก 2 คิว/)
await push.tick(db); assert.equal(sent.length, 1, '2 left is told once')
ticket = { ...ticket, position: 2 }; await push.tick(db); assert.equal(sent.length, 2); assert.match(sent[1].body, /เหลืออีก 1 คิว/)
ticket = { ...ticket, position: 1 }; await push.tick(db); assert.equal(sent.length, 3); assert.equal(sent[2].title, 'ถัดไปคือคิวของคุณ'); assert.ok(sent[2].urgent)
await push.tick(db); assert.equal(sent.length, 3, 'next-is-yours is told once')
ticket = { ...ticket, status: 'called', position: 0, counter: 'ห้องตรวจ 1', steps: [{ counterLabel: 'ห้องตรวจ 1' }] }
await push.tick(db); assert.equal(sent.length, 4); assert.match(sent[3].title, /ถึงคิว A004 แล้ว/); assert.match(sent[3].body, /ห้องตรวจ 1/); assert.ok(sent[3].urgent)
await push.tick(db); assert.equal(sent.length, 4, 'called is sent once')
ticket = { ...ticket, status: 'waiting', stepIndex: 1, position: 1, counter: null, steps: [{}, {}] }
await push.tick(db); assert.equal(sent.length, 5, 'next step: told again'); assert.equal(sent[4].title, 'ถัดไปคือคิวของคุณ')
// the alert names the place of the step the patient waits for (the cashier is no exam room)
const pay = { number: 'F001', status: 'waiting', position: 1, stepIndex: 0, departmentName: 'การเงิน', counter: null, steps: [{ board: { rooms: [{ label: 'ช่อง 1' }, { label: 'ช่อง 2' }] } }] }
assert.equal(push.messageFor(pay).body, 'คิว F001 เป็นคิวถัดไป กรุณามารอใกล้ช่องการเงิน')
assert.equal(push.messageFor({ ...pay, status: 'called', position: 0 }).body, 'กรุณาไปที่ช่องการเงิน')
assert.equal(push.messageFor({ ...pay, status: 'called', position: 0, counter: 'ช่อง 1' }).body, 'กรุณาไปที่ ช่องการเงิน 1')
// a jump from 3 left to 1 left tells once (for 1), and 2 left is not told afterwards
sent.length = 0
ticket = { ...ticket, stepIndex: 2, position: 6 }; await push.tick(db)
ticket = { ...ticket, position: 2 }; await push.tick(db); assert.equal(sent.length, 1); assert.match(sent[0].body, /เหลืออีก 1 คิว/)
ticket = { ...ticket, position: 1 }; await push.tick(db); assert.equal(sent.length, 2, 'then next-is-yours')
ticket = { ...ticket, status: 'done' }
await push.tick(db); assert.equal(Object.keys(push._state()).length, 0, 'finished: subscription removed')

// 4) a phone that forgot us (410) is dropped, a limit of 3 per ticket, unsubscribe works
push._setSender(async () => { const e = new Error('gone'); e.statusCode = 410; throw e })
ticket = { code: 'AB12CD', number: 'A004', status: 'called', position: 0, stepIndex: 0, counter: 'x', steps: [{}] }
assert.ok(push.subscribe('24191', 'AB12CD', sub())); await push.tick(db)
assert.equal(Object.keys(push._state()).length, 0, '410: dropped')
for (let i = 0; i < 3; i++) assert.ok(push.subscribe('24191', 'EF34AB', sub()))
assert.equal(push.subscribe('24191', 'EF34AB', sub()), false, 'at most 3 phones per visit')
const first = push._state()['24191:EF34AB'][0].endpoint
push.unsubscribe('24191', 'EF34AB', first); assert.equal(push._state()['24191:EF34AB'].length, 2)
console.log('push tests passed')
process.exit(0)
