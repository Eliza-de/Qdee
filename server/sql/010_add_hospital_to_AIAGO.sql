/*
  เพิ่มโรงพยาบาล/สาขาที่ส่งข้อมูลคิวเข้า AIA-GO (รันหลัง 009)

  สร้างบัญชี SQL ให้สาขานั้น: เรียกได้เฉพาะ MediQ.UpsertPublicQueueVisit และเขียนได้เฉพาะรหัสโรงพยาบาลของตัวเอง
  (อ่านตารางอะไรไม่ได้เลย รวมทั้งของสาขาอื่น)

  ⚠ รันบน SQL Server ของ AIA-GO โดยผู้ดูแลฐานข้อมูล

    sqlcmd -S <AIA-GO server> -E -i 010_add_hospital_to_AIAGO.sql -v AiagoDatabase="AIAGO" HospitalCode="24191" SenderLogin="mediq_send_24191" SenderPassword="<รหัสผ่านที่เดายาก>"

  แล้วที่ server/.env ของโรงพยาบาลนั้นตั้ง AIAGO_SQL_SERVER / AIAGO_SQL_DATABASE / AIAGO_SQL_USER=<SenderLogin> / AIAGO_SQL_PASSWORD และ ONLINE_SYNC_SITE=<HospitalCode>
  หลังรันสคริปต์นี้ ตั้งชื่อที่แสดงให้ผู้ป่วยด้วย 012_set_hospital_AIAGO.sql (ต้องรัน 011 สร้างทะเบียนก่อนหนึ่งครั้ง)
*/
-- SQLCMD guard: this script needs SQLCMD variables (dollar-parenthesis names). In plain SSMS they are NOT replaced and the script would run in the wrong database.
-- Turn on Query > SQLCMD Mode (or use sqlcmd -v ...). Without it nothing below is executed.
IF N'$(AiagoDatabase)' LIKE N'$' + N'(%'
BEGIN
    RAISERROR(N'STOP: turn on Query > SQLCMD Mode (or run with sqlcmd -v). Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
:on error exit
SET NOCOUNT ON;
GO

USE [master];
GO
IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'$(SenderLogin)')
BEGIN
    DECLARE @createLoginSql nvarchar(max) =
        N'CREATE LOGIN [$(SenderLogin)] WITH PASSWORD = N''' + REPLACE(N'$(SenderPassword)', N'''', N'''''') +
        N''', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF, DEFAULT_DATABASE = [$(AiagoDatabase)];';
    EXEC (@createLoginSql);
END
GO
USE [$(AiagoDatabase)];
GO
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'$(SenderLogin)')
    CREATE USER [$(SenderLogin)] FOR LOGIN [$(SenderLogin)];
GRANT EXECUTE ON OBJECT::MediQ.UpsertPublicQueueVisit TO [$(SenderLogin)];

MERGE MediQ.HospitalSender AS t
USING (SELECT CAST(N'$(HospitalCode)' AS varchar(10)) AS HospitalCode, N'$(SenderLogin)' AS SqlLoginName) AS s ON t.HospitalCode = s.HospitalCode
WHEN MATCHED THEN UPDATE SET SqlLoginName = s.SqlLoginName
WHEN NOT MATCHED THEN INSERT (HospitalCode, SqlLoginName) VALUES (s.HospitalCode, s.SqlLoginName);
GO

PRINT N'เสร็จ: เพิ่มสาขา $(HospitalCode) (บัญชี $(SenderLogin)) แล้ว';
GO
