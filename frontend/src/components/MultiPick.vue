<script setup>
// A dropdown that lets several things be ticked (the screens show more than one zone / floor / department at once).
// Nothing ticked = "all" (the placeholder is shown).
import { ref, computed, onMounted, onUnmounted } from 'vue'

const props = defineProps({
  options: { type: Array, default: () => [] }, // [{ id, label }]
  modelValue: { type: Array, default: () => [] },
  placeholder: { type: String, default: 'ทั้งหมด' }
})
const emit = defineEmits(['update:modelValue'])

const open = ref(false)
const root = ref(null)
const label = computed(() => {
  const names = props.options.filter(o => props.modelValue.includes(o.id)).map(o => o.label)
  return names.length ? names.join(' · ') : props.placeholder
})
const flip = (id) => emit('update:modelValue', props.modelValue.includes(id) ? props.modelValue.filter(x => x !== id) : [...props.modelValue, id])
const away = (e) => { if (root.value && !root.value.contains(e.target)) open.value = false }
onMounted(() => document.addEventListener('click', away))
onUnmounted(() => document.removeEventListener('click', away))
</script>

<template>
  <div ref="root" class="mp">
    <button type="button" class="input mp-btn" :class="{ none: !modelValue.length }" @click="open = !open">
      <span class="mp-text">{{ label }}</span><span class="mp-caret">▾</span>
    </button>
    <div v-if="open" class="mp-panel">
      <button v-if="modelValue.length" type="button" class="mp-clear" @click="emit('update:modelValue', [])">ล้างที่เลือก ({{ placeholder }})</button>
      <label v-for="o in options" :key="o.id" class="mp-item">
        <input type="checkbox" :checked="modelValue.includes(o.id)" @change="flip(o.id)" /> {{ o.label }}
      </label>
      <p v-if="!options.length" class="mp-none">ไม่มีตัวเลือก</p>
    </div>
  </div>
</template>

<style scoped>
.mp { position: relative; min-width: 180px; }
.mp-btn { display: flex; justify-content: space-between; align-items: center; gap: 10px; width: 100%; text-align: left; cursor: pointer; }
.mp-btn.none .mp-text { color: var(--muted); }
.mp-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mp-caret { color: var(--muted); }
.mp-panel { position: absolute; z-index: 20; left: 0; right: 0; min-width: 220px; margin-top: 4px; padding: 6px; border-radius: 10px; border: 1px solid var(--line-strong); background: var(--panel-solid); box-shadow: 0 8px 24px rgba(0,0,0,.4); max-height: 320px; overflow: auto; display: flex; flex-direction: column; gap: 2px; }
.mp-item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; cursor: pointer; font-size: 15px; }
.mp-item:hover { background: rgba(255,255,255,.06); }
.mp-clear { font: inherit; font-size: 13px; color: var(--muted); background: transparent; border: 0; text-align: left; padding: 6px 8px; cursor: pointer; }
.mp-none { margin: 0; padding: 6px 8px; color: var(--muted); font-size: 13px; }
</style>
