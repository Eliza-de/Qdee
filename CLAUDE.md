# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Qdee (คิวดี) คือระบบคิวโรงพยาบาลแบบเรียลไทม์ ข้อความที่ผู้ใช้เห็นเป็นภาษาไทยทั้งหมด ส่วนคอมเมนต์ในโค้ดเป็นภาษาอังกฤษ ชื่อเดิม **MediQ** ยังอยู่ในชื่อฐานข้อมูล ไฟล์ และตัวแปร env (`MEDIQ_*`) โดยตั้งใจ ห้ามไล่เปลี่ยน บริบทผู้ใช้และหลักการออกแบบอยู่ใน `PRODUCT.md`

## คำสั่ง

`package.json` ที่รากมีแค่ `npm run dev` แต่ละโฟลเดอร์มีแพ็กเกจของตัวเอง ไม่ใช่ workspaces (ESM ทั้งหมด ไม่มี TypeScript และไม่มี linter)

```bash
# ทั้งระบบด้วยคำสั่งเดียว: ติดตั้งส่วนที่ขาด แล้วเปิด API + เว็บ (scripts/dev.mjs; พอร์ต: env PORT, WEB_PORT)
npm run dev

# หรือแยกทีละส่วน
# API (พอร์ต 3000) — ไม่มี server/.env = โหมดไฟล์ JSON ไม่ต้องมีฐานข้อมูล
cd server && npm install && npm run dev
# เว็บ (พอร์ต 5173, proxy /api /manual /socket.io ไป 3000; เปลี่ยนปลายทางด้วย env API_URL)
cd frontend && npm install && npm run dev

# เทสต์ (node:test) — มีใน server/ และ online/ ส่วน frontend ไม่มีเทสต์
cd server && npm test
node --test test/screening.test.mjs                                   # ไฟล์เดียว
node --test --test-name-pattern="off by default" test/screening.test.mjs   # เคสเดียว

# build เว็บ
cd frontend && npm run build                       # ทุกแอป -> dist/<แอป>/ ให้ server เสิร์ฟ
npm run build -- staff                             # เฉพาะแอปที่แก้
npm run build:standalone -- track                  # -> dist-standalone/<แอป> สำหรับโฮสต์แยก
npm run serve:app -- kiosk 8080

# คลิปเสียงเรียกคิว (อยู่ใน server/data/voice)
cd server && npm run voice -- list | status | build --engine google|azure|folder|espeak
```

