<script setup>
// What a TV screen shows, picked the same way as on the staff call page: choose a patient group, then what kind (zone, cashier, pharmacy,
// lab, x-ray, medical records / other) and tick the ones wanted. Ticks of every kind add up, so one screen can show several.
// It edits the three lists the server keeps for a screen:  selected (department ids), zones (exam zones + records floors), areas ("PHA:P1").
// Nothing ticked at all = everything (the old "ไม่เลือกเลย = ทุกแผนก").
import { computed, ref } from 'vue'

const props = defineProps({
  depts: { type: Array, default: () => [] }, // every department: { id, name, icon }
  routing: { type: Object, default: () => ({ zones: [], groups: [], areas: {} }) },
  selected: { type: Array, default: () => [] },
  zones: { type: Array, default: () => [] },
  areas: { type: Array, default: () => [] },
  center: { type: Boolean, default: false }
})
const emit = defineEmits(['update:selected', 'update:zones', 'update:areas'])

const SERVICE = [{ id: 'FIN', label: 'การเงิน' }, { id: 'PHA', label: 'ห้องยา' }, { id: 'LAB', label: 'แล็บ' }, { id: 'XRY', label: 'เอกซเรย์' }]
const kind = ref('zone') // zone | FIN | PHA | LAB | XRY | other
const grp = ref('') // narrows the zones listed; not saved

const serviceIds = SERVICE.map(s => s.id)
const roomDepts = computed(() => props.depts.filter(d => d.id !== 'REG' && !serviceIds.includes(d.id)).filter(d => d.entry || d.addon)) // exam / procedure… rooms
const otherDepts = computed(() => props.depts.filter(d => !roomDepts.value.some(x => x.id === d.id) && !serviceIds.includes(d.id)))
const examZones = computed(() => (props.routing.zones || []).filter(z => z.kind !== 'reg' && z.id))
const regZones = computed(() => (props.routing.zones || []).filter(z => z.kind === 'reg'))
const areasOf = (id) => props.routing.areas?.[id] || []
const groupList = computed(() => (props.routing.groups || []).filter(g => g.id))
const zoneList = computed(() => examZones.value.filter(z => !grp.value || !z.groups?.length || z.groups.includes(grp.value)))
const hasKind = (id) => id === 'zone' ? examZones.value.length > 0 : id === 'other' ? otherDepts.value.length > 0 : areasOf(id).length > 0 && props.depts.some(d => d.id === id)

// the kind shown: the chosen one, or the first kind this setup has
const curKind = computed(() => (hasKind(kind.value) ? kind.value : ['zone', ...SERVICE.map(s => s.id), 'other'].find(hasKind) || 'zone'))

// ---- the ticks, worked out from what is saved (everything saved empty = nothing ticked) ----
const everything = computed(() => !props.selected.length && !props.zones.length && !props.areas.length)
const has = (id) => props.selected.includes(id)
const ticks = computed(() => {
  if (everything.value) return { zones: [], reg: [], areas: [], other: [] }
  const anyRoom = roomDepts.value.some(d => has(d.id))
  const zs = props.zones.filter(id => examZones.value.some(z => z.id === id))
  const rs = props.zones.filter(id => regZones.value.some(z => z.id === id))
  return {
    zones: anyRoom ? (zs.length ? zs : examZones.value.map(z => z.id)) : [],
    reg: has('REG') ? (rs.length ? rs : regZones.value.map(z => z.id)) : [],
    areas: SERVICE.flatMap(s => has(s.id) ? (props.areas.filter(x => x.startsWith(s.id + ':')).length ? props.areas.filter(x => x.startsWith(s.id + ':')) : areasOf(s.id).map(a => s.id + ':' + a.id)) : []),
    other: otherDepts.value.filter(d => has(d.id)).map(d => d.id)
  }
})

