# ติดตั้งจริง: PM2 + nginx + HTTPS

มี 2 เครื่อง/2 งาน แยกกัน อย่ารวมกัน

| งาน | อยู่ที่ไหน | โปรแกรม | พอร์ต (ภายใน) | เปิดสู่อินเทอร์เน็ต |
|---|---|---|---|---|
| **เว็บติดตามคิวสาธารณะ** | เซิร์ฟเวอร์ออนไลน์ (DMZ/คลาวด์) | `online/` | 3100 | **ใช่** ผ่าน nginx 443 เท่านั้น |
| **เซิร์ฟเวอร์คิวโรงพยาบาล** | ในเครือข่ายโรงพยาบาล | `server/` | 3000 | **ไม่** เปิดเฉพาะภายใน |

เว็บออนไลน์ดึงข้อมูลจากฐาน AIA-GO ด้วยบัญชีอ่านอย่างเดียว (ไม่ต่อเข้าเซิร์ฟเวอร์คิวโรงพยาบาล)

## A. เว็บติดตามคิวสาธารณะ (Ubuntu / Debian)

```bash
# 1) โปรแกรมที่ต้องใช้
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs nginx certbot python3-certbot-nginx
sudo npm i -g pm2

# 2) วางโปรแกรม  (ก๊อปโฟลเดอร์ online/release/MediQ-Online ไปที่ /opt/queue-online)
cd /opt/queue-online && npm ci --omit=dev
cp .env.example .env && nano .env
#    ONLINE_SQL_SERVER / DATABASE / SCHEMA=MediQ / USER=mediq_online_reader / PASSWORD
#    ONLINE_PUBLIC_DIST=/opt/queue-online/track
#    HOST=127.0.0.1        (ให้ nginx เป็นทางเข้าเดียว)
#    TRUST_PROXY=1
#    ONLINE_DEFAULT_HOSPITAL=24191   (ถ้ามีสาขาเดียว)
#    ห้ามตั้ง ALLOW_NUMBER_LOOKUP=true ตอนใช้จริง

# 3) PM2 (ไฟล์ /opt/queue-online/ecosystem.config.cjs ดู deploy/ecosystem.config.cjs ใช้เฉพาะ track-online)
pm2 start ecosystem.config.cjs --only track-online
pm2 save
pm2 startup systemd      # แล้วรันคำสั่งที่มันพิมพ์ให้ 1 ครั้ง เพื่อให้เปิดเองเมื่อรีบูต
pm2 logs track-online    # ต้องเห็น "listening on http://127.0.0.1:3100"
curl http://127.0.0.1:3100/api/health

# 4) HTTPS ด้วย Let's Encrypt (โดเมนต้องชี้ DNS มาที่เครื่องนี้ก่อน และเปิดพอร์ต 80/443)
sudo mkdir -p /var/www/certbot
sudo cp deploy/nginx/online-site.conf /etc/nginx/conf.d/online-site.conf   # แก้ track.example.com เป็นโดเมนจริง
#    ครั้งแรกยังไม่มีใบรับรอง: ให้คอมเมนต์ server 443 ไว้ก่อน หรือขอใบรับรองด้วย
sudo certbot certonly --webroot -w /var/www/certbot -d โดเมนของคุณ
sudo nginx -t && sudo systemctl reload nginx
#    ต่ออายุอัตโนมัติ: certbot ตั้ง timer ให้เอง ตรวจด้วย  sudo certbot renew --dry-run

# 5) ไฟร์วอลล์: เปิดเฉพาะ 80, 443 (และ SSH) ห้ามเปิด 3100
sudo ufw allow 80,443/tcp && sudo ufw allow OpenSSH && sudo ufw enable
#    ขาออกต้องไปถึงเซิร์ฟเวอร์ AIA-GO พอร์ต 1433 ได้
```

ทดสอบ: เปิด `https://โดเมนของคุณ/api/health` ต้องได้ `{"ok":true}` แล้วทดสอบด้วยคิวจริง 1 ใบ

### ถ้าเป็น Windows Server
- ติดตั้ง Node.js 22, `npm i -g pm2 pm2-windows-startup` แล้วรัน `pm2-startup install` (เปิดเองตอนบูต) จากนั้น `pm2 start deploy\ecosystem.config.cjs --only track-online` และ `pm2 save`
- nginx for Windows (nginx.org) แตกที่ `C:\nginx` ใส่ `include` ไฟล์ `online-site.conf` ใน `conf\nginx.conf` แล้วติดตั้งเป็นบริการด้วย NSSM
- ใบรับรอง Let's Encrypt ใช้ **win-acme** (wacs.exe) แล้วแก้พาธ `ssl_certificate` ในไฟล์ conf ให้ตรง
- เปิดไฟร์วอลล์ Windows เฉพาะ 80/443 ขาเข้า

