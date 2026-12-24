/*
  ที่พักข้อมูลฝั่งออนไลน์ (MediQ_Online) ดึงสำเนาจาก "AIA-GO ตัวที่สอง" (สาขาที่มี AIA-GO แยกเครื่อง)
  ใช้เมื่อ 013 ถูกใช้ไปแล้วกับ AIA-GO ตัวแรก แต่สาขาอื่นส่งข้อมูลไปที่ AIA-GO อีกเครื่อง

  ทำเหมือน 013 ทุกอย่าง แต่แยกชื่อ ไม่ชนของเดิม:
    linked server   AIAGO_SRC_<SourceName>
    procedure       MediQ.SyncFromAIAGO_<SourceName>
    SQL Agent job   Qdee-Sync-<SourceName>  (ทุก 10 วินาที)
  ก่อนรัน: บนเครื่อง AIA-GO ตัวนั้นต้องรัน 009 และ 011 (และ 010/012 ของแต่ละสาขา) แล้ว
  บนเซิร์ฟเวอร์ออนไลน์ต้องมี 009 และ 011 ในฐาน MediQ_Online (ทำไว้แล้วตอนใช้ 013)

    sqlcmd -S <server ออนไลน์> -E -b -f 65001 -i 014_sync_second_AIAGO_to_MediQ_Online.sql -v MediQOnlineDb="MediQ_Online" SourceName="HOSPITEL" SourceServer="192.168.11.82" SourceDb="AIAGO" SourcePassword="<รหัสผ่าน mediq_online_reader บนเครื่องนั้น>"

  SourceName ใช้ตัวอักษรอังกฤษ/ตัวเลข/ขีดล่างเท่านั้น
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
IF EXISTS (SELECT 1 FROM sys.servers WHERE name = N'AIAGO_SRC_$(SourceName)') EXEC sp_dropserver @server = N'AIAGO_SRC_$(SourceName)', @droplogins = 'droplogins';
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
        EXEC sp_addlinkedserver @server = N'AIAGO_SRC_$(SourceName)', @srvproduct = N'', @provider = @p, @datasrc = N'$(SourceServer)', @catalog = N'$(SourceDb)';
        EXEC sp_droplinkedsrvlogin @rmtsrvname = N'AIAGO_SRC_$(SourceName)', @locallogin = NULL;
        EXEC sp_addlinkedsrvlogin @rmtsrvname = N'AIAGO_SRC_$(SourceName)', @useself = 'False', @locallogin = NULL, @rmtuser = N'mediq_online_reader', @rmtpassword = @pwd;
        EXEC sp_serveroption @server = N'AIAGO_SRC_$(SourceName)', @optname = N'rpc', @optvalue = N'false';
        EXEC sp_serveroption @server = N'AIAGO_SRC_$(SourceName)', @optname = N'rpc out', @optvalue = N'true';
        EXEC sp_serveroption @server = N'AIAGO_SRC_$(SourceName)', @optname = N'data access', @optvalue = N'true';
        EXEC sp_serveroption @server = N'AIAGO_SRC_$(SourceName)', @optname = N'connect timeout', @optvalue = N'10';
        EXEC sp_serveroption @server = N'AIAGO_SRC_$(SourceName)', @optname = N'query timeout', @optvalue = N'30';
        EXEC sp_testlinkedserver N'AIAGO_SRC_$(SourceName)';
        SET @ok = 1;
        PRINT N'linked server AIAGO_SRC_$(SourceName) พร้อมใช้ (provider ' + @p + N')';
    END TRY
    BEGIN CATCH
        SET @err = ERROR_MESSAGE();
        IF EXISTS (SELECT 1 FROM sys.servers WHERE name = N'AIAGO_SRC_$(SourceName)') EXEC sp_dropserver @server = N'AIAGO_SRC_$(SourceName)', @droplogins = 'droplogins';
        PRINT N'provider ' + @p + N' ใช้ไม่ได้: ' + @err;
    END CATCH
END
SET @pwd = NULL;
IF @ok = 0 RAISERROR(N'STOP: ต่อ AIA-GO ไม่ได้ (ตรวจ IP/ไฟร์วอลล์ 1433/รหัสผ่าน mediq_online_reader) linked server ถูกลบแล้ว', 16, 1);
GO

/* 2) procedure ดึงข้อมูล: คัดลอกเฉพาะแถวที่ใหม่กว่า (SnapshotVersion) และล้างข้อมูลเก่ากว่า 2 วัน */
USE [$(MediQOnlineDb)];
GO
CREATE OR ALTER PROCEDURE MediQ.SyncFromAIAGO_$(SourceName)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    SELECT HospitalCode, ServiceDate, VisitCode, QueueNumber, SnapshotVersion, CurrentStepIndex, StepCount, CurrentDepartmentName,
           CurrentStatusCode, CurrentCounterName, CalledDoctorName, RequestedDoctorName, ColorHexCode, QueuePosition,
           EstimatedWaitMinutes, JourneyStepsJson, VisitCreatedAt, CalledAt
    INTO #src
    FROM OPENQUERY(AIAGO_SRC_$(SourceName), 'SELECT HospitalCode, ServiceDate, VisitCode, QueueNumber, SnapshotVersion, CurrentStepIndex, StepCount, CurrentDepartmentName,
           CurrentStatusCode, CurrentCounterName, CalledDoctorName, RequestedDoctorName, ColorHexCode, QueuePosition,
           EstimatedWaitMinutes, JourneyStepsJson, VisitCreatedAt, CalledAt
           FROM [$(SourceDb)].MediQ.PublicQueueVisit WHERE ServiceDate >= DATEADD(DAY, 0, CAST(SYSDATETIME() AS date))');

    SELECT HospitalCode, NameTh, NameEn, IsActive, SortOrder
    INTO #hosp
    FROM OPENQUERY(AIAGO_SRC_$(SourceName), 'SELECT HospitalCode, NameTh, NameEn, IsActive, SortOrder FROM [$(SourceDb)].MediQ.Hospital');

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
    BEGIN TRY EXEC AIAGO_SRC_$(SourceName).[$(SourceDb)].MediQ.PurgeOldPublicQueueVisit @keepDays = 0; END TRY BEGIN CATCH END CATCH;
END
GO

/* 3) บัญชีที่แอปออนไลน์ใช้อ่านฐานนี้ ต้องมีสิทธิ์ SELECT (009 และ 011 ให้แล้ว) ตรวจสอบ */
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mediq_online_reader')
    RAISERROR(N'ยังไม่มีผู้ใช้ mediq_online_reader ในฐานนี้ (รัน 009 ก่อน)', 16, 1);
GO

/* ทดลองดึงหนึ่งครั้ง */
EXEC MediQ.SyncFromAIAGO_$(SourceName);
SELECT HospitalCode, COUNT(*) AS Rows FROM MediQ.PublicQueueVisit GROUP BY HospitalCode;
GO

/* 4) SQL Agent job ทุก 10 วินาที */
USE [msdb];
GO
IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = N'Qdee-Sync-$(SourceName)') EXEC msdb.dbo.sp_delete_job @job_name = N'Qdee-Sync-$(SourceName)';
GO
EXEC msdb.dbo.sp_add_job @job_name = N'Qdee-Sync-$(SourceName)', @enabled = 1, @description = N'Qdee: ดึงสำเนาคิวสาธารณะจาก AIA-GO เข้าฐาน $(MediQOnlineDb)';
EXEC msdb.dbo.sp_add_jobstep @job_name = N'Qdee-Sync-$(SourceName)', @step_name = N'sync', @subsystem = N'TSQL', @database_name = N'$(MediQOnlineDb)',
     @command = N'EXEC MediQ.SyncFromAIAGO_$(SourceName);', @retry_attempts = 0;
EXEC msdb.dbo.sp_add_jobschedule @job_name = N'Qdee-Sync-$(SourceName)', @name = N'every 10 seconds', @freq_type = 4, @freq_interval = 1,
     @freq_subday_type = 2, @freq_subday_interval = 10;
EXEC msdb.dbo.sp_add_jobserver @job_name = N'Qdee-Sync-$(SourceName)';
GO

PRINT N'เสร็จ: job Qdee-Sync-$(SourceName) ทำงานทุก 10 วินาที (ต้องเปิด SQL Server Agent ไว้) ตรวจด้วย msdb.dbo.sysjobhistory';
GO
