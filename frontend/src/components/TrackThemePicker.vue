<script setup>
// The admin sets how the patients' queue-tracking page looks and what it shows: one look for every patient of this hospital (the hospital's /track page and
// the online site). Everything is edited as a DRAFT: only the preview (the phone on the right) changes. Nothing reaches the patients until "ส่งออกจริง"
// is pressed, which saves it all in one go (the online site gets it with the next sending of today's visits, a few seconds).
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { api } from '../api.js'
import { TRACK_THEMES, TRACK_STYLES, TRACK_SHOW, TRACK_BLOCKS, DEFAULT_ORDER, DEFAULT_ITEMS, orderOf, showOf } from '../trackTheme.js'

const clone = (x) => JSON.parse(JSON.stringify(x))
const blank = () => ({ theme: 'light', style: 'clean', voiceRate: 1, show: {}, order: [...DEFAULT_ORDER], items: clone(DEFAULT_ITEMS) })
const saved = ref(blank()) // what the patients see now
const draft = ref(blank()) // what is being edited (shown in the preview)
const rates = ref([0.8, 0.9, 1, 1.15, 1.3, 1.45])
const loaded = ref(false)
const busy = ref(false)
const msg = ref('')
const SECS = [{ id: 'look', label: '📱 รูปแบบและสี' }, { id: 'show', label: '☑ สิ่งที่แสดง' }, { id: 'items', label: '😊 ความพึงพอใจ' }, { id: 'order', label: '↕ ลำดับบล็อก' }, { id: 'voice', label: '🔊 เสียงพูด' }]
const sec = ref('look') // which part of the look is being edited (the preview on the right always shows all of it)
const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(saved.value))
const on = (id) => showOf(draft.value.show, id)
const setShow = (id, v) => { draft.value.show = { ...draft.value.show, [id]: v } }
const rateName = (r) => (r < 1 ? `ช้า ×${r}` : r === 1 ? 'ปกติ ×1' : `เร็ว ×${r}`)

function take (r) {
  const s = { theme: r.theme || 'light', style: r.style || 'clean', voiceRate: r.voiceRate || 1, show: r.show || {}, order: orderOf(r.order), items: Array.isArray(r.items) ? r.items : clone(DEFAULT_ITEMS) }
  saved.value = clone(s); draft.value = clone(s)
}
onMounted(async () => {
  try { const r = await api.trackTheme(); if (r.voiceRates?.length) rates.value = r.voiceRates; take(r); loaded.value = true } catch (e) { msg.value = '⚠ ' + e.message }
  window.addEventListener('beforeunload', warn)
})
onBeforeUnmount(() => window.removeEventListener('beforeunload', warn))
function warn (e) { if (dirty.value) { e.preventDefault(); e.returnValue = '' } } // closing the page with a draft that was not sent out

async function publish () {
  if (!dirty.value || busy.value) return
  busy.value = true; msg.value = ''
  try {
    const d = draft.value
    take(await api.saveTrackAll({ theme: d.theme, style: d.style, voiceRate: d.voiceRate, show: d.show, order: d.order, items: d.items }))
    msg.value = '✔ ส่งออกแล้ว คนไข้จะเห็นแบบนี้ (หน้าออนไลน์เปลี่ยนภายในไม่กี่วินาที)'
  } catch (e) { msg.value = '⚠ ส่งออกไม่สำเร็จ: ' + e.message } finally { busy.value = false }
}
function discard () { draft.value = clone(saved.value); msg.value = 'ยกเลิกการแก้ไขแล้ว กลับเป็นแบบที่คนไข้เห็นอยู่' }

