// Access to the online database (MediQ_Online). The app logs in with an account that can only read, and call two procedures.
import sql from 'mssql'

let pool
// where the tables live: dbo in the online database of the HTTPS way, MediQ in the AIA-GO database of the pull way (ONLINE_SQL_SCHEMA=MediQ)
const SCHEMA = /^[A-Za-z0-9_]+$/.test(process.env.ONLINE_SQL_SCHEMA || '') ? process.env.ONLINE_SQL_SCHEMA : 'dbo'
const TABLE = `${SCHEMA}.PublicQueueVisit`

// Connects when first needed and again after a drop, so the site starts (and keeps answering "not ready") even when AIA-GO is down or not set up yet.
let connecting = null
async function getPool () {
  if (pool?.connected) return pool
  connecting ??= (async () => {
    pool?.close().catch(() => {})
    const p = new sql.ConnectionPool({
      server: process.env.ONLINE_SQL_SERVER,
      port: process.env.ONLINE_SQL_PORT ? Number(process.env.ONLINE_SQL_PORT) : undefined,
      database: process.env.ONLINE_SQL_DATABASE || 'MediQ_Online',
      user: process.env.ONLINE_SQL_USER,
      password: process.env.ONLINE_SQL_PASSWORD,
      options: { encrypt: process.env.ONLINE_SQL_ENCRYPT !== 'false', trustServerCertificate: process.env.ONLINE_SQL_TRUST_CERT === 'true' },
      pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
      connectionTimeout: 10000,
      requestTimeout: 15000
    })
    p.on('error', () => { if (pool === p) pool = null })
    await p.connect()
    pool = p
  })().finally(() => { connecting = null })
  await connecting
  return pool
}
export const connect = getPool

export const close = () => pool?.close()
export const ping = async () => { await (await getPool()).request().query('SELECT 1 AS ok') }

// accepted = rows that were new or newer than what we had (older / repeated snapshots are ignored by the procedure)
export async function upsertVisits (hospitalCode, visits) {
  const result = await (await getPool()).request().input('hospitalCode', sql.VarChar(10), hospitalCode).input('visitsJson', sql.NVarChar(sql.MAX), JSON.stringify(visits)).execute(`${SCHEMA}.UpsertPublicQueueVisit`)
  return result.recordset[0].AcceptedRowCount
}

export async function purgeOld (keepDays = 2) {
  const result = await (await getPool()).request().input('keepDays', sql.Int, keepDays).execute(`${SCHEMA}.PurgeOldPublicQueueVisit`)
  return result.recordset[0].DeletedRowCount
}

const COLUMNS = `CONVERT(char(10), ServiceDate, 23) AS serviceDate, VisitCode, QueueNumber, CurrentStepIndex, StepCount, CurrentDepartmentName,
  CurrentStatusCode, CurrentCounterName, CalledDoctorName, RequestedDoctorName, ColorHexCode, QueuePosition, EstimatedWaitMinutes,
  JourneyStepsJson, CONVERT(varchar(23), VisitCreatedAt, 126) AS visitCreatedAt, CONVERT(varchar(23), CalledAt, 126) AS calledAt`

const toMs = (text) => (text ? Date.parse(text + '+07:00') : null) // stored as Bangkok wall time

// the same shape the hospital's own tracking API returns, so the tracking page works unchanged
function stepsAndTheme (json) {
  const all = JSON.parse(json)
  return { steps: all.map(({ lk, theme, vr, ts, sc, sh, pp, dr, sr, od, ri, ...step }) => step), stationChange: all[0]?.sc || null, theme: all[0]?.theme || null, voiceRate: Number(all[0]?.vr) || 1, trackStyle: all[0]?.ts || 'clean', show: all[0]?.sh || {}, preparing: [1, 2].includes(Number(all[0]?.pp)), prepState: ({ 1: 'prep', 2: 'hard', 3: 'ready' })[Number(all[0]?.pp)] || null, docReceivedAt: Number(all[0]?.dr) || null, screening: all[0]?.sr || null, ...(all[0]?.od ? { order: all[0].od } : {}), ...(all[0]?.ri ? { rateItems: all[0].ri.map(x => ({ id: x.i, text: x.t })) } : {}) }
}
export function toPublicTicket (r) {
  return {
    id: r.VisitCode,
    code: r.VisitCode,
    number: r.QueueNumber,
    departmentName: r.CurrentDepartmentName,
    color: r.ColorHexCode,
    status: r.CurrentStatusCode,
    counter: r.CurrentCounterName,
    doctorName: r.CalledDoctorName,
    requestedDoctorName: r.RequestedDoctorName,
    createdAt: toMs(r.visitCreatedAt),
    calledAt: toMs(r.calledAt),
    stepIndex: r.CurrentStepIndex,
    ...stepsAndTheme(r.JourneyStepsJson), // the lookup hashes stay on the server; the hospital's colours (first step) become `theme`
    position: r.QueuePosition,
    estimatedWaitMinutes: r.EstimatedWaitMinutes
  }
}

