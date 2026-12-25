<script setup>
// Arrange the queue slip of one printer: which parts print, in what order, how big, where the QR code sits. The preview is the slip itself (SlipCustom),
// drawn at the paper's width, so it looks like what comes out of the printer.
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import QRCode from 'qrcode'
import SlipCustom from './SlipCustom.vue'
import { askConfirm } from '../confirm.js'
import { keepDraft } from '../unsaved.js'
import { SLIP_BLOCKS, ALIGNS, defaultSlip, normalizeSlip, autoPlace, blockHeightMm, fitHeight, scaleLayout, isText, isLine, isField, isBox, isExtra, isPicture, nextExtraKey, bottomOf, SLIP_FIELDS, SLIP_WHEN, BARCODE_OF, BARCODE_SYM, BAR_MODULES, GUIDE_KINDS, fieldName, guideSlip } from '../slipLayout.js'

// guide: this editor arranges the printer's GUIDE slip (its own layout and paper: printer.guide, guideW x guideH), not its queue slip
const props = defineProps({ printer: { type: Object, required: true }, busy: Boolean, disabled: Boolean, org: { type: Object, default: () => ({ th: '', en: '' }) }, guide: Boolean, saver: { type: Function, required: true }, saverAll: { type: Function, required: true } }) // saver(layout, paper) -> false when it did not work

const freeOnly = (x) => { x.free = true; if (props.guide) x.on = true; return x }
const srcLayout = () => (props.guide ? (props.printer.guide || guideSlip()) : props.printer.slip) // a guide slip never set starts as the hospital's one
const d = ref(freeOnly(normalizeSlip(srcLayout())))
const dirty = ref(false)
watch(() => (props.guide ? props.printer.guide : props.printer.slip), () => { if (!dirty.value) { d.value = freeOnly(normalizeSlip(srcLayout())); autoPlace(d.value, widthMm.value) } }, { deep: true })
const touch = () => { dirty.value = true }

