// Which patients have nowhere to go: for every department that is split into service areas (cashier, pharmacy, lab, x-ray), the zone x patient group pairs with no
// destination. Used by the page ปลายทางหลังตรวจ (on what is being edited) and by the number next to its name in the menu (on what is saved).
//   zones [{ id, name, groups, kind }], groups [{ id, name }], areas { PHA: [{ id }] }, goesTo(zoneId, groupId, deptId) -> area id or ''
export const AREA_DEPTS = ['FIN', 'PHA', 'LAB', 'XRY']
export function destinationGaps ({ zones, groups, areas, goesTo }) {
  const out = []
  for (const dept of AREA_DEPTS) {
    if (!areas[dept]?.length) continue // not split: every counter takes everybody
    for (const z of zones) {
      if (z.kind === 'reg' || !z.id) continue
      const mine = groups.filter(g => g.id && (!z.groups?.length || z.groups.includes(g.id)))
      const missing = mine.filter(g => !goesTo(z.id, g.id, dept))
      if (missing.length) out.push({ dept, zone: z, groups: missing, all: missing.length === mine.length })
    }
  }
  return out
}
