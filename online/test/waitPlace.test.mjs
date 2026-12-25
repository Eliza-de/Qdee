import { test } from 'node:test'
import assert from 'node:assert/strict'
import { placeOf, waitWords, roomName, roomParts, boardWords } from '../src/waitPlace.js'
const at = (departmentName, ...labels) => ({ departmentName, stepIndex: 1, steps: [{ board: { rooms: [{ label: 'ห้องอื่น 9' }] } }, { board: { rooms: labels.map(label => ({ label })) } }] })
const near = (...a) => waitWords(at(...a)).near

test('every step says its own place: a counter is waited near, a room at its door', () => {
  assert.equal(near('ลงทะเบียน', 'จุดลงทะเบียน 1', 'จุดลงทะเบียน 2'), 'กรุณามารอใกล้จุดลงทะเบียน')
  assert.equal(near('การเงิน', 'ช่อง 1', 'ช่อง 2'), 'กรุณามารอใกล้ช่องการเงิน')
  assert.equal(near('ห้องยา', 'ช่องรับยา 1', 'ช่องรับยา 2'), 'กรุณามารอใกล้ช่องรับยา')
  assert.equal(near('ห้องปฏิบัติการ / เจาะเลือด', 'จุดเจาะเลือด 1'), 'กรุณามารอใกล้จุดเจาะเลือด')
  assert.equal(near('ทันตกรรม', 'ยูนิต 1', 'ยูนิต 2'), 'กรุณามารอใกล้ยูนิตทันตกรรม')
  assert.equal(near('อายุรกรรมทั่วไป', 'ห้องตรวจ 1', 'ห้องตรวจ 12'), 'กรุณามารอที่หน้าห้องตรวจ')
  assert.equal(near('กุมารเวช', 'ห้องตรวจเด็ก 1'), 'กรุณามารอที่หน้าห้องตรวจเด็ก')
  assert.equal(near('เอกซเรย์', 'ห้องเอกซเรย์ 1'), 'กรุณามารอที่หน้าห้องเอกซเรย์')
})
test('a name that is the work and not the place gets "จุด" in front', () => {
  assert.equal(near('การเงิน', 'การเงิน 1'), 'กรุณามารอใกล้จุดการเงิน')
  assert.equal(near('ลงทะเบียน', 'ลงทะเบียน 1', 'ลงทะเบียน 2'), 'กรุณามารอใกล้จุดลงทะเบียน')
})
test('rooms with different names, only numbers or none known: the general word, never a wrong place', () => {
  assert.equal(near('อายุรกรรมทั่วไป', 'ห้องตรวจ 1', 'ห้องล้างแผล 1'), 'กรุณามารอที่หน้าห้อง')
  assert.equal(near('อายุรกรรมทั่วไป', 'ห้องตรวจ 1', 'จุดซักประวัติ 1'), 'กรุณามารอใกล้จุดบริการ')
  assert.equal(near('การเงิน', '1', '2'), 'กรุณามารอใกล้จุดบริการ')
  assert.equal(near('การเงิน'), 'กรุณามารอใกล้จุดบริการ')
  for (const t of [null, {}, { steps: [] }, { stepIndex: 0, steps: [{}] }]) assert.equal(waitWords(t).near, 'กรุณามารอใกล้จุดบริการ')
  assert.equal(placeOf(at('การเงิน', '1', '2')).name, null)
})
test('the other sentences follow the same place', () => {
  const pay = waitWords(at('การเงิน', 'ช่อง 1')); const exam = waitWords(at('อายุรกรรมทั่วไป', 'ห้องตรวจ 1')); const mixed = waitWords(at('อายุรกรรมทั่วไป', 'ห้องตรวจ 1', 'ห้องล้างแผล 1'))
  assert.deepEqual([pay.soon, pay.away, pay.go], ['กรุณารออยู่บริเวณใกล้ช่องการเงิน', 'ยังไม่ต้องมานั่งรอที่ช่องการเงิน', 'กรุณาไปที่ช่องการเงิน'])
  assert.deepEqual([exam.soon, exam.away, exam.go], ['กรุณารออยู่บริเวณใกล้ห้องตรวจ', 'ยังไม่ต้องนั่งรอหน้าห้องตรวจ', 'กรุณาไปที่ห้องตรวจ'])
  assert.deepEqual([mixed.soon, mixed.away, mixed.go], ['กรุณารออยู่บริเวณใกล้ห้อง', 'ยังไม่ต้องนั่งรอหน้าห้อง', 'กรุณาไปที่ห้องที่กำหนด'])
})
test('the room a patient is called to says whose counter it is; a name that says it already stays as it is', () => {
  assert.equal(roomName('ช่อง 1', 'การเงิน'), 'ช่องการเงิน 1')
  assert.equal(roomName('ยูนิต 12', 'ทันตกรรม'), 'ยูนิตทันตกรรม 12')
  assert.equal(roomName('ช่อง', 'การเงิน'), 'ช่องการเงิน')
  for (const s of ['ห้องตรวจ 1', 'ช่องรับยา 2', 'ช่องการเงิน 1', 'จุดลงทะเบียน 3', 'การเงิน 1', '1', 'Room 5A']) assert.equal(roomName(s, 'การเงิน'), s)
  assert.equal(roomName('ช่อง 1', ''), 'ช่อง 1')
  assert.equal(roomName(null, 'การเงิน'), '')
  assert.deepEqual(roomParts('ช่อง 1', 'การเงิน'), ['ช่อง', 'การเงิน 1']) // the number never stands alone on the second line
})
test('the box of the rooms: exam rooms keep their words, a counter is not a room and nobody is examined there', () => {
  const box = (...a) => Object.values(boardWords(at(...a)))
  assert.deepEqual(box('อายุรกรรมทั่วไป', 'ห้องตรวจ 1', 'ห้องล้างแผล 1'), ['ห้อง', 'กำลังตรวจ', 'ใช้เวลาตรวจเฉลี่ย'])
  assert.deepEqual(box('การเงิน', 'ช่อง 1', 'ช่อง 2'), ['ช่อง', 'กำลังให้บริการ', 'ใช้เวลาเฉลี่ย'])
  assert.deepEqual(box('ห้องยา', 'ช่องรับยา 1'), ['ช่อง', 'กำลังให้บริการ', 'ใช้เวลาเฉลี่ย'])
  assert.deepEqual(box('ห้องยา', 'ห้องยา 1'), ['ห้อง', 'กำลังให้บริการ', 'ใช้เวลาเฉลี่ย'])
  assert.deepEqual(box('ทันตกรรม', 'ยูนิต 1'), ['ยูนิต', 'กำลังให้บริการ', 'ใช้เวลาเฉลี่ย'])
  assert.deepEqual(box('ลงทะเบียน', 'จุดลงทะเบียน 1'), ['จุด', 'กำลังให้บริการ', 'ใช้เวลาเฉลี่ย'])
  assert.deepEqual(box('การเงิน', 'ช่อง 1', 'จุดชำระเงิน 1'), ['จุด', 'กำลังให้บริการ', 'ใช้เวลาเฉลี่ย'])
  assert.deepEqual(Object.values(boardWords(null)), ['จุด', 'กำลังให้บริการ', 'ใช้เวลาเฉลี่ย'])
})
