/*
  Qdee — ห้องยาสำหรับโปรแกรมอื่น: ดูรายชื่อคนไข้ที่มียา + สถานะ, ส่งสถานะจัดยา, เรียก/เรียกซ้ำ, ไม่มาตามเรียก, จ่ายยาเสร็จสิ้น
  [รันต่อจากสคริปต์ 027 ในฐานข้อมูล MediQ]

  Qdee ส่งสถานะห้องยาลงตาราง dbo.QueuePharmacyStatus ทุก 5 วินาที (เฉพาะเมื่อมีอะไรเปลี่ยน) และรายการช่องรับยาลง dbo.QueuePharmacyCounter
  โปรแกรมอื่น "อ่าน" ผ่าน SP และ "สั่ง" ผ่าน SP (SP แค่ฝากคำสั่งไว้ Qdee ทำเองเหมือนกดที่หน้าห้องยา แล้วคืนผล)

    EXEC dbo.usp_Qdee_Pha_List      @OcmNums = '123456,123457';       -- NULL = ทุกคนที่มียาวันนี้
    EXEC dbo.usp_Qdee_Pha_Counters;                                   -- ช่องรับยา + ชั้น/กลุ่ม/โซน
    EXEC dbo.usp_Qdee_Pha_SetPrep   @OcmNum = '123456', @Uid = 'PH01', @State = 'prep';   -- prep | hard | ready | none
    EXEC dbo.usp_Qdee_Pha_Call      @OcmNum = '123456', @Uid = 'PH01', @Counter = N'ช่องรับยา 1', @Lang = 'both';   -- เรียก และเรียกซ้ำ
    EXEC dbo.usp_Qdee_Pha_Skip      @OcmNum = '123456', @Uid = 'PH01';   -- ไม่มาตามเรียก
    EXEC dbo.usp_Qdee_Pha_Done      @OcmNum = '123456', @Uid = 'PH01';   -- จ่ายยาเสร็จสิ้น

  ให้โปรแกรมอื่นใช้: GRANT EXECUTE ON dbo.usp_Qdee_Pha_List, dbo.usp_Qdee_Pha_Counters, dbo.usp_Qdee_Pha_SetPrep, dbo.usp_Qdee_Pha_Call,
                     dbo.usp_Qdee_Pha_Recall, dbo.usp_Qdee_Pha_Skip, dbo.usp_Qdee_Pha_Done, dbo.usp_Qdee_Result TO <login/user>;
  รันซ้ำได้ปลอดภัย
*/
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
GO
IF OBJECT_ID(N'dbo.QueueExternalCall', N'U') IS NULL
BEGIN
    RAISERROR(N'ต้องรันสคริปต์ 027 ก่อน', 16, 1);
    SET NOEXEC ON;
