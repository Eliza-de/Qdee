-- 025: ให้บัญชีอ่าน HIS (mediq_his_reader) อ่านตารางรายการสั่ง OdrInf ได้ (อ่านอย่างเดียว)
-- รันใน SSMS บนเซิร์ฟเวอร์ HIS โดยผู้ดูแลฐานข้อมูล (เช่น sa) -- Qdee ไม่รันให้เอง
-- ใช้กับ: ป้าย Lab / X-ray / ยา, การดึงรายการสั่งจาก HIS, การตรวจว่ามียาไหมอัตโนมัติ
-- อาการเมื่อยังไม่ได้ให้สิทธิ์: log ของ Qdee ขึ้น "The SELECT permission was denied on the object 'OdrInf'"
-- ถ้าใช้ชื่อบัญชีอื่นใน HIS_QUEUE_USER / HIS_LOGIN_USER ให้แก้ชื่อด้านล่างให้ตรง
USE BITHIS;
GO
IF USER_ID(N'mediq_his_reader') IS NULL
    PRINT N'ไม่มีผู้ใช้ mediq_his_reader ในฐาน BITHIS: รัน 015_create_his_reader_account_BITHIS.sql ก่อน (หรือแก้ชื่อผู้ใช้ในสคริปต์นี้)';
ELSE
BEGIN
    GRANT SELECT ON dbo.OdrInf TO mediq_his_reader;
    PRINT N'ให้สิทธิ์ SELECT บน dbo.OdrInf แก่ mediq_his_reader แล้ว';
END
GO
-- ตรวจผล (ควรได้ SELECT = 1):
-- SELECT HAS_PERMS_BY_NAME('BITHIS.dbo.OdrInf','OBJECT','SELECT') AS can_select;  -- รันขณะล็อกอินเป็น mediq_his_reader
