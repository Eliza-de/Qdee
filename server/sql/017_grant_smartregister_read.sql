/*
  Qdee — ให้บัญชี mediq_his_reader "อ่าน" ตารางลงทะเบียนของ Smartregister ได้ (ใช้กับจุดออกคิว SMR)
  ทำอย่างเดียว: GRANT SELECT ON SMARTHOSP.dbo.wx_lregister  (ไม่ให้สิทธิ์เขียน/แก้/ลบ ไม่แตะข้อมูลเดิม)
  รันโดยผู้ดูแลฐานข้อมูล HIS เอง หลังรัน 015 แล้ว (มี login mediq_his_reader)

    sqlcmd -S <server HIS> -U <ผู้ดูแล> -b -f 65001 -i 017_grant_smartregister_read.sql
*/
:on error exit
SET NOCOUNT ON;
GO
IF DB_ID(N'SMARTHOSP') IS NULL OR SUSER_ID(N'mediq_his_reader') IS NULL
BEGIN
    RAISERROR(N'STOP: ไม่พบฐาน SMARTHOSP หรือ login mediq_his_reader (รัน 015 ก่อน) ยังไม่ได้เปลี่ยนอะไร', 16, 1);
    SET NOEXEC ON;
END
GO
USE [SMARTHOSP];
GO
IF DATABASE_PRINCIPAL_ID(N'mediq_his_reader') IS NULL
    CREATE USER [mediq_his_reader] FOR LOGIN [mediq_his_reader];
GRANT SELECT ON OBJECT::dbo.wx_lregister TO [mediq_his_reader];
GO
PRINT N'เสร็จ: mediq_his_reader อ่าน SMARTHOSP.dbo.wx_lregister ได้ (อ่านอย่างเดียว)';
GO