// ---- turn the ticks back into the three saved lists ----
function commit (t) {
  const none = !t.zones.length && !t.reg.length && !t.areas.length && !t.other.length
  if (none) { emit('update:selected', []); emit('update:zones', []); emit('update:areas', []); return }
  const regTicked = t.other.includes('REG') || t.reg.length > 0
  const depts = [...(t.zones.length ? roomDepts.value.map(d => d.id) : []), ...SERVICE.filter(s => t.areas.some(x => x.startsWith(s.id + ':'))).map(s => s.id), ...t.other.filter(id => id !== 'REG'), ...(regTicked ? ['REG'] : [])]
  const allZ = t.zones.length === examZones.value.length
  const allR = !regZones.value.length || t.reg.length === regZones.value.length || !t.reg.length
  const zones = allZ && allR ? [] : [...(t.zones.length ? t.zones : []), ...t.reg]
  // a service department with every floor ticked needs no list ("no floors listed = all floors")
  const areas = SERVICE.flatMap(s => { const mine = t.areas.filter(x => x.startsWith(s.id + ':')); return mine.length === areasOf(s.id).length ? [] : mine })
  emit('update:selected', depts); emit('update:zones', zones); emit('update:areas', areas)
}
const flip = (list, id) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])
const toggleZone = (id) => commit({ ...ticks.value, zones: flip(ticks.value.zones, id) })
const toggleReg = (id) => commit({ ...ticks.value, reg: flip(ticks.value.reg, id), other: ticks.value.other.includes('REG') ? ticks.value.other : [...ticks.value.other, 'REG'] })
const toggleArea = (deptId, areaId) => commit({ ...ticks.value, areas: flip(ticks.value.areas, deptId + ':' + areaId) })
const toggleOther = (id) => {
  const on = ticks.value.other.includes(id)
  commit({ ...ticks.value, other: flip(ticks.value.other, id), reg: id === 'REG' ? (on ? [] : regZones.value.map(z => z.id)) : ticks.value.reg })
}
const allOf = (k) => {
  const t = ticks.value
  if (k === 'zone') return commit({ ...t, zones: t.zones.length === zoneList.value.length ? [] : examZones.value.map(z => z.id) })
  if (SERVICE.some(s => s.id === k)) { const mine = areasOf(k).map(a => k + ':' + a.id); const on = mine.every(x => t.areas.includes(x)); return commit({ ...t, areas: [...t.areas.filter(x => !x.startsWith(k + ':')), ...(on ? [] : mine)] }) }
}
const clearAll = () => commit({ zones: [], reg: [], areas: [], other: [] })

// ---- what is ticked, in words, each with a ✕ ----
const chips = computed(() => {
  const t = ticks.value
  const out = []
  t.zones.forEach(id => out.push({ key: 'z' + id, text: '📍 ' + (examZones.value.find(z => z.id === id)?.name || id), off: () => toggleZone(id) }))
  SERVICE.forEach(s => t.areas.filter(x => x.startsWith(s.id + ':')).forEach(x => out.push({ key: x, text: s.label + ' · ' + (areasOf(s.id).find(a => a.id === x.slice(s.id.length + 1))?.name || x), off: () => toggleArea(s.id, x.slice(s.id.length + 1)) })))
  t.other.forEach(id => out.push({ key: 'o' + id, text: (props.depts.find(d => d.id === id)?.name || id) + (id === 'REG' && t.reg.length && t.reg.length < regZones.value.length ? ' · ' + t.reg.map(r => regZones.value.find(z => z.id === r)?.name || r).join(', ') : ''), off: () => toggleOther(id) }))
  return out
})
</script>

