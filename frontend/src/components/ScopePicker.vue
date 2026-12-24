<script setup>
// The same way of choosing as on the staff call page: a patient group, then what kind (zone / cashier / pharmacy / lab / x-ray / medical records), then which
// zone or floor. It edits three values: group (a patient group id), dept (a department id) and zone (a zone or floor id); '' = all.
import { computed, ref, watch } from 'vue'

const props = defineProps({
  group: { type: String, default: '' },
  dept: { type: String, default: '' },
  zone: { type: String, default: '' },
  depts: { type: Array, default: () => [] }, // the departments this user may look at: { id, name }
  routing: { type: Object, default: () => ({ zones: [], groups: [] }) }
})
const emit = defineEmits(['update:group', 'update:dept', 'update:zone', 'change'])

const KINDS = [{ id: 'FIN', label: 'การเงิน' }, { id: 'PHA', label: 'ห้องยา' }, { id: 'LAB', label: 'แล็บ' }, { id: 'XRY', label: 'เอกซเรย์' }, { id: 'REG', label: 'เวชระเบียน' }]
const kind = ref(props.dept || (props.zone ? 'zone' : ''))
watch(() => [props.dept, props.zone], () => { if (props.dept) kind.value = props.dept; else if (props.zone) kind.value = 'zone' })

const groups = computed(() => (props.routing.groups || []).filter(g => g.id))
const has = (id) => props.depts.some(d => d.id === id)
const kinds = computed(() => KINDS.filter(k => has(k.id)))
const examZones = computed(() => (props.routing.zones || []).filter(z => z.kind !== 'reg' && z.id && (!props.group || !z.groups?.length || z.groups.includes(props.group))))
const regZones = computed(() => (props.routing.zones || []).filter(z => z.kind === 'reg'))
const zoneList = computed(() => (kind.value === 'zone' ? examZones.value : kind.value === 'REG' ? regZones.value : []))

const set = (g, d, z) => { emit('update:group', g); emit('update:dept', d); emit('update:zone', z); emit('change') }
function pickGroup (g) {
  // another group: the zone may not belong to it any more
  const keep = props.zone && (props.routing.zones || []).find(z => z.id === props.zone && (!g || !z.groups?.length || z.groups.includes(g) || z.kind === 'reg'))
  set(g, props.dept, keep ? props.zone : '')
}
function pickKind (k) { kind.value = k; set(props.group, k === 'zone' || k === '' ? '' : k, '') }
const pickZone = (z) => set(props.group, kind.value === 'zone' ? '' : props.dept, z)
</script>

<template>
  <div class="sp">
    <label v-if="groups.length">กลุ่มผู้ป่วย
      <select class="input" :value="group" @change="pickGroup($event.target.value)">
        <option value="">ทุกกลุ่ม</option>
        <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
      </select>
    </label>
    <label>เลือก
      <select class="input" :value="kind" @change="pickKind($event.target.value)">
        <option value="">ทุกแผนก</option>
        <option v-if="examZones.length" value="zone">โซน</option>
        <option v-for="k in kinds" :key="k.id" :value="k.id">{{ k.label }}</option>
      </select>
    </label>
    <label v-if="zoneList.length">{{ kind === 'REG' ? 'ชั้น' : 'โซน' }}
      <select class="input" :value="zone" @change="pickZone($event.target.value)">
        <option value="">{{ kind === 'REG' ? 'ทุกชั้น' : 'ทุกโซน' }}</option>
        <option v-for="z in zoneList" :key="z.id" :value="z.id">{{ z.name || z.id }}</option>
      </select>
    </label>
  </div>
</template>

<style scoped>
.sp { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
.sp label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); min-width: 170px; }
</style>