// ---- the order of the blocks: drag a row (or a block of the preview) to a new place; ▲▼ for a touch screen. A block stays in its own part (inside the ticket card / below it)
const blockOf = (id) => TRACK_BLOCKS.find(b => b.id === id)
const dragging = ref('')
const dragOver = ref('')
function move (id, toId) {
  if (!id || !toId || id === toId || blockOf(id).group !== blockOf(toId).group) return
  const list = draft.value.order.filter(x => x !== id)
  const at = list.indexOf(toId)
  const from = draft.value.order.indexOf(id)
  const to = draft.value.order.indexOf(toId)
  list.splice(from < to ? at + 1 : at, 0, id) // dragged down: after the target; up: before it
  draft.value.order = list
}
function step (id, dir) {
  const group = draft.value.order.filter(x => blockOf(x).group === blockOf(id).group)
  const i = group.indexOf(id)
  const other = group[i + dir]
  if (other) move(id, other)
}
const onDrop = (toId) => { move(dragging.value, toId); dragging.value = ''; dragOver.value = '' }
const orderedBlocks = computed(() => draft.value.order.map(id => blockOf(id)))
const cardBlocks = computed(() => orderedBlocks.value.filter(b => b.group === 'card'))
const belowBlocks = computed(() => orderedBlocks.value.filter(b => b.group === 'below'))

// ---- the tick boxes under the stars: switch each on / off, rename, delete, add
const newText = ref('')
const addItem = () => {
  const text = newText.value.trim().slice(0, 40)
  if (!text || draft.value.items.length >= 12) return
  draft.value.items = [...draft.value.items, { id: 'x' + Math.random().toString(36).slice(2, 8), text, on: true }]
  newText.value = ''
}
const delItem = (id) => { draft.value.items = draft.value.items.filter(x => x.id !== id) }
const resetItems = () => { draft.value.items = clone(DEFAULT_ITEMS) }
const itemsOn = computed(() => draft.value.items.filter(x => x.on))

// the colours of the preview follow the draft
const themeVars = computed(() => { const t = TRACK_THEMES.find(x => x.id === draft.value.theme) || TRACK_THEMES[0]; return t.own ? t.vars : t.vars.light })

let sample = null
function listen (r) { // a sample at that speed, in the page's own female voice
  try { sample?.pause(); sample = new Audio(`${import.meta.env.BASE_URL}voice-track/near1.mp3`); sample.preservesPitch = true; sample.defaultPlaybackRate = r; sample.playbackRate = r; sample.play().catch(() => {}) } catch { /* no sound */ }
}
const pickRate = (r) => { listen(r); draft.value.voiceRate = r }
</script>