<template>
  <div class="dp" :class="{ center }">
    <div class="dp-row">
      <label v-if="groupList.length && examZones.length">กลุ่มผู้ป่วย
        <select class="input" v-model="grp"><option value="">ทุกกลุ่ม</option><option v-for="g in groupList" :key="g.id" :value="g.id">{{ g.name }}</option></select>
      </label>
      <label>เลือก
        <select class="input" :value="curKind" @change="kind = $event.target.value">
          <option v-if="hasKind('zone')" value="zone">โซน</option>
          <option v-for="s in SERVICE" :key="s.id" :value="s.id" :disabled="!hasKind(s.id)">{{ s.label }}</option>
          <option v-if="hasKind('other')" value="other">เวชระเบียน / อื่นๆ</option>
        </select>
      </label>
    </div>
    <div class="dp-list">
      <template v-if="curKind === 'zone'">
        <label v-for="z in zoneList" :key="z.id" class="dp-item"><input type="checkbox" :checked="ticks.zones.includes(z.id)" @change="toggleZone(z.id)" /> {{ z.name || z.id }}</label>
        <button v-if="zoneList.length" type="button" class="dp-all" @click="allOf('zone')">เลือกทั้งหมด / ล้าง</button>
        <span v-if="!zoneList.length" class="dp-none">ไม่มีโซนของกลุ่มนี้</span>
      </template>
      <template v-else-if="curKind === 'other'">
        <template v-for="d in otherDepts" :key="d.id">
          <label class="dp-item"><input type="checkbox" :checked="ticks.other.includes(d.id)" @change="toggleOther(d.id)" /> {{ d.icon }} {{ d.name }}</label>
          <template v-if="d.id === 'REG'">
            <label v-for="z in regZones" :key="z.id" class="dp-item sub"><input type="checkbox" :checked="ticks.reg.includes(z.id)" @change="toggleReg(z.id)" /> {{ z.name }} ({{ z.prefix }})</label>
          </template>
        </template>
      </template>
      <template v-else>
        <label v-for="a in areasOf(curKind)" :key="a.id" class="dp-item"><input type="checkbox" :checked="ticks.areas.includes(curKind + ':' + a.id)" @change="toggleArea(curKind, a.id)" /> {{ a.floor ? a.floor + ' · ' : '' }}{{ a.name }}</label>
        <button type="button" class="dp-all" @click="allOf(curKind)">เลือกทั้งหมด / ล้าง</button>
      </template>
    </div>
    <div class="dp-sum">
      <span class="muted small">ที่จอนี้แสดง:</span>
      <span v-if="everything" class="dp-chip all">ทุกอย่าง (ยังไม่ติ๊กอะไร)</span>
      <button v-for="c in chips" :key="c.key" type="button" class="dp-chip" @click="c.off()">{{ c.text }} ✕</button>
      <button v-if="chips.length" type="button" class="dp-all" @click="clearAll">ล้างทั้งหมด (= แสดงทุกอย่าง)</button>
    </div>
  </div>
</template>

<style scoped>
.dp { display: flex; flex-direction: column; gap: 10px; }
.dp.center { align-items: center; text-align: center; }
.dp-row { display: flex; flex-wrap: wrap; gap: 14px; }
.dp-row label { display: flex; flex-direction: column; gap: 4px; font-size: 14px; color: var(--muted); min-width: 140px; flex: 1; }
.dp-list { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px; border-radius: 12px; border: 1px solid var(--line); background: var(--tint); min-height: 44px; align-items: center; }
.dp.center .dp-list { justify-content: center; }
.dp-item { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--line-strong); font-size: 15px; cursor: pointer; }
.dp-item.sub { margin-left: 12px; border-style: dashed; }
.dp-all { font: inherit; font-size: 13px; color: var(--muted); background: transparent; border: 0; cursor: pointer; text-decoration: underline; }
.dp-none { color: var(--muted); font-size: 13px; }
.dp-sum { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.dp.center .dp-sum { justify-content: center; }
.dp-chip { font: inherit; font-size: 14px; padding: 5px 12px; border-radius: 999px; border: 1px solid var(--accent); background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--text); cursor: pointer; }
.dp-chip.all { border-color: var(--line-strong); background: transparent; color: var(--muted); cursor: default; }
</style>
