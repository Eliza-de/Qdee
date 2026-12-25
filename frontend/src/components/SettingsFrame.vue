<script setup>
// The frame every settings page sits in: the menu on the left (by work, or by the patient's way), one header, the page's sections, and the bar for unsaved changes.
// The page is found from its address (settingsMenu.js): a page only gives its sections, its own buttons (#actions) and, when the line of the menu is not enough, #lead.
//   effect: 'now' = what is changed here is used at once · 'save' = nothing is used until it is saved
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { me, can } from '../api.js'
import { t } from '../prefs.js'
import { SETTINGS, GROUPS, STOPS, ICONS, allowed, pageOf, nav, openGroup, todo } from '../settingsMenu.js'
import { useDraftBar } from '../unsaved.js'
import { checkSite } from '../settingsHealth.js'
import { toast, clearToast } from '../toast.js'

const props = defineProps({ effect: { type: String, default: '' } })
const route = useRoute()
const here = computed(() => pageOf(route.path))
const pages = computed(() => (me.user ? allowed(can) : []))
const byId = (id) => pages.value.find(p => p.id === id)
const groups = computed(() => GROUPS.map(g => ({ ...g, pages: pages.value.filter(p => p.group === g.id) })).filter(g => g.pages.length))
const stops = computed(() => STOPS.map(s => ({ ...s, pages: s.pages.map(byId).filter(Boolean) })).filter(s => s.pages.length))
const stop = computed(() => stops.value.find(s => s.id === nav.stop) || stops.value[0] || null)
const sum = (list) => list.reduce((n, p) => n + (todo[p.id] || 0), 0)

// the menu follows the page: its group is unfolded, and a stop that has the page is chosen
watch([here, () => nav.by, () => me.user], () => {
  if (!here.value) return
  openGroup.value = here.value.group
  if (nav.by === 'way' && !stop.value?.pages.some(p => p.id === here.value.id)) nav.stop = stops.value.find(s => s.pages.some(p => p.id === here.value.id))?.id || nav.stop
}, { immediate: true })
watch(here, (p) => { if (p) document.title = `${t(p.label)} · Qdee`; small.value = false; clearToast() })
onMounted(() => { if (here.value) document.title = `${t(here.value.label)} · Qdee` })
onUnmounted(() => { if (!pageOf(location.pathname)) document.title = 'Qdee — เจ้าหน้าที่' }) // gone on to a page that is not a setting
watch(() => me.user, (u) => { if (u) checkSite() }, { immediate: true })

// find a page by its name, what it does, or the word people use for it
const q = ref('')
const found = computed(() => { const k = q.value.trim().toLowerCase(); return k ? pages.value.filter(p => [p.label, p.hint, p.find, t(p.label), GROUPS.find(g => g.id === p.group).name].join(' ').toLowerCase().includes(k)) : null })
const small = ref(false) // the menu on a narrow screen: folded until it is asked for

const bar = useDraftBar()
const yes = ref(null)
watch(bar.asking, async (on) => { if (on) { await nextTick(); yes.value?.focus() } })
const saveLabel = computed(() => (bar.changed.value.length === 1 && bar.changed.value[0].saveLabel) || t('บันทึก'))
function undo () { const f = toast.undo; clearToast(); f?.() }
</script>