<template>
  <section class="glass block">
    <div class="bar" :class="{ dirty }" role="status">
      <span v-if="dirty">✏ <b>แก้ไขอยู่ (ยังไม่ได้ส่งออก)</b> คนไข้ยังเห็นแบบเดิม ดูตัวอย่างโทรศัพท์ทางขวาก่อน แล้วกดส่งออก</span>
      <span v-else-if="loaded">✔ ตรงกับที่คนไข้เห็นอยู่ แก้ได้ที่ด้านล่าง การแก้จะแสดงในตัวอย่างก่อน ยังไม่ส่งออกจริง</span>
      <span class="grow"></span>
      <button type="button" class="btn ghost sm" :disabled="!dirty || busy" @click="discard">↩ ยกเลิกการแก้</button>
      <button type="button" class="btn primary" :disabled="!dirty || busy" @click="publish">{{ busy ? 'กำลังส่งออก…' : '📤 ส่งออกจริง' }}</button>
    </div>
    <p v-if="msg" class="small">{{ msg }}</p>

    <div class="layout">
      <div class="controls">
        <nav class="subtabs" role="tablist">
          <button v-for="x in SECS" :key="x.id" type="button" role="tab" :aria-selected="sec === x.id" :class="{ on: sec === x.id }" @click="sec = x.id">{{ x.label }}</button>
        </nav>
        <div v-show="sec === 'look'">
        <div class="section-title">📱 รูปแบบหน้าติดตามคิวของคนไข้</div>
        <p class="muted small">หน้าตาของหน้าติดตามคิวบนมือถือคนไข้ ทั้งหน้าออนไลน์และหน้า /track ในโรงพยาบาล</p>
        <div class="s-list" role="radiogroup" aria-label="รูปแบบหน้าติดตามคิว">
          <button v-for="st in TRACK_STYLES" :key="st.id" type="button" role="radio" :aria-checked="draft.style === st.id" class="s-item" :class="{ on: draft.style === st.id }" @click="draft.style = st.id">
            <span class="s-mock" :class="'m-' + st.id"><i class="m-bar"></i><i class="m-hero"><b>A006</b></i><i class="m-line"></i><i class="m-line short"></i></span>
            <span class="s-txt"><b>{{ st.letter }} · {{ st.name }}</b><small>{{ st.note }}</small></span>
          </button>
        </div>

        <div class="section-title sub">🎨 สีหลักของหน้าติดตามคิว</div>
        <div class="t-list">
          <button v-for="th in TRACK_THEMES" :key="th.id" type="button" class="t-item" :class="{ on: draft.theme === th.id }" @click="draft.theme = th.id">
            <span class="t-sw" :style="{ background: th.swatch[0] }"><i :style="{ background: th.swatch[1] }"></i><i :style="{ background: th.swatch[2] }"></i></span>
            <small>{{ th.name }}</small>
          </button>
        </div>

        </div>
        <div v-show="sec === 'show'">
        <div class="section-title">☑ สิ่งที่แสดงบนหน้าติดตามคิว</div>
        <p class="muted small">ติ๊กเพื่อแสดง เอาติ๊กออกเพื่อซ่อน ตัวอย่างทางขวาเปลี่ยนตามทันที แต่ยังไม่ส่งออกจนกว่าจะกด "ส่งออกจริง"</p>
        <div class="sh-list">
          <label v-for="o in TRACK_SHOW" :key="o.id" class="sh-opt"><input type="checkbox" :checked="on(o.id)" @change="setShow(o.id, $event.target.checked)" /> {{ o.name }}</label>
        </div>

        </div>
        <div v-show="sec === 'items'">
        <div class="section-title">😊 กล่องติ๊กความพึงพอใจ (ต่อจากดาว)</div>
        <p class="muted small">คนไข้ติ๊กข้อที่ตรงกับตัวเองหลังให้ดาว ติ๊กที่นี่เพื่อเปิด/ปิดแต่ละข้อ แก้ข้อความ ลบ หรือเพิ่มข้อเองได้ (ไม่เกิน 12 ข้อ) กล่องนี้จะแสดงเมื่อเปิด "กล่องติ๊กความพึงพอใจ + ข้อเสนอแนะ" ด้านบนด้วย</p>
        <ul class="items">
          <li v-for="it in draft.items" :key="it.id">
            <input type="checkbox" v-model="it.on" :aria-label="'แสดงข้อ ' + it.text" />
            <input class="input" v-model="it.text" maxlength="40" :class="{ off: !it.on }" />
            <button type="button" class="btn ghost sm" title="ลบข้อนี้" @click="delItem(it.id)">🗑</button>
          </li>
        </ul>
        <form class="add" @submit.prevent="addItem">
          <input class="input" v-model="newText" maxlength="40" placeholder="เพิ่มข้อใหม่ เช่น ที่จอดรถสะดวก" :disabled="draft.items.length >= 12" />
          <button class="btn sm" :disabled="!newText.trim() || draft.items.length >= 12">+ เพิ่ม</button>
          <button type="button" class="btn ghost sm" @click="resetItems">คืนค่าเริ่มต้น</button>
        </form>

        </div>
        <div v-show="sec === 'order'">
        <div class="section-title">↕ จัดลำดับบล็อกบนหน้า (ลากเพื่อย้าย)</div>
        <p class="muted small">ลากแถว หรือลากบล็อกในตัวอย่างทางขวา ไปวางตำแหน่งที่ต้องการ (บนมือถือใช้ปุ่ม ▲ ▼) บล็อกย้ายได้ในส่วนเดียวกัน คือ ในใบคิว กับ ใต้ใบคิว</p>
        <div v-for="g in [{ id: 'card', name: 'ในใบคิว (ใต้เลขคิว)', list: cardBlocks }, { id: 'below', name: 'ใต้ใบคิว', list: belowBlocks }]" :key="g.id" class="grp">
          <small class="muted">{{ g.name }}</small>
          <ul class="ord">
            <li v-for="b in g.list" :key="b.id" draggable="true" :class="{ over: dragOver === b.id, drag: dragging === b.id }"
              @dragstart="dragging = b.id" @dragend="dragging = ''; dragOver = ''" @dragover.prevent="dragOver = b.id" @dragleave="dragOver = ''" @drop.prevent="onDrop(b.id)">
              <span class="grip" aria-hidden="true">⠿</span><span class="oname">{{ b.name }}</span>
              <button type="button" class="btn ghost sm" :disabled="g.list[0].id === b.id" aria-label="ขึ้น" @click="step(b.id, -1)">▲</button>
              <button type="button" class="btn ghost sm" :disabled="g.list[g.list.length - 1].id === b.id" aria-label="ลง" @click="step(b.id, 1)">▼</button>
            </li>
          </ul>
        </div>
        <button type="button" class="btn ghost sm" @click="draft.order = [...DEFAULT_ORDER]">คืนลำดับเริ่มต้น</button>

        </div>
        <div v-show="sec === 'voice'">
        <div class="section-title">🔊 ความเร็วเสียงพูดบนมือถือคนไข้</div>
        <p class="muted small">เสียงผู้หญิงที่พูด "ใกล้ถึงคิว" และ "ถึงคิวของคุณแล้ว กรุณาไปที่ …" บนหน้าติดตามคิว (แยกจากเสียงเรียกของจอทีวี) กดเพื่อลองฟัง</p>
        <div class="r-list" role="radiogroup" aria-label="ความเร็วเสียงพูด">
          <button v-for="r in rates" :key="r" type="button" role="radio" :aria-checked="draft.voiceRate === r" class="r-item" :class="{ on: draft.voiceRate === r }" @click="pickRate(r)">{{ rateName(r) }}</button>
        </div>
        </div>
      </div>

      <div class="preview">
        <div class="pv-title">👁 ตัวอย่าง (ยังไม่ส่งออก)</div>
        <div class="sh-phone" :style="themeVars" :data-style="draft.style" aria-label="ตัวอย่างหน้าติดตามคิว">
          <div class="ph-bar">Qdee · ติดตามคิว</div>
          <div class="ph-num"><small>หมายเลขคิว</small><b>A006</b><span v-if="on('ahead')">อีก 3 คิว</span></div>
          <div class="ph-flex">
            <template v-for="id in draft.order" :key="id">
              <div v-if="(id === 'notices' && on('pharmacy')) || (id === 'doctor' && on('doctor')) || (id === 'status' && (on('wait') || on('advice'))) || (id === 'next' && on('next')) || (id === 'steps' && on('steps')) || (id === 'board' && on('board')) || (id === 'rate' && on('rate')) || (id === 'alerts' && on('alerts'))"
                class="pv-blk" :class="{ over: dragOver === id, drag: dragging === id }" draggable="true"
                @dragstart="dragging = id" @dragend="dragging = ''; dragOver = ''" @dragover.prevent="dragOver = id" @dragleave="dragOver = ''" @drop.prevent="onDrop(id)">
                <template v-if="id === 'notices'"><div class="ph-box">⏳ กำลังรอจัดเตรียมยา · ห้องยารับเอกสารแล้ว 10:42 น.</div></template>
                <template v-else-if="id === 'doctor'"><div class="ph-line">👨‍⚕️ แพทย์ที่เลือก: นพ.ตัวอย่าง</div></template>
                <template v-else-if="id === 'status'">
                  <div v-if="on('wait')" class="ph-line"><small>เวลารอโดยประมาณ</small> <b>ประมาณ 12 นาที</b></div>
                  <div v-if="on('advice')" class="ph-box">🚶 ควรเดินไปรอที่ห้องตรวจได้แล้ว</div>
                </template>
                <template v-else-if="id === 'next'"><div class="ph-line">หลังเสร็จที่ห้องตรวจ จะไปต่อที่ <b>💳 การเงิน</b></div></template>
                <template v-else-if="id === 'steps'"><div class="ph-steps"><span class="d on"></span><span class="d cur"></span><span class="d"></span><span class="d"></span></div></template>
                <template v-else-if="id === 'board'"><div class="ph-box">ห้องตรวจ 1 · A004 &nbsp; ห้องตรวจ 2 · A005</div></template>
                <template v-else-if="id === 'rate'">
                  <div class="ph-box">
                    <div>★★★★★ ให้คะแนนการบริการ</div>
                    <template v-if="on('suggest')">
                      <label v-for="it in itemsOn" :key="it.id" class="ph-tick"><span class="bx"></span>{{ it.text }}</label>
                      <div v-if="on('comment')" class="ph-text">✍ พิมพ์ข้อเสนอแนะ…</div>
                    </template>
                  </div>
                </template>
                <template v-else-if="id === 'alerts'"><div class="ph-box">🔔 เปิดแจ้งเตือนเมื่อใกล้ถึงคิว</div></template>
              </div>
            </template>
          </div>
        </div>
        <p class="muted small">ลากบล็อกในตัวอย่างเพื่อย้ายลำดับได้เหมือนกัน</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.block { padding: 16px; margin-bottom: 16px; }
