<script setup>
// Queue numbers by the patient's right (OcmInsCod in the HIS): part of the page กลุ่มผู้ป่วยและสิทธิ์. Its own data (his-ins), saved by the same bar as the page.
import { ref, computed, onMounted } from 'vue'
import { api, staffKey } from '../api.js'
import { notify } from '../toast.js'
import { keepDraft } from '../unsaved.js'

const MODES = [
  ['letter', 'แยกตัวอักษร', 'คิวของสิทธิ์ได้ตัวอักษรของแถว นับแยกเอง เช่น L001 L002'],
  ['reserve', 'เว้นเลขไว้ให้', 'ใช้ตัวอักษรของโซน แต่เว้นทุก N เลขไว้ให้สิทธิ์นี้ เช่น เว้นทุก 5 เลข'],
  ['off', 'ไม่แยก', 'คิวของสิทธิ์ได้เลขของโซนเรียงต่อกันเหมือนทุกคน']
]
const rules = ref([])
const mode = ref('letter')
const rights = ref([]) // the rights in the HIS: { code, name, today }
const stations = ref([])
const zones = ref([])
const letters = ref([])
const err = ref('')
const loaded = ref(false)
const before = ref('')
const now = computed(() => JSON.stringify([mode.value, rules.value]))
const nameOf = (code) => rights.value.find(i => i.code === String(code).trim())?.name || ''
const clash = (l) => !!l && letters.value.includes(String(l).toUpperCase())

function take (r) { rules.value = (r.rules || []).map(x => ({ ...x })); mode.value = r.mode || 'letter'; before.value = now.value; loaded.value = true }
async function load () {
  try {
    const r = await api.hisIns()
    rights.value = r.insurances || []; letters.value = r.zoneLetters || []; err.value = r.error || ''
    take(r)
  } catch (e) { err.value = e.message }
  api.queueRouting().then(r => { zones.value = r.zones.filter(z => z.kind !== 'reg') }).catch(() => {})
  api.hisStations().then(r => { stations.value = r.stations || [] }).catch(() => {}) // without the HIS the saved station codes are still shown
}
async function save () {
  try { take(await api.saveHisIns(rules.value, mode.value)); notify('บันทึกแล้ว ใช้กับการลงทะเบียนครั้งถัดไป'); return true } catch (e) { notify('⚠ ' + e.message); return false }
}
keepDraft({ name: 'เลขคิวตามสิทธิ์', dirty: () => loaded.value && now.value !== before.value, save, discard: load })
onMounted(() => { if (staffKey()) load() })
</script>

<template>
  <section class="glass box">
    <h2>เลขคิวตามสิทธิ์จาก HIS</h2>
    <p class="muted">หน่วยงานที่ผูกโซนไว้แล้ว คิวอยู่ในโซนนั้นเสมอ กติกาตรงนี้ใช้แยกเลขของสิทธิ์ในโซน หรือเลือกโซนให้หน่วยงานที่ยังไม่มีโซน</p>
    <p v-if="err" class="warn">อ่านรายชื่อสิทธิ์จาก HIS ไม่ได้: {{ err }} (ยังพิมพ์รหัสสิทธิ์เองได้)</p>
    <fieldset>
      <legend>วิธีออกเลข</legend>
      <label v-for="m in MODES" :key="m[0]"><input type="radio" v-model="mode" :value="m[0]" /><span><b>{{ m[1] }}</b><small>{{ m[2] }}</small></span></label>
    </fieldset>
    <datalist id="insCodes"><option v-for="i in rights" :key="i.code" :value="i.code">{{ i.name }}</option></datalist>
    <div v-if="rules.length" class="scroll">
      <table>
        <thead><tr><th>หน่วยงาน</th><th>รหัสสิทธิ์</th><th>ชื่อสิทธิ์</th><th>โซน</th><th v-if="mode !== 'off'">ตัวอักษร</th><th v-if="mode === 'reserve'">เว้นทุกกี่เลข</th><th></th></tr></thead>
        <tbody>
          <tr v-for="(r, i) in rules" :key="i">
            <td><select class="input" v-model="r.station" :aria-label="`หน่วยงานของกติกาที่ ${i + 1}`"><option value="">ทุกหน่วยงาน</option><option v-if="r.station && !stations.some(s => s.code === r.station)" :value="r.station">{{ r.station }}</option><option v-for="s in stations" :key="s.code" :value="s.code">{{ s.code }} · {{ s.name }}</option></select></td>
            <td><input class="input code" v-model="r.ins" list="insCodes" placeholder="เช่น 10" maxlength="6" :aria-label="`รหัสสิทธิ์ของกติกาที่ ${i + 1}`" /></td>
            <td class="muted">{{ nameOf(r.ins) || 'ไม่พบชื่อ' }}</td>
            <td><select class="input" v-model="r.zone" :aria-label="`โซนของกติกาที่ ${i + 1}`"><option value="">ทุกโซน</option><option v-for="z in zones" :key="z.id" :value="z.id">{{ z.name }}</option></select></td>
            <td v-if="mode !== 'off'"><input class="input code" v-model="r.letter" maxlength="1" :aria-label="`ตัวอักษรของกติกาที่ ${i + 1}`" @input="r.letter = r.letter.toUpperCase()" /><small v-if="clash(r.letter) && mode === 'letter'" class="warn">ซ้ำกับโซน</small></td>
            <td v-if="mode === 'reserve'"><input v-if="r.letter" class="input code" type="number" min="2" max="50" v-model.number="r.every" :aria-label="`เว้นทุกกี่เลขของกติกาที่ ${i + 1}`" /><span v-else class="muted">ใส่ตัวอักษรก่อน</span></td>
            <td><button type="button" class="btn ghost sm" :aria-label="`ลบกติกาที่ ${i + 1}`" @click="rules.splice(i, 1)">ลบ</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="loaded" class="muted">ยังไม่มีกติกา ทุกสิทธิ์ได้เลขของโซนเหมือนกัน</p>
    <div><button type="button" class="btn sm" @click="rules.push({ station: '', ins: '', letter: '', zone: '', every: 5 })">เพิ่มกติกา</button></div>
  </section>
</template>

<style scoped>
.box { display: flex; flex-direction: column; gap: 14px; }
h2 { margin: 0; font-size: 17px; line-height: 1.4; }
p { margin: 0; max-width: 72ch; font-size: 14.5px; line-height: 1.6; }
.warn { color: var(--danger); }
fieldset { display: grid; gap: 6px; margin: 0; padding: 0; border: 0; } legend { padding: 0; margin-bottom: 6px; font-weight: 600; }
fieldset label { display: flex; gap: 10px; align-items: flex-start; min-height: 40px; cursor: pointer; } fieldset input { width: 18px; height: 18px; margin: 4px 0 0; flex: none; }
small { display: block; font-size: 13.5px; line-height: 1.5; color: var(--muted); } small.warn { color: var(--danger); }
table { width: 100%; border-collapse: collapse; } th { padding: 6px 8px; text-align: left; font-size: 13.5px; font-weight: 600; color: var(--muted); white-space: nowrap; } td { padding: 6px 8px; border-top: 1px solid var(--line); }
td select.input { min-width: 170px; width: 100%; } .code { width: 96px; text-align: center; }
</style>
