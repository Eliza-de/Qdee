/*
  MediQ_Online — ฐานข้อมูลฝั่งอินเทอร์เน็ต สำหรับหน้าติดตามคิวของผู้ป่วย (ดูอย่างเดียว)

  ⚠ รันบน SQL Server ที่ออกอินเทอร์เน็ต (Azure SQL / VPS) — ห้ามรันบน NUTZAA

  ฐานนี้แยกจากฐาน MediQ ในโรงพยาบาลโดยสิ้นเชิง และมี "เฉพาะข้อมูลที่ผู้ป่วยควรเห็น":
    เลขคิว รหัสติดตาม แผนก/ห้อง/แพทย์ที่เรียก สถานะ อันดับคิว เวลารอโดยประมาณ เส้นทางของคิว
  ไม่มี ชื่อ-นามสกุล, HN, เบอร์โทร ของผู้ป่วย (PDPA) — ข้อมูลเหล่านั้นไม่เคยถูกส่งออกจากโรงพยาบาล

  ข้อมูลถูกส่งเข้ามาทางเดียวจากโรงพยาบาล (worker ฝั่ง รพ. ยิงเข้า API ฝั่งออนไลน์ แล้ว API เรียก
  dbo.UpsertPublicQueueVisit) ฝั่งออนไลน์ไม่มีทางเขียนกลับเข้าโรงพยาบาล

  Azure SQL Database: ไม่มีคำสั่ง CREATE DATABASE ในฐานเดียวกัน ให้สร้างฐาน MediQ_Online ผ่านพอร์ทัลก่อน
  แล้วรันส่วนตั้งแต่ "USE" ลงไป (ข้ามส่วน CREATE DATABASE และ CREATE LOGIN ที่เป็นของ SQL Server ปกติ)

  รันซ้ำได้ปลอดภัย:
    sqlcmd -S <เซิร์ฟเวอร์ออนไลน์> -U <ผู้ดูแล> -v AppLoginPassword="<รหัสผ่านที่เดายาก>" -i 002_create_online_database_MediQ_Online.sql
*/
:on error exit
SET NOCOUNT ON;
GO

IF DB_ID(N'MediQ_Online') IS NULL
BEGIN
    CREATE DATABASE [MediQ_Online] COLLATE Thai_CI_AI_KS_WS;
    PRINT N'สร้างฐาน MediQ_Online แล้ว';
END
GO

USE [MediQ_Online];
GO

