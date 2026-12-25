<script setup>
// Pick a room name from the recorded words, with search: type a part of the Thai or English name ("แผล", "wound") and pick from what is left.
// Only words from the list can be chosen (free text is not accepted), so the call-out always has a clip for it.
import { ref, computed, nextTick, watch } from 'vue'

const props = defineProps({
  modelValue: { type: String, default: '' },
  words: { type: Array, default: () => [] }, // [{ th, en }]
  placeholder: { type: String, default: 'ค้นหาชื่อห้อง…' },
  label: { type: String, default: 'ชื่อห้อง' }
})
const emit = defineEmits(['update:modelValue'])

const query = ref('')
const open = ref(false)
const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? props.words.filter(w => w.th.toLowerCase().includes(q) || w.en.toLowerCase().includes(q)) : props.words
})
const at = ref(0) // the line the arrow keys are on
const listId = `rws-${Math.random().toString(36).slice(2, 8)}`
watch([query, open], () => { at.value = 0 })
function step (by) { open.value = true; at.value = Math.min(Math.max(at.value + by, 0), shown.value.length - 1); nextTick(() => document.getElementById(`${listId}-${at.value}`)?.scrollIntoView({ block: 'nearest' })) }
const pick = (w) => { emit('update:modelValue', w.th); query.value = ''; open.value = false }
// leaving the box without picking: keep what was chosen before, drop what was typed
const close = () => setTimeout(() => { open.value = false; query.value = '' }, 150)
</script>

<template>
  <div class="rws">
    <input
      class="input"
      role="combobox"
      aria-autocomplete="list"
      :aria-label="label"
      :aria-expanded="open"
      :aria-controls="listId"
      :aria-activedescendant="open && shown.length ? `${listId}-${at}` : undefined"
      :value="open ? query : modelValue"
      :placeholder="modelValue || placeholder"
      autocomplete="off"
      @focus="open = true"
      @input="query = $event.target.value; open = true"
      @blur="close"
      @keydown.down.prevent="step(1)"
      @keydown.up.prevent="step(-1)"
      @keydown.enter.prevent="open && shown[at] && pick(shown[at])"
      @keydown.esc="open = false"
    />
    <ul v-show="open" :id="listId" class="list" role="listbox" :aria-label="label">
      <li v-for="(w, i) in shown" :id="`${listId}-${i}`" :key="w.th" role="option" :aria-selected="w.th === modelValue" :class="{ on: w.th === modelValue, at: i === at }" @mousedown.prevent="pick(w)">{{ w.th }} <small class="muted">{{ w.en }}</small></li>
      <li v-if="!shown.length" class="none">ไม่พบ — ใช้ได้เฉพาะชื่อที่อัดเสียงไว้แล้ว</li>
    </ul>
  </div>
</template>

<style scoped>
.rws { position: relative; min-width: 190px; }
.rws .input { width: 100%; box-sizing: border-box; }
.list { position: absolute; z-index: 30; left: 0; right: 0; top: calc(100% + 4px); margin: 0; padding: 4px; list-style: none; max-height: 260px; overflow: auto; background: var(--panel-solid, #0f1b2d); border: 1px solid var(--line-strong, #345); border-radius: 10px; box-shadow: 0 10px 30px rgba(0, 0, 0, .35); }
.list li { padding: 7px 10px; border-radius: 7px; cursor: pointer; display: flex; justify-content: space-between; gap: 10px; }
.list li:hover, .list li.on { background: color-mix(in srgb, var(--accent) 14%, transparent); }
.list li.at { outline: 2px solid var(--accent); outline-offset: -2px; }
.list .none { cursor: default; color: var(--muted); }
.list small { font-size: 12px; }
</style>
