/*
  Qdee - หา HN ที่ฟังก์ชันของ HIS ตอบ CHECK (ใช้ทดสอบบรรทัด *** บนใบนำทาง) อ่านอย่างเดียว
  รันใน SSMS ที่เซิร์ฟเวอร์ HIS (ฐาน BITHIS)
  เปลี่ยนวันที่ที่บรรทัด SET @d (yyyymmdd) ถ้าวันนี้ยังไม่มีใครได้ CHECK
  HN ขึ้นในวงเล็บ [...] เพื่อให้เห็นช่องว่างครบ 8 ตัวอักษร
*/
SET NOCOUNT ON;
DECLARE @d varchar(8);
SET @d = CONVERT(varchar(8), GETDATE(), 112);

SELECT '[' + r.hn + ']' AS [HN],
       r.acp AS [เวลารับบริการ],
       r.age AS [อายุ],
       r.cku AS [ตรวจสุขภาพประจำปี],
       r.crn AS [โรคเรื้อรัง],
       r.vac AS [วัคซีน]
FROM (
    SELECT a.hn, a.acp, a.age,
           BITHIS.dbo.GPCS_CKU(a.hn) AS cku,
           BITHIS.dbo.GPCS_CRN(a.hn) AS crn,
           BITHIS.dbo.GPCS_VAC(a.hn, a.acp, a.age) AS vac
    FROM (
        SELECT v.hn, v.acp,
               CASE WHEN LEN(v.birth) = 8 AND ISNUMERIC(v.birth) = 1
                    THEN CONVERT(int, LEFT(@d, 4)) - CONVERT(int, LEFT(v.birth, 4))
                         - CASE WHEN SUBSTRING(@d, 5, 4) < SUBSTRING(v.birth, 5, 4) THEN 1 ELSE 0 END
                    ELSE 0 END AS age
        FROM (
            SELECT o.OcmChtNum AS hn, MAX(o.OcmAcpDtm) AS acp, MAX(p.PbsBirDte) AS birth
            FROM BITHIS.dbo.OcmInf o WITH (NOLOCK)
            LEFT JOIN BITHIS.dbo.PbsInf p WITH (NOLOCK) ON p.PbsChtNum = o.OcmChtNum
            WHERE o.OcmAcpDtm LIKE @d + '%' AND o.OcmVstNum <> ''
            GROUP BY o.OcmChtNum
        ) v
    ) a
) r
WHERE r.cku = 'CHECK' OR r.crn = 'CHECK' OR r.vac = 'CHECK'
ORDER BY r.acp DESC;
