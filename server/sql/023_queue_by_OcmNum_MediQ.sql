/*
  Qdee — ดึงเลขคิวด้วยเลขทะเบียน HIS (OcmNum)   [ต้องรันสคริปต์ 001 และ 007 มาก่อน]

  ทำอะไร
    1) สร้างตาราง dbo.QueueHisRef  เก็บว่า OcmNum ของ HIS (วันนี้) เป็นของคิวไหน
       (server ของ Qdee เติมให้เองทุกครั้งที่อ่านทะเบียนจาก HIS — เฉพาะสาขาที่เก็บคิวลง SQL คือ MEDIQ_SQL_SERVER)
       คนไข้ 1 คนเปิดหลาย Visit แต่ได้คิวเดียว (ตั้งแบบ 1 คิวต่อ HN) → OcmNum หลายตัวชี้ไปคิวเดียวกันได้
    2) สร้าง Stored Procedure  dbo.usp_GetQueueByOcmNum

  ใช้
    EXEC dbo.usp_GetQueueByOcmNum @OcmNum = '123456789';                 -- คิวของวันนี้ (ส่งเป็นข้อความ ใส่เครื่องหมาย ' ' เสมอ ห้ามส่งเป็นตัวเลขเพราะเลข 0 นำหน้าจะหาย)
    EXEC dbo.usp_GetQueueByOcmNum @OcmNum = '123456789', @ServiceDate = '2026-12-16';

    -- ต้องการแค่เลขคิว (ได้ NULL ถ้ายังไม่มีคิว):
    DECLARE @q varchar(10);
    EXEC dbo.usp_GetQueueByOcmNum @OcmNum = '123456789', @QueueNumber = @q OUTPUT;
    SELECT @q AS QueueNumber;

  ผลลัพธ์ 1 แถว (ไม่มีแถว = ยังไม่มีคิวของ OcmNum นี้ในวันนั้น):
    OcmNum, QueueNumber (เช่น A007), VisitCode (รหัสติดตามบน QR), HN, PatientName, ZoneCode, PatientGroupCode,
    DepartmentCode / DepartmentName (ขั้นปัจจุบันของคิว), StatusCode / StatusThai, CounterName (ห้องที่เรียก),
    CreatedAt (เวลาออกคิว), CalledAt, CompletedAt

  หมายเหตุ
    - ถ้าเปิดห้องแล้วไม่เห็นข้อมูล: ตรวจว่า server ต่อ SQL อยู่ (MEDIQ_SQL_SERVER) และรันสคริปต์นี้แล้ว
      คิวที่ออกก่อนรันสคริปต์นี้จะมี OcmNum ให้หลัง server อ่านทะเบียนรอบถัดไป (ภายในไม่กี่วินาที)
    - ให้ระบบอื่นเรียกใช้: สร้าง login แบบอ่านอย่างเดียว แล้ว  GRANT EXECUTE ON dbo.usp_GetQueueByOcmNum TO [ชื่อผู้ใช้];
    - รันในฐานข้อมูลของ Qdee (เช่น MediQ) รันซ้ำได้ปลอดภัย
*/
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
IF OBJECT_ID(N'dbo.QueueHisRef', N'U') IS NULL
CREATE TABLE dbo.QueueHisRef
(
    ServiceDate date        NOT NULL,
    OcmNum      varchar(20) COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- เลขทะเบียน (OcmNum) ใน HIS
    VisitCode   char(6)     COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- คิวที่ทะเบียนนี้เป็นของ (dbo.QueueVisit.VisitCode)
    CreatedAt   datetime2(3) NOT NULL CONSTRAINT DF_QueueHisRef_CreatedAt DEFAULT SYSDATETIME(),
    CONSTRAINT PK_QueueHisRef PRIMARY KEY (ServiceDate, OcmNum)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_QueueHisRef_Visit' AND object_id = OBJECT_ID(N'dbo.QueueHisRef'))
CREATE INDEX IX_QueueHisRef_Visit ON dbo.QueueHisRef (ServiceDate, VisitCode);
GO
CREATE OR ALTER PROCEDURE dbo.usp_GetQueueByOcmNum
    @OcmNum      varchar(20),
    @ServiceDate date = NULL,                 -- ไม่ใส่ = วันนี้
    @QueueNumber varchar(10) = NULL OUTPUT    -- เลขคิว (NULL = ยังไม่มี)
AS
BEGIN
    SET NOCOUNT ON;
    SET @OcmNum = REPLACE(LTRIM(RTRIM(@OcmNum)), ' ', '');   -- มีช่องว่างหรือไม่มีก็ได้ (เทียบแบบตัดช่องว่างออกทั้งสองฝั่ง)
    SET @ServiceDate = ISNULL(@ServiceDate, CAST(GETDATE() AS date));

    SELECT @QueueNumber = v.QueueNumber
    FROM dbo.QueueHisRef r
    JOIN dbo.QueueVisit v ON v.ServiceDate = r.ServiceDate AND v.VisitCode = r.VisitCode
    WHERE r.ServiceDate = @ServiceDate AND REPLACE(r.OcmNum, ' ', '') = @OcmNum;

    -- ขั้นปัจจุบันของคิว = ขั้นที่ StepIndex มากที่สุด
    SELECT
        r.OcmNum,
        v.QueueNumber,
        v.VisitCode,
        LTRIM(RTRIM(v.HospitalNumber))        AS HN,
        v.PatientName,
        ISNULL(v.ZoneCode, '')                AS ZoneCode,
        ISNULL(v.PatientGroupCode, '')        AS PatientGroupCode,
        c.DepartmentCode,
        d.ThaiName                            AS DepartmentName,
        c.StatusCode,
        CASE c.StatusCode WHEN 'waiting' THEN N'รอเรียก' WHEN 'called' THEN N'เรียกแล้ว' WHEN 'serving' THEN N'กำลังรับบริการ'
                          WHEN 'done' THEN N'เสร็จสิ้น' WHEN 'skipped' THEN N'ข้าม' WHEN 'cancelled' THEN N'ยกเลิก' ELSE c.StatusCode END AS StatusThai,
        ISNULL(c.CounterName, N'')            AS CounterName,
        v.CreatedAt,
        c.CalledAt,
        c.CompletedAt
    FROM dbo.QueueHisRef r
    JOIN dbo.QueueVisit v ON v.ServiceDate = r.ServiceDate AND v.VisitCode = r.VisitCode
    OUTER APPLY (SELECT TOP (1) t.* FROM dbo.QueueTicket t
                 WHERE t.ServiceDate = v.ServiceDate AND t.VisitCode = v.VisitCode ORDER BY t.StepIndex DESC) c
    LEFT JOIN dbo.Department d ON d.DepartmentCode = c.DepartmentCode
    WHERE r.ServiceDate = @ServiceDate AND REPLACE(r.OcmNum, ' ', '') = @OcmNum;
END
GO
PRINT N'OK: dbo.QueueHisRef, dbo.usp_GetQueueByOcmNum';
GO
