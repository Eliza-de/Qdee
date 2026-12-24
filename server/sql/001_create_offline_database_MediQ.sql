/*
  MediQ — ฐานข้อมูลฝั่งโรงพยาบาล (ออฟไลน์)                                  สร้างบน: NUTZAA

  สิ่งที่สคริปต์นี้ทำ (ทั้งหมดอยู่ในฐาน MediQ ที่สร้างใหม่ — ไม่แตะ BITHIS, Que_lcb หรือฐานอื่นเลย):
    1) สร้างฐาน MediQ (collation Thai_CI_AI_KS_WS ตรงกับ HIS)
    2) สร้างตารางทั้งหมดของระบบคิว + ตารางส่งข้อมูลไปฝั่งออนไลน์ (OnlineSyncPendingVisit)
    3) สร้าง login/user "mediq_app" ที่มีสิทธิ์เฉพาะฐาน MediQ (อ่าน/เขียนข้อมูล ไม่มีสิทธิ์แก้โครงสร้าง ไม่เห็นฐานอื่น)
       แอปต้องใช้บัญชีนี้ ไม่ใช้บัญชี sysadmin (bit)

  รันซ้ำได้ปลอดภัย (ตรวจ IF NOT EXISTS ทุกจุด) และไม่ลบข้อมูลใด ๆ

  วิธีรัน (sqlcmd) — ตั้งรหัสผ่านของ mediq_app ผ่านตัวแปร ไม่ฝังในไฟล์:
    sqlcmd -S NUTZAA -U <ผู้ดูแล> -v AppLoginPassword="<รหัสผ่านที่เดายาก>" -i 001_create_offline_database_MediQ.sql

  กฎการตั้งชื่อ: ใช้ชื่อเต็มที่สื่อความหมาย (ตาม CLAUDE.MD ของโปรเจกต์ Smart-Que)
*/
-- SQLCMD guard: this script needs SQLCMD variables (dollar-parenthesis names). In plain SSMS they are NOT replaced and the script would run in the wrong database.
-- Turn on Query > SQLCMD Mode (or use sqlcmd -v ...). Without it nothing below is executed.
IF N'$(AppLoginPassword)' LIKE N'$' + N'(%'
BEGIN
    RAISERROR(N'STOP: turn on Query > SQLCMD Mode (or run with sqlcmd -v). Nothing was changed.', 16, 1);
    SET NOEXEC ON;
END
GO
:on error exit
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;   -- sqlcmd ปิดไว้เป็นค่าเริ่มต้น แต่ filtered index ต้องเปิด
GO

IF DB_ID(N'MediQ') IS NULL
BEGIN
    CREATE DATABASE [MediQ] COLLATE Thai_CI_AI_KS_WS;
    PRINT N'สร้างฐาน MediQ แล้ว';
END
ELSE PRINT N'มีฐาน MediQ อยู่แล้ว — ข้ามขั้นตอนสร้างฐาน';
GO

USE [MediQ];
GO