END
GO
ALTER TABLE dbo.QueueExternalCall ALTER COLUMN Action varchar(20) NOT NULL;
IF COL_LENGTH(N'dbo.QueueExternalCall', N'FloorName') IS NULL ALTER TABLE dbo.QueueExternalCall ADD FloorName nvarchar(20) NULL;
IF COL_LENGTH(N'dbo.QueueExternalCall', N'PrepState') IS NULL ALTER TABLE dbo.QueueExternalCall ADD PrepState varchar(8) NULL;
GO
IF OBJECT_ID(N'dbo.QueuePharmacyStatus', N'U') IS NULL
CREATE TABLE dbo.QueuePharmacyStatus
(
    ServiceDate    date          NOT NULL,
    VisitCode      char(6)       COLLATE Thai_CI_AI_KS_WS NOT NULL,
    OcmNum         varchar(30)   COLLATE Thai_CI_AI_KS_WS NULL,
    QueueNumber    varchar(10)   COLLATE Thai_CI_AI_KS_WS NULL,
    HospitalNumber varchar(20)   COLLATE Thai_CI_AI_KS_WS NULL,
    PatientName    nvarchar(200) COLLATE Thai_CI_AI_KS_WS NULL,
    HasDrug        bit           NULL,            -- 1 = มียาที่คีย์ไว้  NULL = ยังไม่ยืนยัน
    Stage          varchar(12)   NOT NULL,        -- BEFORE CHECK PREP_WAIT CASHIER PHA_WAIT CALLED SERVING DONE SKIPPED CANCELLED
    StageText      nvarchar(80)  NULL,
    PrepState      varchar(8)    NOT NULL,        -- '' = ยังไม่มี  prep = กำลังจัดเตรียมยา  hard = จัดยายาก  ready = จัดยาเสร็จสิ้น
    PrepText       nvarchar(40)  NULL,
    StatusText     nvarchar(160) NULL,            -- ข้อความรวมสำหรับแสดงผล
    DepartmentId   varchar(20)   NULL,
    DepartmentName nvarchar(60)  NULL,
    CounterName    nvarchar(60)  NULL,
    GroupName      nvarchar(60)  NULL,
    ZoneName       nvarchar(60)  NULL,
    FloorName      nvarchar(20)  NULL,
    DocAt          datetime2(3)  NULL,            -- ห้องยารับใบสั่งยา
    PrepAt         datetime2(3)  NULL,            -- เริ่มจัดเตรียม
    PrepDoneAt     datetime2(3)  NULL,
    HardDoneAt     datetime2(3)  NULL,
    ReadyAt        datetime2(3)  NULL,            -- จัดยาเสร็จสิ้น
    CalledAt       datetime2(3)  NULL,
    ServedAt       datetime2(3)  NULL,
    DoneAt         datetime2(3)  NULL,
    Recalls        int           NULL,
    UpdatedAt      datetime2(3)  NOT NULL,
    CONSTRAINT PK_QueuePharmacyStatus PRIMARY KEY (ServiceDate, VisitCode)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_QueuePharmacyStatus_Ocm' AND object_id = OBJECT_ID(N'dbo.QueuePharmacyStatus'))
CREATE INDEX IX_QueuePharmacyStatus_Ocm ON dbo.QueuePharmacyStatus (OcmNum);
GO
IF OBJECT_ID(N'dbo.QueuePharmacyCounter', N'U') IS NULL
CREATE TABLE dbo.QueuePharmacyCounter
(
    CounterName nvarchar(60) COLLATE Thai_CI_AI_KS_WS NOT NULL PRIMARY KEY,
    AreaName    nvarchar(60) NULL,    -- ช่องบริการ / พื้นที่ให้บริการ
    FloorName   nvarchar(40) NULL,
    GroupName   nvarchar(60) NULL,
    ZoneName    nvarchar(120) NULL,
    IsClosed    bit NOT NULL DEFAULT 0
);
GO
-- 1) รายการที่มียา + สถานะ
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Pha_List
    @OcmNums varchar(max) = NULL,      -- เลขทะเบียนคั่นด้วย , (NULL = ทุกคนที่มียาวันนี้)
    @ActiveOnly bit = 0                -- 1 = ไม่เอาที่จ่ายยาเสร็จ / ไม่มาตามเรียก / ยกเลิกแล้ว
AS
BEGIN
    SET NOCOUNT ON;
    SELECT OcmNum, QueueNumber, HospitalNumber AS HN, PatientName, HasDrug,
           Stage, StageText, PrepState, PrepText, StatusText,
           DepartmentName, CounterName, GroupName, ZoneName, FloorName,
           DocAt, PrepAt, ReadyAt, CalledAt, ServedAt, DoneAt, Recalls, UpdatedAt
      FROM dbo.QueuePharmacyStatus
     WHERE ServiceDate = CAST(GETDATE() AS date)
       AND (@OcmNums IS NULL OR OcmNum IN (SELECT LTRIM(RTRIM(value)) FROM STRING_SPLIT(@OcmNums, ',')))
       AND (@ActiveOnly = 0 OR Stage NOT IN ('DONE','SKIPPED','CANCELLED'))
     ORDER BY CASE Stage WHEN 'SERVING' THEN 1 WHEN 'CALLED' THEN 2 WHEN 'PHA_WAIT' THEN 3 WHEN 'PREP_WAIT' THEN 4 WHEN 'CASHIER' THEN 5 WHEN 'CHECK' THEN 6 ELSE 9 END, QueueNumber;
END
GO
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Pha_Counters
AS
BEGIN
    SET NOCOUNT ON;
    SELECT CounterName, AreaName, FloorName, GroupName, ZoneName, IsClosed FROM dbo.QueuePharmacyCounter ORDER BY CounterName;
