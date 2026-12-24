<script setup>
import { computed } from 'vue'
import { LAYOUTS } from '../displayLayouts.js'

const props = defineProps({ layout: { type: String, required: true } })
const shape = computed(() => LAYOUTS.find(l => l.id === props.layout)?.shape || [])
</script>

<template>
  <svg viewBox="0 0 160 90" class="thumb" aria-hidden="true">
    <rect x="0" y="0" width="160" height="90" rx="5" class="screen" />
    <rect x="4" y="3" width="152" height="5" rx="1.5" class="bar" />
    <rect v-for="(r, i) in shape" :key="i" :x="r[1]" :y="r[2]" :width="r[3]" :height="r[4]" rx="2" :class="r[0]" />
    <rect x="4" y="85" width="152" height="2.5" rx="1" class="bar" />
  </svg>
</template>

<style scoped>
.thumb { width: 100%; display: block; }
.screen { fill: #0b1220; stroke: var(--line-strong); }
.bar { fill: rgba(255,255,255,.18); }
.spot { fill: color-mix(in srgb, var(--accent) 55%, transparent); }
.video { fill: rgba(167,139,250,.5); }
.list { fill: rgba(255,255,255,.22); }
.room { fill: rgba(52,211,153,.4); }
</style>
