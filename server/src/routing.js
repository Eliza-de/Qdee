// Zones (A B C), patient groups (ประกันสังคม / เงินสด / ปกส.) and where a visit goes next.
//
//   zones:          [{ id, name, prefix, digits, groups, kind }]   kind 'reg' = a floor of medical records (REG): its own letter, no patient groups, only REG rooms / kiosks use it.
//                                                     prefix = letter of the queue number, digits = zero padding (A001 / A01 / A1 / A0001);
//                                                     groups = the patient groups this zone serves ([] = all). A zone with exactly one group gives it to its tickets by itself.
//   departmentZone: { GEN: 'A' }                     the zone of a ticket made without one (kiosk, online); a ticket made from a HIS station gets that station's zone
//   counterZone:    { GEN: { 'ห้องตรวจ 1': 'A' } }    the zone of a room: it only calls tickets of its own zone (tickets with no zone go to any room)
//   counterZones:   { GEN: { 'ห้องตรวจ 1': ['A', 'B'] } }  a room shared by several zones (the room master page): it calls the tickets of each of them. counterZone keeps the first one of them for older screens
//   closed:         { GEN: ['ห้องตรวจ 3'] }            rooms that are closed (not used) until somebody opens them again: they take no calls and do not count as a place to wait for
//   counterGroup:   { GEN: { 'ห้องตรวจ 1': 'CSH' } }  the patient group of a room: it only calls tickets of that group (e.g. cash has 6 exam rooms, social security 22)
//   counterStation: { GEN: { 'ห้องตรวจ 1': ['01'] } }   the HIS stations a room takes tickets from. A room with none takes the stations no other room of the department
//                                                     has; when every room has a list, a ticket of a station nobody has waits until one does. A ticket with no station (kiosk, online) goes to any room
//   areas:          { PHA: [{ id, name, floor, counters: [...] }] }   a service area = a set of counters (e.g. "ห้องยา ชั้น 2")
//   map:            [{ zone, group, areas: { FIN: 'F1', PHA: 'P2' } }]   zone x group -> the area the visit goes to (group '' = any group)
//
// A department with areas only lets a counter call the visits routed to its own area. A department without areas takes everyone.

const DEFAULTS = () => ({
  groups: [
    { id: 'SSO', name: 'ประกันสังคม', color: '#38bdf8' },
    { id: 'CSH', name: 'เงินสด', color: '#4ade80' },
    { id: 'PKS', name: 'ปกส.', color: '#fbbf24' }
  ],
  zones: [
    { id: 'A', name: 'โซน A', prefix: 'A', digits: 3 },
    { id: 'B', name: 'โซน B', prefix: 'B', digits: 3 },
    { id: 'C', name: 'โซน C', prefix: 'C', digits: 3 }
  ],
  departmentZone: {},
  counterZone: {},
  counterZones: {},
  closed: {},
  closedZone: {},
  closedAt: {}, // { GEN: { 'ห้องตรวจ 3': ms } }: when it was closed for everybody
  counterGroup: {},
  counterStation: {},
  areas: {},
  map: []
})

let data = DEFAULTS()
let storage = null

const fail = (message) => Object.assign(new Error(message), { status: 400 })
const zoneDefaults = (z) => ({ ...z, prefix: z.prefix || String(z.id).slice(0, 1), digits: z.digits || 3 })

export async function initRouting (store) {
  storage = store
  const saved = await storage.loadArea('routing')
  data = saved && Array.isArray(saved.groups) ? { ...DEFAULTS(), ...saved } : DEFAULTS() // an older setup (per-counter rules) is dropped: it had nothing worth keeping yet
  data.zones = data.zones.map(z => ({ groups: [], ...zoneDefaults(z) }))
  storage.register('routing', () => data)
}

export const routingConfig = () => data
// the setup alone, without what changes during a normal day (rooms opened / closed): what a settings page edits
export const setupOf = () => { const { closed, closedZone, closedAt, ...setup } = data; return setup }
export const groupName = (id) => data.groups.find(g => g.id === id)?.name || ''
export const zoneName = (id) => data.zones.find(z => z.id === id)?.name || ''

