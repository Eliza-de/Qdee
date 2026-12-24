-- 026: ให้บัญชีอ่าน HIS (mediq_his_reader) อ่านตารางผลตรวจ Lab ได้ (อ่านอย่างเดียว) และชื่อแพทย์
-- รันใน SSMS บนเซิร์ฟเวอร์ HIS โดยผู้ดูแลฐานข้อมูล (เช่น sa) -- Qdee ไม่รันให้เอง
-- ใช้กับ: สีช่อง Lab (เขียว = ผลออก, แดง = ผลผิดปกติ) และชื่อแพทย์ในรายการคิว
-- อ่านเหมือนที่ฟังก์ชัน Select_LastLabAbnormal_3 อ่าน: ResInf, OspInf, LrfMst (และ OdrInf จากสคริปต์ 025) + UidMst (ชื่อแพทย์)
-- อาการเมื่อยังไม่ได้ให้สิทธิ์: log ของ Qdee ขึ้น "The SELECT permission was denied on the object ..." ช่อง Lab จึงไม่เปลี่ยนเป็นเขียว/แดง
USE BITHIS;
GO
IF USER_ID(N'mediq_his_reader') IS NULL
    PRINT N'ไม่มีผู้ใช้ mediq_his_reader ในฐาน BITHIS: รัน 015_create_his_reader_account_BITHIS.sql ก่อน (หรือแก้ชื่อผู้ใช้ในสคริปต์นี้)';
ELSE
BEGIN
    GRANT SELECT ON dbo.ResInf TO mediq_his_reader;
    GRANT SELECT ON dbo.OspInf TO mediq_his_reader;
    GRANT SELECT ON dbo.LrfMst TO mediq_his_reader;
    GRANT SELECT ON dbo.UidMst TO mediq_his_reader;
    PRINT N'ให้สิทธิ์ SELECT บน ResInf, OspInf, LrfMst, UidMst แก่ mediq_his_reader แล้ว';
END
GO
