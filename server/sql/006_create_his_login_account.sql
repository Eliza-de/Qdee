/*
  MediQ — บัญชีฐานข้อมูลสำหรับ "ล็อกอินด้วยรายชื่อผู้ใช้ของโรงพยาบาล" (โพรซีเจอร์ dbo.Getuid ในฐาน Que_lcb)

  ทำอย่างเดียว: สร้าง login/user ใหม่ที่มีสิทธิ์ EXECUTE เฉพาะ dbo.Getuid — อ่านรายชื่อผู้ใช้ได้ แต่แก้ข้อมูลหรืออ่านตารางอื่นไม่ได้
  ไม่แก้โพรซีเจอร์หรือข้อมูลเดิมของ Smart-Que / HIS   ⚠ รันโดยผู้ดูแลฐานข้อมูลของโรงพยาบาลเอง ตรวจสอบก่อนรัน

  รันซ้ำได้ปลอดภัย:
    sqlcmd -S NUTZAA -U <ผู้ดูแล> -v LoginPassword="<รหัสผ่านที่เดายาก>" -i 006_create_his_login_account.sql
  จากนั้นใส่ HIS_LOGIN_USER=mediq_login และ HIS_LOGIN_PASSWORD=<รหัสผ่านนั้น> ใน server/.env (ห้ามใส่ในแชทหรือ git)
*/
-- SQLCMD guard: this script needs SQLCMD variables (dollar-parenthesis names). In plain SSMS they are NOT replaced and the script would run in the wrong database.
-- Turn on Query > SQLCMD Mode (or use sqlcmd -v ...). Without it nothing below is executed.
IF N'$(LoginPassword)' LIKE N'$' + N'(%'
BEGIN
    RAISERROR(N'STOP: turn on Query > SQLCMD Mode (or run with sqlcmd -v). Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
:on error exit
SET NOCOUNT ON;
GO
USE [master];
GO
IF SUSER_ID(N'mediq_login') IS NULL
BEGIN
    DECLARE @sql nvarchar(max) = N'CREATE LOGIN [mediq_login] WITH PASSWORD = N''' + REPLACE(N'$(LoginPassword)', N'''', N'''''') + N''', CHECK_POLICY = ON, DEFAULT_DATABASE = [Que_lcb];';
    EXEC (@sql);
END
GO
USE [Que_lcb];
GO
IF DATABASE_PRINCIPAL_ID(N'mediq_login') IS NULL
    CREATE USER [mediq_login] FOR LOGIN [mediq_login];
GRANT EXECUTE ON OBJECT::dbo.Getuid TO [mediq_login];
GO
PRINT N'เสร็จ: mediq_login มีสิทธิ์ EXECUTE เฉพาะ dbo.Getuid';
GO
