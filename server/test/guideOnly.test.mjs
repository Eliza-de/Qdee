// Tests for HIS stations set to "ใบนำทางอย่างเดียว" (guide slip only, no queue): run with `npm test` in server/
// No HIS and no printer is needed: the HIS rows and the printer are stand-ins (deps.fetch / deps.printGuide).
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qdee-guide-'))
process.env.HIS_STATION_FILE = path.join(dir, 'stations.json')
process.env.HIS_QUEUE_FILE = path.join(dir, 'seen.json')
process.env.HIS_QUEUE_BACKFILL = 'true' // the first poll prints / issues too (the real server skips the visits made before it started)
const q = await import('../src/hisQueue.js')

// G1 = guide slip only, Z1 = issues queues in zone A, X1 = do not issue
q.saveStationMap({ G1: q.GUIDE_ONLY, Z1: '@A', X1: '' })

// a stand-in server: printers bound to IPs, and the queues and guide slips it was asked for
function fakeServer ({ ipPrinters = {} } = {}) {
  const s = { guides: [], tickets: [], rows: [], ipPrinters }
  s.deps = {
    fetch: async () => s.rows,
    printGuide: (a) => { const p = s.ipPrinters[a.ip]; if (!p) return null; s.guides.push({ ...a, printer: p }); return { id: 'job' + s.guides.length } },
    create: (d) => { s.tickets.push(d); return { code: 'T' + s.tickets.length } },
    departmentForZone: () => 'GEN', isEntryDepartment: () => true, isFinalDepartment: () => false
  }
  return s
}
let n = 0
const visit = (station, ip, extra = {}) => ({ ocmNum: String(1000 + ++n), visitNum: 'V' + n, station, registeringIp: ip, patientName: 'ผู้ป่วยทดสอบ ' + n, ...extra })

beforeEach(() => q._reset())

test('1. ลงทะเบียนที่หน่วยงานใบนำทาง: พิมพ์ใบนำทางที่เครื่องพิมพ์ของ IP นั้น และไม่ออกคิว', async () => {
  const s = fakeServer({ ipPrinters: { '10.0.0.5': 'เครื่องพิมพ์ชั้น 1' } })
  s.rows = [visit('G1', '10.0.0.5')]
  await q.pollOnce(s.deps)
  assert.equal(s.guides.length, 1)
  assert.equal(s.guides[0].printer, 'เครื่องพิมพ์ชั้น 1')
  assert.equal(s.guides[0].station, 'G1')
  assert.equal(s.tickets.length, 0, 'ต้องไม่ออกคิว')
})

test('2. ระบบอ่าน HIS ซ้ำหลายรอบ: พิมพ์ใบนำทางครั้งเดียว ไม่พิมพ์ซ้ำ', async () => {
  const s = fakeServer({ ipPrinters: { '10.0.0.5': 'P1' } })
  s.rows = [visit('G1', '10.0.0.5')]
  await q.pollOnce(s.deps); await q.pollOnce(s.deps); await q.pollOnce(s.deps)
  assert.equal(s.guides.length, 1)
})

test('3. IP ยังไม่ได้ผูกเครื่องพิมพ์: ยังไม่พิมพ์ แจ้งในรายการพักไว้ และพิมพ์ให้เองเมื่อผูกแล้ว', async () => {
  const s = fakeServer()
  s.rows = [visit('G1', '10.0.0.9')]
  await q.pollOnce(s.deps)
  assert.equal(s.guides.length, 0)
  assert.match(q.hisQueueStatus().unmapped['G1→ใบนำทาง'], /10\.0\.0\.9/)
  s.ipPrinters['10.0.0.9'] = 'P9' // the admin binds the IP at the printers page
  await q.pollOnce(s.deps)
  assert.equal(s.guides.length, 1)
  assert.equal(q.hisQueueStatus().unmapped['G1→ใบนำทาง'], undefined, 'ต้องหายจากรายการพักไว้')
})

test('4. หน่วยงานใบนำทางกับหน่วยงานที่ผูกโซนในรอบเดียวกัน: ต่างคนต่างได้ของตัวเอง', async () => {
  const s = fakeServer({ ipPrinters: { '10.0.0.5': 'P1' } })
  s.rows = [visit('G1', '10.0.0.5'), visit('Z1', '10.0.0.6'), visit('X1', '10.0.0.5')]
  await q.pollOnce(s.deps)
  assert.equal(s.guides.length, 1, 'ใบนำทาง 1 ใบ (เฉพาะ G1)')
  assert.equal(s.tickets.length, 1, 'คิว 1 คิว (เฉพาะ Z1)')
  assert.equal(s.tickets[0].zone, 'A')
})

