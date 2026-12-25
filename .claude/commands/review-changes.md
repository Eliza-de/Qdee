# /review-changes — ตรวจงานก่อนสรุปหรือ commit

ใช้หลังเขียนโค้ดเสร็จ ก่อน `/worklog` · ตอบผู้ใช้เป็น**ภาษาไทย** · ไม่ใช้ชื่อ `/review` เพราะชนคำสั่งในตัวของ Claude Code

## 1. ไฟล์ที่เปลี่ยน
```bash
git status --short && git diff --stat HEAD
```
ไฟล์ที่ session นี้ไม่ได้แก้ = แยกออก ไม่ตรวจและไม่ commit ในนามงานนี้

## 2. ตรวจด้วยเครื่อง (main รันเอง ไม่ผ่าน = แก้ก่อนไปต่อ)
```bash
npm run check                                   # กฎของโครงการ
cd server && npm test                           # แตะ server/ (ไม่ต่อฐานจริง)
cd online && npm test                           # แตะ online/
# build ลงโฟลเดอร์ชั่วคราว ไม่ทับ frontend/dist: แอปที่แก้ + ทุกแอปที่จะเปิดดูในข้อ 3 (แอปที่ไม่ได้ build เปิดไม่ได้ แม้แก้แค่ server)
cd frontend && for a in staff display patient kiosk; do APP=$a OUT_DIR="$(cygpath -m <scratchpad>)/dist/$a" node node_modules/vite/bin/vite.js build --logLevel warn & done; wait
```
แก้บั๊กฝั่ง server = เพิ่มเทสต์ที่ล้มกับโค้ดเดิม

## 3. ลองจริง
เซิร์ฟเวอร์ทดสอบแยก ข้อมูลอยู่ในโฟลเดอร์ที่รัน จึงไม่แตะ `server/data` (ตรวจก่อนว่าพอร์ตว่าง `netstat -ano | grep ':3917 '` เครื่องนี้มีโครงการอื่นรันอยู่ด้วย):
```bash
R=$(git rev-parse --show-toplevel); mkdir -p <scratchpad>/run && cd <scratchpad>/run
PORT=3917 QDEE_DEMO_SEED=true FRONTEND_DIST="$(cygpath -m <scratchpad>)/dist" node "$R/server/src/index.js"      # หน้าเว็บจากข้อ 2
```
- **มี `server/.env` = ห้ามใช้วิธีนี้** (โปรแกรมอ่านไฟล์นั้นแล้วต่อฐานจริง) ให้คัดลอก `server/` ไป scratchpad โดยไม่เอา `.env` และ `data`
- ลองบน Chrome เฉพาะ `localhost`/`127.0.0.1` ด้วยบัญชีทดสอบ · ดู error ใน console · ห้ามกดสิ่งที่เปิดหน้าต่างของเบราว์เซอร์ (พิมพ์ · confirm)
- แตะการเรียกคิว = เปิดหน้าเจ้าหน้าที่ จอเรียกคิว และหน้าผู้ป่วยพร้อมกัน ดูว่าเปลี่ยนสด · แตะหน้าตั้งค่า = ลองออกจากหน้าโดยไม่บันทึก และสองแท็บบันทึกทับกัน
- เสร็จแล้วปิดแท็บและเซิร์ฟเวอร์ของตัวเอง

## 4. ให้ agent ตรวจ (ส่งใน message เดียวให้รันขนาน)
| agent | เมื่อไร |
|---|---|
| `code-reviewer` + `compliance-checker` | งานปกติขึ้นไป (งานเล็กหรือแก้แต่เอกสาร main ตรวจเอง) |
| `security-audit` | แตะ `auth.js` · `guard` · `publicTicket.js` · `onlineSync*` · `online/` · `/api/embed` · อัปโหลดไฟล์ |
| `his-integration` | แตะ `hisQueue.js` · `hisLogin.js` · สคริปต์ `*_BITHIS.sql` |
| `performance` | แตะ `store.js` · `broadcast` · `storage/` · timer · หน้าที่เปิดทั้งวัน |

prompt ต้องมี: รายชื่อไฟล์ · คำสั่งผู้ใช้และสิ่งที่ตั้งใจเปลี่ยน · สิ่งที่ทดสอบแล้ว — **ไม่ใส่ข้อสรุปของตัวเองว่าถูก**

## 5. หลังได้ผล
ตรวจข้อ 🔴 ทุกข้อด้วยตัวเองก่อนแก้ (agent ผิดได้) → แก้ → ทำข้อ 2 ซ้ำ และลองจริง (ข้อ 3) ซ้ำเฉพาะส่วนที่แก้ · ข้อ 🟡 ที่ไม่แก้ บอกผู้ใช้พร้อมเหตุผล
