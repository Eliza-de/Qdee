/*
  Qdee — บัญชีอ่านอย่างเดียวสำหรับต่อ HIS ที่ใช้ฐาน BITHIS ตรงๆ (ไม่มีฐาน Que_lcb / ขั้นตอน Getuid)
  ใช้ได้กับทั้งสองอย่าง: ล็อกอินด้วยบัญชี HIS (HIS_LOGIN_USER_TABLE) และออกคิวอัตโนมัติจากการลงทะเบียน (HIS_QUEUE_*)

  ทำอย่างเดียว: สร้าง login mediq_his_reader แล้วให้สิทธิ์ "อ่าน" เฉพาะอ็อบเจ็กต์ที่ระบบคิวใช้ในฐาน BITHIS
    SELECT   UidMst (รายชื่อผู้ใช้), OcmInf, HscInf, PbsInf, DtlMst, WskInf (ข้อมูลลงทะเบียน/สถานีที่ใช้ออกคิว)
    EXECUTE  GetUserPassword (ฟังก์ชันแปลงรหัสผ่านผู้ใช้ HIS)
  ไม่ให้สิทธิ์เขียน/แก้/ลบ ไม่แตะข้อมูลหรือโครงสร้างเดิมของ HIS   ⚠ รันโดยผู้ดูแลฐานข้อมูล HIS เอง ตรวจก่อนรัน
  หมายเหตุ: ตาราง UidMst มีค่ารหัสผ่านผู้ใช้ (ระบบต้องอ่านเพื่อตรวจรหัส) และ PbsInf มีชื่อผู้ป่วย (ใช้พิมพ์บนบัตรคิวภายในโรงพยาบาลเท่านั้น
  ไม่ส่งออกไปออนไลน์) จึงให้บัญชีนี้ต่อได้เฉพาะจาก Server Q ด้วยไฟร์วอลล์/เครือข่ายภายใน

  รันซ้ำได้ปลอดภัย:
    sqlcmd -S <server HIS> -U <ผู้ดูแล> -b -f 65001 -i 015_create_his_reader_account_BITHIS.sql -v HisReaderPassword="<รหัสผ่านที่เดายาก>"
  จากนั้นใส่ HIS_LOGIN_USER=mediq_his_reader และ HIS_LOGIN_PASSWORD=<รหัสผ่านนั้น> ใน server/.env (ห้ามใส่ในแชทหรือ git)
*/
-- SQLCMD guard: this script needs SQLCMD variables (dollar-parenthesis names). In plain SSMS they are NOT replaced and the script would run in the wrong database.
-- Turn on Query > SQLCMD Mode (or use sqlcmd -v ...). Without it nothing below is executed.
IF N'$(HisReaderPassword)' LIKE N'$' + N'(%'
BEGIN
    RAISERROR(N'STOP: turn on Query > SQLCMD Mode (or run with sqlcmd -v). Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
:on error exit
SET NOCOUNT ON;
GO
IF DB_ID(N'BITHIS') IS NULL
BEGIN
    RAISERROR(N'STOP: database BITHIS not found on this server. Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
USE [master];
GO
IF SUSER_ID(N'mediq_his_reader') IS NULL
BEGIN
    DECLARE @sql nvarchar(max) = N'CREATE LOGIN [mediq_his_reader] WITH PASSWORD = N''' + REPLACE(N'$(HisReaderPassword)', N'''', N'''''') + N''', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF, DEFAULT_DATABASE = [BITHIS];';
    EXEC (@sql);
END
GO
USE [BITHIS];
GO
IF DATABASE_PRINCIPAL_ID(N'mediq_his_reader') IS NULL
    CREATE USER [mediq_his_reader] FOR LOGIN [mediq_his_reader];
GRANT SELECT ON OBJECT::dbo.UidMst TO [mediq_his_reader];
GRANT SELECT ON OBJECT::dbo.OcmInf TO [mediq_his_reader];
GRANT SELECT ON OBJECT::dbo.HscInf TO [mediq_his_reader];
GRANT SELECT ON OBJECT::dbo.PbsInf TO [mediq_his_reader];
GRANT SELECT ON OBJECT::dbo.DtlMst TO [mediq_his_reader];
GRANT SELECT ON OBJECT::dbo.WskInf TO [mediq_his_reader];
-- the list of patient rights (สิทธิ์) for the queue letter by right; only when the table exists
IF OBJECT_ID(N'dbo.InsMst', N'U') IS NOT NULL GRANT SELECT ON OBJECT::dbo.InsMst TO [mediq_his_reader];
GRANT EXECUTE ON OBJECT::dbo.GetUserPassword TO [mediq_his_reader];
-- ใบนำทาง / ใบนำส่งผู้ป่วย: แผนก (เคาน์เตอร์), ชื่อแพทย์, บรรทัด *** ตรวจสุขภาพ / โรคเรื้อรัง / วัคซีน (ที่ใดมี HIS แล้ว ใช้ 022_grant_guide_slip_BITHIS.sql)
IF OBJECT_ID(N'dbo.DepMst') IS NOT NULL GRANT SELECT ON OBJECT::dbo.DepMst TO [mediq_his_reader];
IF OBJECT_ID(N'dbo.DocMst') IS NOT NULL GRANT SELECT ON OBJECT::dbo.DocMst TO [mediq_his_reader];
IF OBJECT_ID(N'dbo.v_DoctorName') IS NOT NULL GRANT SELECT ON OBJECT::dbo.v_DoctorName TO [mediq_his_reader];
IF OBJECT_ID(N'dbo.GPCS_CKU') IS NOT NULL GRANT EXECUTE ON OBJECT::dbo.GPCS_CKU TO [mediq_his_reader];
IF OBJECT_ID(N'dbo.GPCS_CRN') IS NOT NULL GRANT EXECUTE ON OBJECT::dbo.GPCS_CRN TO [mediq_his_reader];
IF OBJECT_ID(N'dbo.GPCS_VAC') IS NOT NULL GRANT EXECUTE ON OBJECT::dbo.GPCS_VAC TO [mediq_his_reader];
GO
PRINT N'เสร็จ: mediq_his_reader อ่านได้เฉพาะ UidMst, OcmInf, HscInf, PbsInf, DtlMst, WskInf และเรียก GetUserPassword (ไม่มีสิทธิ์เขียน)';
GO
