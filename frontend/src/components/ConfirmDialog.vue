<script setup>
import { watch, nextTick, ref } from 'vue'
import { confirmState as c, answerConfirm } from '../confirm.js'

const noBtn = ref(null)
const yesBtn = ref(null)
// the safe answer has the focus when the question is a risky one
let from = null // where the focus was: it goes back there when the question is answered
watch(() => c.open, async (o) => {
  if (o) { from = document.activeElement; await nextTick(); (c.danger ? noBtn.value : yesBtn.value)?.focus() } else { await nextTick(); if (from?.isConnected) from.focus(); from = null }
})
function key (e) {
  if (e.key === 'Escape') { e.stopPropagation(); answerConfirm(false) }
  else if (e.key === 'Tab') { // the focus stays inside the dialog
    const a = noBtn.value, b = yesBtn.value
    if (!a || !b) return
    if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus() }
    else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus() }
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="c.open" class="cf-back" @click.self="answerConfirm(false)" @keydown="key">
      <div class="cf-box" role="alertdialog" aria-modal="true" aria-labelledby="cf-head" :aria-describedby="c.note ? 'cf-note' : undefined">
        <div class="cf-icon" :class="{ risky: c.danger }" aria-hidden="true">{{ c.danger ? '!' : '?' }}</div>
        <h2 id="cf-head" class="cf-head">{{ c.head }}</h2>
        <p v-if="c.note" id="cf-note" class="cf-note">{{ c.note }}</p>
        <div class="cf-actions">
          <button ref="noBtn" type="button" class="cf-btn" @click="answerConfirm(false)">{{ c.cancel }}</button>
          <button ref="yesBtn" type="button" class="cf-btn yes" :class="{ risky: c.danger }" @click="answerConfirm(true)">{{ c.ok }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.cf-back { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(8, 12, 20, .55); backdrop-filter: blur(2px); }
.cf-box { width: min(420px, 100%); padding: 22px 22px 18px; border-radius: 16px; background: var(--panel-solid, #fff); color: var(--text, #111); border: 1px solid var(--line-strong, rgba(127,127,127,.35)); box-shadow: 0 18px 48px rgba(0, 0, 0, .4); animation: cf-in .14s ease-out; }
.cf-icon { width: 40px; height: 40px; margin-bottom: 10px; display: grid; place-items: center; border-radius: 50%; font-weight: 800; font-size: 20px; background: var(--accent, #22d3ee); color: var(--on-accent, #04101c); }
.cf-icon.risky { background: var(--danger, #c2261d); color: var(--panel-solid, #fff); }
.cf-head { margin: 0 0 6px; font-size: 18px; line-height: 1.35; font-weight: 700; }
.cf-note { margin: 0; font-size: 14px; line-height: 1.5; color: var(--muted, #667); white-space: pre-line; }
.cf-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
.cf-btn { min-height: 44px; min-width: 96px; padding: 8px 18px; border-radius: 10px; font: inherit; font-size: 15px; cursor: pointer; background: transparent; color: var(--text, #111); border: 1px solid var(--line-strong, rgba(127,127,127,.45)); }
.cf-btn:hover { background: var(--btn-hover, rgba(127,127,127,.14)); }
.cf-btn.yes { font-weight: 700; background: var(--accent, #22d3ee); color: var(--on-accent, #04101c); border-color: transparent; }
.cf-btn.yes.risky { background: var(--danger, #c2261d); color: var(--panel-solid, #fff); }
.cf-btn:focus-visible { outline: 3px solid var(--accent, #22d3ee); outline-offset: 2px; }
@keyframes cf-in { from { opacity: 0; transform: translateY(6px) scale(.98); } to { opacity: 1; transform: none; } }
@media (max-width: 420px) { .cf-actions { flex-direction: column-reverse; } .cf-btn { width: 100%; } }
@media (prefers-reduced-motion: reduce) { .cf-box { animation: none; } }
</style>
