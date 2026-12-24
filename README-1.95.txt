Qdee รุ่น 1.95  (อัปเดตทับของเดิม)

ติดตั้ง
  1) หยุด Qdee            pm2 stop queue-server
  2) คลาย zip ทับ         Expand-Archive -Path .\Qdee-Update-20261223-V1.95.zip -DestinationPath D:\Qdee-Server -Force
     (zip นี้ไม่มี .env / config.json / data จึงไม่ทับค่าเดิมของเครื่อง)
  3) เริ่มใหม่            pm2 start queue-server   แล้วกด Ctrl+F5 ที่เบราว์เซอร์

สิทธิ์ฐานข้อมูล (ให้ผู้ดูแลฐานข้อมูลรันใน SSMS)
  server\sql_grant_odrinf_his_reader_BITHIS.sql    ให้ mediq_his_reader อ่าน OdrInf (จำเป็นสำหรับป้าย Lab / X-ray / ยา)
  server\sql_drug_check_MediQ.sql                  ฐาน MediQ: ตาราง/โพรซีเดอร์ให้โปรแกรมที่สองยืนยันยา (ใช้เมื่อเปิดข้อ "ให้โปรแกรมอื่นยืนยันผ่าน SQL")

ENV
  server\ENV-add-HIS-orders.txt   บรรทัดที่เพิ่มใน server\.env (ไม่บังคับ ถ้าชื่อใน HIS ตรงค่าเริ่มต้น)

สวิตช์ในหน้าตั้งค่า (ตั้งค่า > แผนกและห้อง > ฟีเจอร์เสริม) แล้วกด "บันทึกและส่งให้ทุกเครื่อง"
  Lab / X-ray ดึงจาก HIS, หมอกดเสร็จให้รอพยาบาลส่งต่อ, ตรวจว่ามียาไหมก่อนไปการเงิน,
  ตรวจยา: ให้ Qdee เช็กใน HIS เอง, หน้าเจ้าหน้าที่: แสดงว่ามี Lab / X-ray / ยา ไหม
  ถ้ายังไม่ได้รัน 024 / ยังไม่มีโปรแกรมที่สอง ให้ปิดข้อ "ให้โปรแกรมอื่นยืนยันผ่าน SQL"

ตรวจว่าทำงาน
  pm2 logs queue-server --lines 200 --nostream | Select-String "his-orders|his-drug"
  ไม่ควรมีบรรทัด "permission was denied" อีก