// the group a new ticket of this zone gets without anyone choosing: only when the zone serves exactly one group
export const defaultGroupOf = (zoneId) => { const z = data.zones.find(x => x.id === zoneId); return z?.groups?.length === 1 ? z.groups[0] : null }
export const zoneById = (id) => data.zones.find(z => z.id === id) || null
export const zoneOfDepartment = (departmentId) => data.zones.find(z => z.id === data.departmentZone[departmentId]) || null

// the zones of a room: the shared list when the room has one, else its single zone
export function zonesOfCounter (departmentId, counter) {
  const many = data.counterZones?.[departmentId]?.[counter]
  if (Array.isArray(many) && many.length) return many
  const one = data.counterZone?.[departmentId]?.[counter]
  return one ? [one] : []
}
// A room is closed for everybody (closed) or only for one zone (closedZone: department -> zone -> rooms): a room shared by zones A and B can be open in B and closed in A.
// Rooms of a department with service areas (floors) are closed per area: closedZone key '@' + area id. A room standing in two areas can be open on one floor and closed on the other;
// it takes no calls at all once it is closed in every area it belongs to.
export const isRoomClosed = (departmentId, counter, zone = '', area = '') => {
  if (data.closed?.[departmentId]?.includes(counter)) return true
  const cz = data.closedZone?.[departmentId]
  if (zone && cz?.[zone]?.includes(counter)) return true
  if (area && cz?.['@' + area]?.includes(counter)) return true
  const mine = (data.areas?.[departmentId] || []).filter(a => a.counters.includes(counter))
  return mine.length > 0 && mine.every(a => cz?.['@' + a.id]?.includes(counter))
}
function dropEmpty () {
  for (const [d, zs] of Object.entries(data.closedZone || {})) {
    for (const [z, list] of Object.entries(zs)) if (!list.length) delete zs[z]
    if (!Object.keys(zs).length) delete data.closedZone[d]
  }
  for (const d of Object.keys(data.closed || {})) if (!data.closed[d]?.length) delete data.closed[d]
}
// zone = '' : open / close the room everywhere. zone = 'A' : only for that zone (the other zones of the room keep what they had).
export function setRoomOpen (departmentId, counter, open, zone = '') {
  data.closed ||= {}; data.closedZone ||= {}; data.closedAt ||= {}
  const list = data.closed[departmentId] || []
  if (!zone) {
    if (open) {
      data.closed[departmentId] = list.filter(c => c !== counter)
      for (const z of Object.keys(data.closedZone[departmentId] || {})) data.closedZone[departmentId][z] = data.closedZone[departmentId][z].filter(c => c !== counter)
    } else if (!list.includes(counter)) data.closed[departmentId] = [...list, counter]
  } else {
    const zs = (data.closedZone[departmentId] ||= {})
    if (open) {
      if (list.includes(counter)) { // it was closed for everybody: open it here, keep it closed in the other zones it belongs to
        data.closed[departmentId] = list.filter(c => c !== counter)
        const others = zone.startsWith('@') ? (data.areas?.[departmentId] || []).filter(a => a.counters.includes(counter)).map(a => '@' + a.id) : zonesOfCounter(departmentId, counter)
        for (const z of others) if (z !== zone) zs[z] = [...new Set([...(zs[z] || []), counter])]
      }
      zs[zone] = (zs[zone] || []).filter(c => c !== counter)
    } else zs[zone] = [...new Set([...(zs[zone] || []), counter])]
  }
  dropEmpty()
  if (data.closed[departmentId]?.includes(counter)) (data.closedAt[departmentId] ||= {})[counter] ??= Date.now()
  else if (data.closedAt[departmentId]) delete data.closedAt[departmentId][counter]
  storage?.touch()
}

// the key the day's number counter is kept under: '#' cannot be part of a department code, so zone counters never clash with department ones
export const zoneCounterKey = (zone) => `#${zone.id}`
export const formatNumber = (zone, n) => `${zone.prefix}${String(n).padStart(zone.digits, '0')}`

