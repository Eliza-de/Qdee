// What a patient (or anyone on the network) may see about a queue ticket: no name, HN or phone (PDPA).
// Used by the hospital API and by the sync that sends the same view to the online tracking site.
import * as store from './store.js'
import { floorOf, labelOf, groupOfCounter } from './routing.js'
import { trackTheme, trackVoiceRate, trackStyle, trackShow, trackOrder, trackItems } from './trackTheme.js'
import { featureOn, SCREEN_DEPT } from './features.js'

// lean = for the staff lists: no place in line, no waiting time and no room board (each is a scan of the whole day per ticket, and the staff page uses none of them)
export function publicTicket (t, { lean = false } = {}) {
  if (!t) return null
  const dept = store.getDept(t.departmentId)
  return {
    id: t.id,
    code: t.code,
    number: t.number,
    departmentId: t.departmentId,
    departmentName: dept?.name ?? t.departmentId,
    color: dept?.color ?? '#22d3ee',
    priority: t.priority,
    group: t.group || null, // patient group and zone (ids): lets a screen show only one group / zone
    zone: t.zone || null,
    status: t.status,
    // the queue was replaced because the station or the patient's right changed: the old one points at the new one (toCode), the new one names the old number
    stationChange: t.stationChange ? { fromNumber: t.stationChange.fromNumber, toNumber: t.stationChange.toNumber, reason: t.stationChange.reason || 'station', ...(t.code === t.stationChange.fromCode ? { toCode: t.stationChange.toCode } : {}) } : null,
    counter: t.counter,
    floor: t.counter ? floorOf(t.departmentId, t.counter) : '', // where the counter is (for the display and the patient)
    counterLabel: t.counter ? labelOf(t.departmentId, t.counter) : null, // the counter name without the floor / patient group in front of it
    counterGroup: t.counter ? groupOfCounter(t.departmentId, t.counter)?.name || '' : '', // the group the room belongs to
    doctorName: t.calledDoctorName || null, // doctor in the room when called
    requestedDoctorName: t.doctorName || null,
    docReceivedAt: featureOn('pharmacyReceive') ? t.docAt || null : null, // the pharmacy has the paper order (time)
    preparing: featureOn('pharmacyPrep') && !!t.prepAt && !t.readyAt && t.status === 'waiting', // the pharmacy is preparing the drugs
    prepState: featureOn('pharmacyPrep') && t.status === 'waiting' ? store.prepStateOf(t) : null, // 'prep' | 'hard' (takes longer) | 'ready' (drugs ready)
    screening: featureOn('screening') && !!t.scrAt && !t.scrDoneAt && t.status === 'waiting' && (t.stepIndex ?? 0) === 0 ? { room: labelOf(SCREEN_DEPT, t.scrCounter) || t.scrCounter, floor: floorOf(SCREEN_DEPT, t.scrCounter) || '', at: t.scrAt } : null, // called to history taking / blood pressure
    createdAt: t.createdAt,
    calledAt: t.calledAt,
    stepIndex: t.stepIndex ?? 0,
    steps: (t.journey || [t.departmentId]).map((id, i) => {
      const d = store.getDept(id)
      const cur = i === (t.stepIndex ?? 0)
      const st = store.stepsOf(t.code).find(x => (x.stepIndex ?? 0) === i) // this step's own ticket: when it was called, and where
      const step = { id, name: d?.name ?? id, icon: d?.icon ?? '', calledAt: st?.calledAt ?? null, counterLabel: st?.counter ? labelOf(id, st.counter) : null, state: i < (t.stepIndex ?? 0) || (cur && t.status === 'done') ? 'done' : cur ? 'current' : 'pending' }
      if (cur && !lean) { const board = boardOf(t); if (board) step.board = board } // the rooms of the step the patient waits for (travels with the steps to the online site)
      return step
    }),
    position: lean ? 0 : store.ticketPositionInLetter(t), // among the queues of the same letter: what the patient sees as "queue ahead"
    estimatedWaitMinutes: !lean && t.status === 'waiting' ? store.estimateWait(t) : 0,
    // the look of the tracking page is for the patient's page only: the staff lists and the screens (lean) do not use it, and it made every ticket ~1 KB bigger
    ...(lean ? {} : {
      theme: trackTheme(), // the colours of the tracking page, chosen by an admin (the same for every patient of this hospital)
      trackStyle: trackStyle(), // the look of the tracking page (admin's choice)
      show: trackShow(), // what the page shows (the admin's check boxes)
      order: trackOrder(), // the order of the blocks of the page (the admin's drag and drop)
      rateItems: trackItems().filter(x => x.on).map(x => ({ id: x.id, text: x.text })), // the tick boxes under the stars
      voiceRate: trackVoiceRate() // the speed of the page's spoken alerts (set with the colours, page เชื่อมต่อ AIA-GO)
    })
  }
}

// the rooms that can call this queue and the number each one has now (no names: the same as the screens in the hall)
function boardOf (t) {
  const b = store.zoneBoard(t)
  if (!b) return null
  return {
    open: b.open,
    waiting: b.waiting,
    avgMinutes: b.avgMinutes,
    rooms: b.rooms.map(r => ({ label: String(labelOf(t.departmentId, r.counter) || r.counter).slice(0, 40), floor: String(floorOf(t.departmentId, r.counter) || '').slice(0, 20), number: r.number, open: r.open }))
  }
}
