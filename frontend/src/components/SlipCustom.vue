<script setup>
// The queue slip drawn from a custom layout (see slipLayout.js). Used by the printer page (the one that prints) and by the layout editor (the preview),
// so what is seen at the editor is what comes out of the printer.
import { computed } from 'vue'
import { normalizeSlip, isText, isLine, isField, isBox } from '../slipLayout.js'
import { code128Widths, code39Widths, barsSvgMm, barModules } from '../barcode.js'
import QRCode from 'qrcode'

const props = defineProps({
  layout: { type: Object, default: null },
  slip: { type: Object, required: true }, // { number, where, name, hn, code, route, current, first, ahead, wait, time } + for a guide slip { fullName, ins, age, birth, clinic, vn, hnRaw, date, clock }
  qr: { type: String, default: '' },
  org: { type: Object, default: () => ({ th: '', en: '' }) }, // + logo: the hospital's logo (its address), set at "สื่อบนจอ"
  widthMm: { type: Number, default: 72 },
  heightMm: { type: Number, default: 0 }, // free layout: the height of the printable area (0 = as tall as the blocks reach)
  editable: Boolean, // the layout editor: blocks can be grabbed
  selected: { type: String, default: '' }
})
const emit = defineEmits(['grab'])
const L = computed(() => normalizeSlip(props.layout))
const styleOf = (b) => ({ fontSize: b.size + 'px', fontWeight: b.bold ? 700 : 400, textAlign: b.align, ...(b.ul ? { textDecoration: 'underline', textUnderlineOffset: '2px' } : {}) })
const lineStyle = (b) => ({ borderTop: `${b.size}px ${b.dash ? 'dashed' : 'solid'} #000` }) // a ruled line the staff added
const block = (k) => L.value.blocks.find(b => b.k === k)
// a data field: the words in front of it + the value; '' when the slip has no such value (then nothing is printed, not even the words)
const VALUE = {
  num: (s) => s.number, hn: (s) => s.hn, name: (s) => s.fullName || s.name, ins: (s) => s.ins, age: (s) => (s.age ? `${s.age} ปี` : ''),
  clinic: (s) => s.clinic, vn: (s) => s.vn, date: (s) => s.date, clock: (s) => (s.clock ? `${s.clock} น.` : ''), where: (s) => s.where, birth: (s) => s.birth,
  idno: (s) => s.idNo, dept: (s) => s.dept, doctor: (s) => s.doctor, zone: (s) => s.zone, visits: (s) => s.visits,
  datetime: (s) => [s.date, s.clock].filter(Boolean).join(' '),
  // the HIS keeps an HN as 8 characters: the year, then the number right-aligned ("64  2162", or "46123856" when the number fills them): printed as number/year
  hnslash: (s) => { const r = String(s.hnRaw || s.hn || '').trim(); const m = r.match(/^(\d{2})\s+(\d+)$/) || (/^\d{8}$/.test(r) ? [r, r.slice(0, 2), r.slice(2)] : null); return m ? `${m[2].replace(/^0+(?=\d)/, '')}/${m[1]}` : s.hn }
}
// a text tied to a check of the HIS: printed only when it says CHECK (the editor shows it, dimmed when its sample says no)
const tied = (b) => !!b.when && b.when !== 'always'
const whenOk = (b) => !tied(b) || String(props.slip.flags?.[b.when] || '').toUpperCase() === 'CHECK'
const fieldValue = (b) => String(VALUE[b.field]?.(props.slip) ?? '').trim()
const fieldText = (b) => { const v = fieldValue(b); return v ? (b.text || '') + v : '' }
// hnraw: the HN exactly as the HIS keeps it, spaces and all (what the hospital's scanners read off the old form); the others without spaces
const codeText = (b) => { const s = props.slip; const raw = b.of === 'hnraw'; const v = raw ? (s.hnRaw || s.hn) : { hn: s.hn, vn: s.vn, num: s.number, code: s.code }[b.of || 'hn']; return raw ? String(v ?? '').trim() : String(v ?? '').replace(/\s+/g, '') }
// The narrowest bar: as set, or the widest of 0.5 / 0.375 / 0.25 mm (4 / 3 / 2 dots of the head) that fits between its left edge and the paper edge. Bars of
// 0.25 mm did not scan (an 80 mm printer also shrinks the page to its 72 mm of print, thinning them further): the layouts give the barcode a whole row.
// The old Smart-Que slip, which scans, used about 0.58 mm.
const barcodeOf = (b) => {
  const w = b.sym === '39' ? code39Widths(codeText(b)) : code128Widths(codeText(b))
  if (!w.length) return ''
  const room = Math.max(b.w ?? props.widthMm, props.widthMm - (b.x ?? 0)) // its box, or up to the paper's right edge (a layout saved with a narrow box)
  const mod = Number(b.mod) || ([0.5, 0.375, 0.25].find(m => barModules(w) * m <= room) ?? 0.25)
  return barsSvgMm(w, mod)
}
const barStyle = (b) => ({ height: b.size + 'px', justifyContent: b.align === 'right' ? 'flex-end' : b.align === 'center' ? 'center' : 'flex-start' })
// a QR code of the patient's data (an HN that a 2D scanner reads straight into the HIS): square, its side = the size in px, 2 modules of quiet zone
const qrOf = (b) => {
  const text = codeText(b)
  if (!text) return ''
  try {
    const q = QRCode.create(text, { errorCorrectionLevel: 'M' })
    const n = q.modules.size
    let d = ''
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.modules.get(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges" style="width:${b.size}px;height:${b.size}px"><path d="${d}" fill="#000"/></svg>`
  } catch { return '' }
}
const flow = computed(() => L.value.blocks.filter(b => b.show && !(L.value.qrBeside && b.k === 'qr'))) // the QR beside the number is drawn with it
const free = computed(() => L.value.free)
const shown = computed(() => L.value.blocks.filter(b => b.show && (props.editable || !isText(b.k) || whenOk(b))))
const place = (b) => ({ left: (b.x ?? 0) + 'mm', top: (b.y ?? 0) + 'mm', width: (b.k === 'qr' ? L.value.qrMm : (b.w ?? props.widthMm)) + 'mm' })
const beside = computed(() => L.value.qrBeside && block('qr')?.show && props.qr)
const qrStyle = computed(() => ({ width: L.value.qrMm + 'mm', height: L.value.qrMm + 'mm', marginLeft: block('qr').align === 'left' ? 0 : 'auto', marginRight: block('qr').align === 'right' ? 0 : 'auto' }))
</script>

<template>
  <div v-if="free" class="slip custom free" :class="{ editable }" :style="{ width: widthMm + 'mm', height: heightMm ? heightMm + 'mm' : undefined }">
    <div v-for="b in shown" :key="b.k" class="fb" :class="{ sel: editable && selected === b.k }" :style="{ ...place(b), ...(b.k === 'qr' ? {} : isLine(b.k) ? { padding: '1mm 0' } : isBox(b.k) ? {} : styleOf(b)) }" @pointerdown="editable && emit('grab', b.k, $event, 'move')">
      <template v-if="isText(b.k)"><span v-if="b.box" class="sc-tick"></span>{{ b.text || (editable ? '(ข้อความ)' : '') }}<span v-if="tied(b)" class="sc-ok" :class="{ off: !whenOk(b) }"> ✓</span></template>
      <template v-else-if="isField(b.k)"><div v-if="b.field === 'barcode'" class="sc-bar" :style="barStyle(b)" v-html="barcodeOf(b)"></div><div v-else-if="b.field === 'qrcode'" class="sc-bar" :style="barStyle(b)" v-html="qrOf(b)"></div><div v-else-if="b.field === 'logo'" class="sc-logo" :style="{ height: b.size + 'px', textAlign: b.align }"><img v-if="org.logo" :src="org.logo" alt="" draggable="false" /><span v-else-if="editable" class="sc-nologo">(ยังไม่มีโลโก้ ตั้งที่หน้าสื่อบนจอ)</span></div><span v-else-if="b.dots" class="sc-dl"><span class="sc-dp">{{ b.text }}</span><span class="sc-dv">{{ fieldValue(b) }}</span></span><template v-else>{{ fieldText(b) || (editable ? '(' + b.field + ')' : '') }}</template></template>
      <div v-else-if="isBox(b.k)" class="sc-box" :style="{ height: b.size + 'mm' }"><span v-if="b.text">{{ b.text }}</span></div>
      <div v-if="isLine(b.k)" :style="lineStyle(b)"></div>
      <template v-else-if="b.k === 'head'"><template v-if="org.th || org.en"><div v-if="org.th">{{ org.th }}</div><div v-if="org.en" class="sc-sub">{{ org.en }}</div></template><template v-else>QDEE HOSPITAL</template></template>
      <div v-else-if="b.k === 'num'" class="sc-num">{{ slip.number }}</div>
      <template v-else-if="b.k === 'where'">{{ slip.where }}</template>
      <template v-else-if="b.k === 'who'">{{ slip.name }}<template v-if="slip.name && slip.hn"> · </template><template v-if="slip.hn">HN {{ slip.hn }}</template></template>
      <template v-else-if="b.k === 'line'">{{ slip.first ? 'เส้นทางของท่าน' : 'ขั้นตอนปัจจุบัน: ' + slip.current }}</template>
      <template v-else-if="b.k === 'route'">{{ slip.route }}</template>
      <div v-else-if="b.k === 'meta'" class="sc-meta"><div>คิวก่อนหน้า <b>{{ slip.ahead }}</b></div><div>รอประมาณ <b>~{{ slip.wait }}</b> นาที</div></div>
      <img v-else-if="b.k === 'qr'" :src="qr" class="sc-qr" :style="{ width: L.qrMm + 'mm', height: L.qrMm + 'mm' }" alt="" draggable="false" />
      <template v-else-if="b.k === 'hint'">สแกนเพื่อติดตามคิวบนมือถือ</template>
      <span v-else-if="b.k === 'code'" style="letter-spacing:.1em">รหัส {{ slip.code }}</span>
      <template v-else-if="b.k === 'time'">{{ slip.time }}</template>
      <span v-if="editable && b.k !== 'qr'" class="rz" @pointerdown.stop="emit('grab', b.k, $event, 'size')"></span>
    </div>
  </div>
  <div v-else class="slip custom" :style="{ width: widthMm + 'mm' }">
    <template v-for="b in flow" :key="b.k">
      <div v-if="b.k === 'head'" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">
        <template v-if="org.th || org.en"><div v-if="org.th">{{ org.th }}</div><div v-if="org.en" class="sc-sub">{{ org.en }}</div></template>
        <template v-else>QDEE HOSPITAL</template>
      </div>
      <div v-else-if="b.k === 'num'" class="sc-row" :class="{ beside: beside }" :style="{ marginTop: L.gap + 'px' }">
        <img v-if="beside && L.qrBeside === 'left'" :src="qr" class="sc-qr" :style="{ width: L.qrMm + 'mm', height: L.qrMm + 'mm' }" alt="" />
        <div class="sc-num" :style="styleOf(b)">{{ slip.number }}</div>
        <img v-if="beside && L.qrBeside === 'right'" :src="qr" class="sc-qr" :style="{ width: L.qrMm + 'mm', height: L.qrMm + 'mm' }" alt="" />
      </div>
      <div v-else-if="b.k === 'where'" v-show="slip.where" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">{{ slip.where }}</div>
      <div v-else-if="b.k === 'who'" v-show="slip.name || slip.hn" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">{{ slip.name }}<template v-if="slip.name && slip.hn"> · </template><template v-if="slip.hn">HN {{ slip.hn }}</template></div>
      <div v-else-if="b.k === 'line'" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">{{ slip.first ? 'เส้นทางของท่าน' : 'ขั้นตอนปัจจุบัน: ' + slip.current }}</div>
      <div v-else-if="b.k === 'route'" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">{{ slip.route }}</div>
      <div v-else-if="b.k === 'meta'" v-show="slip.first" class="sc-meta" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">
        <div>คิวก่อนหน้า <b>{{ slip.ahead }}</b></div><div>รอประมาณ <b>~{{ slip.wait }}</b> นาที</div>
      </div>
      <img v-else-if="b.k === 'qr' && qr" :src="qr" class="sc-qr" :style="{ ...qrStyle, marginTop: L.gap + 'px' }" alt="" />
      <div v-else-if="b.k === 'hint'" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">สแกนเพื่อติดตามคิวบนมือถือ</div>
      <div v-else-if="b.k === 'code'" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px', letterSpacing: '.1em' }">รหัส {{ slip.code }}</div>
      <div v-else-if="b.k === 'time'" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">{{ slip.time }}</div>
      <div v-else-if="isText(b.k)" v-show="b.text && whenOk(b)" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }"><span v-if="b.box" class="sc-tick"></span>{{ b.text }}<span v-if="tied(b)" class="sc-ok"> ✓</span></div>
      <div v-else-if="isField(b.k) && b.field === 'barcode'" class="sc-bar" :style="{ ...barStyle(b), marginTop: L.gap + 'px' }" v-html="barcodeOf(b)"></div>
      <div v-else-if="isField(b.k) && b.field === 'qrcode'" class="sc-bar" :style="{ ...barStyle(b), marginTop: L.gap + 'px' }" v-html="qrOf(b)"></div>
      <div v-else-if="isField(b.k) && b.field === 'logo'" v-show="org.logo" class="sc-logo" :style="{ height: b.size + 'px', textAlign: b.align, marginTop: L.gap + 'px' }"><img v-if="org.logo" :src="org.logo" alt="" /></div>
      <div v-else-if="isField(b.k) && b.dots" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }"><span class="sc-dl"><span class="sc-dp">{{ b.text }}</span><span class="sc-dv">{{ fieldValue(b) }}</span></span></div>
      <div v-else-if="isField(b.k)" v-show="fieldText(b)" class="sc-b" :style="{ ...styleOf(b), marginTop: L.gap + 'px' }">{{ fieldText(b) }}</div>
      <div v-else-if="isBox(b.k)" class="sc-box" :style="{ height: b.size + 'mm', marginTop: L.gap + 'px' }"><span v-if="b.text">{{ b.text }}</span></div>
      <div v-else-if="isLine(b.k)" :style="{ ...lineStyle(b), margin: `calc(${L.gap}px + 1mm) 0 1mm` }"></div>
    </template>
  </div>
