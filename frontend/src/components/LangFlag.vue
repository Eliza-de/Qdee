<script setup>
// Flags drawn as SVG: Windows has no flag emoji (it shows the letters "TH"). id: 'th' | 'en' | 'both'
defineProps({ id: { type: String, default: 'th' } })
</script>

<template>
  <span class="flags" role="img" :aria-label="id === 'th' ? 'ไทย' : id === 'en' ? 'English' : 'ไทย + English'">
    <svg v-if="id !== 'en'" class="fl" viewBox="0 0 30 20" aria-hidden="true">
      <rect width="30" height="20" fill="#a51931" />
      <rect y="3.33" width="30" height="13.34" fill="#f4f5f8" />
      <rect y="6.67" width="30" height="6.66" fill="#2d2a4a" />
    </svg>
    <svg v-if="id !== 'th'" class="fl" viewBox="0 0 60 40" aria-hidden="true">
      <rect width="60" height="40" fill="#012169" />
      <path d="M0 0L60 40M60 0L0 40" stroke="#fff" stroke-width="8" />
      <path d="M0 0L60 40M60 0L0 40" stroke="#c8102e" stroke-width="3" />
      <path d="M30 0V40M0 20H60" stroke="#fff" stroke-width="13" />
      <path d="M30 0V40M0 20H60" stroke="#c8102e" stroke-width="7" />
    </svg>
  </span>
</template>

<style scoped>
.flags { display: inline-flex; align-items: center; gap: 4px; vertical-align: middle; }
.fl { width: 27px; height: 18px; border-radius: 3px; box-shadow: 0 0 0 1px rgba(0, 0, 0, .25); flex: none; }
</style>
