// Where a waiting patient is told to wait: the words of the tracking page (frontend/src/views/Track.vue) and of the phone alerts (online/src/push.js).
// The two must say the same thing: after a change here, copy this file to online/src/waitPlace.js (`npm run check` compares them).
// The names are the ones the staff gave the rooms: "ช่อง 1" at the cashier -> ช่องการเงิน, "จุดลงทะเบียน 1, 2" -> จุดลงทะเบียน.
const NEEDS_STEP = ['ช่อง', 'ยูนิต'] // do not say where by themselves: the step's name goes behind them
const NOT_A_PLACE = ['ลงทะเบียน', 'การเงิน', 'หัตถการ', 'แล็บ', 'เอกซเรย์'] // name the work, not the place: "จุด" goes in front

// rooms = the rooms the patient can be called to (the board of the current step); step = the step's own name.
// name = what these rooms are called when they share one name, else null; room = the patient waits at a door, not at a counter
export function placeOf (ticket) {
  const labels = (ticket?.steps?.[ticket.stepIndex ?? 0]?.board?.rooms || []).map(r => String(r?.label || '').replace(/\s*\d+$/, '').trim())
  const words = [...new Set(labels)]
  const word = words.length === 1 ? words[0] : ''
  const room = words.length > 0 && words.every(w => w.startsWith('ห้อง'))
  if (!word) return { name: null, room }
  return { name: NEEDS_STEP.includes(word) ? word + (ticket.departmentName || '') : NOT_A_PLACE.includes(word) ? 'จุด' + word : word, room }
}

export function waitWords (ticket) {
  const { name, room } = placeOf(ticket)
  const at = name || (room ? 'ห้อง' : 'จุดบริการ') // rooms with different names, or none known: the general word
  return {
    near: room ? `กรุณามารอที่หน้า${at}` : `กรุณามารอใกล้${at}`, // the turn is close
    soon: `กรุณารออยู่บริเวณใกล้${at}`,
    away: room ? `ยังไม่ต้องนั่งรอหน้า${at}` : `ยังไม่ต้องมานั่งรอที่${at}`, // a long wait
    go: name ? `กรุณาไปที่${at}` : `กรุณาไปที่${at}ที่กำหนด` // called, but the site was not told which room
  }
}
