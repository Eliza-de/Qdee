<script setup>
// the frame every settings page sits in: the settings list on the left (wide screens), then one header
// (where you are, the page name, a short explanation, the page's own buttons) and the page's sections, evenly spaced
import { computed, watch, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import { me, can } from '../api.js'
import { t } from '../prefs.js'
import { SETTINGS, STEPS, ICONS, groupSettings, railOpen as open } from '../settingsMenu.js'

const route = useRoute()
const here = computed(() => SETTINGS.find(i => route.path.startsWith(i.path)) || null)
// the rail is icons only (56px); ☰ opens it with the names and it STAYS open (on every settings page) until ☰ is pressed again.
// Only on a narrow screen, where the open list covers the page, does it close by itself (after choosing a page, Esc, or a tap outside)
const narrow = () => window.innerWidth <= 1000
watch(() => route.path, () => { if (narrow()) open.value = false })
const onKey = e => { if (e.key === 'Escape' && narrow()) open.value = false }
onMounted(() => { if (narrow()) open.value = false; window.addEventListener('keydown', onKey) })
onUnmounted(() => window.removeEventListener('keydown', onKey))
const groups = computed(() => groupSettings(me.user ? SETTINGS.filter(i => !i.perm || can(i.perm)) : []))
</script>

<template>
  <div class="sframe" :class="{ pushed: open }">
    <div v-if="groups.length" class="rail">
      <div v-if="open" class="scrim" @click="open = false"></div>
      <nav class="snav" :class="{ open }" :aria-label="t('ตั้งค่า')">
        <button type="button" class="tog" :aria-expanded="open" :aria-label="open ? t('ปิดเมนู') : t('เปิดเมนู')" @click="open = !open">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path :d="ICONS.menu" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <b class="lb">{{ t('ตั้งค่า') }}</b>
        </button>
        <section v-for="g in groups" :key="g.name">
          <h2 v-if="STEPS[g.name]"><span class="stp" aria-hidden="true">{{ STEPS[g.name] }}</span><span class="lb">{{ t(g.name) }}</span></h2>
          <h2 v-else class="lb">{{ t(g.name) }}</h2>
          <hr v-if="!STEPS[g.name]" aria-hidden="true" />
          <router-link v-for="i in g.items" :key="i.path" :to="i.path" :class="{ on: here === i }" :title="t(i.label)">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path :d="ICONS[i.icon]" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
            <span class="lb">{{ t(i.label) }}</span>
          </router-link>
        </section>
      </nav>
    </div>

    <main class="sbody">
      <header class="shead">
        <div class="stitle">
          <p v-if="here" class="crumb">{{ t('ตั้งค่า') }} <span aria-hidden="true">›</span> <template v-if="STEPS[here.group]">{{ t('ขั้นที่') }} {{ STEPS[here.group] }} · </template>{{ t(here.group) }}</p>
          <h1>
            <span v-if="here" class="hico"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path :d="ICONS[here.icon]" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
            {{ here ? t(here.label) : '' }}
          </h1>
          <p v-if="$slots.lead" class="lead"><slot name="lead" /></p>
        </div>
        <div v-if="$slots.actions" class="sactions"><slot name="actions" /></div>
      </header>
      <slot />
    </main>
  </div>
</template>

<style scoped>
.sframe { padding: 24px 20px 64px 80px; transition: padding-left .16s ease-out; }
.sframe.pushed { padding-left: 288px; } /* on wide screens the page makes room for the open list instead of sitting under it */ /* room on the left for the rail, which is pinned to the window's left edge */

/* the settings rail: icons only (56px) so the page gets the width; ☰ opens the names over the page. Every target is 44px for fingers (iPad) */
.rail { position: fixed; top: 64px; left: 8px; width: 56px; z-index: 15; } /* under the top bar (20), so the ⚙ list covers it */
.scrim { display: none; position: fixed; inset: 0; background: rgba(15, 42, 61, .28); z-index: -1; }
@media (max-width: 1000px) { .scrim { display: block; } }
.snav { width: 56px; max-height: calc(100vh - 104px); overflow-x: hidden; overflow-y: auto; display: flex; flex-direction: column; padding: 6px; background: var(--panel); border: 1px solid var(--line); border-radius: 14px; transition: width .16s ease-out; scrollbar-width: none; }
.snav::-webkit-scrollbar { display: none; }
.snav.open { width: 264px; box-shadow: 0 14px 30px rgba(15, 42, 61, .18); }
.lb { display: none; }
.snav.open .lb { display: inline; }
.tog, .snav a { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 44px; padding: 0 11px; border: 0; background: none; border-radius: 10px; color: var(--text); font: inherit; font-size: 14.5px; line-height: 1.3; white-space: nowrap; cursor: pointer; }
.tog svg, .snav a svg { flex: none; color: var(--accent); }
.tog:hover, .snav a:hover { background: var(--tint); }
.snav a.on { background: var(--accent); color: var(--on-accent); font-weight: 600; }
.snav a.on svg { color: var(--on-accent); }
.snav h2 { display: none; margin: 8px 0 2px; padding: 0 11px; font-size: 12px; font-weight: 600; letter-spacing: .04em; color: var(--muted); }
.snav.open h2 { display: block; }
.snav h2:has(.stp) { display: flex; align-items: center; gap: 8px; justify-content: center; margin: 10px 0 4px; padding: 0; }
.snav.open h2:has(.stp) { justify-content: flex-start; padding: 0 11px; }
.stp { flex: none; display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--accent); color: var(--on-accent); font-size: 12px; font-weight: 700; letter-spacing: 0; }
.snav hr { margin: 6px 8px; border: 0; border-top: 1px solid var(--line); }
.snav.open hr { display: none; }
:focus-visible { outline-offset: 2px; }

/* one header for every page */
.shead { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px 24px; flex-wrap: wrap; margin-bottom: 20px; padding-bottom: 18px; border-bottom: 1px solid var(--line); }
.stitle { min-width: 0; flex: 1 1 420px; }
.crumb { margin: 0 0 6px; font-size: 13px; color: var(--muted); }
.crumb span { margin: 0 4px; }
h1 { margin: 0; display: flex; align-items: center; gap: 12px; font-size: 26px; line-height: 1.25; }
.hico { flex: none; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.lead { margin: 10px 0 0; max-width: 72ch; color: var(--muted); font-size: 15px; line-height: 1.6; }
.sactions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }

/* the page's own sections: the same gap and inner space on every page */
.sbody { min-width: 0; } /* fills what the rail leaves: it grows when the list is folded and shrinks when it is open */
.sbody > :deep(.glass), .sbody > :deep(details.glass) { margin: 0 0 16px; padding: 20px; border-radius: 14px; }
.sbody > :deep(.warn), .sbody > :deep(.note) { margin: 0 0 16px; }

@media (max-width: 1000px) { .sframe.pushed { padding-left: 80px; } }
@media (max-width: 600px) {
  .sframe { padding: 16px 12px 48px; }
  .rail { display: none; } /* phones: the ⚙ ตั้งค่า menu at the top does the same job */
  .sbody > :deep(.glass) { padding: 16px; }
  h1 { font-size: 22px; }
}
@media print {
  .rail, .sactions { display: none; }
  .sframe { padding: 0; }
}
</style>