END
GO
-- 2) สถานะการจัดยา
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Pha_SetPrep
    @OcmNum varchar(30), @Uid varchar(30),
    @State varchar(8),                 -- prep = กำลังจัดเตรียมยา | hard = จัดยายาก | ready = จัดยาเสร็จสิ้น | none = ยกเลิกสถานะ
    @WaitSeconds int = 6
AS
BEGIN
    SET NOCOUNT ON;
    IF @State NOT IN ('prep','hard','ready','none') BEGIN RAISERROR(N'@State ต้องเป็น prep / hard / ready / none', 16, 1); RETURN; END
    DECLARE @id int;
    INSERT dbo.QueueExternalCall (OcmNum, Uid, Action, DepartmentId, Counter, PrepState) VALUES (@OcmNum, @Uid, 'pha-state', 'PHA', N'', @State);
    SET @id = SCOPE_IDENTITY();
    EXEC dbo.usp_Qdee_Result @CallId = @id, @WaitSeconds = @WaitSeconds;
END
GO
-- 3) เรียก / เรียกซ้ำ (ใช้ได้หลังการเงินเรียกเก็บเงินเสร็จแล้วเท่านั้น)
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Pha_Call
    @OcmNum varchar(30), @Uid varchar(30), @Counter nvarchar(60),
    @Lang varchar(5) = 'th',
    @GroupId varchar(20) = NULL, @ZoneId varchar(20) = NULL, @FloorName nvarchar(20) = NULL,   -- ไม่บังคับ: ถ้าส่งมา Qdee ตรวจว่าตรงกับคิว/ช่อง ไม่ตรง = ไม่เรียก
    @WaitSeconds int = 6
AS
BEGIN
    SET NOCOUNT ON;
    IF @Lang NOT IN ('th','en','both') SET @Lang = 'th';
    DECLARE @id int;
    INSERT dbo.QueueExternalCall (OcmNum, Uid, Action, DepartmentId, Counter, Lang, GroupId, ZoneId, FloorName) VALUES (@OcmNum, @Uid, 'pha-call', 'PHA', @Counter, @Lang, @GroupId, @ZoneId, @FloorName);
    SET @id = SCOPE_IDENTITY();
    EXEC dbo.usp_Qdee_Result @CallId = @id, @WaitSeconds = @WaitSeconds;
END
GO
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Pha_Recall   -- เหมือน usp_Qdee_Pha_Call (คิวที่เรียกอยู่แล้ว = เรียกซ้ำ) แยกชื่อไว้ให้อ่านง่าย
    @OcmNum varchar(30), @Uid varchar(30), @Counter nvarchar(60), @Lang varchar(5) = 'th', @WaitSeconds int = 6
AS
BEGIN
    SET NOCOUNT ON;
    EXEC dbo.usp_Qdee_Pha_Call @OcmNum = @OcmNum, @Uid = @Uid, @Counter = @Counter, @Lang = @Lang, @WaitSeconds = @WaitSeconds;
END
GO
-- 4) ไม่มาตามเรียก / จ่ายยาเสร็จสิ้น
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Pha_Skip
    @OcmNum varchar(30), @Uid varchar(30), @Counter nvarchar(60) = NULL, @WaitSeconds int = 6
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @id int;
    INSERT dbo.QueueExternalCall (OcmNum, Uid, Action, DepartmentId, Counter) VALUES (@OcmNum, @Uid, 'pha-skip', 'PHA', ISNULL(@Counter, N''));
    SET @id = SCOPE_IDENTITY();
    EXEC dbo.usp_Qdee_Result @CallId = @id, @WaitSeconds = @WaitSeconds;
END
GO
CREATE OR ALTER PROCEDURE dbo.usp_Qdee_Pha_Done
    @OcmNum varchar(30), @Uid varchar(30), @Counter nvarchar(60) = NULL, @WaitSeconds int = 6
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @id int;
    INSERT dbo.QueueExternalCall (OcmNum, Uid, Action, DepartmentId, Counter) VALUES (@OcmNum, @Uid, 'pha-done', 'PHA', ISNULL(@Counter, N''));
    SET @id = SCOPE_IDENTITY();
    EXEC dbo.usp_Qdee_Result @CallId = @id, @WaitSeconds = @WaitSeconds;
END
GO
SET NOEXEC OFF;
PRINT N'สร้างตารางและ usp_Qdee_Pha_* แล้ว';
