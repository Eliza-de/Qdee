/*
  เพิ่มหรือแก้ชื่อโรงพยาบาลในทะเบียน (รันหลัง 011) — รันซ้ำได้ ใช้แก้ชื่อ / ปิด-เปิดสาขา

  ⚠ รันบน SQL Server ของ AIA-GO โดยผู้ดูแลฐานข้อมูล

    sqlcmd -S <AIA-GO server> -E -i 012_set_hospital_AIAGO.sql -v AiagoDatabase="AIAGO" HospitalCode="24191" NameTh="โรงพยาบาลตัวอย่าง" NameEn="Example Hospital" IsActive="1"

  หมายเหตุ: ต้องเพิ่มบัญชีส่งของสาขาด้วย 010 ด้วย (ทะเบียนนี้แค่เก็บชื่อที่แสดงให้ผู้ป่วย)
  IsActive = 0 ซ่อนสาขาจากรายการเลือกของผู้ป่วย (ลิงก์ที่มีรหัสสาขายังเปิดได้)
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

USE [$(AiagoDatabase)];
GO

MERGE MediQ.Hospital AS t
USING (SELECT CAST(N'$(HospitalCode)' AS varchar(10)) AS HospitalCode, N'$(NameTh)' AS NameTh, NULLIF(N'$(NameEn)', N'') AS NameEn, CAST($(IsActive) AS bit) AS IsActive) AS s
   ON t.HospitalCode = s.HospitalCode
WHEN MATCHED THEN UPDATE SET NameTh = s.NameTh, NameEn = s.NameEn, IsActive = s.IsActive
WHEN NOT MATCHED THEN INSERT (HospitalCode, NameTh, NameEn, IsActive) VALUES (s.HospitalCode, s.NameTh, s.NameEn, s.IsActive);
GO

SELECT HospitalCode, NameTh, NameEn, IsActive FROM MediQ.Hospital ORDER BY SortOrder, HospitalCode;
GO
