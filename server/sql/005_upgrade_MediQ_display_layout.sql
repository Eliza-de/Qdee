/*
  MediQ — เพิ่มรูปแบบหน้าจอเรียกคิว (DisplayScreen.LayoutCode)
  ให้เลือกรูปแบบของจอแต่ละเครื่องได้ที่หน้า "จอเรียกคิว" (classic, rooms, focus, list, video)

  ทำอย่างเดียว: เพิ่มคอลัมน์ LayoutCode (ค่าเริ่มต้น 'classic' = หน้าตาเดิม) ในตาราง DisplayScreen ของฐาน MediQ
  ไม่ลบหรือแก้ข้อมูลเดิม รันซ้ำได้ปลอดภัย:  sqlcmd -S NUTZAA -U <ผู้ดูแล> -i 005_upgrade_MediQ_display_layout.sql
  (ยังไม่รันก็ใช้งานได้ แต่รูปแบบจอจะจำได้จนกว่าจะรีสตาร์ท server เท่านั้น)
*/
:on error exit
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
USE [MediQ];
GO
IF COL_LENGTH(N'dbo.DisplayScreen', N'LayoutCode') IS NULL
    ALTER TABLE dbo.DisplayScreen ADD LayoutCode varchar(20) COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_DisplayScreen_LayoutCode DEFAULT 'classic';
GO
PRINT N'เสร็จ: เพิ่มคอลัมน์ LayoutCode แล้ว';
GO
