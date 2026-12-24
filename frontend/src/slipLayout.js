// What the queue slip is made of and how it can be arranged (per printer, set at "เครื่องพิมพ์บัตรคิว").
// A custom layout is a list of blocks in the order they print, each shown or hidden, with its own text size, weight and alignment;
// the QR code has a size in mm and may sit beside the queue number instead of under it. The server keeps the same limits (server/src/printing.js cleanSlip).
export const SLIP_BLOCKS = [
  { k: 'head', label: 'ชื่อโรงพยาบาล', size: 14, bold: true, align: 'center' },
  { k: 'num', label: 'หมายเลขคิว', size: 64, bold: true, align: 'center' },
  { k: 'where', label: 'โซน / กลุ่มผู้ป่วย', size: 16, bold: true, align: 'center' },
  { k: 'who', label: 'ชื่อ (ปิดบางส่วน) / HN', size: 14, bold: false, align: 'center' },
  { k: 'line', label: 'หัวข้อ "เส้นทางของท่าน"', size: 12, bold: false, align: 'center' },
  { k: 'route', label: 'เส้นทาง (ห้องตรวจ → การเงิน → ห้องยา)', size: 14, bold: true, align: 'center' },
  { k: 'meta', label: 'คิวก่อนหน้า / เวลารอ', size: 13, bold: false, align: 'center' },
  { k: 'qr', label: 'คิวอาร์โค้ด', size: 0, bold: false, align: 'center' },
  { k: 'hint', label: 'ข้อความใต้คิวอาร์', size: 11, bold: false, align: 'center' },
  { k: 'code', label: 'รหัสติดตามคิว', size: 14, bold: true, align: 'center' },
  { k: 'time', label: 'วันที่ / เวลา', size: 10, bold: false, align: 'center' }
]
// Parts the staff add themselves, up to 20 of each kind:
//   t1..t40  a text of their own (the words in `text`; `box` = a tick box in front of it, for the staff to tick by hand)
//   l1..l20  a ruled line (`size` = its thickness in px, `dash`)
//   f1..f20  a piece of the patient's data (`field`, below; `text` = the words printed in front of it, e.g. "HN "). The same field may be added twice (a slip
//            with a part for the staff below the cut line repeats the number, the name and the barcode). A barcode's `size` is its height in px, `of` what it carries.
//   b1..b20  a frame to stamp in (`size` = its height in mm, `text` = the small title in its corner)
export const MAX_EXTRA = 40
const kindOf = (k, c) => new RegExp(`^${c}(?:[1-9]|[1-3][0-9]|40)$`).test(String(k))
export const isText = (k) => kindOf(k, 't')
export const isLine = (k) => kindOf(k, 'l')
export const isField = (k) => kindOf(k, 'f')
export const isBox = (k) => kindOf(k, 'b')
export const isExtra = (k) => isText(k) || isLine(k) || isField(k) || isBox(k)
// the patient's data a field can print: [id, name in the editor, words in front of it at first, text size at first]
export const SLIP_FIELDS = [
  ['num', 'หมายเลขคิว', '', 40], ['hn', 'HN', 'HN ', 16], ['name', 'ชื่อ-นามสกุล (เต็ม)', '', 18], ['ins', 'สิทธิการรักษา', '', 16],
  ['age', 'อายุ', '', 28], ['clinic', 'ชื่อหน่วยงาน / คลินิก (สถานี HIS)', '', 16], ['vn', 'VN', 'VN ', 12], ['date', 'วันที่', 'วันที่ ', 14],
  ['clock', 'เวลา', 'เวลา ', 14], ['where', 'โซน / กลุ่มผู้ป่วย', '', 14], ['barcode', 'บาร์โค้ด', '', 48], ['logo', 'โลโก้โรงพยาบาล (ตั้งที่หน้าสื่อบนจอ)', '', 44], ['qrcode', 'คิวอาร์โค้ดข้อมูลผู้ป่วย (เช่น HN)', '', 44],
  ['birth', 'วันเกิด', 'วันเกิด: ', 14], ['hnslash', 'HN แบบ เลข/ปี (เช่น 2162/64)', 'HN : ', 16], ['datetime', 'วันที่และเวลา', 'วันที่ : ', 12],
  ['idno', 'เลขบัตรประชาชน (ID)', 'ID: ', 14], ['dept', 'แผนกของ visit ใน HIS (เคาน์เตอร์)', 'เคาน์เตอร์: ', 12], ['doctor', 'ชื่อแพทย์', 'แพทย์: ', 12],
  ['zone', 'โซนของคิว (ห้องตรวจ)', 'ห้องตรวจ: ', 12],
  ['visits', 'Visit ทั้งหมด (พิมพ์เฉพาะเมื่อผู้ป่วยมีมากกว่า 1 Visit)', '', 12]
]
// parts drawn as a picture: their `size` is their height in px, not a text size
export const isPicture = (b) => isField(b?.k) && (b.field === 'barcode' || b.field === 'logo' || b.field === 'qrcode')
// width of a barcode's narrowest bar: '' = the widest whole number of printer dots that fits the box (at least 2 dots); or set by hand
export const BAR_MODULES = [['', 'อัตโนมัติ (0.5 หรือ 0.375 มม. ตามที่กรอบพอ)'], ['0.375', '0.375 มม. (3 จุด)'], ['0.5', '0.5 มม. (4 จุด)'], ['0.625', '0.625 มม. (5 จุด)'], ['0.25', '0.25 มม. (2 จุด · บาง อาจยิงไม่ติด)']]
// a text printed only when a check of the HIS says it applies to the patient (its function returns CHECK), with a tick after it; otherwise left out
export const SLIP_WHEN = [['cku', 'ตรวจสุขภาพประจำปีผู้ประกันตน (GPCS_CKU)'], ['crn', 'พบแพทย์ตรวจโรคเรื้อรัง (GPCS_CRN)'], ['vac', 'วัคซีนไข้หวัดใหญ่ (GPCS_VAC)']]
// A layout saved before these checks existed has the three *** lines of the form without a condition: they are tied to their check by their words
// ("always" = the staff chose to print the line on every slip, so it is not guessed again)
function guessWhen (text) {
  const t = String(text || '').trim()
  if (!t.startsWith('***')) return ''
  if (/ตรวจสุขภาพประจำปี/.test(t)) return 'cku'
  if (/โรคเรื้อรัง/.test(t)) return 'crn'
  if (/วัคซีน|ไข้หวัดใหญ่/.test(t)) return 'vac'
  return ''
}
export const BARCODE_OF = [['hn', 'HN (ไม่มีช่องว่าง)'], ['hnraw', 'HN แบบใน HIS (มีช่องว่าง เช่น 64  2162)'], ['vn', 'VN'], ['num', 'เลขคิว'], ['code', 'รหัสติดตามคิว']]
export const BARCODE_SYM = [['128', 'Code 128'], ['39', 'Code 39 (แบบใบนำส่งผู้ป่วยเดิม)']]
export const fieldName = (id) => SLIP_FIELDS.find(f => f[0] === id)?.[1] || id
const extraDef = (k) => isText(k) ? { k, size: 12, bold: false, align: 'center' } : isLine(k) ? { k, size: 1, bold: false, align: 'center' } : isField(k) ? { k, size: 16, bold: true, align: 'left' } : isBox(k) ? { k, size: 18, bold: false, align: 'left' } : null
// the next free key of a kind ('t', 'l', 'f' or 'b'), '' when all are used
export const nextExtraKey = (layout, kind) => { for (let i = 1; i <= MAX_EXTRA; i++) if (!layout.blocks.some(b => b.k === kind + i)) return kind + i; return '' }
export const ALIGNS = [['left', 'ซ้าย'], ['center', 'กลาง'], ['right', 'ขวา']]
export const defaultSlip = () => ({ on: false, free: false, qrMm: 34, qrBeside: '', gap: 2, blocks: SLIP_BLOCKS.map(b => ({ k: b.k, show: true, size: b.size, bold: b.bold, align: b.align })) })

