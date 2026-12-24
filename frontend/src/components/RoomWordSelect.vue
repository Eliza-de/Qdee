<script setup>
// Pick a room name from the recorded words, with search: type a part of the Thai or English name ("แผล", "wound") and pick from what is left.
// Only words from the list can be chosen (free text is not accepted), so the call-out always has a clip for it.
import { ref, computed } from 'vue'

const props = defineProps({
  modelValue: { type: String, default: '' },
  words: { type: Array, default: () => [] }, // [{ th, en }]
  placeholder: { type: String, default: 'ค้นหาชื่อห้อง…' }
})
const emit = defineEmits(['update:modelValue'])

const query = ref('')
const open = ref(false)
const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? props.words.filter(w => w.th.toLowerCase().includes(q) || w.en.toLowerCase().includes(q)) : props.words
})
const pick = (w) => { emit('update:modelValue', w.th); query.value = ''; open.value = false }
// leaving the box without picking: keep what was chosen before, drop what was typed
const close = () => setTimeout(() => { open.value = false; query.value = '' }, 150)
</script>

<template>
  <div class="rws">
    <input
      class="input"
      :value="open ? query : modelValue"
      :placeholder="modelValue || placeholder"
      autocomplete="off"
      @focus="open = true"
      @input="query = $event.target.value; open = true"
      @blur="close"
      @keydown.enter.prevent="shown[0] && pick(shown[0])"
      @keydown.esc="open = false"
    />
    <ul v-if="open" class="list">
      <li v-for="w in shown" :key="w.th" :class="{ on: w.th === modelValue }" @mousedown.prevent="pick(w)">{{ w.th }} <small class="muted">{{ w.en }}</small></li>
      <li v-if="!shown.length" class="none">ไม่พบ — ใช้ได้เฉพาะชื่อที่อัดเสียงไว้แล้ว</li>
    </ul>
  </div>
</template>

<style scoped>
.rws { position: relative; min-width: 190px; }
.rws .input { width: 100%; box-sizing: border-box; }
.list { position: absolute; z-index: 30; left: 0; right: 0; top: calc(100% + 4px); margin: 0; padding: 4px; list-style: none; max-height: 260px; overflow: auto; background: var(--panel-solid, #0f1b2d); border: 1px solid var(--line-strong, #345); border-radius: 10px; box-shadow: 0 10px 30px rgba(0, 0, 0, .35); }
.list li { padding: 7px 10px; border-radius: 7px; cursor: pointer; display: flex; justify-content: space-between; gap: 10px; }
.list li:hover, .list li.on { background: rgba(34, 211, 238, .14); }
.list .none { cursor: default; color: var(--muted); }
.list small { font-size: 12px; }
</style>
