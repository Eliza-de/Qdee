/*
  MediQ — อัปเกรดฐานที่สร้างจาก 001 รุ่นแรก (เพิ่มรอบที่ 1: ย้ายข้อมูลหลักและคิวมาไว้ใน SQL Server)

  ทำ 3 อย่าง (ทั้งหมดอยู่ในฐาน MediQ เท่านั้น ไม่ลบข้อมูล):
    1) เพิ่มคอลัมน์ Department.IsRetired — การ "ลบแผนก" ในหน้าตั้งค่าจะเป็นการซ่อน ไม่ลบแถว
       (ประวัติคิวย้อนหลังยังอ้างถึงแผนกนั้นอยู่ ถ้าลบแถวจริงจะติด foreign key)
    2) เปลี่ยนข้อบังคับ "ตัวอักษรนำหน้าเลขคิวห้ามซ้ำ" ให้ใช้เฉพาะแผนกที่ยังใช้งาน
    3) เอา foreign key ระหว่าง DoctorRoomAssignment กับ DepartmentCounter ออก
       (บันทึกการนั่งห้องรายวันต้องไม่ขวางการเปลี่ยนชื่อ/ลบห้องในภายหลัง)

  รันซ้ำได้ปลอดภัย:  sqlcmd -S NUTZAA -U <ผู้ดูแล> -i 003_upgrade_MediQ_department_retire.sql
*/
:on error exit
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;   -- sqlcmd ปิดไว้เป็นค่าเริ่มต้น แต่ filtered index ต้องเปิด
GO
USE [MediQ];
GO

IF COL_LENGTH(N'dbo.Department', N'IsRetired') IS NULL
    ALTER TABLE dbo.Department ADD IsRetired bit NOT NULL CONSTRAINT DF_Department_IsRetired DEFAULT 0;
GO

IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE name = N'UQ_Department_QueueNumberPrefix' AND parent_object_id = OBJECT_ID(N'dbo.Department'))
    ALTER TABLE dbo.Department DROP CONSTRAINT UQ_Department_QueueNumberPrefix;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_Department_QueueNumberPrefix_Active' AND object_id = OBJECT_ID(N'dbo.Department'))
    CREATE UNIQUE INDEX UX_Department_QueueNumberPrefix_Active ON dbo.Department (QueueNumberPrefix) WHERE IsRetired = 0;
GO

IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_DoctorRoomAssignment_Counter')
    ALTER TABLE dbo.DoctorRoomAssignment DROP CONSTRAINT FK_DoctorRoomAssignment_Counter;
GO

PRINT N'เสร็จ: อัปเกรดฐาน MediQ แล้ว';
GO