/* หนึ่งแถวต่อผู้ป่วยหนึ่งเลขคิว (ภาพล่าสุดของคิวนั้น) */
IF OBJECT_ID(N'dbo.PublicQueueVisit', N'U') IS NULL
CREATE TABLE dbo.PublicQueueVisit
(
    HospitalCode             varchar(10)   COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- รหัสโรงพยาบาล/สาขา (เช่น 24191) แยกข้อมูลของแต่ละแห่ง
    ServiceDate              date          NOT NULL,
    VisitCode                char(6)       COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- รหัสติดตามบน QR
    QueueNumber              varchar(10)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    SnapshotVersion          bigint        NOT NULL,                            -- เวอร์ชันจากโรงพยาบาล: เก่ากว่าที่มีอยู่ = ทิ้ง
    CurrentStepIndex         int           NOT NULL,
    StepCount                int           NOT NULL,
    CurrentDepartmentName    nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    CurrentStatusCode        varchar(12)   COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- waiting / called / serving / done / skipped / cancelled
    CurrentCounterName       nvarchar(40)  COLLATE Thai_CI_AI_KS_WS NULL,
    CalledDoctorName         nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NULL,
    RequestedDoctorName      nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NULL,
    ColorHexCode             char(7)       COLLATE Thai_CI_AI_KS_WS NOT NULL,
    QueuePosition            int           NOT NULL,                            -- 0 ถ้าไม่ได้รออยู่
    EstimatedWaitMinutes     int           NOT NULL,
    JourneyStepsJson         nvarchar(max) COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- [{name,icon,state}] ทั้งเส้นทาง
    VisitCreatedAt           datetime2(3)  NOT NULL,
    CalledAt                 datetime2(3)  NULL,
    ReceivedAt               datetime2(3)  NOT NULL CONSTRAINT DF_PublicQueueVisit_ReceivedAt DEFAULT SYSDATETIME(),
    CONSTRAINT PK_PublicQueueVisit PRIMARY KEY (HospitalCode, ServiceDate, VisitCode),
    CONSTRAINT CK_PublicQueueVisit_StatusCode CHECK (CurrentStatusCode IN ('waiting', 'called', 'serving', 'done', 'skipped', 'cancelled')),
    CONSTRAINT CK_PublicQueueVisit_JourneyStepsJson CHECK (ISJSON(JourneyStepsJson) = 1)
);
GO
-- ผู้ป่วยค้นด้วยรหัสติดตามหรือเลขคิว
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_PublicQueueVisit_VisitCode' AND object_id = OBJECT_ID(N'dbo.PublicQueueVisit'))
CREATE INDEX IX_PublicQueueVisit_VisitCode ON dbo.PublicQueueVisit (HospitalCode, VisitCode, ServiceDate DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_PublicQueueVisit_QueueNumber' AND object_id = OBJECT_ID(N'dbo.PublicQueueVisit'))
CREATE INDEX IX_PublicQueueVisit_QueueNumber ON dbo.PublicQueueVisit (HospitalCode, QueueNumber, ServiceDate DESC);
GO

/* รับเป็นชุด (JSON array) แล้ว upsert — เวอร์ชันที่เก่ากว่า/เท่ากับที่มีอยู่จะถูกข้าม จึงส่งซ้ำหรือส่งสลับลำดับได้ปลอดภัย
   คืนจำนวนแถวที่รับจริง */
CREATE OR ALTER PROCEDURE dbo.UpsertPublicQueueVisit
    @hospitalCode varchar(10),   -- โรงพยาบาลที่ส่งมา (ได้จากการตรวจลายเซ็นของโรงพยาบาลนั้น ไม่ได้มาจากข้อมูลที่ส่ง)
    @visitsJson nvarchar(max)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF ISJSON(@visitsJson) <> 1
        THROW 50001, N'visitsJson ต้องเป็น JSON array', 1;
    IF @hospitalCode IS NULL OR LEN(@hospitalCode) = 0
        THROW 50002, N'ต้องระบุรหัสโรงพยาบาล', 1;

    DECLARE @incoming TABLE
    (
        ServiceDate date NOT NULL, VisitCode char(6) NOT NULL, QueueNumber varchar(10) NOT NULL, SnapshotVersion bigint NOT NULL,
        CurrentStepIndex int NOT NULL, StepCount int NOT NULL, CurrentDepartmentName nvarchar(60) NOT NULL,
        CurrentStatusCode varchar(12) NOT NULL, CurrentCounterName nvarchar(40) NULL, CalledDoctorName nvarchar(60) NULL,
        RequestedDoctorName nvarchar(60) NULL, ColorHexCode char(7) NOT NULL, QueuePosition int NOT NULL,
        EstimatedWaitMinutes int NOT NULL, JourneyStepsJson nvarchar(max) NOT NULL, VisitCreatedAt datetime2(3) NOT NULL, CalledAt datetime2(3) NULL
    );

    INSERT INTO @incoming
    SELECT ServiceDate, VisitCode, QueueNumber, SnapshotVersion, CurrentStepIndex, StepCount, CurrentDepartmentName,
           CurrentStatusCode, CurrentCounterName, CalledDoctorName, RequestedDoctorName, ColorHexCode, QueuePosition,
           EstimatedWaitMinutes, JourneyStepsJson, VisitCreatedAt, CalledAt
    FROM OPENJSON(@visitsJson) WITH
    (
        ServiceDate date '$.serviceDate', VisitCode char(6) '$.visitCode', QueueNumber varchar(10) '$.queueNumber',
        SnapshotVersion bigint '$.snapshotVersion', CurrentStepIndex int '$.currentStepIndex', StepCount int '$.stepCount',
        CurrentDepartmentName nvarchar(60) '$.currentDepartmentName', CurrentStatusCode varchar(12) '$.currentStatusCode',
        CurrentCounterName nvarchar(40) '$.currentCounterName', CalledDoctorName nvarchar(60) '$.calledDoctorName',
        RequestedDoctorName nvarchar(60) '$.requestedDoctorName', ColorHexCode char(7) '$.colorHexCode',
        QueuePosition int '$.queuePosition', EstimatedWaitMinutes int '$.estimatedWaitMinutes',
        JourneyStepsJson nvarchar(max) '$.journeySteps' AS JSON, VisitCreatedAt datetime2(3) '$.visitCreatedAt', CalledAt datetime2(3) '$.calledAt'
    );

    DECLARE @accepted int;

    MERGE dbo.PublicQueueVisit AS target
    USING @incoming AS source
        ON target.HospitalCode = @hospitalCode AND target.ServiceDate = source.ServiceDate AND target.VisitCode = source.VisitCode
    WHEN MATCHED AND source.SnapshotVersion > target.SnapshotVersion THEN
        UPDATE SET QueueNumber = source.QueueNumber, SnapshotVersion = source.SnapshotVersion,
                   CurrentStepIndex = source.CurrentStepIndex, StepCount = source.StepCount,
                   CurrentDepartmentName = source.CurrentDepartmentName, CurrentStatusCode = source.CurrentStatusCode,
                   CurrentCounterName = source.CurrentCounterName, CalledDoctorName = source.CalledDoctorName,
                   RequestedDoctorName = source.RequestedDoctorName, ColorHexCode = source.ColorHexCode,
                   QueuePosition = source.QueuePosition, EstimatedWaitMinutes = source.EstimatedWaitMinutes,
                   JourneyStepsJson = source.JourneyStepsJson, VisitCreatedAt = source.VisitCreatedAt,
                   CalledAt = source.CalledAt, ReceivedAt = SYSDATETIME()
    WHEN NOT MATCHED BY TARGET THEN
        INSERT (HospitalCode, ServiceDate, VisitCode, QueueNumber, SnapshotVersion, CurrentStepIndex, StepCount, CurrentDepartmentName,
                CurrentStatusCode, CurrentCounterName, CalledDoctorName, RequestedDoctorName, ColorHexCode, QueuePosition,
                EstimatedWaitMinutes, JourneyStepsJson, VisitCreatedAt, CalledAt)
        VALUES (@hospitalCode, source.ServiceDate, source.VisitCode, source.QueueNumber, source.SnapshotVersion, source.CurrentStepIndex,
                source.StepCount, source.CurrentDepartmentName, source.CurrentStatusCode, source.CurrentCounterName,
                source.CalledDoctorName, source.RequestedDoctorName, source.ColorHexCode, source.QueuePosition,
                source.EstimatedWaitMinutes, source.JourneyStepsJson, source.VisitCreatedAt, source.CalledAt);

    SET @accepted = @@ROWCOUNT;
    SELECT AcceptedRowCount = @accepted;
END
GO

/* ลบข้อมูลเก่า — ผู้ป่วยไม่จำเป็นต้องเห็นคิวของเมื่อวาน (ตั้ง SQL Agent / Azure Automation ให้รันวันละครั้ง) */
CREATE OR ALTER PROCEDURE dbo.PurgeOldPublicQueueVisit
    @keepDays int = 2
AS
BEGIN
    SET NOCOUNT ON;
    DELETE FROM dbo.PublicQueueVisit WHERE ServiceDate < DATEADD(DAY, -@keepDays, CAST(SYSDATETIME() AS date));
    SELECT DeletedRowCount = @@ROWCOUNT;
END
GO

/* บัญชีที่แอปออนไลน์ใช้ต่อ DB: เรียก procedure + อ่านข้อมูลคิว เท่านั้น (ไม่มีสิทธิ์เขียนตารางตรง ๆ ไม่แก้โครงสร้าง)
   — บน Azure SQL ให้สร้าง user ด้วย CREATE USER [mediq_online_app] WITH PASSWORD = '...' ในฐานนี้แทนส่วน LOGIN ด้านล่าง */
USE [master];
GO
IF SERVERPROPERTY('EngineEdition') <> 5   -- 5 = Azure SQL Database (ไม่มี CREATE LOGIN)
AND NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'mediq_online_app')
BEGIN
    DECLARE @createLoginSql nvarchar(max) =
        N'CREATE LOGIN [mediq_online_app] WITH PASSWORD = N''' + REPLACE(N'$(AppLoginPassword)', N'''', N'''''') +
        N''', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF, DEFAULT_DATABASE = [MediQ_Online];';
    EXEC (@createLoginSql);
END
GO
USE [MediQ_Online];
GO
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mediq_online_app')
    CREATE USER [mediq_online_app] FOR LOGIN [mediq_online_app];
ALTER ROLE db_datareader ADD MEMBER [mediq_online_app];
GRANT EXECUTE ON OBJECT::dbo.UpsertPublicQueueVisit TO [mediq_online_app];
GRANT EXECUTE ON OBJECT::dbo.PurgeOldPublicQueueVisit TO [mediq_online_app];
GO

PRINT N'เสร็จ: ฐาน MediQ_Online พร้อมใช้งาน';
GO