### ทางเลือกใบรับรอง
- **Cloudflare ครอบโดเมน (proxy สีส้ม)**: ใช้ Cloudflare Origin Certificate (อายุ 15 ปี) ใน nginx แล้วตั้ง SSL mode เป็น Full (strict) ไม่ต้องต่ออายุบ่อย และได้ DDoS protection ด้วย
- **Cloudflare Tunnel (ที่ใช้ทดสอบ)**: ไม่ต้องเปิดพอร์ตเลย nginx ไม่จำเป็น เหมาะถ้าเซิร์ฟเวอร์อยู่หลังไฟร์วอลล์ที่เปิดพอร์ตไม่ได้

## B. เซิร์ฟเวอร์คิวโรงพยาบาล (ภายใน) ผ่าน HTTPS

เหตุผลที่ควรใช้ HTTPS ภายใน: บราวเซอร์ให้เล่นเสียงอัตโนมัติ/เต็มจอ/คลิปบอร์ดได้เสถียรกว่า และรหัสผ่านของเจ้าหน้าที่ไม่วิ่งเป็นข้อความธรรมดาในเครือข่าย

```bash
# เหมือนข้อ A แต่:
cd /opt/queue/server && npm ci --omit=dev
#   server/.env  ใส่ MEDIQ_SQL_* ...  และ  TRUST_PROXY=1   (ให้เห็น IP จริงของตู้/เครื่องพิมพ์)
pm2 start /opt/queue/deploy/ecosystem.config.cjs --only queue-server
pm2 save && pm2 startup systemd
```

- ใบรับรองภายใน: ใช้ CA ของโรงพยาบาล หรือสร้างด้วย **mkcert** (`mkcert queue.hospital.local`) แล้วติดตั้ง root CA บนเครื่องตู้/จอ/เจ้าหน้าที่ทุกเครื่องให้เชื่อถือ ใช้ไฟล์ `deploy/nginx/hospital-internal.conf`
- แก้ที่อยู่เซิร์ฟเวอร์ในโปรแกรมเครื่องลูก (Qdee-Setup) เป็น `https://queue.hospital.local` แล้วเปิดเครื่องลูกใหม่
- ถ้าเซิร์ฟเวอร์เป็น Windows: nginx for Windows + win-acme/mkcert เหมือนด้านบน และเซิร์ฟเวอร์ปัจจุบันที่รันด้วย `npm start` ให้ย้ายมาเป็น PM2
- **ห้ามเปิดเซิร์ฟเวอร์นี้สู่อินเทอร์เน็ต**

## E. แบบให้ AIA-GO ดึง (Server Q ไม่ส่งออกเอง)

> **ตั้งค่าจากหน้าเว็บได้:** เข้า `/staff` ด้วยผู้ดูแลระบบ → ตั้งค่า → **🌐 เชื่อมต่อ AIA-GO** เลือกวิธี (ปิด / ส่งเข้าฐาน AIA-GO / ให้ AIA-GO มาดึง) กรอกค่า กดทดสอบ แล้วบันทึก มีผลทันทีโดยไม่ต้องรีสตาร์ท (รหัสผ่านและคีย์เก็บแบบเข้ารหัสใน `server/data/online-sync.json`; เมื่อบันทึกแล้วค่าในหน้านี้ใช้แทน `.env` ทั้งหมด) ขั้นตอนด้านล่างเป็นการตั้งผ่าน `.env` แบบเดิม

```
Server Q ◀──AIA-GO ดึง (ไฟร์วอลล์เปิดเฉพาะ IP)── aiago-puller ──▶ AIA-GO (schema MediQ) ◀──ดึง── เว็บออนไลน์ (online/) ◀── ผู้ป่วย
```

1. **Server Q** ใส่ใน `server/.env` แล้วรีสตาร์ท: `ONLINE_SYNC_SITE=24191`, `ONLINE_FEED_KEY=<สุ่มยาว 24+ ตัว>`, `ONLINE_FEED_ALLOW=<IP ของเครื่องที่รัน aiago-puller>`, `ONLINE_FEED_PORT=3200` (ไม่ต้องตั้ง `ONLINE_SYNC_URL` / `AIAGO_SQL_*`) ไฟร์วอลล์เปิดพอร์ต 3200 ให้เฉพาะ IP นั้น พอร์ตนี้ตอบได้ทางเดียวคือ `GET /api/public-feed` (ไม่มีชื่อ HN เบอร์โทร)
2. **AIA-GO** ให้ผู้ดูแลรันสคริปต์ `server/sql/009`–`012` (ถ้ายังไม่ได้รัน) แล้วที่เครื่องข้าง AIA-GO วางโฟลเดอร์ `aiago-puller/` ตั้ง `.env` (`FEED_URL`, `FEED_KEY`, `HOSPITAL_CODE`, `AIAGO_SQL_*` ใช้ login จากสคริปต์ 010) แล้ว `npm i --omit=dev && pm2 start ecosystem.config.cjs && pm2 save`
3. **เว็บออนไลน์** ตั้งตามหัวข้อ A โดยชี้ `ONLINE_SQL_*` ไปที่ AIA-GO (schema `MediQ`, login `mediq_online_reader`) ไม่ต้องมีฐานข้อมูลของตัวเอง
4. ตรวจ: `GET /api/health` ของ Server Q ต้องเห็น `onlineSync.mode = "feed"`; log ของ puller ต้องขึ้น `pulled N visit(s)`

