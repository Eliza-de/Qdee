/*
  AIA-GO — ที่พักข้อมูลคิวสำหรับหน้าติดตามคิวออนไลน์ (schema MediQ ในฐาน AIAGO ที่มีอยู่แล้ว)

  แนวคิด (เหมือน AIAPRO):
    คิวของโรงพยาบาล ──(เขียน SQL ผ่านไฟร์วอลล์ เกือบเรียลไทม์)──▶ ฐาน AIAGO / schema MediQ  ◀──(เว็บออนไลน์ต่อเข้ามา "ดึง" ไปแสดง)── ผู้ป่วย
    เว็บออนไลน์ไม่เคยต่อเข้าเซิร์ฟเวอร์คิวหรือ HIS ของโรงพยาบาลโดยตรง เห็นแค่ที่พักนี้

  ข้อมูลที่พัก: เฉพาะที่ผู้ป่วยมีสิทธิ์เห็น (เลขคิว รหัสติดตาม แผนก/ห้อง สถานะ อันดับคิว เวลารอ) ไม่มีชื่อ HN เบอร์โทร (PDPA)
  แยกสาขาด้วยรหัสโรงพยาบาล (HospitalCode เช่น 24191) บัญชี SQL ของแต่ละสาขาเขียนได้เฉพาะรหัสของตัวเอง (ตาราง MediQ.HospitalSender)

  ⚠ รันบน SQL Server ที่เป็นที่ตั้งของ AIA-GO โดยผู้ดูแลฐานข้อมูล ไม่ใช่บน NUTZAA/HIS ของโรงพยาบาล
    ไม่แตะตารางเดิมของ AIA-GO — สร้างเฉพาะ schema MediQ ใหม่

  รันซ้ำได้ปลอดภัย:
    sqlcmd -S <AIA-GO server> -E -i 009_create_AIAGO_mediq_staging.sql -v AiagoDatabase="AIAGO" ReaderPassword="<รหัสผ่านที่เดายาก>"
  จากนั้นเพิ่มสาขาที่ส่งข้อมูลด้วย 010_add_hospital_to_AIAGO.sql
*/
-- SQLCMD guard: this script needs SQLCMD variables (dollar-parenthesis names). In plain SSMS they are NOT replaced and the script would run in the wrong database.
-- Turn on Query > SQLCMD Mode (or use sqlcmd -v ...). Without it nothing below is executed.
IF N'$(AiagoDatabase)' LIKE N'$' + N'(%'
BEGIN
    RAISERROR(N'STOP: turn on Query > SQLCMD Mode (or run with sqlcmd -v). Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
:on error exit
SET NOCOUNT ON;
GO

USE [$(AiagoDatabase)];
GO

IF SCHEMA_ID(N'MediQ') IS NULL EXEC (N'CREATE SCHEMA [MediQ] AUTHORIZATION [dbo]');
GO

/* หนึ่งแถวต่อผู้ป่วยหนึ่งเลขคิวของหนึ่งสาขา (ภาพล่าสุดของคิวนั้น) */
IF OBJECT_ID(N'MediQ.PublicQueueVisit', N'U') IS NULL
CREATE TABLE MediQ.PublicQueueVisit
(
    HospitalCode             varchar(10)   NOT NULL,                  -- รหัสโรงพยาบาล/สาขา เช่น 24191
    ServiceDate              date          NOT NULL,
    VisitCode                char(6)       NOT NULL,                  -- รหัสติดตามบน QR
    QueueNumber              varchar(10)   NOT NULL,
    SnapshotVersion          bigint        NOT NULL,                  -- เก่ากว่าที่มีอยู่ = ถูกข้าม
    CurrentStepIndex         int           NOT NULL,
    StepCount                int           NOT NULL,
    CurrentDepartmentName    nvarchar(60)  NOT NULL,
    CurrentStatusCode        varchar(12)   NOT NULL,                  -- waiting / called / serving / done / skipped / cancelled
    CurrentCounterName       nvarchar(40)  NULL,
    CalledDoctorName         nvarchar(60)  NULL,
    RequestedDoctorName      nvarchar(60)  NULL,
    ColorHexCode             char(7)       NOT NULL,
    QueuePosition            int           NOT NULL,
    EstimatedWaitMinutes     int           NOT NULL,
    JourneyStepsJson         nvarchar(max) NOT NULL,
    VisitCreatedAt           datetime2(3)  NOT NULL,
    CalledAt                 datetime2(3)  NULL,
    ReceivedAt               datetime2(3)  NOT NULL CONSTRAINT DF_MediQ_PublicQueueVisit_ReceivedAt DEFAULT SYSDATETIME(),
    CONSTRAINT PK_MediQ_PublicQueueVisit PRIMARY KEY (HospitalCode, ServiceDate, VisitCode),
    CONSTRAINT CK_MediQ_PublicQueueVisit_StatusCode CHECK (CurrentStatusCode IN ('waiting', 'called', 'serving', 'done', 'skipped', 'cancelled')),
    CONSTRAINT CK_MediQ_PublicQueueVisit_JourneyStepsJson CHECK (ISJSON(JourneyStepsJson) = 1)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_MediQ_PublicQueueVisit_VisitCode' AND object_id = OBJECT_ID(N'MediQ.PublicQueueVisit'))
CREATE INDEX IX_MediQ_PublicQueueVisit_VisitCode ON MediQ.PublicQueueVisit (HospitalCode, VisitCode, ServiceDate DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_MediQ_PublicQueueVisit_QueueNumber' AND object_id = OBJECT_ID(N'MediQ.PublicQueueVisit'))
CREATE INDEX IX_MediQ_PublicQueueVisit_QueueNumber ON MediQ.PublicQueueVisit (HospitalCode, QueueNumber, ServiceDate DESC);
GO

/* บัญชี SQL ของแต่ละสาขา -> รหัสโรงพยาบาลที่บัญชีนั้นเขียนได้ */
IF OBJECT_ID(N'MediQ.HospitalSender', N'U') IS NULL
CREATE TABLE MediQ.HospitalSender
(
    HospitalCode  varchar(10) NOT NULL CONSTRAINT PK_MediQ_HospitalSender PRIMARY KEY,
    SqlLoginName  sysname     NOT NULL,
    AddedAt       datetime2(0) NOT NULL CONSTRAINT DF_MediQ_HospitalSender_AddedAt DEFAULT SYSDATETIME()
);
GO

/* โรงพยาบาลเรียกตัวนี้ (เป็นชุด JSON array): เขียนได้เฉพาะรหัสโรงพยาบาลของบัญชีที่ล็อกอินเข้ามา
   เวอร์ชันที่เก่ากว่า/เท่ากับที่มีอยู่จะถูกข้าม คืนจำนวนแถวที่รับจริง */
CREATE OR ALTER PROCEDURE MediQ.UpsertPublicQueueVisit
    @hospitalCode varchar(10),
    @visitsJson   nvarchar(max)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF ISJSON(@visitsJson) <> 1
        THROW 50001, N'visitsJson ต้องเป็น JSON array', 1;
    IF NOT EXISTS (SELECT 1 FROM MediQ.HospitalSender WHERE HospitalCode = @hospitalCode AND SqlLoginName = ORIGINAL_LOGIN())
        THROW 50003, N'บัญชีนี้ไม่ได้รับอนุญาตให้ส่งข้อมูลของโรงพยาบาลรหัสนี้', 1;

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

    MERGE MediQ.PublicQueueVisit AS target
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

/* ลบข้อมูลเก่า (ตั้ง SQL Agent เรียกวันละครั้ง) — ผู้ป่วยไม่จำเป็นต้องเห็นคิวของเมื่อวาน */
CREATE OR ALTER PROCEDURE MediQ.PurgeOldPublicQueueVisit
    @keepDays int = 2
AS
BEGIN
    SET NOCOUNT ON;
    DELETE FROM MediQ.PublicQueueVisit WHERE ServiceDate < DATEADD(DAY, -@keepDays, CAST(SYSDATETIME() AS date));
    SELECT DeletedRowCount = @@ROWCOUNT;
END
GO

/* บัญชีที่เว็บออนไลน์ใช้ "ดึง": อ่านตารางคิวสาธารณะเท่านั้น (ไม่มีสิทธิ์เขียน ไม่มีสิทธิ์อ่านตารางอื่นของ AIA-GO) */
USE [master];
GO
IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'mediq_online_reader')
BEGIN
    DECLARE @createLoginSql nvarchar(max) =
        N'CREATE LOGIN [mediq_online_reader] WITH PASSWORD = N''' + REPLACE(N'$(ReaderPassword)', N'''', N'''''') +
        N''', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF, DEFAULT_DATABASE = [$(AiagoDatabase)];';
    EXEC (@createLoginSql);
END
GO
USE [$(AiagoDatabase)];
GO
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mediq_online_reader')
    CREATE USER [mediq_online_reader] FOR LOGIN [mediq_online_reader];
GRANT SELECT ON OBJECT::MediQ.PublicQueueVisit TO [mediq_online_reader];
GRANT EXECUTE ON OBJECT::MediQ.PurgeOldPublicQueueVisit TO [mediq_online_reader];
GO

PRINT N'เสร็จ: AIA-GO พร้อมรับข้อมูลคิว (schema MediQ) — ต่อไปเพิ่มสาขาด้วย 010_add_hospital_to_AIAGO.sql';
GO
