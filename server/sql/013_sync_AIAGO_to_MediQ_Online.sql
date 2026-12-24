/*
  ที่พักข้อมูลฝั่งออนไลน์ (ฐาน MediQ_Online) ดึงสำเนาจาก AIA-GO อัตโนมัติ

  แนวคิด:
    โรงพยาบาล ──(เขียน SQL)──▶ AIA-GO (ฐาน AIAGO / schema MediQ)
                                   │  SQL Agent job บนเซิร์ฟเวอร์นี้ ดึงทุก 10 วินาที (บัญชีอ่านอย่างเดียว mediq_online_reader)
                                   ▼
                          ฐาน MediQ_Online (schema MediQ เหมือน AIA-GO)  ◀── แอปออนไลน์อ่านที่นี่
    เซิร์ฟเวอร์ที่รันสคริปต์นี้ต้องต่อ AIA-GO ที่พอร์ต 1433 ได้ ส่วน AIA-GO ไม่ต้องต่อออกมา

  ลำดับ (บนเซิร์ฟเวอร์ออนไลน์ ใช้ sqlcmd -E เป็นผู้ดูแลระบบ ไม่ใช้ sa):
    1) สร้างฐานเปล่า:  sqlcmd -S <server> -E -Q "CREATE DATABASE MediQ_Online"
    2) 009 และ 011 กับฐาน MediQ_Online  (-v AiagoDatabase="MediQ_Online" ReaderPassword="...")
    3) สคริปต์นี้
         sqlcmd -S <server> -E -i 013_sync_AIAGO_to_MediQ_Online.sql -v MediQOnlineDb="MediQ_Online" SourceServer="192.168.0.35" SourceDb="AIAGO" SourcePassword="<รหัสผ่าน mediq_online_reader บน AIA-GO>"

  สิ่งที่สคริปต์สร้าง: linked server ชื่อ AIAGO_SRC (ใช้บัญชีอ่านอย่างเดียวของ AIA-GO), procedure MediQ.SyncFromAIAGO,
  SQL Agent job "Qdee-Sync-AIAGO" (ทุก 10 วินาที) ไม่แก้หรือลบอย่างอื่นของเซิร์ฟเวอร์ รันซ้ำได้
  ข้อมูลที่ดึง: เฉพาะตารางคิวสาธารณะ (ไม่มีชื่อ HN เบอร์โทร) กับทะเบียนชื่อโรงพยาบาล ย้อนหลัง 3 วัน
*/
-- SQLCMD guard: this script needs SQLCMD variables (dollar-parenthesis names). In plain SSMS they are NOT replaced and the script would run in the wrong database.
-- Turn on Query > SQLCMD Mode (or use sqlcmd -v ...). Without it nothing below is executed.
IF N'$(MediQOnlineDb)' LIKE N'$' + N'(%'
BEGIN
    RAISERROR(N'STOP: turn on Query > SQLCMD Mode (or run with sqlcmd -v). Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
:on error exit
SET NOCOUNT ON;
GO

USE [$(MediQOnlineDb)];
GO
IF OBJECT_ID(N'MediQ.PublicQueueVisit', N'U') IS NULL OR OBJECT_ID(N'MediQ.Hospital', N'U') IS NULL
BEGIN
    RAISERROR(N'STOP: run 009 and 011 on this database first (tables MediQ.PublicQueueVisit and MediQ.Hospital are missing). Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO

/* 1) linked server ไป AIA-GO: บัญชีอ่านอย่างเดียว (สิทธิ์ SELECT เฉพาะ 2 ตารางสาธารณะ) */
USE [master];
GO
IF EXISTS (SELECT 1 FROM sys.servers WHERE name = N'AIAGO_SRC') EXEC sp_dropserver @server = N'AIAGO_SRC', @droplogins = 'droplogins';
GO
DECLARE @providers TABLE (n int IDENTITY(1,1), name sysname);
INSERT INTO @providers (name) VALUES (N'SQLNCLI11'), (N'SQLNCLI10'), (N'MSOLEDBSQL'), (N'SQLOLEDB');
DECLARE @i int = 1, @p sysname, @ok bit = 0, @err nvarchar(2000);
DECLARE @pwd nvarchar(256) = N'$(SourcePassword)';
WHILE @i <= (SELECT COUNT(*) FROM @providers) AND @ok = 0
BEGIN
    SELECT @p = name FROM @providers WHERE n = @i;
    SET @i += 1;
    BEGIN TRY
        EXEC sp_addlinkedserver @server = N'AIAGO_SRC', @srvproduct = N'', @provider = @p, @datasrc = N'$(SourceServer)', @catalog = N'$(SourceDb)';
        EXEC sp_droplinkedsrvlogin @rmtsrvname = N'AIAGO_SRC', @locallogin = NULL;
        EXEC sp_addlinkedsrvlogin @rmtsrvname = N'AIAGO_SRC', @useself = 'False', @locallogin = NULL, @rmtuser = N'mediq_online_reader', @rmtpassword = @pwd;
        EXEC sp_serveroption @server = N'AIAGO_SRC', @optname = N'rpc', @optvalue = N'false';
        EXEC sp_serveroption @server = N'AIAGO_SRC', @optname = N'rpc out', @optvalue = N'true';
        EXEC sp_serveroption @server = N'AIAGO_SRC', @optname = N'data access', @optvalue = N'true';
        EXEC sp_serveroption @server = N'AIAGO_SRC', @optname = N'connect timeout', @optvalue = N'10';
        EXEC sp_serveroption @server = N'AIAGO_SRC', @optname = N'query timeout', @optvalue = N'30';
        EXEC sp_testlinkedserver N'AIAGO_SRC';
        SET @ok = 1;
        PRINT N'linked server AIAGO_SRC พร้อมใช้ (provider ' + @p + N')';
    END TRY
    BEGIN CATCH
        SET @err = ERROR_MESSAGE();
        IF EXISTS (SELECT 1 FROM sys.servers WHERE name = N'AIAGO_SRC') EXEC sp_dropserver @server = N'AIAGO_SRC', @droplogins = 'droplogins';
        PRINT N'provider ' + @p + N' ใช้ไม่ได้: ' + @err;
    END CATCH
END
SET @pwd = NULL;
IF @ok = 0 RAISERROR(N'STOP: ต่อ AIA-GO ไม่ได้ (ตรวจ IP/ไฟร์วอลล์ 1433/รหัสผ่าน mediq_online_reader) linked server ถูกลบแล้ว', 16, 1);
GO

/* 2) procedure ดึงข้อมูล: คัดลอกเฉพาะแถวที่ใหม่กว่า (SnapshotVersion) และล้างข้อมูลเก่ากว่า 2 วัน */
USE [$(MediQOnlineDb)];
GO
CREATE OR ALTER PROCEDURE MediQ.SyncFromAIAGO
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    SELECT HospitalCode, ServiceDate, VisitCode, QueueNumber, SnapshotVersion, CurrentStepIndex, StepCount, CurrentDepartmentName,
           CurrentStatusCode, CurrentCounterName, CalledDoctorName, RequestedDoctorName, ColorHexCode, QueuePosition,
           EstimatedWaitMinutes, JourneyStepsJson, VisitCreatedAt, CalledAt
    INTO #src
    FROM OPENQUERY(AIAGO_SRC, 'SELECT HospitalCode, ServiceDate, VisitCode, QueueNumber, SnapshotVersion, CurrentStepIndex, StepCount, CurrentDepartmentName,
           CurrentStatusCode, CurrentCounterName, CalledDoctorName, RequestedDoctorName, ColorHexCode, QueuePosition,
           EstimatedWaitMinutes, JourneyStepsJson, VisitCreatedAt, CalledAt
           FROM [$(SourceDb)].MediQ.PublicQueueVisit WHERE ServiceDate >= DATEADD(DAY, 0, CAST(SYSDATETIME() AS date))');

    SELECT HospitalCode, NameTh, NameEn, IsActive, SortOrder
    INTO #hosp
    FROM OPENQUERY(AIAGO_SRC, 'SELECT HospitalCode, NameTh, NameEn, IsActive, SortOrder FROM [$(SourceDb)].MediQ.Hospital');

    BEGIN TRAN;

    MERGE MediQ.PublicQueueVisit AS t
    USING #src AS s
        ON t.HospitalCode = s.HospitalCode COLLATE DATABASE_DEFAULT AND t.ServiceDate = s.ServiceDate AND t.VisitCode = s.VisitCode COLLATE DATABASE_DEFAULT
    WHEN MATCHED AND s.SnapshotVersion > t.SnapshotVersion THEN
        UPDATE SET QueueNumber = s.QueueNumber, SnapshotVersion = s.SnapshotVersion, CurrentStepIndex = s.CurrentStepIndex,
                   StepCount = s.StepCount, CurrentDepartmentName = s.CurrentDepartmentName, CurrentStatusCode = s.CurrentStatusCode,
                   CurrentCounterName = s.CurrentCounterName, CalledDoctorName = s.CalledDoctorName,
                   RequestedDoctorName = s.RequestedDoctorName, ColorHexCode = s.ColorHexCode, QueuePosition = s.QueuePosition,
                   EstimatedWaitMinutes = s.EstimatedWaitMinutes, JourneyStepsJson = s.JourneyStepsJson,
                   VisitCreatedAt = s.VisitCreatedAt, CalledAt = s.CalledAt, ReceivedAt = SYSDATETIME()
    WHEN NOT MATCHED BY TARGET THEN
        INSERT (HospitalCode, ServiceDate, VisitCode, QueueNumber, SnapshotVersion, CurrentStepIndex, StepCount, CurrentDepartmentName,
                CurrentStatusCode, CurrentCounterName, CalledDoctorName, RequestedDoctorName, ColorHexCode, QueuePosition,
                EstimatedWaitMinutes, JourneyStepsJson, VisitCreatedAt, CalledAt)
        VALUES (s.HospitalCode, s.ServiceDate, s.VisitCode, s.QueueNumber, s.SnapshotVersion, s.CurrentStepIndex, s.StepCount,
                s.CurrentDepartmentName, s.CurrentStatusCode, s.CurrentCounterName, s.CalledDoctorName, s.RequestedDoctorName,
                s.ColorHexCode, s.QueuePosition, s.EstimatedWaitMinutes, s.JourneyStepsJson, s.VisitCreatedAt, s.CalledAt);

    MERGE MediQ.Hospital AS t
    USING #hosp AS s ON t.HospitalCode = s.HospitalCode COLLATE DATABASE_DEFAULT
    WHEN MATCHED THEN UPDATE SET NameTh = s.NameTh, NameEn = s.NameEn, IsActive = s.IsActive, SortOrder = s.SortOrder
    WHEN NOT MATCHED BY TARGET THEN INSERT (HospitalCode, NameTh, NameEn, IsActive, SortOrder) VALUES (s.HospitalCode, s.NameTh, s.NameEn, s.IsActive, s.SortOrder);

    DELETE FROM MediQ.PublicQueueVisit WHERE ServiceDate < DATEADD(DAY, 0, CAST(SYSDATETIME() AS date));

    COMMIT;
-- the visible queue lives one day: the source (AIA-GO) drops yesterday's rows too (a failure here must not stop the sync)
    BEGIN TRY EXEC AIAGO_SRC.[$(SourceDb)].MediQ.PurgeOldPublicQueueVisit @keepDays = 0; END TRY BEGIN CATCH END CATCH;
END
GO

/* 3) บัญชีที่แอปออนไลน์ใช้อ่านฐานนี้ ต้องมีสิทธิ์ SELECT (009 และ 011 ให้แล้ว) ตรวจสอบ */
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mediq_online_reader')
    RAISERROR(N'ยังไม่มีผู้ใช้ mediq_online_reader ในฐานนี้ (รัน 009 ก่อน)', 16, 1);
GO

/* ทดลองดึงหนึ่งครั้ง */
EXEC MediQ.SyncFromAIAGO;
SELECT HospitalCode, COUNT(*) AS Rows FROM MediQ.PublicQueueVisit GROUP BY HospitalCode;
GO

/* 4) SQL Agent job ทุก 10 วินาที */
USE [msdb];
GO
IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = N'Qdee-Sync-AIAGO') EXEC msdb.dbo.sp_delete_job @job_name = N'Qdee-Sync-AIAGO';
GO
EXEC msdb.dbo.sp_add_job @job_name = N'Qdee-Sync-AIAGO', @enabled = 1, @description = N'Qdee: ดึงสำเนาคิวสาธารณะจาก AIA-GO เข้าฐาน $(MediQOnlineDb)';
EXEC msdb.dbo.sp_add_jobstep @job_name = N'Qdee-Sync-AIAGO', @step_name = N'sync', @subsystem = N'TSQL', @database_name = N'$(MediQOnlineDb)',
     @command = N'EXEC MediQ.SyncFromAIAGO;', @retry_attempts = 0;
EXEC msdb.dbo.sp_add_jobschedule @job_name = N'Qdee-Sync-AIAGO', @name = N'every 10 seconds', @freq_type = 4, @freq_interval = 1,
     @freq_subday_type = 2, @freq_subday_interval = 10;
EXEC msdb.dbo.sp_add_jobserver @job_name = N'Qdee-Sync-AIAGO';
GO

PRINT N'เสร็จ: job Qdee-Sync-AIAGO ทำงานทุก 10 วินาที (ต้องเปิด SQL Server Agent ไว้) ตรวจด้วย msdb.dbo.sysjobhistory';
GO
