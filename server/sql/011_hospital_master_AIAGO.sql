/*
  ทะเบียนโรงพยาบาล/สาขา (master) ในฐานพัก AIA-GO — รันหลัง 009 และ 010

  ใช้ทำอะไร: หน้าติดตามคิวของผู้ป่วยแสดง "ชื่อโรงพยาบาล" บนการ์ดคิว และมีรายการให้เลือกโรงพยาบาล
  เมื่อผู้ป่วยไม่ได้สแกน QR แต่กดค้นหาเอง (เลือกโรงพยาบาล + กรอกรหัสติดตามบนบัตร)
  เลขคิว (A1, A2) ซ้ำกันข้ามโรงพยาบาลได้ เพราะแยกด้วยรหัสโรงพยาบาลอยู่แล้ว ตารางนี้เก็บแค่ชื่อที่ให้คนอ่าน

  ⚠ รันบน SQL Server ของ AIA-GO โดยผู้ดูแลฐานข้อมูล

    sqlcmd -S <AIA-GO server> -E -i 011_hospital_master_AIAGO.sql -v AiagoDatabase="AIAGO"

  เพิ่ม/แก้ชื่อสาขาทีหลังด้วย 012_set_hospital_AIAGO.sql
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

IF OBJECT_ID(N'MediQ.Hospital', N'U') IS NULL
CREATE TABLE MediQ.Hospital
(
    HospitalCode varchar(10)   NOT NULL CONSTRAINT PK_MediQ_Hospital PRIMARY KEY,
    NameTh       nvarchar(100) NOT NULL,
    NameEn       nvarchar(100) NULL,
    IsActive     bit           NOT NULL CONSTRAINT DF_MediQ_Hospital_IsActive DEFAULT 1,
    SortOrder    int           NOT NULL CONSTRAINT DF_MediQ_Hospital_SortOrder DEFAULT 100,
    AddedAt      datetime2(0)  NOT NULL CONSTRAINT DF_MediQ_Hospital_AddedAt DEFAULT SYSDATETIME()
);
GO

-- สาขาที่ลงทะเบียนส่งข้อมูลไว้แล้ว (010) แต่ยังไม่มีชื่อ: ใส่รหัสเป็นชื่อไปก่อน แล้วแก้ด้วย 012
INSERT INTO MediQ.Hospital (HospitalCode, NameTh)
SELECT s.HospitalCode, N'โรงพยาบาล ' + s.HospitalCode
FROM MediQ.HospitalSender s
WHERE NOT EXISTS (SELECT 1 FROM MediQ.Hospital h WHERE h.HospitalCode = s.HospitalCode);
GO

-- เว็บออนไลน์อ่านได้อย่างเดียว (ไม่มีชื่อผู้ป่วยหรือข้อมูลส่วนตัวในตารางนี้)
IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mediq_online_reader')
    GRANT SELECT ON OBJECT::MediQ.Hospital TO [mediq_online_reader];
GO

PRINT N'เสร็จ: สร้างทะเบียนโรงพยาบาลแล้ว — ตั้งชื่อด้วย 012_set_hospital_AIAGO.sql';
GO