// fill in anything missing (a newly added block, a printer that never saved a layout)
export function normalizeSlip (s) {
  const d = defaultSlip()
  if (!s || typeof s !== 'object') return d
  const seen = new Set()
  const blocks = []
  for (const b of Array.isArray(s.blocks) ? s.blocks : []) {
    const def = SLIP_BLOCKS.find(x => x.k === b?.k) || extraDef(b?.k)
    if (!def || seen.has(def.k)) continue
    seen.add(def.k)
    const o = { k: def.k, show: b.show !== false, size: def.k === 'qr' ? 0 : isLine(def.k) ? clamp(b.size, 1, 10, 1) : clamp(b.size, 6, 120, def.size), bold: !!b.bold, align: ['left', 'center', 'right'].includes(b.align) ? b.align : def.align, x: mm(b.x, 0, 300), y: mm(b.y, 0, 600), w: mm(b.w, 5, 300) }
    if (isText(def.k) || isBox(def.k)) o.text = String(b.text ?? '').slice(0, 120)
    if (isText(def.k)) o.box = b.box === true
    if (isText(def.k)) { const w = SLIP_WHEN.some(x => x[0] === b.when) || b.when === 'always' ? b.when : guessWhen(o.text); if (w) o.when = w }
    if (isText(def.k) || isField(def.k)) o.ul = b.ul === true // underlined
    if (isField(def.k)) o.dots = b.dots === true // on a dotted line, as on a paper form
    if (isLine(def.k)) o.dash = b.dash === true
    if (isField(def.k)) {
      if (!SLIP_FIELDS.some(f => f[0] === b.field)) continue
      o.field = b.field; o.text = String(b.text ?? '').slice(0, 40)
      if (b.field === 'barcode' || b.field === 'qrcode') o.of = BARCODE_OF.some(x => x[0] === b.of) ? b.of : 'hn'
      if (b.field === 'barcode') { o.sym = b.sym === '39' ? '39' : '128'; if (BAR_MODULES.some(x => x[0] && x[0] === String(b.mod))) o.mod = String(b.mod) }
    }
    blocks.push(o)
  }
  for (const b of d.blocks) if (!seen.has(b.k)) blocks.push(b)
  return { on: s.on === true, free: s.free === true, qrMm: clamp(s.qrMm, 12, 70, 34), qrBeside: s.qrBeside === 'left' || s.qrBeside === 'right' ? s.qrBeside : '', gap: clamp(s.gap, 0, 10, 2), blocks }
}
function clamp (v, lo, hi, dflt) { const n = Math.round(Number(v)); return Number.isFinite(n) && v !== '' && v !== null ? Math.min(Math.max(n, lo), hi) : dflt }
// a position in mm (one decimal), undefined when none was set yet
function mm (v, lo, hi) { const n = Number(v); return v !== '' && v !== null && v !== undefined && Number.isFinite(n) ? Math.round(Math.min(Math.max(n, lo), hi) * 10) / 10 : undefined }
const PX = 25.4 / 96 // mm per css px
// free layout: the room a block takes is a guess until it is drawn (text wraps), good enough to give every block a starting place
export function blockHeightMm (b, layout) {
  if (b.k === 'qr') return layout.qrMm
  if (isLine(b.k)) return Math.round(b.size * PX * 10) / 10 + 2 // the line and 1 mm above and below it
  if (isBox(b.k)) return b.size
  if (isField(b.k) && (b.field === 'barcode' || b.field === 'logo' || b.field === 'qrcode')) return Math.round(b.size * PX * 10) / 10
  const lines = b.k === 'meta' ? 2 : 1
  return Math.round(b.size * 1.3 * PX * lines * 10) / 10 + 1
}
// put every block that has no place yet under the ones before it, across the full width of the printable area
export function autoPlace (layout, widthMm, heightMm = 0) {
  let y = 0
  for (const b of layout.blocks) {
    if (!b.show) continue
    if (b.x === undefined || b.y === undefined) {
      b.x = 0; b.w = b.k === 'qr' ? layout.qrMm : widthMm
      if (b.k === 'qr') b.x = Math.max(0, Math.round((widthMm - layout.qrMm) / 2 * 10) / 10)
      b.y = Math.round(y * 10) / 10
    }
    y = Math.max(y, b.y + blockHeightMm(b, layout) + layout.gap * PX)
  }
  return heightMm > 0 ? fitHeight(layout, heightMm) : layout
}
export const bottomOf = (layout) => Math.max(0, ...layout.blocks.filter(b => b.show && b.y !== undefined).map(b => b.y + blockHeightMm(b, layout)))
// the blocks reach below the paper: shrink positions, text and QR together until the lowest one is on it
export function fitHeight (layout, heightMm) {
  const bottom = bottomOf(layout)
  if (!(heightMm > 0) || bottom <= heightMm) return layout
  scaleLayout(layout, 1, heightMm / bottom, heightMm / bottom)
  return layout
}
// the paper changed size: positions follow it (x and widths with the width, y with the height), text and QR with the smaller of the two
export function scaleLayout (layout, kx, ky, kText) {
  const r1 = (v) => Math.round(v * 10) / 10
  for (const b of layout.blocks) {
    if (b.x !== undefined) b.x = r1(b.x * kx)
    if (b.w !== undefined) b.w = r1(Math.max(5, b.w * kx))
    if (b.y !== undefined) b.y = r1(b.y * ky)
    if (b.k !== 'qr' && !isLine(b.k)) b.size = Math.min(Math.max(Math.round(b.size * kText), 6), 120)
  }
  layout.qrMm = Math.min(Math.max(Math.round(layout.qrMm * kText), 12), 70)
  return layout
}


