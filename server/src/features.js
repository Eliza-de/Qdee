// Switches for the optional parts of Qdee: each branch turns on what it uses (page ตั้งค่าห้อง / แผนก). Kept in data/features.json.
//   pharmacyReceive  the pharmacy scans the paper order (QR / HN) and the time it was received is kept
//   pharmacyPrep     the pharmacy marks which visit it is preparing: the patient's phone and the screens say so
//   manualIssue      the "ออกคิวเอง" button (look up a visit by HN / VN in HIS and issue its queue)
//   cashierDrugAsk   the cashier is asked "drugs to collect or not?" when finishing (no drugs = the visit ends at the cashier)
//   screening        history taking / blood pressure before the exam room: a point calls the patient while the exam queue keeps its place
//   hisOrderLab / hisOrderXray  a patient with a lab / X-ray order in the HIS (OdrInf) gets that step added to the visit by itself
//   nurseHold        the exam room finishing sends the visit to the nurse, who picks the next step (it does not go on by itself)
//   drugCheckSql     (with drugCheck) the other program confirms through SQL; off = the nurse picks "มียา" / "ไม่มียา" by hand
//   drugAuto         (with drugCheck) Qdee looks for drug orders (OdrInf, OdrTrnDep = PHA) itself: none = straight to the cashier; some = the pharmacy path
//   sendWarn         before the nurse sends a visit on, a popup warns when its lab / X-ray has not been done yet (the nurse may still confirm)
//   drugCheck        the nurse finishing a visit waits for another program to confirm the drugs were keyed in the HIS (SQL procedures) before the cashier gets it
//   mergeVisits      a patient with more than one queue today: each queue's place is shown and the cashier / pharmacy may call them together
//   orderBadge       the staff lists show whether the patient has a lab / X-ray and whether it is done
//   screenOffZones   zones (ids) that do NOT use screening while it is on (empty = every zone uses it)
import fs from 'node:fs'
import path from 'node:path'

const FILE = process.env.FEATURES_FILE || path.resolve('data/features.json')
export const FEATURE_DEFAULTS = { pharmacyReceive: true, pharmacyPrep: true, manualIssue: true, screening: false, cashierDrugAsk: true, hisOrderLab: false, hisOrderXray: false, nurseHold: false, drugCheck: false, drugCheckSql: true, drugAuto: true, sendWarn: false, mergeVisits: false, orderBadge: false }
export const SCREEN_DEPT = 'SCR'

let current = null
const clean = (j) => ({
  ...Object.fromEntries(Object.entries(FEATURE_DEFAULTS).map(([k, d]) => [k, typeof j?.[k] === 'boolean' ? j[k] : d])),
  screenOffZones: [...new Set((Array.isArray(j?.screenOffZones) ? j.screenOffZones : []).map(z => String(z).slice(0, 20)).filter(Boolean))]
})
function load () {
  if (current === null) {
    let j = {}
    try { j = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { /* not saved yet */ }
    current = clean(j)
  }
  return current
}
export const features = () => ({ ...load(), screenOffZones: [...load().screenOffZones] })
export const featureOn = (k) => !!load()[k]
// does a visit of this zone (id, '' = no zone) go through screening?
export const screeningFor = (zoneId) => load().screening && !load().screenOffZones.includes(String(zoneId || ''))

export function saveFeatures (patch) {
  if (!patch || typeof patch !== 'object') { const e = new Error('ข้อมูลไม่ถูกต้อง'); e.status = 400; throw e }
  current = clean({ ...load(), ...patch })
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, JSON.stringify(current, null, 1))
  return features()
}
// tests
export const resetFeaturesForTest = () => { current = null }
