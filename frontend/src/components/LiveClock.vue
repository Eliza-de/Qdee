<script setup>
// The date and the clock of a screen, ticking on their own: only this small piece is redrawn each second, not the whole screen around it.
import { ref, onMounted, onUnmounted } from 'vue'
defineProps({ part: { type: String, default: 'time' } }) // 'time' | 'date' | 'dateEn'
const now = ref(new Date())
let timer = null
onMounted(() => { timer = setInterval(() => (now.value = new Date()), 1000) })
onUnmounted(() => clearInterval(timer))
const OPT = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }
</script>
<template>
  <template v-if="part === 'date'">{{ now.toLocaleDateString('th-TH', OPT) }}</template>
  <template v-else-if="part === 'dateEn'">{{ now.toLocaleDateString('en-GB', OPT) }}</template>
  <template v-else>{{ now.toLocaleTimeString('th-TH') }}</template>
</template>
