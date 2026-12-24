<script setup>
import SettingsFrame from '../components/SettingsFrame.vue'
import { ref, onMounted } from 'vue'
import QRCode from 'qrcode'
import { api, canDept, loadMe, roomLabel, loadRoomNames } from '../api.js'
import { appUrl } from '../config.js'

const depts = ref([])
const qrs = ref({})

const print = () => window.print()
const link = (d, i) => `/staff/${d.id}/${i + 1}`

onMounted(async () => { loadRoomNames();
  await loadMe() // only the departments this sign-in may operate
  depts.value = (await api.departments()).filter(d => canDept(d.id))
  for (const d of depts.value) {
    for (let i = 0; i < d.counters.length; i++) {
      qrs.value[`${d.id}${i}`] = await QRCode.toDataURL(appUrl('staff', link(d, i)), { margin: 1, width: 160 })
    }
  }
})
</script>

<template>
  <SettingsFrame>
    <template #lead>แต่ละห้องมีลิงก์ของตัวเอง เปิดครั้งเดียวแล้ว Bookmark ไว้ หรือพิมพ์ QR ไปติดหน้าห้อง — หน้าจอจะล็อกอยู่ที่ห้องนั้น ไม่ต้องเลือกซ้ำ</template>
    <template #actions>
      <button class="btn" @click="print">🖨 พิมพ์</button>
    </template>

    <section v-for="d in depts" :key="d.id" class="dept glass" :style="{ '--c': d.color }">
      <div class="section-title">{{ d.icon }} {{ d.name }} · {{ d.counters.length }} จุดบริการ</div>
      <div class="rooms">
        <router-link v-for="(c, i) in d.counters" :key="c" :to="link(d, i)" class="room">
          <img v-if="qrs[d.id + i]" :src="qrs[d.id + i]" :alt="'QR ' + c" />
          <b>{{ roomLabel(c) }}</b>
          <span class="mono muted">{{ link(d, i) }}</span>
        </router-link>
      </div>
    </section>
  </SettingsFrame>
</template>

<style scoped>
.dept { padding: 20px; margin-bottom: 16px; border-top: 3px solid var(--c); break-inside: avoid; }
.rooms { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; margin-top: 12px; }
.room { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 12px; border-radius: 12px; background: rgba(255,255,255,.04); text-align: center; color: var(--text); text-decoration: none; }
.room:hover { background: color-mix(in srgb, var(--c) 14%, transparent); }
.room img { width: 120px; height: 120px; border-radius: 8px; background: #fff; }
.room .mono { font-size: 12px; }
@media print {
  .room { background: none; border: 1px solid #999; color: #000; }
}
</style>
