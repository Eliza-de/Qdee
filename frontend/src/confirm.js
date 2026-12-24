// A styled "are you sure?" dialog instead of the browser's own one: askConfirm('ลบแผนก X?') resolves to true / false.
// The first line of the text is the question, the rest (if any) is the note under it. A question that starts with ลบ / ยกเลิก / ล้าง is shown as a risky one (red button,
// and the safe answer is the one that has the focus).
import { reactive } from 'vue'

export const confirmState = reactive({ open: false, head: '', note: '', ok: 'ตกลง', cancel: 'ไม่ใช่', danger: false })
let settle = null

export function askConfirm (text, opts = {}) {
  const [head, ...rest] = String(text || '').split('\n')
  const danger = opts.danger ?? /^(ลบ|ยกเลิก|ล้าง|ออกจาก)/.test(head)
  if (settle) settle(false) // a second question while one is open: the first is answered "no"
  Object.assign(confirmState, {
    open: true, head, note: rest.join('\n').trim(),
    ok: opts.ok || (/^ลบ/.test(head) ? 'ลบ' : /^ยกเลิก/.test(head) ? 'ยกเลิกคิว' : /^ล้าง/.test(head) ? 'ล้าง' : 'ตกลง'),
    cancel: opts.cancel || (/^ยกเลิก/.test(head) ? 'ไม่ยกเลิก' : 'ไม่ทำ'),
    danger
  })
  return new Promise(resolve => { settle = resolve })
}
export function answerConfirm (yes) {
  confirmState.open = false
  const s = settle
  settle = null
  if (s) s(!!yes)
}