// The guide slip ("ใบนำทาง") the hospital printed from its own system, as a starting point on an 80 mm roll: the patient's part on top (clinic, barcode and
// number, HN, name, right, age, time, date, QR, the places to go with boxes to tick by hand, a frame to stamp) and, below a dashed cut line, the staff's part
// (a frame to stamp, clinic, name, right with a line to correct it, barcode and number, HN, VN). Every part can then be moved, resized or removed.
export const GUIDE_KINDS = [['mrd', 'ใบนำส่งผู้ป่วย (F-MRD-002 ที่ใช้อยู่)'], ['sample', 'ใบนำทางแบบตัวอย่าง (มีส่วนเจ้าหน้าที่)']]
export function guideSlip (kind = 'mrd') {
  if (kind === 'mrd') return mrdSlip()
  const W = 76
  const blocks = SLIP_BLOCKS.map(b => ({ k: b.k, show: b.k === 'qr', size: b.size, bold: b.bold, align: b.align }))
  const qr = blocks.find(b => b.k === 'qr'); Object.assign(qr, { x: 53, y: 50, align: 'right' })
  const D = 13 // room at the top for the hospital's logo
  qr.y += D
  let f = 0; let t = 0; let n = 0
  const F = (field, x, y, w, size, bold, align = 'left', text = '', of) => blocks.push({ k: 'f' + (++f), show: true, field, x, y: y + D, w, size, bold, align, text, ...(of ? { of } : {}) })
  const T = (text, x, y, w, size, bold = false, align = 'left', box = false) => blocks.push({ k: 't' + (++t), show: true, text, x, y: y + D, w, size, bold, align, box })
  const B = (text, y, h) => blocks.push({ k: 'b' + (++n), show: true, text, x: 0, y: y + D, w: W, size: h, bold: false, align: 'left' })
  F('logo', 0, -D, W, 44, false, 'center')
  // the patient's part
  F('clinic', 0, 0, W, 16, true)
  T('หมายเลข', 50, 6, 26, 10, false, 'right')
  F('barcode', 0, 9, 46, 48, false, 'left', '', 'hn')
  F('num', 46, 9, 30, 44, true, 'right')
  F('hn', 0, 25, 50, 16, true, 'left', 'HN ')
  F('name', 0, 31, W, 18, true)
  T('สิทธิการรักษา', 0, 38, 46, 12)
  T('อายุ', 50, 38, 26, 11, false, 'right')
  F('ins', 0, 43, 50, 16, true)
  F('age', 46, 41, 30, 28, true, 'right')
  F('clock', 0, 51, 50, 14, false, 'left', 'เวลา ')
  F('date', 0, 57, 50, 14, false, 'left', 'วันที่ ')
  T('ตรวจสอบสถานะ', 50, 73, 26, 9, false, 'right')
  T('ห้องเจาะเลือด เบอร์ 18', 0, 78, W, 14, false, 'left', true)
  T('เอ็กซเรย์ เบอร์ 19', 0, 84, W, 14, false, 'left', true)
  T('รับยา / จ่ายเงิน', 0, 90, W, 14, false, 'left', true)
  T('ตรวจสิทธิ เบอร์ ( )6 ( )37 ( )38', 0, 96, W, 14, false, 'left', true)
  T('พ.............พิจารณา ( )ฉุกเฉิน ( )ไม่ฉุกเฉิน', 0, 102, W, 14, false, 'left', true)
  B('ประทับตรา', 109, 18)
  // cut here
  blocks.push({ k: 'l1', show: true, size: 2, bold: false, align: 'center', dash: true, x: 0, y: 130 + D, w: W })
  T('— ส่วนนี้สำหรับเจ้าหน้าที่ —', 0, 134, W, 10, false, 'center')
  // the staff's part
  B('ประทับตรา', 139, 18)
  F('clinic', 0, 160, W, 16, true)
  F('name', 0, 166, W, 18, true)
  F('ins', 0, 173, W, 14, true, 'left', 'สิทธิ: ')
  T('แก้สิทธิเป็น ..................................................', 0, 179, W, 12)
  T('หมายเลข', 50, 185, 26, 10, false, 'right')
  F('barcode', 0, 188, 46, 48, false, 'left', '', 'hn')
  F('num', 46, 188, 30, 44, true, 'right')
  F('hn', 0, 204, 50, 16, true, 'left', 'HN ')
  F('vn', 0, 210, W, 11, false, 'left', 'VN ')
  return normalizeSlip({ on: true, free: true, qrMm: 22, qrBeside: '', gap: 2, blocks })
}