## C. สิ่งที่ต้องตรวจก่อนเปิดใช้จริง

- [ ] เว็บออนไลน์ใช้ฐาน AIA-GO จริง (ไม่ใช่ `AIAGO_Test`) และสร้างบัญชีส่งของสาขาด้วยสคริปต์ `server/sql/010_add_hospital_to_AIAGO.sql`
- [ ] `server/.env` ฝั่งโรงพยาบาลตั้ง `ONLINE_SYNC_SITE`, `AIAGO_SQL_*` ถูกต้อง แล้วดู `/api/health` → `onlineSync.pending` เป็น 0
- [ ] `appUrls.patient` ใน `config.json` ของตู้และเครื่องพิมพ์ชี้ที่อยู่เว็บออนไลน์จริง
- [ ] ปิด `ALLOW_NUMBER_LOOKUP` และตั้ง `HOST=127.0.0.1`
- [ ] เซิร์ฟเวอร์ออนไลน์เปิดพอร์ตแค่ 80/443 และสำรองฐานข้อมูลตามรอบ
- [ ] `pm2 status` ทั้งสองตัวเป็น online และรีบูตเครื่องทดสอบแล้วขึ้นเอง

## D. หน้าเว็บบน Cloudflare Pages + API แยก (ให้หน้าเว็บเปิดได้แม้เซิร์ฟเวอร์ล่ม)

ถ้าเอาเฉพาะ "หน้าเว็บ" ไปไว้ที่ Cloudflare Pages (ไฟล์ static ล้วน) และให้เซิร์ฟเวอร์เป็น API อย่างเดียว เมื่อเซิร์ฟเวอร์หรือ tunnel ล่ม ผู้ป่วยยังเห็นหน้า Qdee พร้อมข้อความ "ระบบติดตามคิวยังไม่พร้อมใช้งานชั่วคราว" และหน้าลองเชื่อมใหม่เองทุก 15 วินาที แทนที่จะเห็นหน้า error ของ Cloudflare

1. **ชุดหน้าเว็บ** อยู่ที่ `online/release/pages-track/` (สร้างโดย `online/make-release.ps1`) แก้ `config.json` ในนั้นให้ `apiUrl` เป็นที่อยู่ API จริง เช่น `https://queonline-api.smartaspd.com` (ใช้ชื่อชั้นเดียวหลัง smartaspd.com เพื่อให้ใบรับรองฟรีของ Cloudflare ครอบคลุม)
2. **อัปโหลดขึ้น Pages:** Cloudflare → Workers & Pages → โปรเจกต์ → Create deployment → อัปโหลดโฟลเดอร์ `pages-track` (หรือผูก Git ที่มีโฟลเดอร์นี้เป็น output) ไฟล์ `_redirects` ทำให้ลิงก์ `/track/รหัส/รหัสติดตาม` เปิดได้ทุกลิงก์
3. **โดเมนหน้าเว็บ:** ที่ DNS ลบระเบียน `queonline` เดิม (ที่ชี้ไป tunnel) แล้วที่ Pages → Custom domains เพิ่ม `queonline.smartaspd.com`
4. **โดเมน API:** ให้ tunnel (หรือ nginx บนเซิร์ฟเวอร์จริง) รับชื่อ `queonline-api.smartaspd.com` ชี้ไปแอปออนไลน์ (พอร์ต 3100)
5. **ฝั่ง API:** ใน `.env` ของแอปออนไลน์ตั้ง `ONLINE_CORS_ORIGINS=https://queonline.smartaspd.com` (คั่นหลายที่อยู่ด้วยจุลภาค) เพื่ออนุญาตให้หน้าเว็บบน Pages เรียก API และ WebSocket ได้ ที่อยู่อื่นจะถูกเบราว์เซอร์ปฏิเสธ
6. QR บนบัตรชี้ที่ `queonline.smartaspd.com` เหมือนเดิม ไม่ต้องแก้
