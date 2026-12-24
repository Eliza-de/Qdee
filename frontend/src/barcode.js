// Code 128 barcode for the queue slip (no library, no internet at the site): set B for any printable ASCII, the pair-of-digits set C when the text is only
// digits (shorter bars for an HN / VN). Returns the bar widths in modules: [bar, space, bar, space, ...] starting with a bar, or [] for an empty text.
// Each pattern is 6 widths (bar, space, ... ) of 11 modules; the stop is 7 widths of 13.
const P = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 ' +
  '221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 ' +
  '231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 ' +
  '314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 ' +
  '114131 311141 411131 211412 211214 211232 2331112').split(' ')
export const CODE128_PATTERNS = P
const START_B = 104
const START_C = 105

// the symbol values of `text`, with the start and the check symbol (not the stop)
export function code128Values (text) {
  const s = String(text ?? '').replace(/[^\x20-\x7e]/g, '') // what set B can carry
  if (!s) return []
  const digits = /^\d+$/.test(s) && s.length >= 4 && s.length % 2 === 0
  const vals = digits ? [START_C, ...s.match(/\d\d/g).map(Number)] : [START_B, ...Array.from(s, c => c.charCodeAt(0) - 32)]
  const check = vals.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103
  return [...vals, check]
}
export function code128Widths (text) {
  const vals = code128Values(text)
  if (!vals.length) return []
  return [...vals, 106].flatMap(v => Array.from(P[v], Number))
}
// Code 39: what the hospital's own guide slip (F-MRD-002) prints, e.g. *64  2162* for the HN as the HIS keeps it (year, then the number right-aligned).
// Digits, A-Z, space and - . $ / + %; every character is 5 bars and 4 spaces, 3 of them wide (1 = wide), with a narrow space between characters.
const C39 = {
  0: '000110100', 1: '100100001', 2: '001100001', 3: '101100000', 4: '000110001', 5: '100110000', 6: '001110000', 7: '000100101', 8: '100100100', 9: '001100100',
  A: '100001001', B: '001001001', C: '101001000', D: '000011001', E: '100011000', F: '001011000', G: '000001101', H: '100001100', I: '001001100', J: '000011100',
  K: '100000011', L: '001000011', M: '101000010', N: '000010011', O: '100010010', P: '001010010', Q: '000000111', R: '100000110', S: '001000110', T: '000010110',
  U: '110000001', V: '011000001', W: '111000000', X: '010010001', Y: '110010000', Z: '011010000', '-': '010000101', '.': '110000100', ' ': '011000100',
  $: '010101000', '/': '010100010', '+': '010001010', '%': '000101010', '*': '010010100'
}
export const CODE39_PATTERNS = C39
export function code39Widths (text) {
  const s = String(text ?? '').toUpperCase().split('').filter(c => c !== '*' && C39[c]).join('')
  if (!s) return []
  const out = []
  ;['*', ...s, '*'].forEach((c, i) => {
    if (i) out.push(1) // the narrow space between two characters
    for (const b of C39[c]) out.push(b === '1' ? 3 : 1) // wide = 3 narrow
  })
  return out
}
// an SVG (as markup) the width of its box: quiet zones of 10 modules on both sides, crisp edges so a thermal head prints whole dots
export function code128Svg (text) { return barsSvg(code128Widths(text)) }
export function code39Svg (text) { return barsSvg(code39Widths(text)) }
// The bars at an exact width per module (mm): a thermal head prints whole dots (0.125 mm at 203 dpi), so a module of 2 or 3 dots gives every narrow bar the
// same width and every wide one exactly 3 times it. Bars stretched to fill a box land on fractions of a dot, narrow and wide come out uneven, and
// scanners fail to read them. Quiet zones of 10 modules on both sides.
export function barsSvgMm (w, moduleMm) {
  if (!w.length) return ''
  const total = w.reduce((a, b) => a + b, 0) + 20
  let x = 10
  let rects = ''
  w.forEach((n, i) => { if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${n}" height="1"/>`; x += n })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} 1" preserveAspectRatio="none" shape-rendering="crispEdges" style="width:${(total * moduleMm).toFixed(3)}mm;height:100%" fill="#000">${rects}</svg>`
}
export const barModules = (w) => (w.length ? w.reduce((a, b) => a + b, 0) + 20 : 0)
function barsSvg (w) {
  if (!w.length) return ''
  const total = w.reduce((a, b) => a + b, 0) + 20
  let x = 10
  let rects = ''
  w.forEach((n, i) => { if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${n}" height="1"/>`; x += n })
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} 1" preserveAspectRatio="none" shape-rendering="crispEdges" width="100%" height="100%" fill="#000">${rects}</svg>`
}
