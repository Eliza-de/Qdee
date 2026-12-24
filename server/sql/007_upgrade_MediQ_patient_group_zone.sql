/*
  MediQ — กลุ่มผู้ป่วย (ประกันสังคม / เงินสด / ปกส.) และโซน (A / B / C) สำหรับแยกช่องการเงิน/ห้องยา

  ทำสองอย่าง ไม่ลบหรือแก้ข้อมูลเดิม:
    1) เพิ่มคอลัมน์ PatientGroupCode, ZoneCode (ว่างได้) ในตาราง QueueVisit ของฐาน MediQ
       — คิวเดิมที่ไม่มีกลุ่ม/โซนยังใช้ได้ตามเดิม
    2) สร้างตาราง QueueRoutingSetting เก็บรายการกลุ่ม โซน กลุ่มช่อง/ชั้น และตารางปลายทาง (โซน x กลุ่ม -> กลุ่มช่อง)
    3) เลขคิวนับแยกตามโซน (เช่น A001 ของโซน A ใช้ร่วมกันหลายแผนก) จึงเก็บตัวนับในชื่อ '#A' ได้
       ต้องปลด FK ระหว่าง QueueNumberCounter กับ Department (ตัวนับของโซนไม่ใช่รหัสแผนก)
  รันซ้ำได้ปลอดภัย:  เปิดใน SSMS แล้วกด Execute หรือ sqlcmd -S NUTZAA -U <ผู้ดูแล> -i 007_upgrade_MediQ_patient_group_zone.sql
  หลังรันแล้วให้รีสตาร์ต server (ก่อนรัน server ยังทำงานได้ แต่กลุ่ม/โซนจะอยู่ในหน่วยความจำ/ไฟล์ JSON เท่านั้น)
*/
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
USE [MediQ];
GO
IF COL_LENGTH(N'dbo.QueueVisit', N'PatientGroupCode') IS NULL
    ALTER TABLE dbo.QueueVisit ADD PatientGroupCode varchar(5) COLLATE Thai_CI_AI_KS_WS NULL;   -- SSO / CSH / PKS (ตั้งค่าได้ที่หน้า "กลุ่มและโซน")
GO
IF COL_LENGTH(N'dbo.QueueVisit', N'ZoneCode') IS NULL
    ALTER TABLE dbo.QueueVisit ADD ZoneCode varchar(5) COLLATE Thai_CI_AI_KS_WS NULL;           -- A / B / C
GO
IF OBJECT_ID(N'dbo.QueueRoutingSetting', N'U') IS NULL
CREATE TABLE dbo.QueueRoutingSetting
(
    SettingCode   varchar(20)    COLLATE Thai_CI_AI_KS_WS NOT NULL,                  -- 'routing'
    SettingJson   nvarchar(max)  COLLATE Thai_CI_AI_KS_WS NOT NULL,                  -- { groups, zones, departmentZone, areas, map }
    UpdatedAt     datetime2(3)   NOT NULL CONSTRAINT DF_QueueRoutingSetting_UpdatedAt DEFAULT SYSDATETIME(),
    CONSTRAINT PK_QueueRoutingSetting PRIMARY KEY (SettingCode)
);
GO
DECLARE @fk sysname = (SELECT TOP 1 name FROM sys.foreign_keys WHERE parent_object_id = OBJECT_ID(N'dbo.QueueNumberCounter'));
IF @fk IS NOT NULL EXEC (N'ALTER TABLE dbo.QueueNumberCounter DROP CONSTRAINT ' + @fk);
GO
PRINT N'เสร็จ: เพิ่มกลุ่ม/โซนในคิว และตาราง QueueRoutingSetting แล้ว';
GO
