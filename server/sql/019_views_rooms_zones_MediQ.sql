/*
  Qdee — มุมมอง (VIEW) สำหรับ "ดู" ว่าห้องไหนอยู่โซนไหน เป็นตารางแยกคอลัมน์ แทนการอ่าน JSON ใน dbo.QueueRoutingSetting

    dbo.vQueueZone   โซนทั้งหมด: รหัสโซน ชื่อ ตัวอักษรคิว กลุ่มผู้ป่วยที่รับ
    dbo.vRoomZone    ทุกห้อง/ช่อง: แผนก (ประเภทห้อง) ชื่อห้อง โซน กลุ่มผู้ป่วย สถานี HIS ที่รับ

  เป็น VIEW อ่านอย่างเดียว: ไม่มีข้อมูลซ้ำ ไม่เปลี่ยนตารางเดิม โปรแกรมยังเก็บการตั้งค่าไว้ที่เดิม (แก้ผ่านหน้าเว็บ)
  ใช้:  SELECT * FROM dbo.vRoomZone ORDER BY ZoneCode, DepartmentCode, DisplayOrder;
  รันในฐานข้อมูลของ Qdee (เช่น MediQ) รันซ้ำได้ปลอดภัย · ต้องเป็น SQL Server 2016 ขึ้นไป (OPENJSON)
*/
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER VIEW dbo.vQueueZone AS
SELECT z.id AS ZoneCode, z.name AS ZoneName, z.prefix AS QueueLetter, z.digits AS NumberDigits,
       CASE WHEN z.kind = N'reg' THEN N'ชั้นเวชระเบียน' ELSE N'โซนห้องตรวจ' END AS ZoneKind,
       ISNULL(REPLACE(REPLACE(REPLACE(z.groups, N'[', N''), N']', N''), N'"', N''), N'') AS PatientGroups   -- ว่าง = ทุกกลุ่ม
FROM dbo.QueueRoutingSetting s
CROSS APPLY OPENJSON(s.SettingJson, '$.zones')
     WITH (id nvarchar(20), name nvarchar(60), prefix nvarchar(5), digits int, kind nvarchar(10), groups nvarchar(max) AS JSON) z
WHERE s.SettingCode = N'routing';
GO
CREATE OR ALTER VIEW dbo.vRoomZone AS
SELECT c.DepartmentCode, d.ThaiName AS DepartmentName, c.CounterName AS RoomName, c.DisplayOrder,
       z.ZoneCode, zn.ZoneName,                                         -- NULL = ห้องไม่มีโซน (รับคิวทุกโซน)
       g.GroupCode AS PatientGroupCode,                                 -- NULL = รับทุกกลุ่ม
       st.Stations AS HisStations                                       -- NULL = ไม่ได้จำกัดสถานี
FROM dbo.DepartmentCounter c
JOIN dbo.Department d ON d.DepartmentCode = c.DepartmentCode AND d.IsRetired = 0
LEFT JOIN dbo.QueueRoutingSetting s ON s.SettingCode = N'routing'
OUTER APPLY (SELECT CAST(r.value AS nvarchar(20)) AS ZoneCode FROM OPENJSON(s.SettingJson, '$.counterZone') k CROSS APPLY OPENJSON(k.value) r
             WHERE k.[key] COLLATE Thai_CI_AI_KS_WS = c.DepartmentCode AND r.[key] COLLATE Thai_CI_AI_KS_WS = c.CounterName) z
OUTER APPLY (SELECT CAST(r.value AS nvarchar(20)) AS GroupCode FROM OPENJSON(s.SettingJson, '$.counterGroup') k CROSS APPLY OPENJSON(k.value) r
             WHERE k.[key] COLLATE Thai_CI_AI_KS_WS = c.DepartmentCode AND r.[key] COLLATE Thai_CI_AI_KS_WS = c.CounterName) g
OUTER APPLY (SELECT REPLACE(REPLACE(REPLACE(r.value, N'[', N''), N']', N''), N'"', N'') AS Stations FROM OPENJSON(s.SettingJson, '$.counterStation') k CROSS APPLY OPENJSON(k.value) r
             WHERE k.[key] COLLATE Thai_CI_AI_KS_WS = c.DepartmentCode AND r.[key] COLLATE Thai_CI_AI_KS_WS = c.CounterName) st
OUTER APPLY (SELECT TOP 1 x.name AS ZoneName FROM OPENJSON(s.SettingJson, '$.zones') WITH (id nvarchar(20), name nvarchar(60)) x WHERE x.id = z.ZoneCode) zn;
GO
PRINT N'OK: dbo.vQueueZone, dbo.vRoomZone';
GO
