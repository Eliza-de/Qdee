// The only words a room / counter name may be made of: [Thai, English]. The dropdowns offer just these and each has a recorded clip
// (`node src/voiceBuild.js build --engine gtts`), so the call-out needs no internet. A number (1-999) is added after the word by the system.
// After adding a word here: copy this file to frontend/src/roomWords.js (the screens use it for the English names) and build the clips again.
export const ROOM_WORDS = [
  // exam / treatment
  ['ห้องตรวจ', 'Exam Room'], ['ห้องตรวจเด็ก', 'Pediatric Room'], ['ห้องตรวจตา', 'Eye Exam Room'], ['ห้องตรวจหู คอ จมูก', 'ENT Room'],
  ['ห้องตรวจสูตินรีเวช', 'OB-GYN Room'], ['ห้องตรวจผิวหนัง', 'Dermatology Room'], ['ห้องตรวจกระดูกและข้อ', 'Orthopedic Room'], ['ห้องตรวจหัวใจ', 'Cardiology Room'],
  ['ห้องตรวจจิตเวช', 'Psychiatry Room'], ['ห้องตรวจสุขภาพ', 'Health Check Room'], ['ห้องแพทย์แผนไทย', 'Thai Medicine Room'], ['ห้องฝากครรภ์', 'Antenatal Room'],
  ['ห้องฉุกเฉิน', 'Emergency Room'], ['ห้องสังเกตอาการ', 'Observation Room'], ['ห้องให้คำปรึกษา', 'Counseling Room'],
  // procedures
  ['ห้องหัตถการ', 'Procedure Room'], ['หัตถการ', 'Procedure'], ['ห้องล้างแผล', 'Wound Care Room'], ['ห้องทำแผล', 'Dressing Room'], ['ห้องฉีดยา', 'Injection Room'],
  ['ห้องให้น้ำเกลือ', 'IV Infusion Room'], ['ห้องพ่นยา', 'Nebulizer Room'], ['ห้องผ่าตัดเล็ก', 'Minor Surgery Room'], ['ห้องเฝือก', 'Cast Room'],
  ['ห้องกายภาพบำบัด', 'Physiotherapy Room'], ['ห้องวัคซีน', 'Vaccination Room'], ['ยูนิต', 'Dental Unit'],
  // screening / front
  ['จุดซักประวัติ', 'History Taking'], ['จุดคัดกรอง', 'Screening Point'], ['จุดชั่งน้ำหนัก', 'Weight Check Point'], ['จุดวัดสัญญาณชีพ', 'Vital Signs Point'],
  ['จุดลงทะเบียน', 'Registration Point'], ['ลงทะเบียน', 'Registration'], ['จุดนัดหมาย', 'Appointment Point'], ['จุดประชาสัมพันธ์', 'Information Desk'], ['จุดรับเอกสาร', 'Document Point'],
  // money / pharmacy
  ['ช่อง', 'Counter'], ['ช่องการเงิน', 'Cashier Counter'], ['การเงิน', 'Cashier'], ['จุดชำระเงิน', 'Payment Point'], ['ช่องรับยา', 'Pharmacy Counter'], ['ห้องยา', 'Pharmacy'],
  // lab / imaging
  ['จุดเจาะเลือด', 'Blood Draw'], ['ห้องเจาะเลือด', 'Blood Draw Room'], ['แล็บ', 'Lab'], ['ห้องเอกซเรย์', 'X-ray Room'], ['เอกซเรย์', 'X-ray'],
  ['ห้องอัลตราซาวด์', 'Ultrasound Room'], ['ห้องตรวจคลื่นไฟฟ้าหัวใจ', 'ECG Room'], ['ห้องซีทีสแกน', 'CT Scan Room'], ['ห้องเอ็มอาร์ไอ', 'MRI Room'],
  ['ห้องแมมโมแกรม', 'Mammography Room'], ['ห้องตรวจการได้ยิน', 'Audiology Room']
]

// English name of a counter ("ห้องล้างแผล 2" -> "Wound Care Room 2"); '' when its Thai name is not one of the words above.
// Longer words first, so "ห้องตรวจเด็ก 3" is not read as "ห้องตรวจ".
const byLength = [...ROOM_WORDS].filter(([th]) => th !== 'ช่อง').sort((a, b) => b[0].length - a[0].length) // a bare "ช่อง" is told apart by its department (cashier / pharmacy)
export function roomWordEn (counter) {
  const c = String(counter || '').trim()
  for (const [th, en] of byLength) {
    if (c === th) return en
    if (c.startsWith(th)) { const rest = c.slice(th.length).trim(); if (/^\d+$/.test(rest)) return `${en} ${rest}` }
  }
  return ''
}