test('5. ได้ใบนำทางแล้ว พยาบาลส่งต่อไปหน่วยงานที่ผูกโซน: ได้คิวตามปกติ', async () => {
  const s = fakeServer({ ipPrinters: { '10.0.0.5': 'P1' } })
  const v = visit('G1', '10.0.0.5')
  s.rows = [v]
  await q.pollOnce(s.deps)
  s.rows = [{ ...v, station: 'Z1' }]
  await q.pollOnce(s.deps)
  assert.equal(s.guides.length, 1)
  assert.equal(s.tickets.length, 1, 'ใบนำทางที่พิมพ์ไปแล้วต้องไม่ทำให้ไม่ได้คิว')
})

test('6. หน้า /staff/call?com=: รู้ว่าเป็นหน่วยงานใบนำทาง และรู้ว่าพิมพ์แล้วหรือยัง', async () => {
  const s = fakeServer()
  const v = visit('G1', '10.0.0.7')
  s.rows = [v]
  await q.pollOnce(s.deps)
  let g = q.guideVisitOf(v.ocmNum)
  assert.equal(g.station, 'G1')
  assert.equal(g.printed, false)
  assert.match(g.held, /10\.0\.0\.7/, 'บอกเหตุผลที่ยังไม่พิมพ์')
  s.ipPrinters['10.0.0.7'] = 'P7'
  await q.pollOnce(s.deps)
  g = q.guideVisitOf(v.ocmNum)
  assert.equal(g.printed, true)
  assert.equal(g.held, '')
  assert.equal(q.guideVisitOf('999999'), null, 'เลขทะเบียนที่ไม่ใช่หน่วยงานใบนำทาง = ไม่มี')
})

test('7. เปิด server ใหม่กลางวัน (ไม่ backfill): ไม่พิมพ์ใบนำทางย้อนหลังของคนที่ลงทะเบียนไปก่อนแล้ว', async () => {
  process.env.HIS_QUEUE_BACKFILL = 'false'
  try {
    const s = fakeServer({ ipPrinters: { '10.0.0.5': 'P1' } })
    s.rows = [visit('G1', '10.0.0.5')]
    await q.pollOnce(s.deps) // the first poll after a start: today's earlier visits are only noted
    assert.equal(s.guides.length, 0)
    s.rows.push(visit('G1', '10.0.0.5')) // a new registration after the start
    await q.pollOnce(s.deps)
    assert.equal(s.guides.length, 1, 'คนที่มาใหม่ได้ใบนำทาง')
  } finally { process.env.HIS_QUEUE_BACKFILL = 'true' }
})

test('8. ข้อมูลที่ส่งไปพิมพ์: ชื่อ HN สถานี และ IP ของเครื่องที่ลงทะเบียน', async () => {
  const s = fakeServer({ ipPrinters: { '10.0.0.5': 'P1' } })
  s.rows = [visit('G1', '10.0.0.5', { hn: '66    55', uid: 'nurse1' })]
  await q.pollOnce(s.deps)
  const g = s.guides[0]
  assert.equal(g.hn, '66    55')
  assert.equal(g.ip, '10.0.0.5')
  assert.equal(g.uid, 'NURSE1')
  assert.ok(g.patientName)
  assert.ok(g.slip && 'vn' in g.slip, 'มีข้อมูลสำหรับใบนำทาง (VN ฯลฯ)')
})

test('9. สองคนที่หน่วยงานเดียวกัน คนหนึ่งพิมพ์แล้ว อีกคนรอ: ข้อความ "รอพิมพ์" เป็นของแต่ละคน ไม่ปนกัน', async () => {
  const s = fakeServer({ ipPrinters: { '10.0.0.5': 'P1' } })
  const a = visit('G1', '10.0.0.5')
  const b = visit('G1', '10.9.9.9')
  s.rows = [a, b]
  await q.pollOnce(s.deps)
  assert.equal(q.guideVisitOf(a.ocmNum).printed, true)
  assert.equal(q.guideVisitOf(a.ocmNum).held, '', 'คนที่พิมพ์แล้วต้องไม่มีข้อความรอพิมพ์')
  assert.equal(q.guideVisitOf(b.ocmNum).printed, false)
  assert.match(q.guideVisitOf(b.ocmNum).held, /10\.9\.9\.9/)
})

test('10. กดพิมพ์จากหน้า /staff/call แล้ว: นับว่าพิมพ์แล้ว พอผูก IP ทีหลังระบบไม่พิมพ์ซ้ำอีกใบ', async () => {
  const s = fakeServer()
  const v = visit('G1', '10.0.0.8')
  s.rows = [v]
  await q.pollOnce(s.deps)
  assert.equal(q.guideVisitOf(v.ocmNum).printed, false)
  q.markGuidePrinted(v.ocmNum) // the call page's button
  assert.equal(q.guideVisitOf(v.ocmNum).printed, true)
  s.ipPrinters['10.0.0.8'] = 'P8'
  await q.pollOnce(s.deps)
  assert.equal(s.guides.length, 0, 'ต้องไม่พิมพ์อัตโนมัติซ้ำ')
})