</template>

<style>
.slip.custom { color: #000; background: #fff; font-family: 'Noto Sans Thai', 'Sarabun', Tahoma, sans-serif; }
.slip.custom .sc-b { line-height: 1.25; }
.slip.custom .sc-sub { font-size: .8em; }
.slip.custom .sc-num { font-family: Consolas, 'Courier New', monospace; line-height: 1.1; flex: 1; min-width: 0; }
.slip.custom .sc-row.beside { display: flex; align-items: center; gap: 3mm; }
.slip.custom .sc-qr { display: block; }
.slip.custom.free { position: relative; }
.slip.custom.free .fb { position: absolute; line-height: 1.25; box-sizing: border-box; }
.slip.custom.free .sc-meta { margin: 0; }
.slip.custom.editable { outline: 1px dashed #9aa; background-image: linear-gradient(#0001 1px, transparent 1px), linear-gradient(90deg, #0001 1px, transparent 1px); background-size: 5mm 5mm; user-select: none; }
.slip.custom.editable .fb { cursor: move; outline: 1px dashed #5b8def88; touch-action: none; }
.slip.custom.editable .fb.sel { outline: 2px solid #1a73e8; background: #1a73e822; z-index: 2; }
.slip.custom .rz { position: absolute; right: -4px; top: 50%; width: 8px; height: 18px; margin-top: -9px; border-radius: 3px; background: #1a73e8; cursor: ew-resize; }
.slip.custom .sc-tick { display: inline-block; width: .82em; height: .82em; border: 1.5px solid #000; margin-right: .4em; vertical-align: -.08em; box-sizing: border-box; }
.slip.custom .sc-bar { width: 100%; display: flex; }
.slip.custom .sc-ok { font-family: 'Segoe UI Symbol', 'Segoe UI', Arial, sans-serif; font-weight: 700; }
.slip.custom.editable .sc-ok.off { opacity: .35; }
/* a value on a dotted line (a paper form): the words, then the value on dots that run to the end of the box */
.slip.custom .sc-dl { display: flex; align-items: baseline; gap: .25em; width: 100%; text-decoration: inherit; }
.slip.custom .sc-dp { flex: none; white-space: pre; }
.slip.custom .sc-dv { flex: 1; min-width: 1.5em; border-bottom: 1px dotted #000; padding: 0 .3em; line-height: 1.15; overflow: hidden; white-space: nowrap; text-overflow: clip; font-family: 'Sarabun', 'Noto Sans Thai', Tahoma, sans-serif; }
.slip.custom .sc-logo { width: 100%; }
.slip.custom .sc-logo img { height: 100%; max-width: 100%; object-fit: contain; filter: grayscale(1) contrast(1.4); } /* a thermal printer has no colour: grey, with the contrast up so it does not print washed out */
.slip.custom .sc-nologo { font-size: 10px; color: #888; }
.slip.custom .sc-bar svg { display: block; flex: none; }
.slip.custom .sc-box { box-sizing: border-box; width: 100%; border: 1px dashed #000; border-radius: 2mm; padding: .6mm 1.5mm; font-size: 9px; line-height: 1.2; }
.slip.custom .sc-meta { display: flex; justify-content: space-around; border-top: 1px dashed #000; border-bottom: 1px dashed #000; padding: 4px 0; }
</style>
