/*
  Qdee - คิวออนไลน์เก็บแค่ "วันนี้" ไม่เก็บข้ามวันที่ใดเลย (ฐาน MediQ_Online บน ASPSMART และ staging AIAGO ของทุกสาขา)

  ปรับ procedure ซิงก์ที่ติดตั้งไว้แล้วทุกตัว (MediQ.SyncFromAIAGO และ MediQ.SyncFromAIAGO_<ชื่อ>) ให้
    1) ดึงจาก AIA-GO เฉพาะแถวของวันนี้ (เดิมย้อนหลัง 3 วัน)
    2) ลบแถวของวันก่อนๆ ออกจาก MediQ_Online ทุกรอบ (เดิมเก็บ 2 วัน)
    3) สั่ง MediQ.PurgeOldPublicQueueVisit @keepDays = 0 ที่ AIA-GO ต้นทางด้วย (ลบวันก่อนๆ ที่ AIA-GO) ผ่าน linked server
       (เปิด rpc out ให้ linked server นั้น ใช้สิทธิ์ EXECUTE ที่ 009 ให้ mediq_online_reader ไว้แล้ว ถ้าสั่งไม่สำเร็จก็ไม่หยุดการซิงก์)
  ไม่แตะข้อมูลวันนี้ ไม่แตะ job ไม่แตะบัญชี รันซ้ำได้ปลอดภัย (ตัวที่ปรับแล้วจะถูกข้าม)

  รันที่ ASPSMART เท่านั้น:
    sqlcmd -S localhost -E -C -d MediQ_Online -b -f 65001 -i 016_keep_today_only_MediQ_Online.sql
  ใช้ฐาน MediQ_Online เท่านั้น ถ้าไม่ใช่ สคริปต์จะหยุดโดยไม่เปลี่ยนอะไร
*/
SET NOCOUNT ON;
GO
IF DB_NAME() <> N'MediQ_Online'
BEGIN
    RAISERROR(N'STOP: run this in database MediQ_Online (sqlcmd -d MediQ_Online). Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
DECLARE @name sysname, @def nvarchar(max), @ls sysname, @cat sysname, @p int, @q int, @pos int, @block nvarchar(max);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR
    SELECT name FROM sys.procedures WHERE schema_id = SCHEMA_ID(N'MediQ') AND name LIKE N'SyncFromAIAGO%';
OPEN c;
FETCH NEXT FROM c INTO @name;
WHILE @@FETCH_STATUS = 0
BEGIN
    SET @def = OBJECT_DEFINITION(OBJECT_ID(N'MediQ.' + @name));
    IF @def IS NULL OR CHARINDEX(N'PurgeOldPublicQueueVisit', @def) > 0
        PRINT N'ข้าม ' + @name + N' (ปรับแล้ว หรืออ่านไม่ได้)';
    ELSE
    BEGIN
        -- the linked server of this procedure: the word after OPENQUERY(
        SET @p = CHARINDEX(N'OPENQUERY(', @def) + LEN(N'OPENQUERY(');
        SET @q = CHARINDEX(N',', @def, @p);
        SET @ls = LTRIM(RTRIM(SUBSTRING(@def, @p, @q - @p)));
        SELECT @cat = [catalog] FROM sys.servers WHERE name = @ls;
        IF @ls IS NULL OR @cat IS NULL OR @p <= LEN(N'OPENQUERY(')
            RAISERROR(N'STOP: cannot find the linked server of %s. Nothing was changed for it.', 10, 1, @name);
        ELSE
        BEGIN
            EXEC sp_serveroption @server = @ls, @optname = N'rpc out', @optvalue = N'true';
            EXEC sp_serveroption @server = @ls, @optname = N'remote proc transaction promotion', @optvalue = N'false';
            -- today only: the pull and the delete
            SET @def = REPLACE(@def, N'DATEADD(DAY, -3, CAST(SYSDATETIME() AS date))', N'DATEADD(DAY, 0, CAST(SYSDATETIME() AS date))');
            SET @def = REPLACE(@def, N'DATEADD(DAY, -2, CAST(SYSDATETIME() AS date))', N'DATEADD(DAY, 0, CAST(SYSDATETIME() AS date))');
            -- after the last COMMIT: ask the source to drop its old rows too
            SET @pos = LEN(@def) - CHARINDEX(REVERSE(N'COMMIT;'), REVERSE(@def)) - LEN(N'COMMIT;') + 2;
            SET @block = NCHAR(13) + NCHAR(10) + N'    BEGIN TRY EXEC ' + QUOTENAME(@ls) + N'.' + QUOTENAME(@cat) + N'.MediQ.PurgeOldPublicQueueVisit @keepDays = 0; END TRY BEGIN CATCH END CATCH;';
            SET @def = LEFT(@def, @pos + LEN(N'COMMIT;') - 1) + @block + SUBSTRING(@def, @pos + LEN(N'COMMIT;'), LEN(@def));
            -- CREATE [OR ALTER] PROCEDURE ... -> CREATE OR ALTER PROCEDURE ...
            SET @def = N'CREATE OR ALTER ' + SUBSTRING(@def, CHARINDEX(N'PROCEDURE', @def), LEN(@def));
            EXEC (@def);
            PRINT N'ปรับแล้ว: ' + @name + N'  (linked server ' + @ls + N', ฐาน ' + @cat + N')';
        END
    END
    FETCH NEXT FROM c INTO @name;
END
CLOSE c;
DEALLOCATE c;
GO
-- ล้างของเก่าทันที (ไม่ต้องรอรอบซิงก์)
DELETE FROM MediQ.PublicQueueVisit WHERE ServiceDate < CAST(SYSDATETIME() AS date);
PRINT N'ลบแถวของวันก่อนๆ ใน MediQ_Online แล้ว: ' + CAST(@@ROWCOUNT AS nvarchar(12));
GO
SELECT HospitalCode, ServiceDate, COUNT(*) AS n FROM MediQ.PublicQueueVisit GROUP BY HospitalCode, ServiceDate ORDER BY ServiceDate, HospitalCode;
GO