<template>
  <div class="sframe" :class="{ alone: !pages.length }">
    <button v-if="pages.length" type="button" class="opener" :aria-expanded="small" aria-controls="settings-nav" @click="small = !small">
      <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path :d="ICONS.menu" /></svg><span>{{ t('เมนูตั้งค่า') }}</span><b>{{ here ? t(here.label) : '' }}</b>
    </button>
    <nav v-if="pages.length" id="settings-nav" class="snav" :class="{ open: small }" :aria-label="t('ตั้งค่า')">
      <input v-model="q" class="input find" type="search" :placeholder="t('ค้นหา เช่น แพทย์ พิมพ์ซ้ำ')" :aria-label="t('ค้นหาในตั้งค่า')" @keydown.esc="q = ''" />
      <div class="by" role="group" :aria-label="t('จัดเมนู')">
        <button type="button" :aria-pressed="nav.by === 'work'" @click="nav.by = 'work'">{{ t('ตามงาน') }}</button>
        <button type="button" :aria-pressed="nav.by === 'way'" @click="nav.by = 'way'">{{ t('ตามเส้นทางผู้ป่วย') }}</button>
      </div>

      <template v-if="found">
        <router-link v-for="p in found" :key="p.id" :to="p.path" class="pg flat" @click="q = ''">{{ t(p.label) }}</router-link>
        <p v-if="!found.length" class="none">{{ t('ไม่พบ ลองคำอื่น เช่น ห้อง ยา สิทธิ์') }}</p>
      </template>
      <template v-else-if="nav.by === 'work'">
        <section v-for="g in groups" :key="g.id">
          <button type="button" class="gh" :aria-expanded="openGroup === g.id" @click="openGroup = openGroup === g.id ? '' : g.id">
            <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path :d="ICONS[g.icon]" /></svg>{{ t(g.name) }}
            <span v-if="openGroup !== g.id && sum(g.pages)" class="n" :aria-label="`${t('ต้องจัดการ')} ${sum(g.pages)}`">{{ sum(g.pages) }}</span>
            <svg class="i ar" viewBox="0 0 24 24" aria-hidden="true"><path :d="ICONS.more" /></svg>
          </button>
          <template v-if="openGroup === g.id">
            <router-link v-for="p in g.pages" :key="p.id" :to="p.path" class="pg" :class="{ on: here === p }" :aria-current="here === p ? 'page' : undefined">{{ t(p.label) }}<span v-if="todo[p.id]" class="n" :aria-label="`${t('ต้องจัดการ')} ${todo[p.id]}`">{{ todo[p.id] }}</span></router-link>
          </template>
        </section>
      </template>
      <template v-else-if="stop">
        <p class="at">{{ t('ตั้งค่าที่จุด') }} "{{ t(stop.name) }}"</p>
        <router-link v-for="p in stop.pages" :key="p.id" :to="p.path" class="pg flat" :class="{ on: here === p }" :aria-current="here === p ? 'page' : undefined">{{ t(p.label) }}<span v-if="todo[p.id]" class="n" :aria-label="`${t('ต้องจัดการ')} ${todo[p.id]}`">{{ todo[p.id] }}</span></router-link>
      </template>
    </nav>

    <main class="sbody">
      <nav v-if="nav.by === 'way' && stops.length" class="way" :aria-label="t('เส้นทางผู้ป่วย')">
        <ol>
          <li v-for="s in stops" :key="s.id" :class="{ last: s.id === 'mobile', all: s.id === 'all' }">
            <router-link :to="(s.pages.find(p => here === p) || s.pages[0]).path" :class="{ on: stop?.id === s.id }" :aria-current="stop?.id === s.id ? 'step' : undefined" @click="nav.stop = s.id">
              <span class="st"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path :d="ICONS[s.icon]" /></svg></span>{{ t(s.name) }}
            </router-link>
          </li>
        </ol>
      </nav>

      <header class="shead">
        <div class="stitle">
          <h1>{{ here ? t(here.label) : '' }}</h1>
          <p v-if="$slots.lead || here" class="lead"><slot name="lead">{{ t(here.hint) }}</slot></p>
        </div>
        <div class="sactions">
          <span v-if="props.effect" class="eff" :class="props.effect">{{ props.effect === 'now' ? t('มีผลทันที') : t('มีผลเมื่อกดบันทึก') }}</span>
          <slot name="actions" />
        </div>
      </header>
      <slot />

      <div v-if="bar.dirty.value" class="sbar" role="status">
        <template v-if="bar.asking.value">
          <b>{{ t('ยังไม่ได้บันทึกที่แก้ไว้ จะทำอย่างไรก่อนไปหน้าอื่น') }}</b>
          <span class="grow"></span>
          <button type="button" class="btn" @click="bar.answer('stay')">{{ t('อยู่หน้านี้ต่อ') }}</button>
          <button type="button" class="btn" @click="bar.answer('drop')">{{ t('ทิ้งที่แก้') }}</button>
          <button ref="yes" type="button" class="btn primary" @click="bar.answer('save')">{{ saveLabel }}{{ t('แล้วไปต่อ') }}</button>
        </template>
        <template v-else>
          <span><b>{{ t('ยังไม่บันทึก') }}</b> {{ bar.changed.value.map(p => p.name).join(' · ') }}</span>
          <span class="grow"></span>
          <button type="button" class="btn" :disabled="bar.busy.value" @click="bar.discard()">{{ t('ยกเลิกที่แก้') }}</button>
          <button type="button" class="btn primary" :disabled="bar.busy.value" @click="bar.save()">{{ saveLabel }}</button>
        </template>
      </div>
    </main>

    <div v-if="toast.text" class="stoast" :class="{ bad: toast.bad, up: bar.dirty.value }" :role="toast.bad ? 'alert' : 'status'">
      <span>{{ toast.text }}</span>
      <button v-if="toast.undo" type="button" @click="undo">{{ t('เลิกทำ') }}</button>
      <button v-else-if="toast.bad" type="button" @click="clearToast">{{ t('ปิด') }}</button>
    </div>
  </div>