.small { font-size: 13px; margin: 8px 0; }
.t-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 10px; margin-top: 10px; }
.t-item { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 10px 6px; border-radius: 12px; border: 1px solid var(--line); background: var(--tint); color: var(--text); font: inherit; cursor: pointer; }
.t-item small { font-size: 12.5px; text-align: center; line-height: 1.3; }
.t-item.on { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent); }
.t-sw { width: 56px; height: 34px; border-radius: 9px; border: 1px solid var(--line-strong); display: flex; align-items: center; justify-content: center; gap: 5px; }
.t-sw i { width: 12px; height: 12px; border-radius: 50%; }
.sub { margin-top: 22px; }
.subtabs { display: flex; gap: 2px; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 14px; }
.subtabs button { font: inherit; font-size: 14.5px; background: none; border: 0; border-bottom: 3px solid transparent; margin-bottom: -1px; color: var(--muted); padding: 0 12px; min-height: 44px; cursor: pointer; }
.subtabs button:hover { color: var(--text); }
.subtabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.s-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; margin-top: 10px; }
.s-item { display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 14px; border: 1.5px solid var(--line); background: var(--tint); color: var(--text); font: inherit; cursor: pointer; text-align: left; }
.s-item.on { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 40%, transparent); }
.s-txt { display: flex; flex-direction: column; gap: 2px; }
.s-txt b { font-size: 14.5px; } .s-txt small { font-size: 13px; color: var(--muted); line-height: 1.4; }
/* a small picture of each look */
.s-mock { height: 120px; border-radius: 10px; display: flex; flex-direction: column; gap: 6px; padding: 0 0 8px; overflow: hidden; border: 1px solid var(--line); }
.s-mock i { display: block; font-style: normal; }
.m-bar { height: 14px; } .m-line { height: 8px; margin: 0 10px; border-radius: 4px; } .m-line.short { width: 50%; }
.m-hero { margin: 2px 10px; display: grid; place-items: center; height: 54px; }
.m-hero b { font-family: var(--display); font-size: 20px; }
.m-clean { background: #f2f6f8; } .m-clean .m-bar { background: var(--accent); } .m-clean .m-hero { background: #fff; border: 1.5px solid #cfdbe2; border-radius: 8px; color: var(--accent); } .m-clean .m-line { background: #e1eaef; }
.m-cream { background: #f5efe3; } .m-cream .m-bar { background: #f5efe3; border-bottom: 2px solid #13284a; } .m-cream .m-hero { background: #8fd16f; color: #13284a; border-radius: 58% 42% 55% 45% / 52% 46% 54% 48%; width: 62%; margin: 2px auto; } .m-cream .m-line { background: #e6dcc8; }
.m-ticket { background: #ebe6dc; } .m-ticket .m-bar { background: #ebe6dc; border-bottom: 2px solid #22252b; } .m-ticket .m-hero { background: #fffdf7; color: #22252b; border-radius: 6px; border-bottom: 2px dashed #bdb4a3; } .m-ticket .m-hero b { font-family: ui-monospace, Consolas, monospace; } .m-ticket .m-line { background: #ddd5c6; }
.m-band { background: #f6f7f5; } .m-band .m-bar { background: var(--accent); } .m-band .m-hero { margin: -6px 0 2px; height: 60px; background: var(--accent); color: #fff; border-radius: 0 0 16px 16px; } .m-band .m-line { background: #e3e8e3; }
.sh-wrap { display: flex; flex-wrap: wrap; gap: 18px; margin-top: 10px; align-items: flex-start; }
.sh-list { flex: 1 1 280px; display: flex; flex-direction: column; gap: 4px; }
.sh-opt { display: flex; gap: 10px; align-items: center; min-height: 40px; font-size: 14.5px; cursor: pointer; }
.sh-opt input { width: 18px; height: 18px; flex: none; }
.sh-phone { flex: 0 0 270px; max-width: 100%; border: 2px solid var(--line-strong); border-radius: 22px; background: var(--panel-solid, #fff); padding: 0 0 10px; display: flex; flex-direction: column; gap: 6px; overflow: hidden; font-size: 12.5px; }
.ph-bar { background: var(--accent); color: var(--on-accent, #fff); padding: 8px 12px; font-weight: 600; }
.ph-num { text-align: center; padding: 4px 8px; display: flex; flex-direction: column; } .ph-num b { font-size: 34px; letter-spacing: .02em; color: var(--accent); }
.ph-box { margin: 0 10px; padding: 6px 8px; border-radius: 8px; background: var(--tint); border: 1px solid var(--line); }
.ph-line { margin: 0 10px; }
.ph-steps { display: flex; justify-content: space-between; margin: 2px 16px; } .ph-steps .d { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--line-strong); } .ph-steps .d.on { background: var(--accent); border-color: var(--accent); } .ph-steps .d.cur { border-color: var(--accent); }
.r-list { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.r-item { min-height: 44px; padding: 8px 14px; border-radius: 12px; border: 1px solid var(--line); background: var(--tint); color: var(--text); font: inherit; font-size: 14px; cursor: pointer; }
.r-item.on { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent); font-weight: 600; }

.bar { position: sticky; top: 8px; z-index: 5; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 14px; margin-bottom: 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--panel-solid, var(--tint)); box-shadow: 0 4px 14px -8px rgba(0,0,0,.35); }
.bar.dirty { border-color: #f59e0b; background: color-mix(in srgb, #f59e0b 14%, var(--panel-solid, #fff)); }
.bar .grow { flex: 1; }
.layout { display: flex; flex-wrap: wrap; gap: 22px; align-items: flex-start; }
.controls { flex: 1 1 360px; min-width: 0; }
.preview { flex: 0 0 290px; position: sticky; top: 84px; max-width: 100%; }
.pv-title { font-weight: 700; margin-bottom: 6px; }
.ph-flex { display: flex; flex-direction: column; gap: 6px; }
.pv-blk { display: flex; flex-direction: column; gap: 6px; cursor: grab; border-radius: 8px; outline: 2px dashed transparent; outline-offset: 1px; }
.pv-blk:hover { outline-color: color-mix(in srgb, var(--accent) 55%, transparent); }
.pv-blk.over, .ord li.over { outline: 2px solid var(--accent); }
.pv-blk.drag, .ord li.drag { opacity: .45; }
.ph-tick { display: flex; gap: 6px; align-items: center; margin-top: 4px; font-size: 12px; }
.ph-tick .bx { width: 12px; height: 12px; border: 1.5px solid var(--line-strong); border-radius: 3px; flex: none; }
.ph-text { margin-top: 6px; padding: 6px; border: 1px dashed var(--line-strong); border-radius: 6px; color: var(--muted); font-size: 12px; }
.sh-list { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; }
.items { list-style: none; margin: 8px 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.items li { display: flex; gap: 8px; align-items: center; }
.items li > input[type=checkbox] { width: 20px; height: 20px; flex: none; }
.items .input { flex: 1; min-width: 0; }
.items .input.off { opacity: .55; }
.add { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.add .input { flex: 1 1 200px; }
.grp { margin: 8px 0; }
.ord { list-style: none; margin: 4px 0 8px; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.ord li { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; background: var(--tint); cursor: grab; }
.ord .grip { font-size: 18px; color: var(--muted); cursor: grab; }
.ord .oname { flex: 1; font-size: 14.5px; }
</style>