const qr = ref('')
onMounted(async () => { autoPlace(d.value, widthMm.value, Number(paperH.value) > 0 ? Number(paperH.value) - 5.5 : 0); qr.value = await QRCode.toDataURL('https://example.com/track/SAMPLE', { margin: 0, width: 200 }) })
// the paper is set here too, so a layout and its paper go together (and to every printer with "ใช้แบบนี้กับทุกเครื่องพิมพ์")
const srcW = () => (props.guide ? props.printer.guideW : props.printer.paperW)
const srcH = () => (props.guide ? props.printer.guideH : props.printer.paperH)
const paperW = ref(Number(srcW()) || 80)
const paperH = ref(Number(srcH()) || 0)
watch(() => [srcW(), srcH()], ([w, h]) => { if (!dirty.value) { paperW.value = Number(w) || 80; paperH.value = Number(h) || 0; prev = { w: paperW.value, h: paperH.value } } })
const PRESETS = [[50, 50, '50 x 50 มม.'], [58, 0, '58 มม. (ม้วน)'], [80, 0, '80 มม. (ม้วน)'], [80, 80, '80 x 80 มม.'], [100, 150, '100 x 150 มม.'], [105, 148, 'A6 (105 x 148)'], [148, 210, 'A5 (148 x 210)'], [210, 297, 'A4 (210 x 297)']]
const preset = computed(() => { const k = `${paperW.value}x${paperH.value}`; return PRESETS.some(p => `${p[0]}x${p[1]}` === k) ? k : 'custom' })
let prev = { w: paperW.value, h: paperH.value } // the paper the layout was drawn for: when it changes, the layout is scaled to the new one
function paperChanged () {
  const w = Math.min(Math.max(Math.round(Number(paperW.value)) || 80, 30), 300)
  const h = Number(paperH.value) > 0 ? Math.min(Math.max(Math.round(Number(paperH.value)), 30), 600) : 0
  paperW.value = w; paperH.value = h
  if (w !== prev.w || h !== prev.h) {
    const kx = (w - 4) / (prev.w - 4)
    const ky = prev.h > 0 && h > 0 ? (h - 5.5) / (prev.h - 5.5) : kx // a roll has no height to follow: the width decides
    scaleLayout(d.value, kx, ky, Math.min(kx, ky))
    if (h > 0) fitHeight(d.value, h - 5.5)
  }
  prev = { w, h }
  touch()
}
const pickPreset = (v) => { if (v === 'custom') return; const [w, h] = v.split('x').map(Number); paperW.value = w; paperH.value = h; paperChanged() }
const clampPaper = paperChanged
const widthMm = computed(() => Math.min(Math.max(Number(paperW.value) || 80, 30), 300) - 4)
// free layout: the printable area is the paper less its margins; a roll has no height of its own, so the editor gives room below the lowest block
const areaH = computed(() => {
  if (Number(paperH.value) > 0) return Number(paperH.value) - 4 - 1.5
  return Math.max(60, ...d.value.blocks.filter(b => b.show).map(b => (b.y || 0) + blockHeightMm(b, d.value))) + 25
})
const prevBox = ref(null)
const room = ref({ w: 560, h: 640 })
let ro = null
const measure = () => { room.value = { w: Math.max(200, (prevBox.value?.clientWidth || 560) - 36), h: Math.max(300, window.innerHeight - 170) } }
onMounted(() => { measure(); window.addEventListener('resize', measure); if (window.ResizeObserver && prevBox.value) { ro = new ResizeObserver(measure); ro.observe(prevBox.value) } })
onBeforeUnmount(() => { window.removeEventListener('resize', measure); ro?.disconnect() })
// screen px per mm: the whole paper is shown, as big as the room beside the list allows (no scrolling to see the rest)
const zoomMm = computed(() => Math.min(8, Math.max(1, room.value.w / (widthMm.value + 2)), Math.max(1, room.value.h / (areaH.value + 2))))
const ticksX = computed(() => Array.from({ length: Math.floor(widthMm.value / 10) + 1 }, (_, i) => i * 10))
const ticksY = computed(() => Array.from({ length: Math.floor(areaH.value / 10) + 1 }, (_, i) => i * 10))
const sel = ref('')
const selBlock = computed(() => d.value.blocks.find(b => b.k === sel.value))
const rearrange = () => { const q = defaultSlip(); d.value.qrMm = q.qrMm; for (const b of d.value.blocks) { b.x = undefined; b.y = undefined; b.w = undefined; b.size = q.blocks.find(x => x.k === b.k)?.size ?? b.size }; autoPlace(d.value, widthMm.value, Number(paperH.value) > 0 ? Number(paperH.value) - 5.5 : 0); touch() }
let drag = null
const round = (v) => Math.round(v * 2) / 2 // half a millimetre steps
function grab (k, e, mode) {
  if (props.disabled) return
  sel.value = k
  const b = d.value.blocks.find(x => x.k === k)
  drag = { b, mode, px: e.clientX, py: e.clientY, x: b.x || 0, y: b.y || 0, w: b.w ?? widthMm.value }
  window.addEventListener('pointermove', moveDrag)
  window.addEventListener('pointerup', endDrag, { once: true })
  e.preventDefault()
}
function moveDrag (e) {
  if (!drag) return
  d.value.on = true // arranging it means it is to be used
  const dx = (e.clientX - drag.px) / zoomMm.value
  const dy = (e.clientY - drag.py) / zoomMm.value
  if (drag.mode === 'size') drag.b.w = Math.min(Math.max(round(drag.w + dx), 5), 300)
  else { drag.b.x = Math.min(Math.max(round(drag.x + dx), 0), 300); drag.b.y = Math.min(Math.max(round(drag.y + dy), 0), 600) }
  touch()
}
function endDrag () { drag = null; window.removeEventListener('pointermove', moveDrag) }
onBeforeUnmount(endDrag)
const sample = { number: 'A12', where: 'โซน A · ประกันสังคม', name: 'MISS YAxxx WAxxx', hn: '66 55', code: 'AB12CD', route: 'ห้องตรวจ → การเงิน → ห้องยา', current: 'ห้องตรวจ', first: true, ahead: 3, wait: 10, time: new Date().toLocaleString('th-TH', { hour12: false }),
  fullName: 'นางตัวอย่าง ใบนำทาง', ins: 'ชำระเงินเอง', age: '63', birth: '01/01/2506', clinic: 'อายุรกรรม', vn: '123', hnRaw: '66    55', idNo: '12XXXXXXX0123', dept: 'อายุรกรรมทั่วไป', doctor: 'นพ.ตัวอย่าง', zone: 'โซน A', flags: { cku: 'CHECK', crn: 'CHECK', vac: 'CHECK' }, date: new Date().toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' }), clock: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false }) }
const label = (k) => { const b = d.value.blocks.find(x => x.k === k); return SLIP_BLOCKS.find(x => x.k === k)?.label || (isText(k) ? (b?.box ? '☐ ข้อความมีกล่องติ๊ก' : 'ข้อความที่เพิ่มเอง') : isLine(k) ? 'เส้นขีด' : isField(k) ? '📋 ' + fieldName(b?.field) : isBox(k) ? 'กรอบประทับตรา' : k) }
const newField = ref('name')
// a text or a ruled line of the staff's own: it lands under the lowest part (on the paper when the paper has a height) and is picked, ready to be typed / dragged
function addExtra (kind) {
  const k = nextExtraKey(d.value, kind)
  if (!k) return
  const fd = SLIP_FIELDS.find(f => f[0] === newField.value) || SLIP_FIELDS[0]
  const b = kind === 't' ? { k, show: true, size: 12, bold: false, align: 'center', text: 'ข้อความ' }
    : kind === 'f' ? { k, show: true, size: fd[3], bold: fd[0] !== 'barcode', align: 'left', field: fd[0], text: fd[2], ...(fd[0] === 'barcode' || fd[0] === 'qrcode' ? { of: 'hn' } : {}) }
      : kind === 'b' ? { k, show: true, size: 18, bold: false, align: 'left', text: 'ประทับตรา' }
        : { k, show: true, size: 1, bold: false, align: 'center', dash: false }
  const h = blockHeightMm(b, d.value)
  const y = bottomOf(d.value) + 1
  b.x = 0; b.w = widthMm.value
  b.y = Math.round(Math.max(0, Number(paperH.value) > 0 ? Math.min(y, areaH.value - h) : y) * 2) / 2
  d.value.blocks.push(b)
  d.value.on = true
  sel.value = k
  touch()
}
function removeExtra (k) { d.value.blocks = d.value.blocks.filter(b => b.k !== k); if (sel.value === k) sel.value = ''; touch() }
const move = (i, by) => { const j = i + by; if (j < 0 || j >= d.value.blocks.length) return; const a = d.value.blocks; [a[i], a[j]] = [a[j], a[i]]; touch() }
// the hospital's guide slip as a starting point (80 mm roll): replaces what is arranged now
const guideKind = ref('mrd')
async function useGuide () {
  if (!await askConfirm('ใช้แบบ "' + (GUIDE_KINDS.find(g => g[0] === guideKind.value)?.[1] || '') + '" แทนการจัดวางตอนนี้?\nกระดาษจะตั้งเป็นม้วน 80 มม. แล้วปรับ/ลากแต่ละส่วนต่อได้ กด "บันทึก" เมื่อพอใจ')) return
  paperW.value = 80; paperH.value = 0; prev = { w: 80, h: 0 }
  d.value = guideSlip(guideKind.value); sel.value = ''; touch()
}
const reset = () => { d.value = freeOnly(props.guide ? guideSlip() : defaultSlip()); d.value.on = true; autoPlace(d.value, widthMm.value, Number(paperH.value) > 0 ? Number(paperH.value) - 5.5 : 0); sel.value = ''; touch() }
const payload = () => normalizeSlip({ ...d.value, free: true })
const paper = () => ({ paperW: Math.round(Number(paperW.value)) || 80, paperH: Number(paperH.value) > 0 ? Math.round(Number(paperH.value)) : 0 })
const store = async (fn) => { const ok = await fn(payload(), paper()); if (ok !== false) dirty.value = false; return ok }
const save = () => store(props.saver)
const saveAll = () => store(props.saverAll)
function discard () { dirty.value = false; paperW.value = Number(srcW()) || 80; paperH.value = Number(srcH()) || 0; prev = { w: paperW.value, h: paperH.value }; d.value = freeOnly(normalizeSlip(srcLayout())); sel.value = ''; autoPlace(d.value, widthMm.value) }
keepDraft({ name: `${props.guide ? 'ใบนำทาง' : 'บัตรคิว'} ${props.printer.name}`, dirty: () => dirty.value, save, discard })
</script>

<template>
  <div class="se">
    <label v-if="!guide" class="se-on"><input type="checkbox" v-model="d.on" :disabled="disabled" @change="touch" /> ใช้การจัดวางที่ตั้งเอง <small class="muted">(ปิด = ใช้แบบมาตรฐาน ระบบเลือกแบบให้พอดีกระดาษเอง)</small></label>
    <div class="se-paper-set">
      <label>ขนาดกระดาษ
        <select class="input" :value="preset" :disabled="disabled" @change="pickPreset($event.target.value)">
          <option v-for="p in PRESETS" :key="p[0] + 'x' + p[1]" :value="p[0] + 'x' + p[1]">{{ p[2] }}</option>
          <option value="custom">กำหนดเอง</option>
        </select>
      </label>
      <label>กว้าง (มม.) <input class="input num" type="number" min="30" max="300" v-model.number="paperW" :disabled="disabled" @change="clampPaper" /></label>
      <label>สูง (มม.) <input class="input num" type="number" min="0" max="600" v-model.number="paperH" title="0 = ยาวตามเนื้อหา (กระดาษม้วน)" :disabled="disabled" @change="clampPaper" /></label>
      <small class="muted">สูง 0 = ยาวตามเนื้อหา</small>
    </div>
    <div class="se-mode"><button type="button" class="btn ghost sm" :disabled="disabled" @click="rearrange">จัดเรียงใหม่อัตโนมัติ</button> <small class="muted">ลากส่วนต่างๆ ในตัวอย่างไปวางได้เลย หรือพิมพ์ตำแหน่ง X / Y เป็นมิลลิเมตร (วัดจากมุมซ้ายบนของกระดาษ)</small></div>
    <div class="se-grid">
      <div class="se-list">
        <div class="se-head muted"><span>พิมพ์</span><span>ส่วน</span><span></span><span>ขนาดตัวอักษร (px)</span><span>หนา</span><span>ชิด</span></div>
        <div v-for="(b, i) in d.blocks" :key="b.k" class="se-row" :class="{ hidden: !b.show, picked: sel === b.k }" @click="sel = b.k">
          <input type="checkbox" v-model="b.show" :disabled="disabled" title="พิมพ์ส่วนนี้" :aria-label="`พิมพ์ ${label(b.k)}`" @change="touch" />
          <button type="button" class="se-name" :aria-pressed="sel === b.k" @click.stop="sel = b.k">{{ label(b.k) }}<small v-if="isText(b.k)" class="muted"> · {{ b.text || '(ว่าง)' }}</small></button>
          <span><button v-if="isExtra(b.k)" type="button" class="btn ghost sm" :disabled="disabled" title="ลบส่วนนี้" @click.stop="removeExtra(b.k)">✕ ลบ</button></span>
          <span v-if="isLine(b.k)"><input class="input num" type="number" min="1" max="10" v-model.number="b.size" title="ความหนาของเส้น (px)" :aria-label="`ความหนาของ ${label(b.k)}`" :disabled="disabled" @input="touch" /></span>
          <span v-else-if="isBox(b.k)"><input class="input num" type="number" min="6" max="120" v-model.number="b.size" title="ความสูงของกรอบ (มม.)" :aria-label="`ความสูงของ ${label(b.k)}`" :disabled="disabled" @input="touch" /></span>
          <span v-else-if="b.k !== 'qr'"><input class="input num" type="number" min="6" max="120" v-model.number="b.size" :aria-label="`ขนาดตัวอักษรของ ${label(b.k)}`" :disabled="disabled" @input="touch" /></span>
          <span v-else class="muted small">ดูด้านล่าง</span>
          <label v-if="b.k !== 'qr' && !isLine(b.k) && !isBox(b.k) && !isPicture(b)" class="se-b"><input type="checkbox" v-model="b.bold" :aria-label="`ตัวหนา ${label(b.k)}`" :disabled="disabled" @change="touch" /></label><span v-else></span>
          <select v-if="!isLine(b.k) && !isBox(b.k)" class="input" v-model="b.align" :aria-label="`ชิดด้านของ ${label(b.k)}`" :disabled="disabled" @change="touch"><option v-for="a in ALIGNS" :key="a[0]" :value="a[0]">{{ a[1] }}</option></select><span v-else class="muted small">{{ isLine(b.k) ? 'หนา (px)' : 'สูง (มม.)' }}</span>
        </div>
        <div class="se-add">
          <button type="button" class="btn ghost sm" :disabled="disabled || !nextExtraKey(d, 't')" @click="addExtra('t')">＋ เพิ่มข้อความ</button>
          <button type="button" class="btn ghost sm" :disabled="disabled || !nextExtraKey(d, 'l')" @click="addExtra('l')">＋ เพิ่มเส้นขีด</button>
          <button type="button" class="btn ghost sm" :disabled="disabled || !nextExtraKey(d, 'b')" @click="addExtra('b')">＋ กรอบประทับตรา</button>
          <span class="se-addf">
            <select class="input" v-model="newField" aria-label="ข้อมูลผู้ป่วยที่จะเพิ่ม" :disabled="disabled"><option v-for="f in SLIP_FIELDS" :key="f[0]" :value="f[0]">{{ f[1] }}</option></select>
            <button type="button" class="btn ghost sm" :disabled="disabled || !nextExtraKey(d, 'f')" @click="addExtra('f')">＋ เพิ่มข้อมูลผู้ป่วย</button>
          </span>
          <small class="muted">เพิ่มได้อย่างละ 40 ชิ้น ข้อมูลเดียวกันเพิ่มซ้ำได้ (เช่น ส่วนของเจ้าหน้าที่ด้านล่าง) แล้วลากไปวางในตัวอย่าง</small>
          <span class="se-addf">
            <select class="input" v-model="guideKind" aria-label="แบบใบนำทาง" :disabled="disabled"><option v-for="g in GUIDE_KINDS" :key="g[0]" :value="g[0]">{{ g[1] }}</option></select>
            <button type="button" class="btn sm" :disabled="disabled" title="จัดวางตามแบบที่เลือก บนกระดาษม้วน 80 มม." @click="useGuide">📄 ใช้แบบนี้</button>
          </span>
        </div>
        <div v-if="selBlock" class="se-opts se-pos">
          <b>{{ label(selBlock.k) }}</b>
          <label v-if="isText(selBlock.k)" class="se-text">ข้อความที่จะพิมพ์ <input class="input" type="text" maxlength="120" v-model="selBlock.text" :disabled="disabled" @input="touch" /></label>
          <label v-if="isText(selBlock.k)" class="se-dash"><input type="checkbox" v-model="selBlock.box" :disabled="disabled" @change="touch" /> มีกล่อง ☐ ข้างหน้า (ให้เจ้าหน้าที่ติ๊กเอง)</label>
          <label v-if="isText(selBlock.k)">แสดงเมื่อ
            <select class="input" :value="selBlock.when && selBlock.when !== 'always' ? selBlock.when : 'always'" :disabled="disabled" @change="selBlock.when = $event.target.value; touch()"><option value="always">แสดงเสมอ</option><option v-for="w in SLIP_WHEN" :key="w[0]" :value="w[0]">HIS บอกว่ามี: {{ w[1] }} (มี ✓ ต่อท้าย)</option></select>
          </label>
          <label v-if="(isText(selBlock.k) || isField(selBlock.k)) && !isPicture(selBlock)" class="se-dash"><input type="checkbox" v-model="selBlock.ul" :disabled="disabled" @change="touch" /> ขีดเส้นใต้</label>
          <label v-if="isField(selBlock.k) && !isPicture(selBlock)" class="se-dash"><input type="checkbox" v-model="selBlock.dots" :disabled="disabled" @change="touch" /> ข้อมูลอยู่บนเส้นจุด (แบบฟอร์ม)</label>
          <label v-if="isField(selBlock.k)">ข้อมูล
            <select class="input" v-model="selBlock.field" :disabled="disabled" @change="touch"><option v-for="f in SLIP_FIELDS" :key="f[0]" :value="f[0]">{{ f[1] }}</option></select>
          </label>
          <label v-if="isField(selBlock.k) && selBlock.field === 'barcode'">ชนิด
            <select class="input" v-model="selBlock.sym" :disabled="disabled" @change="touch"><option v-for="o in BARCODE_SYM" :key="o[0]" :value="o[0]">{{ o[1] }}</option></select>
          </label>
          <label v-if="isField(selBlock.k) && selBlock.field === 'barcode'">ความกว้างเส้น
            <select class="input" :value="selBlock.mod || ''" :disabled="disabled" @change="selBlock.mod = $event.target.value || undefined; touch()"><option v-for="o in BAR_MODULES" :key="o[0]" :value="o[0]">{{ o[1] }}</option></select>
          </label>
          <label v-if="isField(selBlock.k) && (selBlock.field === 'barcode' || selBlock.field === 'qrcode')">{{ selBlock.field === 'qrcode' ? 'คิวอาร์ของ' : 'บาร์โค้ดของ' }}
            <select class="input" v-model="selBlock.of" :disabled="disabled" @change="touch"><option v-for="o in BARCODE_OF" :key="o[0]" :value="o[0]">{{ o[1] }}</option></select>
          </label>
          <label v-else-if="isField(selBlock.k)" class="se-text">คำนำหน้า (พิมพ์หน้าข้อมูล เช่น "HN " หรือ "สิทธิ: ") <input class="input" type="text" maxlength="40" v-model="selBlock.text" :disabled="disabled" @input="touch" /></label>
          <label v-if="isBox(selBlock.k)" class="se-text">หัวข้อในกรอบ <input class="input" type="text" maxlength="120" v-model="selBlock.text" :disabled="disabled" @input="touch" /></label>
          <label v-if="isLine(selBlock.k)" class="se-dash"><input type="checkbox" v-model="selBlock.dash" :disabled="disabled" @change="touch" /> เส้นประ</label>
          <label>X ซ้าย (มม.) <input class="input num" type="number" step="0.5" min="0" max="300" v-model.number="selBlock.x" :disabled="disabled" @input="touch" /></label>
          <label>Y บน (มม.) <input class="input num" type="number" step="0.5" min="0" max="600" v-model.number="selBlock.y" :disabled="disabled" @input="touch" /></label>
          <label v-if="selBlock.k !== 'qr'">กว้าง (มม.) <input class="input num" type="number" step="0.5" min="5" max="300" v-model.number="selBlock.w" :disabled="disabled" @input="touch" /></label>
        </div>
        <p v-else class="muted small">คลิกชื่อส่วนในรายการ หรือคลิกในตัวอย่าง แล้วพิมพ์ X / Y ได้ ลากแถบน้ำเงินด้านขวาของกล่องเพื่อปรับความกว้าง</p>
        <div class="se-opts">
          <label>ขนาดคิวอาร์ (มม.) <input class="input num" type="number" min="12" max="70" v-model.number="d.qrMm" :disabled="disabled" @input="touch" /></label>
          <label v-if="false">ตำแหน่งคิวอาร์
            <select class="input" v-model="d.qrBeside" :disabled="disabled" @change="touch">
              <option value="">ตามลำดับด้านบน (แยกบรรทัด)</option>
              <option value="left">ข้างหมายเลขคิว — ซ้าย</option>
              <option value="right">ข้างหมายเลขคิว — ขวา</option>
            </select>
          </label>
          <label v-if="false">ช่องไฟระหว่างส่วน (px) <input class="input num" type="number" min="0" max="10" v-model.number="d.gap" :disabled="disabled" @input="touch" /></label>
        </div>
        <div class="se-act">
          <button type="button" class="btn ghost sm" :disabled="busy || disabled" @click="reset">คืนค่าเริ่มต้น</button>
          <button type="button" class="btn ghost sm" :disabled="busy || disabled" @click="saveAll">ใช้แบบนี้กับทุกเครื่องพิมพ์</button>
        </div>
      </div>
      <div ref="prevBox" class="se-prev">
        <div class="muted small">ตัวอย่างขนาดจริง ({{ widthMm + 4 }} x {{ paperH > 0 ? paperH : 'ตามเนื้อหา' }} มม.)</div>
        <div class="se-paper">
          <div class="ruler-x" :style="{ marginLeft: '22px', width: widthMm * zoomMm + 'px' }"><span v-for="t in ticksX" :key="t" :style="{ left: t * zoomMm + 'px' }">{{ t }}</span></div>
          <div class="se-row2">
            <div class="ruler-y" :style="{ height: areaH * zoomMm + 'px' }"><span v-for="t in ticksY" :key="t" :style="{ top: t * zoomMm + 'px' }">{{ t }}</span></div>
            <div :style="{ zoom: zoomMm * 25.4 / 96 }"><SlipCustom :layout="d" :slip="sample" :qr="qr" :org="org" :width-mm="widthMm" :height-mm="areaH" :editable="!disabled" :selected="sel" @grab="grab" /></div>
          </div>
          <div class="muted small">แกน X (ซ้าย→ขวา) และ Y (บน→ล่าง) เป็นมิลลิเมตร</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.se { display: flex; flex-direction: column; gap: 10px; width: 100%; }
.se-on { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.se-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(340px, 46%); gap: 16px; align-items: start; }
.se-grid.off .se-list { opacity: .55; }
.se-head, .se-row { display: grid; grid-template-columns: 34px minmax(120px, 1fr) 76px 92px 44px 84px; gap: 8px; align-items: center; }
.se-head { font-size: 12px; padding-bottom: 4px; }
.se-row { padding: 4px 0; border-top: 1px solid var(--line); }
.se-row.hidden .se-name { opacity: .5; text-decoration: line-through; }
.se-name { min-height: 36px; padding: 0; border: 0; background: none; color: var(--text); font: inherit; font-size: 14px; text-align: left; cursor: pointer; }
.se-list { min-width: 0; overflow-x: auto; } .se-prev { min-width: 0; overflow-x: auto; }
.se-row > input[type=checkbox], .se-b input { width: 18px; height: 18px; }
.se-mv { display: flex; gap: 4px; }
.se-b { display: flex; justify-content: center; }
.num { width: 76px; }
.se-opts { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 10px; }
.se-opts label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
.se-act { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 10px; }
.se-prev { display: flex; flex-direction: column; gap: 6px; }
.se-paper-set, .se-mode { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
.se-paper-set label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
.se-mode { align-items: center; }
.se-mode label { display: flex; align-items: center; gap: 6px; }
.se-mode.off { opacity: .55; }
.se-row.picked { background: rgba(26, 115, 232, .12); }
.se-pos { align-items: flex-end; }
.se-add { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line); }
.se-opts label.se-text { flex: 1 1 100%; }
.se-addf { display: inline-flex; gap: 6px; align-items: center; }
.se-addf .input { width: auto; padding-top: 4px; padding-bottom: 4px; }
.se-opts label.se-dash { flex-direction: row; align-items: center; gap: 6px; color: var(--text); }
.se-row2 { display: flex; align-items: flex-start; gap: 2px; }
.ruler-x { position: relative; height: 14px; font-size: 10px; color: var(--muted); border-bottom: 1px solid var(--line-strong); }
.ruler-x span { position: absolute; bottom: 0; transform: translateX(-50%); padding-bottom: 1px; }
.ruler-y { position: relative; width: 20px; flex: none; font-size: 10px; color: var(--muted); border-right: 1px solid var(--line-strong); }
.ruler-y span { position: absolute; right: 2px; transform: translateY(-50%); }
.se-paper { --muted: #4b6070; --line-strong: rgba(15, 42, 61, .3); background: #fff; border: 1px solid var(--line-strong); border-radius: 6px; padding: 6px 8px 4px 4px; overflow: visible; max-width: 100%; width: fit-content; }
@media (max-width: 1100px) {
  .se-grid { grid-template-columns: minmax(0, 1fr); }
  .se-head { display: none; }
  .se-row { grid-template-columns: 30px minmax(0, 1fr) auto; row-gap: 6px; }
  .se-row > :nth-child(n+4) { grid-column: auto; }
}
@media (max-width: 600px) { .se-addf { flex-wrap: wrap; } .se-addf .input { max-width: 100%; } }
</style>