โปรแกรมฝั่ง Windows: `kiosk/setup/build-setup.ps1` (C# ผ่าน csc.exe → `kiosk/release/`), `desktop/build-app.ps1` (Electron), `online/make-release.ps1` (ชุดติดตั้งเว็บออนไลน์) ส่วน `online/publish-pages.ps1` **push ขึ้น repo ของ Cloudflare Pages จริง** อย่ารันเพื่อทดสอบ

เข้าระบบครั้งแรกที่ `/staff` ด้วย `admin` / `admin1234` (หรือค่า `STAFF_KEY`) แล้วระบบบังคับเปลี่ยนรหัส

## ส่วนประกอบและการไหลของข้อมูล

```
HIS (BITHIS, อ่านอย่างเดียว) ─poll─▶ server/ ◀─REST + Socket.IO─▶ frontend/ (kiosk, display, staff, printer, patient, dashboard)
                                      │  └─ SQL Server ฐาน MediQ หรือไฟล์ JSON ใน server/data
                                      └─ onlineSync (ทางเดียว) ─▶ online/ + MediQ_Online ─▶ แอป track บนมือถือผู้ป่วย
```

- `server/` อยู่ใน LAN โรงพยาบาล ห้ามเปิดสู่อินเทอร์เน็ต และต้องทำงานได้โดยไม่มีเน็ต (ห้ามใช้ฟอนต์หรือ CDN ภายนอกบนหน้าจอใน LAN)
- `online/` เป็นคนละเซิร์ฟเวอร์และคนละฐานข้อมูล รับข้อมูลอย่างเดียว ไม่มีทางเขียนกลับเข้าโรงพยาบาล
- ช่องทางส่งออกมี 3 แบบ (อธิบายที่หัวไฟล์ `server/src/onlineSync.js`): HTTPS ลงลายเซ็น HMAC, เขียนเข้าฐาน AIA-GO, หรือให้ `aiago-puller/` มาดึง ค่าที่บันทึกจากหน้า `/staff/online-sync` ชนะค่าใน `.env`
- `kiosk/` คือโปรแกรมจุดพิมพ์/ตัวติดตั้ง/agent บนเครื่องลูก `desktop/` คือแอป Electron ที่อัปเดตตัวเองจาก server

### server
- `store.js` คือตรรกะคิวทั้งหมด ทำงาน **ในหน่วยความจำแบบ synchronous** ทุกการเปลี่ยนแปลงเรียก `save()` ซึ่งเพิ่ม `changeVersion`, แจ้ง listener และสั่ง storage เขียนตาม
- `storage/` เขียนตามหลัง (write-behind): `sql.js` เทียบ signature ต่อแถวแล้วส่งเฉพาะส่วนต่าง, `file.js` เขียน JSON โมดูลอื่น (auth, displays, routing, printing, media, onlineSync) ฝากข้อมูลผ่าน `loadArea()` / `register()` ถ้าเพิ่มฟิลด์ที่ต้องเก็บถาวร **ต้องแก้ทั้งคอลัมน์และ signature ใน `sql.js`** ไม่เช่นนั้นโหมด SQL จะไม่บันทึก
- **ห้ามเขียนไฟล์แบบ `*Sync` ในทางที่ทำงานบ่อย** ดิสก์หรือโปรแกรมสแกนไวรัสเคยหน่วงการเขียนไฟล์เดียวถึง 8 วินาที ทำให้เซิร์ฟเวอร์หยุดตอบทุกเครื่อง ใช้ `backgroundFile.js` (เขียนเบื้องหลัง ค่าล่าสุดชนะ ไม่มีไฟล์ครึ่งเดียว) และรอ `done()` ตอนปิดเซิร์ฟเวอร์
- `index.js` รวม REST, Socket.IO, การเสิร์ฟหน้าเว็บ และ timer ต่าง ๆ เส้นทางเจ้าหน้าที่ใช้ `guard(permission, deptOf)`; หลังเปลี่ยนคิวต้องเรียก `broadcast(event, ticket)` **ต้องประกาศ route `/api` ก่อน `app.use('/api', …404)`** ท้ายส่วนเสิร์ฟหน้าเว็บ
- `routing.js` กำหนดว่าห้องไหนเรียกคิวไหนได้ (โซน × กลุ่มผู้ป่วย × พื้นที่บริการ × สถานี HIS) อ่านคอมเมนต์หัวไฟล์ก่อนแก้
- `hisQueue.js` poll ทะเบียน/คำสั่งตรวจจาก HIS แล้วออกคิวเอง ชื่อตารางเปลี่ยนได้ทาง env ห้ามเขียนลง HIS
- `features.js` สวิตช์ของแต่ละสาขา ฟีเจอร์เสริมใหม่ต้องมีสวิตช์ที่นี่ พร้อมค่าเริ่มต้นใน `features` ของ `frontend/src/api.js`
- `/api/embed/*` และ SQL 023–028 คือช่องให้โปรแกรมอื่นเรียกคิว/ยืนยันยา ใช้กติกาเดียวกับหน้าเว็บ

### ตั๋วคิว
หนึ่งการมาตรวจ (visit) = หลาย ticket ที่มี `code` เดียวกัน หนึ่งใบต่อหนึ่งขั้นใน `journey` (`stepIndex`) ขั้นปัจจุบันคือใบที่ `stepIndex` สูงสุด (`visitHeads()`, `stepsOf(code)`) `REG` เป็นคิวแยกที่ไม่นับรวมห้องตรวจ และทุก visit จบที่ `FIN` → `PHA`

### frontend
- แอปละ `apps/<ชื่อ>/index.html` → `src/entries/` → `src/routes/` → `src/views/` ใช้ `start.js` ร่วมกัน ซึ่งต้องอ่าน `config.json` ให้เสร็จก่อนโหลด `api.js` จึงห้าม import `api.js` แบบ static ใน `start.js`
- แอป `track` มีแต่หน้าติดตามคิวสำหรับเว็บออนไลน์ ส่วนใน LAN ใช้แอป `patient`
- สีมาจาก CSS variable + `data-theme` (ธีมที่ผู้ดูแลเลือก) ห้าม hard-code สี

### หน้าตั้งค่า (`/staff/*`)
- **`settingsMenu.js` คือรายการหน้าที่เดียว** ใช้ทั้งเมนูซ้าย ปุ่มตั้งค่าบนแถบบน และหน้าแรก หนึ่งหน้าทำเรื่องเดียว เข้าได้สองทาง: ตามงาน (`GROUPS`) และตามเส้นทางผู้ป่วย (`STOPS`) เพิ่มหน้าใหม่ = เพิ่มใน `SETTINGS` + `routes/staff.js`
- หลายหน้าใช้ view เดียวกันผ่านพารามิเตอร์ `:sec` (เช่น `/staff/routing/zones|rights|dest|voice`) เพื่อเก็บค่าที่กำลังแก้ไว้ตอนสลับหน้า ชิ้นส่วนที่มีร่างของตัวเองจึงต้องซ่อนด้วย `v-show` ห้ามถอดด้วย `v-if`
- **การบันทึกมีสองแบบเท่านั้น** บอกด้วย `<SettingsFrame effect="now|save">`: งานประจำวันมีผลทันทีและเลิกทำได้ (`notify(ข้อความ, undo)` จาก `toast.js`) (รวมจุดออกคิว REG/NRS/SMR ของ HIS) ส่วนการตั้งค่าใช้ `keepDraft({ name, dirty, save, discard })` จาก `unsaved.js` แล้วกรอบจะแสดงแถบบันทึกและถามก่อนออกจากหน้าให้เอง `save` ต้องคืน `false` เมื่อไม่สำเร็จ
- **กันเขียนทับกัน:** `GET /api/routing` ให้ `rev` มาด้วย หน้าที่บันทึกกลับ (`/staff/routing`, `/staff/rooms`) ต้องส่ง `rev` เดิม ถ้ามีคนบันทึกไปก่อนจะได้ 409 `code: 'stale'` ให้จัดการด้วย `wasStale()` การเปิด/ปิดห้องไม่เปลี่ยน `rev`
- ลำดับการเลือกเครื่องพิมพ์อยู่ที่ `printerForHisVia` ใน `server/src/printing.js` หน้า `StaffPrintRules.vue` ต้องเรียงตามลำดับเดียวกัน

## ข้อควรระวัง

- **ข้อมูลส่วนบุคคล:** ทุกอย่างที่ผู้ป่วยหรือเว็บออนไลน์เห็นต้องผ่าน `publicTicket.js` ห้ามมีชื่อ HN หรือเบอร์โทร ฝั่ง `online/` ตรวจทุกฟิลด์และปฏิเสธรูปแบบที่ไม่รู้จัก จึงต้องแก้สองฝั่งพร้อมกันเมื่อเพิ่มฟิลด์
- **ไฟล์ที่ต้องเหมือนกันสองที่:** `roomWords.js` และ `counterEn.js` (server ↔ frontend), `lookupKey.js` (server ↔ online), ค่า key/ค่าเริ่มต้นใน `trackTheme.js` (server ↔ frontend) ถ้าเพิ่มคำใน `roomWords.js` ต้อง build คลิปเสียงใหม่ด้วย
- **เวลา:** วันของคิวใช้เวลาไทย (`TZ_QUEUE`) และฐานข้อมูลเก็บเวลานาฬิกาไทย ไม่ใช่ UTC
- **เทสต์:** ย้ายไปโฟลเดอร์ชั่วคราวและลบ env `MEDIQ_SQL*`/`HIS_*` ก่อน import `store.js` เทสต์ใหม่ต้องทำแบบเดียวกันเพื่อไม่ให้แตะฐานจริง ส่วน `api.test.mjs` เปิดเซิร์ฟเวอร์จริงบนพอร์ตว่าง ใช้ทดสอบสิ่งที่อยู่ใน `index.js` (route, timer)
- **SQL:** `server/sql/NNN_*.sql` เรียงตามเลข ผู้ดูแลฐานข้อมูลรันเองใน SSMS โปรแกรมไม่ migrate ให้ `sql.js` จึงต้องทำงานต่อได้เมื่อคอลัมน์ใหม่ยังไม่มี (ดู `hasRouteColumns`)
- **ออกรุ่น:** เพิ่ม `APP_VERSION` ใน `server/src/version.js` ที่เดียว หน้าที่เปิดค้างจะโหลดใหม่เอง ไฟล์อัปเดตห้ามมี `.env`, `config.json` หรือ `data` ของสาขา