// the area of this department the ticket must be served in (null = no rule matches / the department has no areas)
export function targetArea (departmentId, ticket) {
  const areas = data.areas[departmentId]
  if (!areas?.length) return null
  const entries = data.map.filter(m => m.zone === ticket.zone && m.areas?.[departmentId])
  const best = entries.find(m => m.group && m.group === ticket.group) || entries.find(m => !m.group)
  return areas.find(a => a.id === best?.areas[departmentId]) || null
}

const areasOfCounter = (departmentId, counter) => (data.areas[departmentId] || []).filter(a => a.counters.includes(counter)) // a room may stand in several groups
const areaOfCounter = (departmentId, counter) => areasOfCounter(departmentId, counter)[0] || null
// a medical-records floor (a REG room of a 'reg' zone) is the floor of its rooms: the stored name starts with it ("ชั้น 2 จุดลงทะเบียน 1")
const regFloorOf = (departmentId, counter) => (departmentId === 'REG' ? data.zones.find(z => z.kind === 'reg' && z.id === data.counterZone.REG?.[counter])?.name || '' : '')
export const floorOf = (departmentId, counter) => areaOfCounter(departmentId, counter)?.floor || regFloorOf(departmentId, counter)
// counters of two floors may read the same ("จุดเจาะเลือด 1" on floor 1 and on floor 2): the stored name starts with the floor, screens show the floor and the plain name
// the same goes for the patient group: the stored name starts with it ("เงินสด ห้องตรวจ 1"), the screens show "ห้องตรวจ 1" and the group on its own
export const groupOfCounter = (departmentId, counter) => data.groups.find(g => g.id === data.counterGroup[departmentId]?.[counter]) || null
export function labelOf (departmentId, counter) {
  let label = counter
  const floor = floorOf(departmentId, counter)
  if (floor && label.startsWith(floor + ' ')) label = label.slice(floor.length + 1)
  const group = groupOfCounter(departmentId, counter)
  if (group && label.startsWith(group.name + ' ')) label = label.slice(group.name.length + 1)
  const zone = zonesOfCounter(departmentId, counter).map(zoneById).find(z => z && z.kind !== 'reg' && label.startsWith(z.name + ' ')) // a room made by "by zone" in an older version starts with the zone's name
  if (zone) label = label.slice(zone.name.length + 1)
  return label
}

// Does this counter take this ticket? An exam room only takes its own zone; counters outside every area only take tickets no area wants.
export function counterAccepts (departmentId, counter, ticket) {
  const roomZones = zonesOfCounter(departmentId, counter)
  const roomZone = roomZones[0]
  if (roomZones.length && ticket.zone && !roomZones.includes(ticket.zone)) return false
  // a desk of a medical-records floor only takes its floor's tickets: one without a floor (issued before the floors existed) belongs to no desk
  if (departmentId === 'REG' && roomZone && !ticket.zone) return false
  const roomGroup = data.counterGroup[departmentId]?.[counter]
  if (roomGroup && ticket.group && roomGroup !== ticket.group) return false
  // exam rooms and procedure rooms of a zone are one place: a room of another department calling this visit (see canCallTicket) does not need the HIS station of the room it was issued for
  const crossRoom = departmentId !== 'SCR' && ticket.departmentId && ticket.departmentId !== departmentId
  if (ticket.station && !crossRoom) {
    const stn = String(ticket.station).toUpperCase()
    const roomStations = data.counterStation?.[departmentId]?.[counter]
    if (roomStations?.length) { if (!roomStations.includes(stn)) return false } // a room with stations takes only those
    else if (Object.entries(data.counterStation?.[departmentId] || {}).some(([c, l]) => c !== counter && l.includes(stn))) return false // a room with none takes the stations no other room has
  }
  if (departmentId === 'SCR' || !data.areas[departmentId]?.length) return true // history-taking points ignore service areas: every area's patients reach them
  const target = targetArea(departmentId, ticket)?.id ?? null
  const mine = areasOfCounter(departmentId, counter)
  return target === null ? mine.length === 0 : mine.some(a => a.id === target)
}

// What the exam room must choose before sending the patient on
export const routeNeeds = () => ({
  zone: data.map.length > 0,
  group: data.map.some(m => m.group)
})