// The hospital's own "ใบนำส่งผู้ป่วย" (form F-MRD-002), laid out as the form it prints today (80 mm roll): logo and form number, our queue number beside a
// Code 39 barcode of the HN as the HIS keeps it, the patient's lines on dotted lines (date, name, HN as number/year, VN, ID, birth date and age, counter /
// branch, doctor / room (the queue's zone), right), the underlined checklists before and after seeing the doctor with boxes to tick by hand, and the notes. The counter and
// doctor lines come from the visit in the HIS (its department and doctor). The branch is the hospital's own: typed once in the editor. Whatever is not
// wanted is removed in the editor afterwards.
function mrdSlip () {
  const W = 76; const C = 38 // the second column of the two-column lines
  const blocks = SLIP_BLOCKS.map(b => ({ k: b.k, show: false, size: b.size, bold: b.bold, align: b.align }))
  let f = 0; let t = 0
  const F = (field, x, y, w, size, bold, text = '', more = {}) => blocks.push({ k: 'f' + (++f), show: true, field, x, y, w, size, bold, align: 'left', text, dots: true, ...more })
  const T = (text, x, y, w, size, bold = false, more = {}) => blocks.push({ k: 't' + (++t), show: true, text, x, y, w, size, bold, align: 'left', ...more })
  // top: logo, form number, our queue number and the barcode
  F('logo', 0, 0, 28, 28, false, '', { dots: false })
  F('num', 28, 0, 20, 26, true, '', { dots: false })
  T('F-MRD-002', 48, 0, 16, 8, true, { align: 'right' })
  F('qrcode', 64.5, 0, 11.5, 43, false, '', { dots: false, of: 'hnraw', align: 'right' })
  F('barcode', 0, 12, W, 34, false, '', { dots: false, of: 'hnraw', sym: '128' })
  // the patient
  T('ใบนำส่งผู้ป่วย', 0, 18, 29, 15, true, { ul: true })
  F('datetime', 29, 19, 47, 11, false, 'วันที่ : ')
  F('name', 0, 24.5, W, 15, true, 'ชื่อ-สกุล: ')
  F('hnslash', 0, 31, 42, 15, true, 'HN : ')
  F('vn', 42, 31, 34, 15, true, 'VN. ')
  F('idno', 0, 37.5, W, 14, true, 'ID: ')
  F('birth', 0, 44, C, 12, false, 'วันเกิด: ')
  F('age', C, 44, W - C, 12, false, 'อายุ ')
  F('dept', 0, 49.5, 42, 12, false, 'เคาน์เตอร์: ')
  T('สาขา: ......................', 42, 49.5, 34, 12)
  F('doctor', 0, 55, 42, 12, false, 'แพทย์: ')
  F('zone', 42, 55, 34, 12, false, 'ห้องตรวจ: ')
  F('ins', 0, 60.5, W, 12, false, 'สิทธิรักษา: ')
  // before seeing the doctor
  T('รายการตรวจก่อนพบแพทย์', 0, 67, 47, 13, true, { ul: true })
  T('ESI ☐1 ☐2 ☐3 ☐4 ☐5', 47, 67.6, 29, 9, false, { align: 'right' })
  const before = ['วัด V/S..........T........ °C, P......./min, R......./min', 'BP................mmHg,  PS ..................คะแนน',
    'GCS E...... V...... M...... BW .....Kgs. HT......Cms.', 'OBG G ...... V...... GA ......wks., ฝากครรภ์ที่ ........', 'อาการนำมา......................................................']
  before.forEach((x, i) => T(x, 0, 73 + i * 6, W, 12, false, { box: true }))
  // after seeing the doctor, two columns
  T('รายการตรวจหลังพบแพทย์', 0, 103.5, W, 13, true, { ul: true })
  const after = [['เจาะเลือด..................', 'XRAY.....................'], ['รอฟังผล....................', 'EKG......................'],
    ['ฉีดยา.......................', 'รอรับยา...................'], ['รับบัตรนัด..................', 'งดน้ำงดอาหารไว้ก่อน'],
    ['รับประทานอาหารได้ หลังทำเสร็จ', 'ADMISSION'], ['ติดต่อแผนกการเงินนอก', 'ส่งพบแพทย์เฉพาะทาง'], ['ใบรับรองแพทย์', 'ติดต่อทำเรื่อง Refer ส่งต่อ']]
  after.forEach(([a, b], i) => { const c = i === 4 ? 52 : C; T(a, 0, 110 + i * 6, c, 12, false, { box: true }); T(b, c, 110 + i * 6, W - c, 12, false, { box: true }) })
  // notes
  T('*** ตรวจสุขภาพประจำปีผู้ประกันตน', 4, 152.5, W - 4, 8, true, { when: 'cku' })
  T('*** พบแพทย์ตรวจโรคเรื้อรัง', 4, 156.5, W - 4, 8, true, { when: 'crn' })
  T('*** วัคซีนไข้หวัดใหญ่', 4, 160.5, W - 4, 8, true, { when: 'vac' })
  T('หมายเหตุ : กรณีมีข้อสงสัย ต้องการข้อมูลติดต่อจนท. ณ จุดรับใบนำส่งผู้ป่วย หรือ ลูกค้าสัมพันธ์', 0, 165.5, W, 10, false, { align: 'center' })
  for (const b of blocks) if (b.y >= 18) b.y = Math.round((b.y + 3.5) * 10) / 10 // under the barcode row
  return normalizeSlip({ on: true, free: true, qrMm: 22, qrBeside: '', gap: 2, blocks })
}
