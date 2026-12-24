/*
  Qdee — ให้โปรแกรมอื่นเรียกคิวผ่าน Stored Procedure   [รันต่อจากสคริปต์ 001 ในฐานข้อมูล MediQ (ฐานข้อมูลที่ Qdee เก็บคิว)]

  ทำงานอย่างไร
    1) โปรแกรมอื่นเรียก  EXEC dbo.usp_Qdee_Call ...   (หรือ usp_Qdee_Complete)
       SP ไม่ไปแตะคิวเอง แค่เขียน "คำสั่ง" ลงตาราง dbo.QueueExternalCall
    2) Qdee อ่านคำสั่งที่รออยู่ทุก 2 วินาที ตรวจรหัสผู้ใช้ (@Uid ต้องมีในผู้ใช้ HIS และไม่หมดอายุ) และสิทธิ์/เงื่อนไขเหมือนหน้าเว็บ /staff/call
       แล้วเรียกคิวจริง (ประกาศเสียง + จอเรียกคิว) และเขียนผลกลับในแถวเดิม
    3) SP รอผลสูงสุด @WaitSeconds วินาที แล้วคืนผลให้โปรแกรมที่เรียก (Status = done / error / pending ถ้ายังไม่เสร็จ)

  ตัวอย่าง
    EXEC dbo.usp_Qdee_Call     @OcmNum = '123456', @Uid = 'DR01', @DepartmentId = 'PHA', @Counter = N'ช่องรับยา 1', @Lang = 'both';
    EXEC dbo.usp_Qdee_Call     @OcmNum = '123456', @Uid = 'DR01', @DepartmentId = 'RZRFB', @Counter = N'ห้องตรวจ 2', @Lang = 'th';   -- เรียก / เรียกซ้ำ
    EXEC dbo.usp_Qdee_Complete @OcmNum = '123456', @Uid = 'DR01', @DepartmentId = 'RZRFB', @Counter = N'ห้องตรวจ 2', @Addons = 'LAB,XRAY';
    EXEC dbo.usp_Qdee_Result   @CallId = 15;                                                                                       -- ดูผลทีหลัง

  @Lang  : th / en / both     @DepartmentId / @Counter : ตรงกับชื่อในหน้าตั้งค่าของ Qdee (ห้องยา = PHA)
  Qdee ต้องเก็บข้อมูลใน SQL (ไม่ใช่ไฟล์) จึงจะอ่านคำสั่งได้

  ให้โปรแกรมอื่นใช้: สร้าง login แล้ว GRANT EXECUTE ON dbo.usp_Qdee_Call, dbo.usp_Qdee_Complete, dbo.usp_Qdee_Result TO <login/user>
  (ไม่ต้องให้สิทธิ์อ่าน/เขียนตารางโดยตรง)   รันซ้ำได้ปลอดภัย
*/
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
IF OBJECT_ID(N'dbo.QueueExternalCall', N'U') IS NULL
CREATE TABLE dbo.QueueExternalCall
(
    CallId       int IDENTITY(1,1) NOT NULL PRIMARY KEY,
    RequestedAt  datetime2(3)  NOT NULL CONSTRAINT DF_QueueExternalCall_At DEFAULT SYSDATETIME(),
    OcmNum       varchar(30)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    Uid          varchar(30)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    Action       varchar(20)   NOT NULL,                       -- call | complete | pha-call | pha-state | pha-skip | pha-done
    DepartmentId varchar(20)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    Counter      nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    Lang         varchar(5)    NOT NULL CONSTRAINT DF_QueueExternalCall_Lang DEFAULT 'th',
    Addons       varchar(100)  NULL,                           -- complete: LAB,XRAY,...
    GroupId      varchar(20)   NULL,
    ZoneId       varchar(20)   NULL,
    FloorName    nvarchar(20)  NULL,
    PrepState    varchar(8)    NULL,
    Status       varchar(10)   NOT NULL CONSTRAINT DF_QueueExternalCall_St DEFAULT 'pending',   -- pending | done | error
    ResultText   nvarchar(400) NULL,
    QueueNumber  varchar(10)   NULL,
    ProcessedAt  datetime2(3)  NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_QueueExternalCall_Status' AND object_id = OBJECT_ID(N'dbo.QueueExternalCall'))
CREATE INDEX IX_QueueExternalCall_Status ON dbo.QueueExternalCall (Status, CallId);
GO
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Call
    @OcmNum varchar(30), @Uid varchar(30), @DepartmentId varchar(20), @Counter nvarchar(60),
    @Lang varchar(5) = 'th', @WaitSeconds int = 6
AS
BEGIN
    SET NOCOUNT ON;
    DELETE FROM dbo.QueueExternalCall WHERE RequestedAt < DATEADD(DAY, -7, SYSDATETIME());
    IF @Lang NOT IN ('th','en','both') SET @Lang = 'th';
    DECLARE @id int;
    INSERT dbo.QueueExternalCall (OcmNum, Uid, Action, DepartmentId, Counter, Lang) VALUES (@OcmNum, @Uid, 'call', @DepartmentId, @Counter, @Lang);
    SET @id = SCOPE_IDENTITY();
    EXEC dbo.usp_Qdee_Result @CallId = @id, @WaitSeconds = @WaitSeconds;
END
GO
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Complete
    @OcmNum varchar(30), @Uid varchar(30), @DepartmentId varchar(20), @Counter nvarchar(60),
    @Addons varchar(100) = NULL, @GroupId varchar(20) = NULL, @ZoneId varchar(20) = NULL, @WaitSeconds int = 6
AS
BEGIN
    SET NOCOUNT ON;
    DELETE FROM dbo.QueueExternalCall WHERE RequestedAt < DATEADD(DAY, -7, SYSDATETIME());
    DECLARE @id int;
    INSERT dbo.QueueExternalCall (OcmNum, Uid, Action, DepartmentId, Counter, Addons, GroupId, ZoneId) VALUES (@OcmNum, @Uid, 'complete', @DepartmentId, @Counter, @Addons, @GroupId, @ZoneId);
    SET @id = SCOPE_IDENTITY();
    EXEC dbo.usp_Qdee_Result @CallId = @id, @WaitSeconds = @WaitSeconds;
END
GO
-- ผลของคำสั่ง: รอได้ถึง @WaitSeconds วินาที (0 = ดูทันที)   Status: done สำเร็จ / error ไม่สำเร็จ (ดู ResultText) / pending Qdee ยังไม่ได้ทำ
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Result
    @CallId int, @WaitSeconds int = 0
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @until datetime2 = DATEADD(SECOND, CASE WHEN @WaitSeconds > 30 THEN 30 WHEN @WaitSeconds < 0 THEN 0 ELSE @WaitSeconds END, SYSDATETIME());
    WHILE EXISTS (SELECT 1 FROM dbo.QueueExternalCall WHERE CallId = @CallId AND Status = 'pending') AND SYSDATETIME() < @until
        WAITFOR DELAY '00:00:00.300';
    SELECT CallId, Status, QueueNumber, ResultText, RequestedAt, ProcessedAt FROM dbo.QueueExternalCall WHERE CallId = @CallId;
END
GO
PRINT N'สร้าง dbo.QueueExternalCall, usp_Qdee_Call, usp_Qdee_Complete, usp_Qdee_Result แล้ว';
