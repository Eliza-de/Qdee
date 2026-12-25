// Unsaved changes, the same on every settings page. A page (or a part of one) says what it holds with keepDraft(); components/SettingsFrame.vue shows one bar for all of
// them ("ยังไม่บันทึก …  ยกเลิกที่แก้  บันทึก") and asks before another page is opened, so nothing typed is lost by a click on the menu.
//   keepDraft({ name, dirty: () => boolean, save: async () => false when it did not work, discard: () => void, saveLabel? })
import { computed, onBeforeUnmount, onMounted, ref, shallowReactive } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { askConfirm } from './confirm.js'

const parts = shallowReactive([])
export function keepDraft (part) {
  parts.push(part)
  onBeforeUnmount(() => { parts.splice(parts.indexOf(part), 1) })
}

export function useDraftBar () {
  const changed = computed(() => parts.filter(p => p.dirty()))
  const dirty = computed(() => changed.value.length > 0)
  const busy = ref(false)
  const asking = ref(false)
  let settle = null
  async function save () {
    if (busy.value) return false
    busy.value = true
    try {
      for (const p of [...changed.value]) if (await p.save() === false) return false
      return !dirty.value
    } finally { busy.value = false }
  }
  const discard = () => { for (const p of [...changed.value]) p.discard() }
  const answer = (a) => { const s = settle; settle = null; asking.value = false; s?.(a) }
  onBeforeRouteLeave(async () => {
    if (!dirty.value) return true
    answer('stay') // another link was clicked while the question was open: the first one is dropped
    asking.value = true
    const a = await new Promise(resolve => { settle = resolve })
    if (a === 'save') return save()
    if (a === 'drop') { discard(); return true }
    return false
  })
  const warn = (e) => { if (dirty.value) { e.preventDefault(); e.returnValue = '' } } // closing or reloading the tab: the browser asks
  onMounted(() => window.addEventListener('beforeunload', warn))
  onBeforeUnmount(() => { window.removeEventListener('beforeunload', warn); answer('stay') })
  return { changed, dirty, busy, asking, save, discard, answer }
}

// The server refused a save because somebody else saved in between (code 'stale'). Nothing was written: the person decides whether to take the newer values.
// -> true when the error was this one (and has been dealt with)
export async function wasStale (e, reload) {
  if (e?.code !== 'stale') return false
  if (await askConfirm('มีคนบันทึกการตั้งค่านี้จากอีกเครื่องไปแล้ว\nระบบยังไม่ได้บันทึกของคุณ เพื่อไม่ให้ทับของใหม่ ถ้าโหลดค่าล่าสุด สิ่งที่คุณแก้ค้างไว้จะหายไป', { ok: 'โหลดค่าล่าสุด', cancel: 'กลับไปดูที่แก้ไว้', danger: true })) await reload()
  return true
}
