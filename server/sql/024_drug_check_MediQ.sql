/*
  Qdee — ตรวจรับยา (ให้โปรแกรมอื่นยืนยันว่าคีย์ยา/บันทึกรับยาใน HIS แล้ว)   [รันต่อจากสคริปต์ 001]

  เปิดใช้: ตั้งค่า › แผนกและห้อง › ฟีเจอร์เสริม › "ตรวจรับยาก่อนส่งการเงิน" (ต้องเปิด "ให้พยาบาลส่งต่อ" ด้วย และ Qdee ต้องเก็บข้อมูลใน SQL)
  ไม่เปิด = เหมือนเดิม (พยาบาลกดเสร็จ/ส่งต่อแล้วคิวไปการเงินเลย)

  ทำงานอย่างไร
    1) พยาบาลกด "เสร็จสิ้น/ส่งต่อ" ที่หน้า "รอส่งต่อ" → Qdee ใส่คิวนั้นลงตาราง dbo.QueueDrugCheck (รอตรวจยา) ยังไม่ส่งการเงิน
    2) โปรแกรมอื่นเรียก  EXEC dbo.usp_DrugCheck_Pending  เพื่อดึงรายการที่รอ (มี HN) แล้วไปตรวจใน HIS ว่าคีย์ยา/บันทึกรับยาแล้วหรือยัง
    3) ตรวจแล้วเรียก  EXEC dbo.usp_DrugCheck_Confirm @HN = '...', @HasDrug = 1 หรือ 0  → ทุกคิวของ HN นั้นวันนี้ (หลาย VN ก็ได้) ถูกยืนยันพร้อมกัน
         @HasDrug = 1  มียาที่คีย์ไว้: คิวไปห้องยาให้จัดยาก่อน → การเงิน → กลับห้องยารอจ่ายยา → เสร็จสิ้น
         @HasDrug = 0  ไม่มียา: คิวไปการเงินเลย (ไม่ผ่านห้องยา) → เรียกเก็บเงินเสร็จ = จบ
    4) Qdee อ่านผลทุก 5 วินาที แล้วส่งคิวไปตามนั้น (ถ้าโปรแกรมอื่นช้า พยาบาลกด "💊 มียา" / "🚫 ไม่มียา" เองได้ที่หน้ารอส่งต่อ)

  ให้โปรแกรมอื่นใช้: สร้าง login แล้ว GRANT EXECUTE ON dbo.usp_DrugCheck_Pending, dbo.usp_DrugCheck_Confirm TO <login/user>
  รันซ้ำได้ปลอดภัย
*/
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
IF OBJECT_ID(N'dbo.QueueDrugCheck', N'U') IS NULL
CREATE TABLE dbo.QueueDrugCheck
(
    ServiceDate    date          NOT NULL,
    VisitCode      char(6)       COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- รหัสคิว (dbo.QueueVisit.VisitCode)
    QueueNumber    varchar(10)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    HospitalNumber varchar(20)   COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- HN: ใช้จับคู่ตอนยืนยัน
    PatientName    nvarchar(200) COLLATE Thai_CI_AI_KS_WS NULL,
    RequestedAt    datetime2(3)  NOT NULL,                            -- เวลาที่พยาบาลกดส่ง (เวลาไทย)
    ReceivedAt     datetime2(3)  NULL,                                -- เวลาที่โปรแกรมอื่นยืนยันรับยา
    ReceivedBy     nvarchar(100) NULL,
    AppliedAt      datetime2(3)  NULL,                                -- เวลาที่ Qdee ส่งคิวต่อแล้ว
    HasDrug        bit           NULL,                                -- 1 = มียาที่คีย์ไว้ (ไปห้องยาจัดยาก่อน) 0 = ไม่มียา (ไปการเงินเลย)
    CONSTRAINT PK_QueueDrugCheck PRIMARY KEY (ServiceDate, VisitCode)
);
GO
IF COL_LENGTH(N'dbo.QueueDrugCheck', N'HasDrug') IS NULL ALTER TABLE dbo.QueueDrugCheck ADD HasDrug bit NULL;   -- ถ้ารันสคริปต์รุ่นก่อนไปแล้ว
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_QueueDrugCheck_Hn' AND object_id = OBJECT_ID(N'dbo.QueueDrugCheck'))
CREATE INDEX IX_QueueDrugCheck_Hn ON dbo.QueueDrugCheck (ServiceDate, HospitalNumber);
GO
-- ดึงรายการที่รอตรวจยา (ยังไม่ยืนยัน) ของวันนี้ ไม่ใส่ @HN = ทั้งหมด
CREATE OR ALTER PROCEDURE dbo.usp_DrugCheck_Pending
    @HN          varchar(20) = NULL,
    @ServiceDate date = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET @ServiceDate = ISNULL(@ServiceDate, CAST(GETDATE() AS date));
    SELECT d.HospitalNumber AS HN, d.PatientName, d.QueueNumber, d.VisitCode, d.RequestedAt
    FROM dbo.QueueDrugCheck d
    WHERE d.ServiceDate = @ServiceDate AND d.ReceivedAt IS NULL AND d.AppliedAt IS NULL
      AND (@HN IS NULL OR REPLACE(d.HospitalNumber, ' ', '') = REPLACE(LTRIM(RTRIM(@HN)), ' ', ''))
    ORDER BY d.RequestedAt;
END
GO
-- ยืนยันว่ารับยา/คีย์ยาแล้ว: ทุกคิวของ HN นี้ที่รออยู่ (ทุก VN) ผลลัพธ์ = จำนวนคิวที่ยืนยัน
CREATE OR ALTER PROCEDURE dbo.usp_DrugCheck_Confirm
    @HN          varchar(20),
    @HasDrug     bit = 1,                    -- 1 = มียาที่คีย์ในระบบ  0 = ไม่มียา
    @By          nvarchar(100) = NULL,
    @ServiceDate date = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET @ServiceDate = ISNULL(@ServiceDate, CAST(GETDATE() AS date));
    UPDATE dbo.QueueDrugCheck
       SET ReceivedAt = SYSDATETIME(), ReceivedBy = @By, HasDrug = @HasDrug
     WHERE ServiceDate = @ServiceDate AND ReceivedAt IS NULL AND AppliedAt IS NULL
       AND REPLACE(HospitalNumber, ' ', '') = REPLACE(LTRIM(RTRIM(@HN)), ' ', '');
    SELECT @@ROWCOUNT AS Confirmed;
END
GO