</template>

<style scoped>
.sframe { display: grid; grid-template-columns: 290px minmax(0, 1fr); align-items: start; }
.sframe.alone { grid-template-columns: minmax(0, 1fr); } /* not signed in: no menu, so the page must not land in the menu's column */
.i { width: 20px; height: 20px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.grow { flex: 1; }

/* the menu */
.snav { position: sticky; top: var(--topbar-h, 65px); height: calc(100vh - var(--topbar-h, 65px)); overflow-y: auto; padding: 16px 12px 24px; background: var(--panel); border-right: 1px solid var(--line); scrollbar-width: thin; }
.find { width: 100%; min-height: 42px; margin-bottom: 10px; }
.by { display: flex; margin-bottom: 12px; border: 1.5px solid var(--line-strong); border-radius: 10px; overflow: hidden; }
.by button { flex: 1 1 auto; min-height: 40px; padding: 0 8px; border: 0; background: none; color: var(--text); font: inherit; font-size: 14px; white-space: nowrap; cursor: pointer; }
.by button + button { border-left: 1.5px solid var(--line-strong); }
.by button:hover { background: var(--tint); }
.by button[aria-pressed="true"] { background: var(--text); color: var(--panel-solid); font-weight: 600; }
.by button:focus-visible { outline-offset: -3px; }
.gh, .pg { display: flex; align-items: center; gap: 10px; width: 100%; padding: 0 10px; border: 0; border-radius: 10px; background: none; color: var(--text); font: inherit; font-size: 15px; line-height: 1.35; text-align: left; text-decoration: none; cursor: pointer; }
.gh { min-height: 46px; font-weight: 600; }
.gh .i:first-child { color: var(--accent); }
.gh .ar { width: 16px; margin-left: auto; transition: transform .18s cubic-bezier(.2, .8, .2, 1); }
.gh .n + .ar { margin-left: 0; }
.gh[aria-expanded="true"] .ar { transform: rotate(90deg); }
.pg { min-height: 42px; padding-left: 40px; }
.pg.flat { padding-left: 12px; min-height: 44px; }
.gh:hover, .pg:hover { background: var(--tint); }
.pg.on { background: var(--accent); color: var(--on-accent); font-weight: 600; }
.n { margin-left: auto; padding: 1px 8px; border-radius: 6px; background: var(--tint); color: var(--danger); font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.pg.on .n { background: var(--panel-solid); }
.at { margin: 4px 0 6px; padding: 0 12px; font-weight: 600; }
.none { margin: 0; padding: 10px 12px; color: var(--muted); font-size: 14px; }
.opener { display: none; }

/* the patient's way */
.way { margin: 0 -28px 20px; padding: 14px 16px 10px; overflow-x: auto; background: var(--panel); border-bottom: 1px solid var(--line); }
.way ol { display: flex; min-width: 900px; margin: 0; padding: 0; list-style: none; }
.way li { flex: 1; position: relative; }
.way li:not(.last):not(.all)::before { content: ''; position: absolute; top: 20px; left: 50%; right: -50%; height: 3px; background: var(--line-strong); }
.way li.all { margin-left: 18px; border-left: 1px solid var(--line-strong); }
.way a { position: relative; display: grid; justify-items: center; gap: 5px; padding: 0 4px 4px; color: var(--text); font-size: 14.5px; line-height: 1.35; text-decoration: none; }
.way .st { display: grid; place-items: center; width: 42px; height: 42px; border: 3px solid var(--line-strong); border-radius: 50%; background: var(--panel-solid); color: var(--muted); }
.way a:hover .st { border-color: var(--accent); }
.way a.on { font-weight: 700; }
.way a.on .st { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }

/* the page */
.sbody { min-width: 0; min-height: calc(100vh - var(--topbar-h, 65px)); display: flex; flex-direction: column; padding: 0 28px 24px; }
.shead { display: flex; flex-wrap: wrap; gap: 10px 24px; align-items: flex-start; justify-content: space-between; margin: 24px 0 20px; }
.way + .shead { margin-top: 4px; }
.stitle { flex: 1 1 380px; min-width: 0; }
h1 { margin: 0; font-size: 25px; line-height: 1.35; }
.lead { margin: 4px 0 0; max-width: 70ch; color: var(--muted); font-size: 15px; line-height: 1.6; }
.sactions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.eff { padding: 7px 12px; border-radius: 8px; background: var(--tint); color: var(--muted); font-size: 14px; font-weight: 600; }
.eff.now { color: var(--ok); }
.sbody > :deep(.glass), .sbody > :deep(details.glass) { margin: 0 0 16px; padding: 18px 20px; border-radius: 14px; }
.sbody > :deep(.warn), .sbody > :deep(.note) { margin: 0 0 16px; }
.sbody :deep(.btn.sm) { padding: 6px 14px; min-height: 38px; font-size: 14px; }
.sbody :deep(.scroll) { overflow-x: auto; }

/* what is not saved yet */
.sbar { position: sticky; bottom: 0; z-index: 12; display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin: auto -28px -24px; padding: 12px 28px; background: var(--panel-solid); border-top: 1.5px solid var(--accent); }

.stoast { position: fixed; left: 50%; bottom: 24px; z-index: 60; display: flex; gap: 14px; align-items: center; max-width: min(560px, calc(100vw - 32px)); padding: 11px 18px; transform: translateX(-50%); border-radius: 10px; background: var(--text); color: var(--panel-solid); box-shadow: 0 8px 22px -8px rgba(0, 0, 0, .45); }
.stoast.up { bottom: 88px; }
.stoast.bad { background: var(--panel-solid); color: var(--danger-text, var(--danger)); border: 1.5px solid var(--danger); }
.stoast button { min-height: 32px; border: 0; background: none; color: inherit; font: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; white-space: nowrap; }

@media (max-width: 1000px) {
  .sframe { grid-template-columns: minmax(0, 1fr); }
  .opener { display: flex; gap: 10px; align-items: center; width: 100%; min-height: 50px; padding: 0 16px; border: 0; border-bottom: 1px solid var(--line); background: var(--panel); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
  .opener b { margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .opener:focus-visible { outline-offset: -3px; }
  .snav { display: none; position: static; height: auto; border-right: 0; border-bottom: 1px solid var(--line); }
  .snav.open { display: block; }
  .sbody { padding: 0 16px 24px; }
  .way, .sbar { margin-left: -16px; margin-right: -16px; }
  .sbar { padding: 12px 16px; }
  .shead { margin-top: 16px; }
}
@media (max-width: 600px) {
  .sbody > :deep(.glass) { padding: 14px; }
  h1 { font-size: 22px; }
  .sbar .grow { display: none; }
  .sbar .btn { flex: 1; }
}
@media (prefers-reduced-motion: reduce) { .gh .ar { transition: none; } }
@media print {
  .snav, .opener, .way, .sactions, .sbar, .stoast { display: none; }
  .sframe { display: block; }
  .sbody { padding: 0; }
}
</style>
