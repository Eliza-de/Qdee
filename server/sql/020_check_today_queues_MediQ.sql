/*
  Qdee — ดูคิวที่ระบบออกวันนี้ (อ่านอย่างเดียว ไม่แก้ข้อมูล รันตอนเซิร์ฟเวอร์เปิดอยู่ได้)
  รันในฐานข้อมูลของ Qdee (เช่น MediQ) ใน SSMS แล้วกด Execute

  1) รายการคิววันนี้ เรียงตามเวลาที่ออก: เลขคิว HN ชื่อ โซน กลุ่ม แผนกที่อยู่ตอนนี้ สถานะ ห้องที่เรียก เวลาออก/เรียก/เสร็จ
  2) สรุปจำนวนคิวตามโซน
  3) สรุปตามสถานะของขั้นปัจจุบัน
  4) คิวที่ HN ซ้ำกันในวันเดียว (ออกซ้ำ)

  เปลี่ยนวันที่ได้ที่บรรทัด @d (ค่าเริ่มต้น = วันนี้)
*/
SET NOCOUNT ON;
DECLARE @d date = CAST(GETDATE() AS date);

-- ขั้นปัจจุบันของแต่ละคิว = ขั้นที่ StepIndex มากที่สุด
WITH cur AS (
    SELECT t.*, ROW_NUMBER() OVER (PARTITION BY t.VisitCode ORDER BY t.StepIndex DESC) AS rn
    FROM dbo.QueueTicket t
    WHERE t.ServiceDate = @d
)
SELECT
    v.QueueNumber                                   AS [เลขคิว],
    LTRIM(RTRIM(v.HospitalNumber))                  AS [HN],
    v.PatientName                                   AS [ชื่อ],
    ISNULL(v.ZoneCode, '')                          AS [โซน],
    ISNULL(v.PatientGroupCode, '')                  AS [กลุ่ม],
    c.DepartmentCode                                AS [แผนกตอนนี้],
    c.StatusCode                                    AS [สถานะ],
    ISNULL(c.CounterName, '')                       AS [ห้องที่เรียก],
    CONVERT(varchar(8), v.CreatedAt, 108)           AS [ออกคิว],
    CONVERT(varchar(8), c.CalledAt, 108)            AS [เรียก],
    CONVERT(varchar(8), c.CompletedAt, 108)         AS [เสร็จ],
    v.VisitCode                                     AS [รหัสติดตาม]
FROM dbo.QueueVisit v
LEFT JOIN cur c ON c.VisitCode = v.VisitCode AND c.rn = 1
WHERE v.ServiceDate = @d
ORDER BY v.CreatedAt;

-- สรุปตามโซน
SELECT ISNULL(NULLIF(v.ZoneCode, ''), '(ไม่มีโซน)') AS [โซน], COUNT(*) AS [จำนวนคิว],
       MIN(CONVERT(varchar(5), v.CreatedAt, 108)) AS [คิวแรก], MAX(CONVERT(varchar(5), v.CreatedAt, 108)) AS [คิวล่าสุด]
FROM dbo.QueueVisit v
WHERE v.ServiceDate = @d
GROUP BY ISNULL(NULLIF(v.ZoneCode, ''), '(ไม่มีโซน)')
ORDER BY [โซน];

-- สรุปตามสถานะของขั้นปัจจุบัน
WITH cur AS (
    SELECT t.VisitCode, t.StatusCode, ROW_NUMBER() OVER (PARTITION BY t.VisitCode ORDER BY t.StepIndex DESC) AS rn
    FROM dbo.QueueTicket t WHERE t.ServiceDate = @d
)
SELECT StatusCode AS [สถานะ], COUNT(*) AS [จำนวน] FROM cur WHERE rn = 1 GROUP BY StatusCode ORDER BY [จำนวน] DESC;

-- HN ที่ได้คิวมากกว่า 1 ใบในวันนี้
SELECT LTRIM(RTRIM(v.HospitalNumber)) AS [HN], COUNT(*) AS [จำนวนคิว],
       STRING_AGG(v.QueueNumber, ', ') WITHIN GROUP (ORDER BY v.CreatedAt) AS [เลขคิว]
FROM dbo.QueueVisit v
WHERE v.ServiceDate = @d AND LTRIM(RTRIM(ISNULL(v.HospitalNumber, ''))) <> ''
GROUP BY LTRIM(RTRIM(v.HospitalNumber))
HAVING COUNT(*) > 1
ORDER BY [จำนวนคิว] DESC;