// today's visits carrying this lookup hash (a 32-hex key inside the steps' JSON; one hospital's rows of one day are few)
export async function findByLookupKey (hospitalCode, key) {
  if (!/^[0-9a-f]{32}$/.test(key)) return []
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
  const r = await (await getPool()).request().input('hospital', sql.VarChar(10), hospitalCode).input('today', sql.Date, today).input('like', sql.NVarChar(50), `%"${key}"%`)
    .query(`SELECT TOP 5 ${COLUMNS} FROM ${TABLE} WHERE HospitalCode = @hospital AND ServiceDate = @today AND JourneyStepsJson LIKE @like ORDER BY VisitCreatedAt DESC`)
  return r.recordset.map(toPublicTicket)
}

export async function findByCode (hospitalCode, code) {
  const r = await (await getPool()).request().input('hospital', sql.VarChar(10), hospitalCode).input('code', sql.Char(6), code).query(`SELECT TOP 1 ${COLUMNS} FROM ${TABLE} WHERE HospitalCode = @hospital AND VisitCode = @code ORDER BY ServiceDate DESC`)
  return r.recordset[0] ? toPublicTicket(r.recordset[0]) : null
}

export async function findTodayByNumber (hospitalCode, number) {
  const r = await (await getPool()).request().input('hospital', sql.VarChar(10), hospitalCode).input('number', sql.VarChar(10), number)
    .query(`SELECT TOP 1 ${COLUMNS} FROM ${TABLE} WHERE HospitalCode = @hospital AND QueueNumber = @number ORDER BY ServiceDate DESC, VisitCreatedAt DESC`)
  return r.recordset[0] ? toPublicTicket(r.recordset[0]) : null
}

// the hospitals patients may pick from when they search by hand (the master table MediQ.Hospital, script 011; none when it is not there)
export async function listHospitals () {
  try {
    const r = await (await getPool()).request().query(`SELECT h.HospitalCode AS code, h.NameTh AS name, h.NameEn AS nameEn, (SELECT TOP 1 JSON_VALUE(v.JourneyStepsJson, '$[0].theme') FROM ${TABLE} v WHERE v.HospitalCode = h.HospitalCode ORDER BY v.ServiceDate DESC, v.SnapshotVersion DESC) AS theme, (SELECT TOP 1 JSON_VALUE(v.JourneyStepsJson, '$[0].ts') FROM ${TABLE} v WHERE v.HospitalCode = h.HospitalCode ORDER BY v.ServiceDate DESC, v.SnapshotVersion DESC) AS trackStyle FROM ${SCHEMA}.Hospital h WHERE h.IsActive = 1 ORDER BY h.SortOrder, h.NameTh`)
    return r.recordset
  } catch {
    // an older database (no JSON_VALUE / other columns): the list without the colours
    try { return (await (await getPool()).request().query(`SELECT HospitalCode AS code, NameTh AS name, NameEn AS nameEn FROM ${SCHEMA}.Hospital WHERE IsActive = 1 ORDER BY SortOrder, NameTh`)).recordset } catch { return [] }
  }
}

// the current view of several visits at once (to push to the people watching them)
export async function findMany (hospitalCode, codes) {
  if (!codes.length) return []
  const r = await (await getPool()).request().input('hospital', sql.VarChar(10), hospitalCode).input('codes', sql.NVarChar(sql.MAX), JSON.stringify(codes)).query(`
    SELECT ${COLUMNS} FROM ${TABLE} p
    WHERE HospitalCode = @hospital AND VisitCode IN (SELECT value FROM OPENJSON(@codes))
      AND ServiceDate = (SELECT MAX(ServiceDate) FROM ${TABLE} q WHERE q.HospitalCode = p.HospitalCode AND q.VisitCode = p.VisitCode)`)
  return r.recordset.map(toPublicTicket)
}
