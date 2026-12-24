/*
  Qdee - ให้สิทธิ์เพิ่มสำหรับ "ใบนำทาง / ใบนำส่งผู้ป่วย" แก่บัญชีที่ Qdee ใช้อ่าน HIS
  รันใน SSMS ที่เซิร์ฟเวอร์ HIS โดยผู้ดูแลฐานข้อมูล (ไม่ต้องเปิด SQLCMD Mode)  รันซ้ำได้ปลอดภัย

  ให้เพิ่มเฉพาะ:
    SELECT  dbo.DepMst        ชื่อแผนกของ visit  -> ช่อง "เคาน์เตอร์"
    SELECT  dbo.DocMst        ชื่อแพทย์           -> ช่อง "แพทย์"
    SELECT  dbo.v_DoctorName  ชื่อแพทย์ (view)
    EXECUTE dbo.GPCS_CKU / dbo.GPCS_CRN / dbo.GPCS_VAC  -> บรรทัด *** ตรวจสุขภาพ / โรคเรื้อรัง / วัคซีน
  อ่านอย่างเดียว ไม่ให้สิทธิ์เขียน/แก้/ลบ ไม่แตะข้อมูลหรือโครงสร้างเดิมของ HIS
  ตัวที่ไม่มีใน HIS นี้จะข้ามไปเอง

  ถ้า Qdee ต่อ HIS ด้วยบัญชีอื่น (ดู HIS_QUEUE_USER หรือ HIS_LOGIN_USER ใน server\.env) แก้ชื่อที่บรรทัด SET @u
*/
USE [BITHIS];
SET NOCOUNT ON;

DECLARE @u sysname;
SET @u = N'mediq_his_reader';

IF DATABASE_PRINCIPAL_ID(@u) IS NULL
BEGIN
    RAISERROR(N'STOP: ไม่พบ user %s ในฐาน BITHIS (แก้ชื่อที่บรรทัด SET @u ให้ตรงกับบัญชีที่ Qdee ใช้) ยังไม่ได้เปลี่ยนอะไร', 16, 1, @u);
    RETURN;
END

DECLARE @obj sysname, @perm varchar(10), @sql nvarchar(400);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR
    SELECT x.obj, x.perm FROM (
        SELECT N'DepMst' AS obj, 'SELECT' AS perm UNION ALL
        SELECT N'DocMst', 'SELECT' UNION ALL
        SELECT N'v_DoctorName', 'SELECT' UNION ALL
        SELECT N'GPCS_CKU', 'EXECUTE' UNION ALL
        SELECT N'GPCS_CRN', 'EXECUTE' UNION ALL
        SELECT N'GPCS_VAC', 'EXECUTE'
    ) x;
OPEN c;
FETCH NEXT FROM c INTO @obj, @perm;
WHILE @@FETCH_STATUS = 0
BEGIN
    IF OBJECT_ID(N'dbo.' + @obj) IS NOT NULL
    BEGIN
        SET @sql = N'GRANT ' + @perm + N' ON OBJECT::dbo.' + QUOTENAME(@obj) + N' TO ' + QUOTENAME(@u) + N';';
        EXEC (@sql);
        PRINT N'OK   ' + @perm + N' dbo.' + @obj;
    END
    ELSE
        PRINT N'skip dbo.' + @obj + N' (ไม่มีใน HIS นี้)';
    FETCH NEXT FROM c INTO @obj, @perm;
END
CLOSE c; DEALLOCATE c;

-- ตรวจผล: สิทธิ์ที่บัญชีนี้มีบนอ็อบเจ็กต์ทั้ง 6
SELECT o.name AS [object], p.permission_name AS [permission], p.state_desc AS [state]
FROM sys.database_permissions p
JOIN sys.objects o ON o.object_id = p.major_id
WHERE p.grantee_principal_id = DATABASE_PRINCIPAL_ID(@u)
  AND o.name IN (N'DepMst', N'DocMst', N'v_DoctorName', N'GPCS_CKU', N'GPCS_CRN', N'GPCS_VAC')
ORDER BY o.name;
