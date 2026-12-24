/*
  Qdee — บัญชีอ่านอย่างเดียวสำหรับฐาน SMARTHOSP (Smartregister) เมื่อฐานนี้อยู่คนละเซิร์ฟเวอร์กับ HIS
  ใช้กับ HIS_QUEUE_SMR_SERVER / HIS_QUEUE_SMR_USER / HIS_QUEUE_SMR_PASSWORD ใน server/.env

  ทำอย่างเดียว: สร้าง login mediq_smr_reader แล้วให้สิทธิ์ "อ่าน" ตาราง SMARTHOSP.dbo.wx_lregister (ไม่มีสิทธิ์เขียน/แก้/ลบ ไม่แตะข้อมูลเดิม)
  ⚠ รันบนเซิร์ฟเวอร์ที่มีฐาน SMARTHOSP โดยผู้ดูแลฐานข้อมูล  เปิด Query > SQLCMD Mode และแก้รหัสผ่านที่บรรทัด :setvar ก่อน (ห้ามส่งรหัสผ่านในแชทหรือ git)
  รันซ้ำได้ปลอดภัย (ถ้า login มีอยู่แล้วจะไม่เปลี่ยนรหัสผ่าน)
*/
:setvar SmrReaderPassword "ใส่รหัสผ่านที่เดายากที่นี่"
IF N'$(SmrReaderPassword)' LIKE N'$' + N'(%'
BEGIN
    RAISERROR(N'STOP: turn on Query > SQLCMD Mode. Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
:on error exit
SET NOCOUNT ON;
GO
IF DB_ID(N'SMARTHOSP') IS NULL
BEGIN
    RAISERROR(N'STOP: database SMARTHOSP not found on this server. Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
USE [master];
GO
IF SUSER_ID(N'mediq_smr_reader') IS NULL
BEGIN
    DECLARE @sql nvarchar(max) = N'CREATE LOGIN [mediq_smr_reader] WITH PASSWORD = N''' + REPLACE(N'$(SmrReaderPassword)', N'''', N'''''') + N''', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF, DEFAULT_DATABASE = [SMARTHOSP];';
    EXEC (@sql);
END
GO
USE [SMARTHOSP];
GO
IF DATABASE_PRINCIPAL_ID(N'mediq_smr_reader') IS NULL
    CREATE USER [mediq_smr_reader] FOR LOGIN [mediq_smr_reader];
GRANT SELECT ON OBJECT::dbo.wx_lregister TO [mediq_smr_reader];
GO
PRINT N'เสร็จ: mediq_smr_reader อ่าน SMARTHOSP.dbo.wx_lregister ได้ (อ่านอย่างเดียว) — ใส่ HIS_QUEUE_SMR_USER=mediq_smr_reader และ HIS_QUEUE_SMR_PASSWORD ใน server/.env';
GO