/* ---------------------------------------------------------------------------------------------
   ข้อมูลหลัก: แผนก ห้อง/จุดบริการ แพทย์
   --------------------------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Department', N'U') IS NULL
CREATE TABLE dbo.Department
(
    DepartmentCode          varchar(5)    COLLATE Thai_CI_AI_KS_WS NOT NULL,
    QueueNumberPrefix       char(1)       COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- ตัวอักษรนำหน้าเลขคิว เช่น A
    ThaiName                nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    EnglishName             nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_Department_EnglishName DEFAULT N'',
    ColorHexCode            char(7)       COLLATE Thai_CI_AI_KS_WS NOT NULL,
    IconEmoji               nvarchar(8)   COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_Department_IconEmoji DEFAULT N'',
    AverageServiceMinutes   int           NOT NULL CONSTRAINT DF_Department_AverageServiceMinutes DEFAULT 5,
    IsExamRoomDepartment    bit           NOT NULL CONSTRAINT DF_Department_IsExamRoomDepartment DEFAULT 0, -- ผู้ป่วยกดบัตรที่ตู้ได้
    IsAdditionalService     bit           NOT NULL CONSTRAINT DF_Department_IsAdditionalService DEFAULT 0,  -- ห้องตรวจเลือกส่งต่อมาได้ (เจาะเลือด เอกซเรย์ ...)
    AdditionalServiceOrder  int           NULL,
    DisplayOrder            int           NOT NULL CONSTRAINT DF_Department_DisplayOrder DEFAULT 0,
    IsRetired               bit           NOT NULL CONSTRAINT DF_Department_IsRetired DEFAULT 0,   -- แผนกที่ถูกลบ: เก็บแถวไว้ให้ประวัติคิวอ้างอิง แต่ไม่โหลดมาใช้
    CONSTRAINT PK_Department PRIMARY KEY (DepartmentCode),
    CONSTRAINT CK_Department_ColorHexCode CHECK (ColorHexCode LIKE '#[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]')
);
GO
-- ตัวอักษรนำหน้าเลขคิวห้ามซ้ำเฉพาะระหว่างแผนกที่ยังใช้งาน
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_Department_QueueNumberPrefix_Active' AND object_id = OBJECT_ID(N'dbo.Department'))
CREATE UNIQUE INDEX UX_Department_QueueNumberPrefix_Active ON dbo.Department (QueueNumberPrefix) WHERE IsRetired = 0;
GO

IF OBJECT_ID(N'dbo.DepartmentCounter', N'U') IS NULL
CREATE TABLE dbo.DepartmentCounter
(
    DepartmentCode  varchar(5)    COLLATE Thai_CI_AI_KS_WS NOT NULL,
    CounterName     nvarchar(40)  COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- ห้องตรวจ 5, ช่อง 1, ...
    DisplayOrder    int           NOT NULL,
    CONSTRAINT PK_DepartmentCounter PRIMARY KEY (DepartmentCode, CounterName),
    CONSTRAINT FK_DepartmentCounter_Department FOREIGN KEY (DepartmentCode) REFERENCES dbo.Department (DepartmentCode)
);
GO

IF OBJECT_ID(N'dbo.Doctor', N'U') IS NULL
CREATE TABLE dbo.Doctor
(
    DoctorCode   varchar(20)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    ThaiName     nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    IsActive     bit           NOT NULL CONSTRAINT DF_Doctor_IsActive DEFAULT 1,
    CONSTRAINT PK_Doctor PRIMARY KEY (DoctorCode)
);
GO

IF OBJECT_ID(N'dbo.DoctorDepartment', N'U') IS NULL   -- แพทย์ประจำห้องตรวจแผนกไหน (ไม่มีแถว = ทุกแผนก)
CREATE TABLE dbo.DoctorDepartment
(
    DoctorCode      varchar(20) COLLATE Thai_CI_AI_KS_WS NOT NULL,
    DepartmentCode  varchar(5)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    CONSTRAINT PK_DoctorDepartment PRIMARY KEY (DoctorCode, DepartmentCode),
    CONSTRAINT FK_DoctorDepartment_Doctor FOREIGN KEY (DoctorCode) REFERENCES dbo.Doctor (DoctorCode) ON DELETE CASCADE,
    CONSTRAINT FK_DoctorDepartment_Department FOREIGN KEY (DepartmentCode) REFERENCES dbo.Department (DepartmentCode)
);
GO

IF OBJECT_ID(N'dbo.DoctorRoomAssignment', N'U') IS NULL   -- วันนี้แพทย์นั่งห้องไหน (แยกตามวัน)
CREATE TABLE dbo.DoctorRoomAssignment
(
    ServiceDate     date         NOT NULL,
    DepartmentCode  varchar(5)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    CounterName     nvarchar(40) COLLATE Thai_CI_AI_KS_WS NOT NULL,
    DoctorCode      varchar(20)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    CONSTRAINT PK_DoctorRoomAssignment PRIMARY KEY (ServiceDate, DepartmentCode, CounterName),
    CONSTRAINT FK_DoctorRoomAssignment_Doctor FOREIGN KEY (DoctorCode) REFERENCES dbo.Doctor (DoctorCode) ON DELETE CASCADE
);
GO

/* ---------------------------------------------------------------------------------------------
   คิว: 1 เลขคิว = 1 QueueVisit (ติดตัวผู้ป่วยตลอดทาง) มีหลาย QueueTicket (หนึ่งรายการต่อหนึ่ง Step)
   ข้อมูลระบุตัวผู้ป่วย (ชื่อ/HN/เบอร์) อยู่ที่ QueueVisit ที่เดียว และไม่ถูกส่งไปฝั่งออนไลน์
   --------------------------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.QueueNumberCounter', N'U') IS NULL   -- เลขคิวล่าสุดของแต่ละแผนกในแต่ละวัน (รีเซ็ตเองเพราะแยกตามวัน)
CREATE TABLE dbo.QueueNumberCounter
(
    ServiceDate     date        NOT NULL,
    DepartmentCode  varchar(5)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    LastNumber      int         NOT NULL,
    CONSTRAINT PK_QueueNumberCounter PRIMARY KEY (ServiceDate, DepartmentCode),
    CONSTRAINT FK_QueueNumberCounter_Department FOREIGN KEY (DepartmentCode) REFERENCES dbo.Department (DepartmentCode)
);
GO

IF OBJECT_ID(N'dbo.QueueVisit', N'U') IS NULL
CREATE TABLE dbo.QueueVisit
(
    VisitCode                 char(6)       COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- รหัสติดตามบน QR (ไม่ซ้ำภายในวัน)
    ServiceDate               date          NOT NULL,
    QueueNumber               varchar(10)   COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- A007
    PriorityCode              varchar(12)   COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- emergency / elderly / appointment / normal
    PatientName               nvarchar(80)  COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_QueueVisit_PatientName DEFAULT N'',
    HospitalNumber            nvarchar(20)  COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_QueueVisit_HospitalNumber DEFAULT N'',
    PhoneNumber               nvarchar(20)  COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_QueueVisit_PhoneNumber DEFAULT N'',
    JourneyDepartmentCodes    varchar(100)  COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- ลำดับแผนกทั้งเส้นทาง คั่นด้วยจุลภาค เช่น GEN,LAB,FIN,PHA
    CreatedAt                 datetime2(3)  NOT NULL CONSTRAINT DF_QueueVisit_CreatedAt DEFAULT SYSDATETIME(),
    CONSTRAINT PK_QueueVisit PRIMARY KEY (ServiceDate, VisitCode)
);
GO

IF OBJECT_ID(N'dbo.QueueTicket', N'U') IS NULL
CREATE TABLE dbo.QueueTicket
(
    QueueTicketId          uniqueidentifier NOT NULL CONSTRAINT DF_QueueTicket_QueueTicketId DEFAULT NEWSEQUENTIALID(),
    ServiceDate            date          NOT NULL,
    VisitCode              char(6)       COLLATE Thai_CI_AI_KS_WS NOT NULL,
    StepIndex              int           NOT NULL,                               -- 0 = ห้องตรวจ, 1.. = Step ถัดไป
    DepartmentCode         varchar(5)    COLLATE Thai_CI_AI_KS_WS NOT NULL,
    StatusCode             varchar(12)   COLLATE Thai_CI_AI_KS_WS NOT NULL,       -- waiting / called / serving / done / skipped / cancelled
    CounterName            nvarchar(40)  COLLATE Thai_CI_AI_KS_WS NULL,
    RequestedDoctorCode    varchar(20)   COLLATE Thai_CI_AI_KS_WS NULL,           -- แพทย์ที่ผู้ป่วยเลือกที่ตู้ (Step แรกเท่านั้น)
    RequestedDoctorName    nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NULL,
    CalledDoctorCode       varchar(20)   COLLATE Thai_CI_AI_KS_WS NULL,           -- แพทย์ที่อยู่ในห้องตอนเรียก (เก็บชื่อไว้เผื่อภายหลังแก้/ลบแพทย์)
    CalledDoctorName       nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NULL,
    RecallCount            int           NOT NULL CONSTRAINT DF_QueueTicket_RecallCount DEFAULT 0,
    CreatedAt              datetime2(3)  NOT NULL,                                -- เข้าคิวของ Step นี้
    CalledAt               datetime2(3)  NULL,
    ServedAt               datetime2(3)  NULL,
    CompletedAt            datetime2(3)  NULL,
    CONSTRAINT PK_QueueTicket PRIMARY KEY NONCLUSTERED (QueueTicketId),
    CONSTRAINT UQ_QueueTicket_VisitStep UNIQUE (ServiceDate, VisitCode, StepIndex),
    CONSTRAINT FK_QueueTicket_Visit FOREIGN KEY (ServiceDate, VisitCode) REFERENCES dbo.QueueVisit (ServiceDate, VisitCode),
    CONSTRAINT FK_QueueTicket_Department FOREIGN KEY (DepartmentCode) REFERENCES dbo.Department (DepartmentCode),
    CONSTRAINT CK_QueueTicket_StatusCode CHECK (StatusCode IN ('waiting', 'called', 'serving', 'done', 'skipped', 'cancelled'))
);
GO
-- คิวที่รออยู่ของแผนกหนึ่ง เรียงตามเวลา — คำถามที่ถามบ่อยที่สุด
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_QueueTicket_WaitingByDepartment' AND object_id = OBJECT_ID(N'dbo.QueueTicket'))
CREATE INDEX IX_QueueTicket_WaitingByDepartment ON dbo.QueueTicket (ServiceDate, DepartmentCode, StatusCode, CreatedAt) INCLUDE (VisitCode, StepIndex);
GO

/* ---------------------------------------------------------------------------------------------
   ผู้ใช้ สิทธิ์ การเข้าสู่ระบบ บันทึกการใช้งาน
   --------------------------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.AppUser', N'U') IS NULL
CREATE TABLE dbo.AppUser
(
    UserCode              varchar(30)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    DisplayName           nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    RoleCode              varchar(20)   COLLATE Thai_CI_AI_KS_WS NOT NULL,       -- admin / supervisor / staff / reporter
    LinkedDoctorCode      varchar(20)   COLLATE Thai_CI_AI_KS_WS NULL,
    IsActive              bit           NOT NULL CONSTRAINT DF_AppUser_IsActive DEFAULT 1,
    PasswordSalt          char(32)      COLLATE Thai_CI_AI_KS_WS NOT NULL,
    PasswordHash          char(128)     COLLATE Thai_CI_AI_KS_WS NOT NULL,       -- scrypt
    MustChangePassword    bit           NOT NULL CONSTRAINT DF_AppUser_MustChangePassword DEFAULT 1,
    CreatedAt             datetime2(3)  NOT NULL CONSTRAINT DF_AppUser_CreatedAt DEFAULT SYSDATETIME(),
    LastLoginAt           datetime2(3)  NULL,
    CONSTRAINT PK_AppUser PRIMARY KEY (UserCode)
);
GO

IF OBJECT_ID(N'dbo.AppUserDepartment', N'U') IS NULL   -- จำกัดแผนกที่ทำงานได้ (ไม่มีแถว = ทุกแผนก)
CREATE TABLE dbo.AppUserDepartment
(
    UserCode        varchar(30) COLLATE Thai_CI_AI_KS_WS NOT NULL,
    DepartmentCode  varchar(5)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    CONSTRAINT PK_AppUserDepartment PRIMARY KEY (UserCode, DepartmentCode),
    CONSTRAINT FK_AppUserDepartment_User FOREIGN KEY (UserCode) REFERENCES dbo.AppUser (UserCode) ON DELETE CASCADE,
    CONSTRAINT FK_AppUserDepartment_Department FOREIGN KEY (DepartmentCode) REFERENCES dbo.Department (DepartmentCode)
);
GO

IF OBJECT_ID(N'dbo.AppUserSession', N'U') IS NULL   -- เก็บเฉพาะ sha256 ของ token ไม่เก็บ token จริง
CREATE TABLE dbo.AppUserSession
(
    SessionTokenHash  char(64)     COLLATE Thai_CI_AI_KS_WS NOT NULL,
    UserCode          varchar(30)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    ExpiresAt         datetime2(3) NOT NULL,
    CONSTRAINT PK_AppUserSession PRIMARY KEY (SessionTokenHash),
    CONSTRAINT FK_AppUserSession_User FOREIGN KEY (UserCode) REFERENCES dbo.AppUser (UserCode) ON DELETE CASCADE
);
GO

IF OBJECT_ID(N'dbo.AuditLog', N'U') IS NULL
CREATE TABLE dbo.AuditLog
(
    AuditLogId    bigint IDENTITY(1,1) NOT NULL,
    OccurredAt    datetime2(3)  NOT NULL CONSTRAINT DF_AuditLog_OccurredAt DEFAULT SYSDATETIME(),
    UserCode      varchar(30)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    ActionName    varchar(40)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    DetailJson    nvarchar(max) COLLATE Thai_CI_AI_KS_WS NULL,
    CONSTRAINT PK_AuditLog PRIMARY KEY (AuditLogId)
);
GO

/* ---------------------------------------------------------------------------------------------
   เครื่องพิมพ์บัตรคิว จอเรียกคิว และสื่อบนจอ
   --------------------------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Printer', N'U') IS NULL
CREATE TABLE dbo.Printer
(
    PrinterCode    varchar(20)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    PrinterName    nvarchar(60)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    LocationName   nvarchar(80)  COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_Printer_LocationName DEFAULT N'',
    IsEnabled      bit           NOT NULL CONSTRAINT DF_Printer_IsEnabled DEFAULT 1,
    IsDefault      bit           NOT NULL CONSTRAINT DF_Printer_IsDefault DEFAULT 0,
    CONSTRAINT PK_Printer PRIMARY KEY (PrinterCode)
);
GO

IF OBJECT_ID(N'dbo.PrinterRoute', N'U') IS NULL   -- ตู้กดบัตร (IP) → เครื่องพิมพ์
CREATE TABLE dbo.PrinterRoute
(
    KioskIpAddress  varchar(45) COLLATE Thai_CI_AI_KS_WS NOT NULL,
    PrinterCode     varchar(20) COLLATE Thai_CI_AI_KS_WS NOT NULL,
    CONSTRAINT PK_PrinterRoute PRIMARY KEY (KioskIpAddress),
    CONSTRAINT FK_PrinterRoute_Printer FOREIGN KEY (PrinterCode) REFERENCES dbo.Printer (PrinterCode) ON DELETE CASCADE
);
GO

IF OBJECT_ID(N'dbo.PrintJob', N'U') IS NULL
CREATE TABLE dbo.PrintJob
(
    PrintJobId     uniqueidentifier NOT NULL CONSTRAINT DF_PrintJob_PrintJobId DEFAULT NEWSEQUENTIALID(),
    PrinterCode    varchar(20)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    VisitCode      char(6)       COLLATE Thai_CI_AI_KS_WS NOT NULL,
    QueueNumber    varchar(10)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    ReasonCode     varchar(10)   COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- new / reprint
    StatusCode     varchar(10)   COLLATE Thai_CI_AI_KS_WS NOT NULL,   -- pending / claimed / done / failed
    ErrorMessage   nvarchar(200) COLLATE Thai_CI_AI_KS_WS NULL,
    CreatedAt      datetime2(3)  NOT NULL CONSTRAINT DF_PrintJob_CreatedAt DEFAULT SYSDATETIME(),
    ClaimedAt      datetime2(3)  NULL,
    CompletedAt    datetime2(3)  NULL,
    CONSTRAINT PK_PrintJob PRIMARY KEY (PrintJobId),
    CONSTRAINT FK_PrintJob_Printer FOREIGN KEY (PrinterCode) REFERENCES dbo.Printer (PrinterCode) ON DELETE CASCADE
);
GO

IF OBJECT_ID(N'dbo.DisplayScreen', N'U') IS NULL
CREATE TABLE dbo.DisplayScreen
(
    ScreenCode   varchar(30)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    ScreenName   nvarchar(40) COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_DisplayScreen_ScreenName DEFAULT N'',
    LayoutCode   varchar(20)  COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_DisplayScreen_LayoutCode DEFAULT 'classic',   -- รูปแบบหน้าจอ: classic rooms focus list video
    CONSTRAINT PK_DisplayScreen PRIMARY KEY (ScreenCode)
);
GO

IF OBJECT_ID(N'dbo.DisplayScreenDepartment', N'U') IS NULL   -- จอนี้แสดงแผนกไหน (ไม่มีแถว = ทุกแผนก)
CREATE TABLE dbo.DisplayScreenDepartment
(
    ScreenCode      varchar(30) COLLATE Thai_CI_AI_KS_WS NOT NULL,
    DepartmentCode  varchar(5)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    CONSTRAINT PK_DisplayScreenDepartment PRIMARY KEY (ScreenCode, DepartmentCode),
    CONSTRAINT FK_DisplayScreenDepartment_Screen FOREIGN KEY (ScreenCode) REFERENCES dbo.DisplayScreen (ScreenCode) ON DELETE CASCADE,
    CONSTRAINT FK_DisplayScreenDepartment_Department FOREIGN KEY (DepartmentCode) REFERENCES dbo.Department (DepartmentCode)
);
GO

IF OBJECT_ID(N'dbo.DisplaySetting', N'U') IS NULL   -- ชื่อโรงพยาบาลบนจอ (มีแถวเดียว)
CREATE TABLE dbo.DisplaySetting
(
    DisplaySettingId   tinyint       NOT NULL CONSTRAINT DF_DisplaySetting_Id DEFAULT 1,
    OrganizationName   nvarchar(100) COLLATE Thai_CI_AI_KS_WS NOT NULL CONSTRAINT DF_DisplaySetting_OrganizationName DEFAULT N'',
    LogoFileName       varchar(80)   COLLATE Thai_CI_AI_KS_WS NULL,
    CONSTRAINT PK_DisplaySetting PRIMARY KEY (DisplaySettingId),
    CONSTRAINT CK_DisplaySetting_SingleRow CHECK (DisplaySettingId = 1)
);
GO

IF OBJECT_ID(N'dbo.DisplayAnnouncement', N'U') IS NULL
CREATE TABLE dbo.DisplayAnnouncement
(
    DisplayAnnouncementId  int IDENTITY(1,1) NOT NULL,
    AnnouncementText       nvarchar(300) COLLATE Thai_CI_AI_KS_WS NOT NULL,
    IsActive               bit           NOT NULL CONSTRAINT DF_DisplayAnnouncement_IsActive DEFAULT 1,
    DisplayOrder           int           NOT NULL,
    CONSTRAINT PK_DisplayAnnouncement PRIMARY KEY (DisplayAnnouncementId)
);
GO

IF OBJECT_ID(N'dbo.DisplayVideo', N'U') IS NULL   -- ตัวไฟล์วิดีโออยู่บนดิสก์ของเซิร์ฟเวอร์ ตารางนี้เก็บเฉพาะรายการ
CREATE TABLE dbo.DisplayVideo
(
    DisplayVideoId  uniqueidentifier NOT NULL CONSTRAINT DF_DisplayVideo_Id DEFAULT NEWSEQUENTIALID(),
    FileName        varchar(80)   COLLATE Thai_CI_AI_KS_WS NOT NULL,
    VideoName       nvarchar(80)  COLLATE Thai_CI_AI_KS_WS NOT NULL,
    FileSizeBytes   bigint        NOT NULL,
    IsActive        bit           NOT NULL CONSTRAINT DF_DisplayVideo_IsActive DEFAULT 1,
    PlayOrder       int           NOT NULL CONSTRAINT DF_DisplayVideo_PlayOrder DEFAULT 0,   -- ลำดับเล่น (น้อยไปมาก)
    CreatedAt       datetime2(3)  NOT NULL CONSTRAINT DF_DisplayVideo_CreatedAt DEFAULT SYSDATETIME(),
    CONSTRAINT PK_DisplayVideo PRIMARY KEY (DisplayVideoId)
);
GO

/* ---------------------------------------------------------------------------------------------
   ส่งข้อมูลไปฝั่งออนไลน์ (ทางเดียว: โรงพยาบาล → อินเทอร์เน็ต)
   ทุกครั้งที่คิวของผู้ป่วยคนหนึ่งเปลี่ยน (หรืออันดับคิวเปลี่ยนเพราะมีคนถูกเรียก) แอปเขียนแถวลงตารางนี้
   ใน transaction เดียวกับข้อมูลคิว แล้ว worker ส่งภาพล่าสุดของผู้ป่วยคนนั้นออกไป
     - แถวเดียวต่อผู้ป่วย: เปลี่ยนซ้ำหลายครั้งก่อนส่ง = ส่งแค่ครั้งเดียว (ส่งสถานะล่าสุด)
     - เน็ตหลุดก็ไม่กระทบการเรียกคิว: แถวสะสมไว้ ส่งตามทันเมื่อเน็ตกลับมา
     - ส่งซ้ำได้โดยไม่เสียหาย: ฝั่งออนไลน์เทียบ SnapshotVersion
   --------------------------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.OnlineSyncPendingVisit', N'U') IS NULL
CREATE TABLE dbo.OnlineSyncPendingVisit
(
    ServiceDate        date         NOT NULL,
    VisitCode          char(6)      COLLATE Thai_CI_AI_KS_WS NOT NULL,
    SnapshotVersion    bigint       NOT NULL,                      -- เพิ่มทุกครั้งที่ถูกมาร์กใหม่ (ใช้ตัดข้อมูลเก่ากว่าที่มาถึงทีหลัง)
    MarkedAt           datetime2(3) NOT NULL CONSTRAINT DF_OnlineSyncPendingVisit_MarkedAt DEFAULT SYSDATETIME(),
    AttemptCount       int          NOT NULL CONSTRAINT DF_OnlineSyncPendingVisit_AttemptCount DEFAULT 0,
    LastAttemptAt      datetime2(3) NULL,
    LastErrorMessage   nvarchar(300) COLLATE Thai_CI_AI_KS_WS NULL,
    CONSTRAINT PK_OnlineSyncPendingVisit PRIMARY KEY (ServiceDate, VisitCode)
);
GO

IF OBJECT_ID(N'dbo.OnlineSyncSequence', N'SO') IS NULL
CREATE SEQUENCE dbo.OnlineSyncSequence AS bigint START WITH 1 INCREMENT BY 1;
GO

/* ---------------------------------------------------------------------------------------------
   บัญชีที่แอปใช้ต่อ DB: สิทธิ์เฉพาะฐาน MediQ (อ่าน + เขียนข้อมูล, ใช้ sequence) ไม่มีสิทธิ์แก้โครงสร้าง ไม่เห็นฐานอื่น
   --------------------------------------------------------------------------------------------- */
USE [master];
GO
IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'mediq_app')
BEGIN
    DECLARE @createLoginSql nvarchar(max) =
        N'CREATE LOGIN [mediq_app] WITH PASSWORD = N''' + REPLACE(N'$(AppLoginPassword)', N'''', N'''''') +
        N''', CHECK_POLICY = ON, CHECK_EXPIRATION = OFF, DEFAULT_DATABASE = [MediQ];';
    EXEC (@createLoginSql);
    PRINT N'สร้าง login mediq_app แล้ว';
END
ELSE PRINT N'มี login mediq_app อยู่แล้ว — ไม่เปลี่ยนรหัสผ่าน';
GO

USE [MediQ];
GO
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mediq_app')
    CREATE USER [mediq_app] FOR LOGIN [mediq_app];
ALTER ROLE db_datareader ADD MEMBER [mediq_app];
ALTER ROLE db_datawriter ADD MEMBER [mediq_app];
GRANT UPDATE ON OBJECT::dbo.OnlineSyncSequence TO [mediq_app];   -- NEXT VALUE FOR ต้องใช้สิทธิ์นี้
GO

PRINT N'เสร็จ: ฐาน MediQ พร้อมใช้งาน';
GO
