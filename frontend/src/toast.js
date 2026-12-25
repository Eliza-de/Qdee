// The short message at the bottom of a settings page ("บันทึกแล้ว"). One at a time; a newer one replaces the older one. undo = a function: the message offers "เลิกทำ".
import { reactive } from 'vue'

export const toast = reactive({ text: '', bad: false, undo: null })
let timer = null
export function notify (text, undo = null) {
  clearTimeout(timer)
  const bad = String(text).startsWith('⚠')
  Object.assign(toast, { text: String(text).replace(/^⚠\s*/, ''), bad, undo })
  timer = setTimeout(clearToast, bad || undo ? 7000 : 3500)
}
export function clearToast () { clearTimeout(timer); Object.assign(toast, { text: '', bad: false, undo: null }) }
