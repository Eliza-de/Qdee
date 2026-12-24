<script setup>
// What a TV screen shows besides its departments: for every department that is shown, the zones / floors it has to choose from.
//   exam rooms (entry departments)  -> the exam zones (A, B, C…)
//   medical records (REG)           -> its floors
//   cashier / pharmacy / lab / x-ray -> their service areas (floors)
// Nothing chosen = everything of that kind. (Patient groups are not asked any more: zones can be combined instead.)
import { computed, ref } from 'vue'
import MultiPick from './MultiPick.vue'

const props = defineProps({
  depts: { type: Array, default: () => [] }, // every department: { id, name, icon, entry }
  routing: { type: Object, default: () => ({ zones: [], groups: [], areas: {} }) },
  selected: { type: Array, default: () => [] }, // department ids chosen for the screen ([] = all)
  zones: { type: Array, default: () => [] },
  areas: { type: Array, default: () => [] }, // "PHA:P1": department:area
  groups: { type: Array, default: () => [] }, // kept only for screens set up with groups earlier
  center: { type: Boolean, default: false }
})
const emit = defineEmits(['update:zones', 'update:areas', 'update:groups'])

const shown = computed(() => (props.selected.length ? props.depts.filter(d => props.selected.includes(d.id)) : props.depts))
const examDepts = computed(() => shown.value.filter(d => d.entry && d.id !== 'REG'))
const examZones = computed(() => (props.routing.zones || []).filter(z => z.kind !== 'reg'))
const regZones = computed(() => (props.routing.zones || []).filter(z => z.kind === 'reg'))
const showReg = computed(() => regZones.value.length > 0 && shown.value.some(d => d.id === 'REG'))
const areaDepts = computed(() => shown.value.filter(d => props.routing.areas?.[d.id]?.length))
const oldGroups = computed(() => (props.routing.groups || []).filter(g => props.groups.includes(g.id)))

// the patient group only narrows the list of zones to choose from (it is not saved with the screen)
const grp = ref('')
const groupList = computed(() => (props.routing.groups || []).filter(g => g.id))
const zoneOpts = computed(() => examZones.value.filter(z => !grp.value || !z.groups?.length || z.groups.includes(grp.value) || props.zones.includes(z.id)).map(z => ({ id: z.id, label: z.name })))
const regOpts = computed(() => regZones.value.map(z => ({ id: z.id, label: z.name + ' (' + z.prefix + ')' })))
// the zones model holds exam zones and medical-records floors together: each picker changes only its own part
const zonesOf = (opts) => props.zones.filter(id => opts.some(o => o.id === id))
const setZones = (opts, next) => emit('update:zones', [...props.zones.filter(id => !opts.some(o => o.id === id)), ...next])
const areaOpts = (d) => (props.routing.areas[d.id] || []).map(a => ({ id: a.id, label: a.name }))
const areasOf = (d) => props.areas.filter(x => x.startsWith(d.id + ':')).map(x => x.slice(d.id.length + 1))
const setAreas = (d, next) => emit('update:areas', [...props.areas.filter(x => !x.startsWith(d.id + ':')), ...next.map(id => d.id + ':' + id)])
const flip = (list, id) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])
const toggleZone = (id) => emit('update:zones', flip(props.zones, id))
const toggleArea = (deptId, areaId) => emit('update:areas', flip(props.areas, `${deptId}:${areaId}`))
const dropGroup = (id) => emit('update:groups', props.groups.filter(x => x !== id))
const nothing = computed(() => !(examDepts.value.length && examZones.value.length) && !showReg.value && !areaDepts.value.length && !oldGroups.value.length)
</script>

<template>
  <div class="df" :class="{ center }">
    <div class="pickers">
      <label v-if="groupList.length && examDepts.length && examZones.length">กลุ่มผู้ป่วย
        <select class="input" v-model="grp"><option value="">ทุกกลุ่ม</option><option v-for="g in groupList" :key="g.id" :value="g.id">{{ g.name }}</option></select>
      </label>
      <label v-if="examDepts.length && examZones.length">โซน <small>(เลือกหลายโซนได้)</small>
        <MultiPick :options="zoneOpts" :model-value="zonesOf(zoneOpts)" placeholder="ทุกโซน" @update:model-value="v => setZones(zoneOpts, v)" />
      </label>
      <label v-if="showReg">ชั้นของลงทะเบียน <small>(เลือกหลายชั้นได้)</small>
        <MultiPick :options="regOpts" :model-value="zonesOf(regOpts)" placeholder="ทุกชั้น" @update:model-value="v => setZones(regOpts, v)" />
      </label>
      <label v-for="d in areaDepts" :key="d.id">ชั้นของ{{ d.name }} <small>(เลือกหลายชั้นได้)</small>
        <MultiPick :options="areaOpts(d)" :model-value="areasOf(d)" placeholder="ทุกชั้น" @update:model-value="v => setAreas(d, v)" />
      </label>
    </div>
    <template v-if="oldGroups.length">
      <div class="lbl">กลุ่มผู้ป่วยที่ตั้งไว้เดิม <small>(ไม่ใช้แล้ว กดเพื่อเอาออก)</small></div>
      <div class="row"><button v-for="g in oldGroups" :key="g.id" class="fchip on" @click="dropGroup(g.id)">{{ g.name }} ✕</button></div>
    </template>
    <p v-if="nothing" class="none">แผนกที่เลือกยังไม่มีโซนหรือชั้นให้เลือก</p>
  </div>
</template>

<style scoped>
.df { display: flex; flex-direction: column; gap: 8px; }
.df.center { align-items: center; text-align: center; }
.pickers { display: flex; flex-wrap: wrap; gap: 14px; }
.pickers label { display: flex; flex-direction: column; gap: 4px; font-size: 14px; color: var(--muted); min-width: 200px; }
.df.center .pickers { justify-content: center; }
.lbl { color: var(--muted); font-size: 14px; margin-top: 4px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; }
.df.center .row { justify-content: center; }
.fchip { font: inherit; font-size: 15px; padding: 7px 14px; border-radius: 999px; border: 1px solid var(--line-strong); background: rgba(255,255,255,.04); color: var(--text); cursor: pointer; }
.fchip.on { background: color-mix(in srgb, var(--accent) 25%, transparent); border-color: var(--accent); }
.none { margin: 0; color: var(--muted); font-size: 13px; }
</style>