// a department was deleted: drop everything of the setup that pointed at it
export function forgetDepartment (id) {
  delete data.departmentZone[id]
  delete data.counterZone[id]
  delete data.counterZones?.[id]
  delete data.closed?.[id]
  delete data.closedZone?.[id]
  delete data.closedAt?.[id]
  delete data.counterGroup[id]
  delete data.counterStation?.[id]
  delete data.areas[id]
  data.map = data.map.map(m => { delete m.areas[id]; return m }).filter(m => Object.keys(m.areas).length)
  storage?.touch()
}

// a room was renamed: everything of the setup that names it follows
export function renameRoom (departmentId, from, to) {
  const move = (m) => { const o = m?.[departmentId]; if (o && from in o) { o[to] = o[from]; delete o[from] } }
  ;[data.counterZone, data.counterZones, data.counterGroup, data.counterStation, data.closedAt].forEach(move)
  if (data.closed?.[departmentId]) data.closed[departmentId] = data.closed[departmentId].map(c => (c === from ? to : c))
  for (const z of Object.keys(data.closedZone?.[departmentId] || {})) data.closedZone[departmentId][z] = data.closedZone[departmentId][z].map(c => (c === from ? to : c))
  for (const a of data.areas[departmentId] || []) a.counters = a.counters.map(c => (c === from ? to : c))
  storage?.touch()
}
// the rooms of a department are now exactly these: a room that is gone leaves every list (a service area left with no room goes too)
export function pruneRooms (departmentId, counters) {
  const keep = (m) => { const o = m?.[departmentId]; if (!o) return; for (const c of Object.keys(o)) if (!counters.includes(c)) delete o[c]; if (!Object.keys(o).length) delete m[departmentId] }
  ;[data.counterZone, data.counterZones, data.counterGroup, data.counterStation, data.closedAt].forEach(keep)
  if (data.closed?.[departmentId]) { data.closed[departmentId] = data.closed[departmentId].filter(c => counters.includes(c)); if (!data.closed[departmentId].length) delete data.closed[departmentId] }
  for (const z of Object.keys(data.closedZone?.[departmentId] || {})) data.closedZone[departmentId][z] = data.closedZone[departmentId][z].filter(c => counters.includes(c))
  dropEmpty()
  if (data.areas[departmentId]) {
    data.areas[departmentId].forEach(a => { a.counters = a.counters.filter(c => counters.includes(c)) })
    const ids = new Set(data.areas[departmentId].map(a => a.id))
    if (!data.areas[departmentId].length) delete data.areas[departmentId]
    data.map = data.map.map(m => { if (m.areas[departmentId] && !ids.has(m.areas[departmentId])) delete m.areas[departmentId]; return m }).filter(m => Object.keys(m.areas).length)
  }
  storage?.touch()
}

// Check a group / zone picked by staff against the lists; '' = none
export function checkRoute ({ group = '', zone = '' } = {}) {
  group = String(group || '')
  zone = String(zone || '').toUpperCase()
  if (group && !data.groups.some(g => g.id === group)) throw fail('ไม่พบกลุ่มผู้ป่วยที่เลือก')
  const z = data.zones.find(x => x.id === zone)
  if (zone && !z) throw fail('ไม่พบโซนที่เลือก')
  if (z && group && z.groups?.length && !z.groups.includes(group)) throw fail(`${z.name} ไม่รับกลุ่ม ${groupName(group)}`)
  return { group: group || null, zone: zone || null }
}

const code = (v, re, message) => { const id = String(v ?? '').trim().toUpperCase(); if (!re.test(id)) throw fail(message); return id }

