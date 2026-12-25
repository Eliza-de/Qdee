// The numbers in the settings menu: what still has to be put right (patients with nowhere to go, printers that are not running). Asked at most once a minute, and only
// by somebody who may change it. The HIS is not asked here (its page fills in its own number when it is opened): opening a menu must not put work on the HIS.
import { api, can } from './api.js'
import { todo } from './settingsMenu.js'
import { destinationGaps } from './routingCheck.js'

let askedAt = 0
export async function checkSite (now = false) {
  if (!can('master.manage') || (!now && Date.now() - askedAt < 60_000)) return
  askedAt = Date.now()
  try {
    const [cfg, printing] = await Promise.all([api.queueRouting(), api.printing()])
    const row = (zone, group) => cfg.map.find(m => m.zone === zone && m.group === group)?.areas || {}
    todo.dest = destinationGaps({ zones: cfg.zones, groups: cfg.groups, areas: cfg.areas, goesTo: (z, g, d) => row(z, g)[d] || row(z, '')[d] || '' }).length
    todo.printers = printing.printers.filter(p => p.enabled && !p.online).length
  } catch { /* offline: the numbers stay as they were */ }
}
