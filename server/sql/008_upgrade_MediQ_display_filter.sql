/*
  MediQ — จอเรียกคิวเลือกแสดงเฉพาะบางกลุ่มผู้ป่วย / บางโซนได้ (เช่น จอ ปกส. ทั้ง 3 โซน, จอเงินสด)

  ทำอย่างเดียว: เพิ่มคอลัมน์ FilterJson (ว่างได้) ในตาราง DisplayScreen ของฐาน MediQ ไม่ลบหรือแก้ข้อมูลเดิม
  จอเดิมที่ไม่มีค่านี้แสดงทุกกลุ่ม/ทุกโซนเหมือนเดิม
  รันซ้ำได้ปลอดภัย: เปิดใน SSMS แล้วกด Execute หรือ sqlcmd -S NUTZAA -U <ผู้ดูแล> -i 008_upgrade_MediQ_display_filter.sql
*/
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
USE [MediQ];
GO
IF COL_LENGTH(N'dbo.DisplayScreen', N'FilterJson') IS NULL
    ALTER TABLE dbo.DisplayScreen ADD FilterJson nvarchar(max) COLLATE Thai_CI_AI_KS_WS NULL;   -- {"groups":["PKS"],"zones":["A","B","C"]}
GO
PRINT N'เสร็จ: เพิ่มคอลัมน์ FilterJson แล้ว';
GO
