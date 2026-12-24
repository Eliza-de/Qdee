/*
  MediQ — เพิ่มลำดับเล่นของวิดีโอประชาสัมพันธ์ (DisplayVideo.PlayOrder)
  ให้เจ้าหน้าที่กำหนดได้ว่าวิดีโออันไหนเล่นก่อน/หลัง ที่หน้า "สื่อบนจอ"

  ทำอย่างเดียว: เพิ่มคอลัมน์ PlayOrder (ค่าเริ่มต้น 0) ในตาราง DisplayVideo ของฐาน MediQ ไม่ลบหรือแก้ข้อมูลเดิม
  วิดีโอเดิมเรียงตามเวลาที่อัปโหลดต่อไป (ค่าเท่ากันเรียงตาม CreatedAt) จนกว่าจะจัดลำดับใหม่
  รันซ้ำได้ปลอดภัย:  sqlcmd -S NUTZAA -U <ผู้ดูแล> -i 004_upgrade_MediQ_video_play_order.sql
*/
:on error exit
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
USE [MediQ];
GO
IF COL_LENGTH(N'dbo.DisplayVideo', N'PlayOrder') IS NULL
    ALTER TABLE dbo.DisplayVideo ADD PlayOrder int NOT NULL CONSTRAINT DF_DisplayVideo_PlayOrder DEFAULT 0;
GO
PRINT N'เสร็จ: เพิ่มคอลัมน์ PlayOrder แล้ว';
GO