// Replace the whole setup (the admin page sends everything). getDept / departments check what it points at.
// extraZones: zone ids used elsewhere (the HIS station map), so their letters are checked too
export function saveRouting (input, getDept, departments = [], extraZones = []) {
  const groups = []
  for (const g of input.groups || []) {
    const id = code(g.id, /^[A-Z0-9]{1,5}$/, 'รหัสกลุ่มผู้ป่วยใช้ A-Z และ 0-9 ยาว 1–5 ตัว')
    if (groups.some(x => x.id === id)) throw fail(`รหัสกลุ่ม ${id} ซ้ำ`)
    const name = String(g.name ?? '').trim().slice(0, 40)
    if (!name) throw fail(`กรุณาใส่ชื่อกลุ่ม ${id}`)
    groups.push({ id, name, color: /^#[0-9a-fA-F]{6}$/.test(g.color) ? g.color : '#38bdf8' })
  }
  if (!groups.length) throw fail('ต้องมีกลุ่มผู้ป่วยอย่างน้อย 1 กลุ่ม')

  const zones = []
  for (const z of input.zones || []) {
    const id = code(z.id, /^[A-Z0-9]{1,4}$/, 'รหัสโซนใช้ A-Z และ 0-9 ยาว 1–4 ตัว')
    if (zones.some(x => x.id === id)) throw fail(`รหัสโซน ${id} ซ้ำ`)
    const prefix = code(z.prefix || id.slice(0, 1), /^[A-Z]$/, `ตัวอักษรหน้าเลขคิวของโซน ${id} ต้องเป็น A-Z หนึ่งตัว`)
    if (zones.some(x => x.prefix === prefix)) throw fail(`ตัวอักษร ${prefix} ถูกใช้โดยโซนอื่นแล้ว`)
    const kind = z.kind === 'reg' ? 'reg' : ''
    const digits = Number(z.digits ?? 3)
    if (!Number.isInteger(digits) || digits < 1 || digits > 5) throw fail(`จำนวนหลักของโซน ${id} ต้องเป็น 1–5`)
    const name = String(z.name ?? '').trim().slice(0, 40)
    if (!name) throw fail(`กรุณาใส่ชื่อโซน ${id}`)
    const zg = kind === 'reg' ? [] : [...new Set(z.groups || [])] // a registration floor has no patient groups
    if (zg.some(g => !groups.some(x => x.id === g))) throw fail(`โซน ${id} ผูกกับกลุ่มผู้ป่วยที่ไม่มีอยู่`)
    zones.push({ id, name, prefix, digits, groups: zg, kind })
  }
  if (!zones.length) throw fail('ต้องมีโซนอย่างน้อย 1 โซน')

  const departmentZone = {}
  for (const [deptId, zoneId] of Object.entries(input.departmentZone || {})) {
    if (!zoneId) continue
    const dept = getDept(deptId)
    if (!dept?.entry) throw fail(`${deptId} ไม่ใช่แผนกห้องตรวจ`)
    if (!zones.some(z => z.id === zoneId)) throw fail(`ไม่พบโซน ${zoneId}`)
    if (zones.find(z => z.id === zoneId).kind === 'reg') throw fail('โซนของเวชระเบียน (ชั้น) ใช้กับห้องตรวจไม่ได้')
    departmentZone[deptId] = zoneId
  }
  const counterGroup = {}
  for (const [deptId, rooms] of Object.entries(input.counterGroup || {})) {
    const dept = getDept(deptId)
    if (!dept) throw fail(`ไม่พบแผนก ${deptId}`)
    if (deptId === 'REG') continue // medical records has no patient groups
    for (const [counter, groupId] of Object.entries(rooms || {})) {
      if (!groupId) continue
      if (!dept.counters.includes(counter)) throw fail(`ไม่พบห้อง ${counter} ในแผนก ${dept.name}`)
      if (!groups.some(g => g.id === groupId)) throw fail(`ไม่พบกลุ่มผู้ป่วย ${groupId}`)
      ;(counterGroup[deptId] ||= {})[counter] = groupId
    }
  }
  // The zones of a room. A room may serve several zones (counterZones, the room master page); counterZone holds the first of them (what older pages read and write).
  // An older page that changed a room's single zone: the shared list is dropped for that room and its new zone stands alone.
  const counterZone = {}
  const counterZones = {}
  const checkZone = (deptId, dept, counter, zoneId) => {
    if (!dept.counters.includes(counter)) throw fail(`ไม่พบห้อง ${counter} ในแผนก ${dept.name}`)
    const zone = zones.find(z => z.id === zoneId)
    if (!zone) throw fail(`ไม่พบโซน ${zoneId}`)
    if ((deptId === 'REG') !== (zone.kind === 'reg')) throw fail(deptId === 'REG' ? `จุดลงทะเบียน ${counter} ใช้ได้เฉพาะโซนของเวชระเบียน (ชั้น) ` : `ห้อง ${counter} ใช้โซนของเวชระเบียน (ชั้น) ไม่ได้`)
  }
  for (const [deptId, rooms] of Object.entries(input.counterZone || {})) {
    const dept = getDept(deptId)
    if (!dept) throw fail(`ไม่พบแผนก ${deptId}`)
    for (const [counter, zoneId] of Object.entries(rooms || {})) {
      if (!zoneId) continue
      checkZone(deptId, dept, counter, zoneId)
      ;(counterZone[deptId] ||= {})[counter] = zoneId
    }
  }
  for (const [deptId, rooms] of Object.entries(input.counterZones || {})) {
    const dept = getDept(deptId)
    if (!dept) throw fail(`ไม่พบแผนก ${deptId}`)
    for (const [counter, list] of Object.entries(rooms || {})) {
      const ids = [...new Set((Array.isArray(list) ? list : []).filter(Boolean))]
      if (!ids.length) continue
      const single = counterZone[deptId]?.[counter]
      if (input.counterZone && !ids.includes(single)) continue // an older page took the room out of its zone or gave it another one: what it sent stands alone
      ids.forEach(z => checkZone(deptId, dept, counter, z))
      ;(counterZones[deptId] ||= {})[counter] = ids
      ;(counterZone[deptId] ||= {})[counter] = ids[0] // the first zone is the one older pages see
    }
  }
  for (const [deptId, rooms] of Object.entries(counterZones)) for (const [counter, ids] of Object.entries(rooms)) if (ids.length < 2) delete rooms[counter] // one zone = the plain counterZone
  for (const deptId of Object.keys(counterZones)) if (!Object.keys(counterZones[deptId]).length) delete counterZones[deptId]
  const closed = {}
  for (const [deptId, list] of Object.entries(input.closed === undefined ? data.closed || {} : input.closed || {})) {
    const dept = getDept(deptId)
    const rooms = [...new Set((Array.isArray(list) ? list : []).filter(c => dept?.counters.includes(c)))] // a room that is gone is dropped quietly
    if (rooms.length) closed[deptId] = rooms
  }
  const closedZone = {}
  for (const [deptId, zs] of Object.entries(input.closedZone === undefined ? data.closedZone || {} : input.closedZone || {})) {
    const dept = getDept(deptId)
    for (const [zoneId, list] of Object.entries(zs || {})) {
      if (zoneId.startsWith('@') ? !(input.areas === undefined ? data.areas : input.areas || {})[deptId]?.some(a => a.id === zoneId.slice(1)) : !zones.some(z => z.id === zoneId)) continue // a zone (or service area) that is gone
      const rooms = [...new Set((Array.isArray(list) ? list : []).filter(c => dept?.counters.includes(c)))]
      if (rooms.length) (closedZone[deptId] ||= {})[zoneId] = rooms
    }
  }
  // stations of a room: a room that is gone is dropped quietly (deleting a room must not make the save fail)
  const counterStation = {}
  for (const [deptId, rooms] of Object.entries(input.counterStation || {})) {
    const dept = getDept(deptId)
    if (!dept) continue
    for (const [counter, list] of Object.entries(rooms || {})) {
      if (!dept.counters.includes(counter)) continue
      const stations = [...new Set((Array.isArray(list) ? list : []).map(s => String(s ?? '').trim().toUpperCase().slice(0, 10)).filter(Boolean))]
      if (stations.length) (counterStation[deptId] ||= {})[counter] = stations
    }
  }
  // a zone's letter must not also be the number letter of a department that is not tied to that zone: two different visits would get the same number
  const used = new Set([...Object.values(departmentZone), ...Object.values(counterZone).flatMap(r => Object.values(r)), ...Object.values(counterZones).flatMap(r => Object.values(r).flat()), ...extraZones])
  for (const z of zones.filter(z => used.has(z.id))) {
    // (a floor of medical records may use the letter of REG itself: once there are floors its kiosks always give a floor's number)
    // (only departments that hand out numbers count: the ones people start in, and REG. Cashier, pharmacy, lab and x-ray keep the visit's number, so their letter is free)
    const clash = departments.find(d => (d.entry || d.id === 'REG') && d.prefix === z.prefix && departmentZone[d.id] !== z.id && !(z.kind === 'reg' && d.id === 'REG'))
    if (clash) throw fail(`ตัวอักษร ${z.prefix} ของ ${z.name} ซ้ำกับตัวอักษรเลขคิวของแผนก ${clash.name} — ตั้งโซนเริ่มต้นของแผนกนั้นเป็น ${z.name} หรือเปลี่ยนตัวอักษรของโซน/แผนก`)
  }

  const areas = {}
  for (const [deptId, list] of Object.entries(input.areas || {})) {
    if (deptId === 'REG') continue // medical records is split into floors by its own zones, not by service areas (areas would stop every desk from calling)
    const dept = getDept(deptId)
    if (!dept) throw fail(`ไม่พบแผนก ${deptId}`)
    const used = new Set()
    const ids = new Set()
    for (const a of list || []) {
      const id = code(a.id, /^[A-Z0-9]{1,5}$/, 'รหัสกลุ่มช่องใช้ A-Z และ 0-9 ยาว 1–5 ตัว')
      if (ids.has(id)) throw fail(`รหัสกลุ่มช่อง ${id} ซ้ำ`)
      ids.add(id)
      const name = String(a.name ?? '').trim().slice(0, 40)
      if (!name) throw fail(`กรุณาใส่ชื่อกลุ่มช่อง ${id}`)
      const counters = [...new Set(a.counters || [])]
      for (const c of counters) {
        if (!dept.counters.includes(c)) throw fail(`ไม่พบช่อง ${c} ในแผนก ${dept.name}`)
      }
      // a group may still be empty: it is made here, its rooms are ticked on the room master page
      ;(areas[deptId] ||= []).push({ id, name, floor: String(a.floor ?? '').trim().slice(0, 20), counters })
    }
  }

  const map = []
  for (const m of input.map || []) {
    if (!zones.some(z => z.id === m.zone)) throw fail('ตารางปลายทางมีโซนที่ไม่รู้จัก')
    if (zones.find(z => z.id === m.zone).kind === 'reg') throw fail('ตารางปลายทางใช้โซนของเวชระเบียน (ชั้น) ไม่ได้')
    const group = String(m.group || '')
    if (group && !groups.some(g => g.id === group)) throw fail('ตารางปลายทางมีกลุ่มผู้ป่วยที่ไม่รู้จัก')
    const mz = zones.find(z => z.id === m.zone)
    if (group && mz.groups.length && !mz.groups.includes(group)) throw fail(`${mz.name} ไม่รับกลุ่ม ${groups.find(g => g.id === group).name} จึงตั้งปลายทางให้ไม่ได้`)
    if (map.some(x => x.zone === m.zone && x.group === group)) throw fail(`ตารางปลายทางมีแถว ${m.zone}/${group || 'ทุกกลุ่ม'} ซ้ำ`)
    const to = {}
    for (const [deptId, areaId] of Object.entries(m.areas || {})) {
      if (!areaId) continue
      if (!areas[deptId]?.some(a => a.id === areaId)) throw fail(`ตารางปลายทางชี้ไปกลุ่มช่อง ${areaId} ที่ไม่มีอยู่`)
      to[deptId] = areaId
    }
    if (Object.keys(to).length) map.push({ zone: m.zone, group, areas: to })
  }

  const closedAt = Object.fromEntries(Object.entries(closed).map(([d, list]) => [d, Object.fromEntries(list.filter(c => data.closedAt?.[d]?.[c]).map(c => [c, data.closedAt[d][c]]))]))
  data = { groups, zones, departmentZone, counterZone, counterZones, closed, closedZone, closedAt, counterGroup, counterStation, areas, map }
  storage?.touch()
  return data
}
