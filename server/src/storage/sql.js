// SQL Server storage (database MediQ on the hospital's offline server).
//
// The queue logic keeps working in memory, synchronously, exactly as before. This class follows it: after every change
// (write-behind, ~100 ms) it compares what is in memory with what it last wrote and sends only the differences, in one
// transaction, as JSON batches (OPENJSON + MERGE). So a burst of calls costs a handful of round trips, and the hospital
// keeps calling patients even if the database is briefly unreachable: writes are retried until they get through.
//
// Times are stored as Bangkok wall-clock time (what a person sees when querying in SSMS), whatever the server's timezone.
import sql from 'mssql'
import path from 'node:path'
import { readJson, writeJson, AREA_FILES } from './file.js'

const BANGKOK_OFFSET_MS = 7 * 3600 * 1000 // Thailand has no daylight saving time
const stamp = (ms) => (ms == null ? null : new Date(ms + BANGKOK_OFFSET_MS).toISOString().slice(0, 23)) // 2026-10-19T22:34:12.123
const unstamp = (text) => (text == null ? null : Date.parse(text + '+07:00'))

// ---- what counts as "changed": one signature per row -------------------------------------------------------------------
const departmentSig = (d, order) => JSON.stringify([d.id, d.prefix, d.name, d.nameEn ?? '', d.color, d.icon ?? '', d.avgMinutes, !!d.entry, !!d.addon, d.addon ? d.addonOrder ?? null : null, order, d.counters])
const doctorSig = (d) => JSON.stringify([d.id, d.name, [...d.deptIds].sort(), !!d.active])
const visitSig = (v) => JSON.stringify([v.number, v.priority, v.patientName, v.hn, v.phone, v.journey, v.group ?? null, v.zone ?? null])
const ticketSig = (t) => JSON.stringify([t.code, t.stepIndex ?? 0, t.departmentId, t.status, t.counter ?? null, t.doctorId ?? null, t.doctorName ?? null, t.calledDoctorId ?? null, t.calledDoctorName ?? null, t.recalls ?? 0, t.createdAt, t.calledAt ?? null, t.servedAt ?? null, t.doneAt ?? null])

// ---- database rows <-> the objects the queue logic uses ----------------------------------------------------------------
const TICKET_COLUMNS = `
  CONVERT(char(10), t.ServiceDate, 23) AS serviceDate, t.QueueTicketId AS id, t.VisitCode AS code, v.QueueNumber AS number,
  t.DepartmentCode AS departmentId, v.PriorityCode AS priority, v.PatientName AS patientName, v.HospitalNumber AS hn,
  v.PhoneNumber AS phone, v.JourneyDepartmentCodes AS journey, t.StepIndex AS stepIndex, t.StatusCode AS status,
  t.CounterName AS counter, t.RequestedDoctorCode AS doctorId, t.RequestedDoctorName AS doctorName,
  t.CalledDoctorCode AS calledDoctorId, t.CalledDoctorName AS calledDoctorName, t.RecallCount AS recalls,
  CONVERT(varchar(23), t.CreatedAt, 126) AS createdAt, CONVERT(varchar(23), t.CalledAt, 126) AS calledAt,
  CONVERT(varchar(23), t.ServedAt, 126) AS servedAt, CONVERT(varchar(23), t.CompletedAt, 126) AS doneAt
  FROM dbo.QueueTicket t JOIN dbo.QueueVisit v ON v.ServiceDate = t.ServiceDate AND v.VisitCode = t.VisitCode`

// PatientGroupCode / ZoneCode came with script 007; until it is run groups and zones live in memory only (the rest is saved as before)
let hasRouteColumns = false
const ticketColumns = () => (hasRouteColumns ? TICKET_COLUMNS.replace(/AS doneAt\s+FROM/, 'AS doneAt, v.PatientGroupCode AS groupCode, v.ZoneCode AS zoneCode FROM') : TICKET_COLUMNS)

const rowToTicket = (r) => ({
  id: String(r.id).toLowerCase(), // the database prints GUIDs in capitals; ids are lowercase everywhere else
  code: r.code,
  number: r.number,
  departmentId: r.departmentId,
  priority: r.priority,
  patientName: r.patientName,
  hn: r.hn,
  phone: r.phone,
  journey: r.journey.split(','),
  group: r.groupCode ?? null,
  zone: r.zoneCode ?? null,
  stepIndex: r.stepIndex,
  status: r.status,
  counter: r.counter,
  doctorId: r.doctorId,
  doctorName: r.doctorName,
  calledDoctorId: r.calledDoctorId,
  calledDoctorName: r.calledDoctorName,
  recalls: r.recalls,
  createdAt: unstamp(r.createdAt),
  calledAt: unstamp(r.calledAt),
  servedAt: unstamp(r.servedAt),
  doneAt: unstamp(r.doneAt)
})

// the patient's identity and route are the same on every step of a visit: group the step tickets back into visits
function visitsOf (tickets) {
  const visits = new Map()
  for (const t of tickets) {
    const v = visits.get(t.code)
    if (!v) {
      visits.set(t.code, { code: t.code, number: t.number, priority: t.priority, patientName: t.patientName ?? '', hn: t.hn ?? '', phone: t.phone ?? '', journey: (t.journey || [t.departmentId]).join(','), group: t.group ?? null, zone: t.zone ?? null, createdAt: t.createdAt })
    } else {
      if (t.createdAt < v.createdAt) v.createdAt = t.createdAt
      v.group ??= t.group ?? null
      v.zone ??= t.zone ?? null
    }
  }
  return [...visits.values()]
}

// ---- signatures for the "areas" owned by other modules (users, sessions, printing, displays, media)
const userSig = (u) => JSON.stringify([u.id, u.name, u.role, [...(u.deptIds || [])].sort(), u.doctorId ?? null, !!u.active, u.salt, u.hash, !!u.mustChangePassword, u.createdAt ?? null, u.lastLoginAt ?? null])
const sessionSig = (s) => JSON.stringify([s.userId, s.expires])
// what the Printer tables have no column for (the printer of each zone for HIS tickets, how many slips each printer prints, its paper size) is kept as one JSON document
const printingExtra = (printing) => ({ zonePrinters: printing.zonePrinters || {}, copies: Object.fromEntries((printing.printers || []).filter(p => (p.copies || 1) > 1).map(p => [p.id, p.copies])), copiesReg: Object.fromEntries((printing.printers || []).filter(p => (p.copiesReg || 1) > 1).map(p => [p.id, p.copiesReg])), paper: Object.fromEntries((printing.printers || []).filter(p => (p.paperW || 80) !== 80 || p.paperH).map(p => [p.id, [p.paperW || 80, p.paperH || 0]])), perSheet: Object.fromEntries((printing.printers || []).filter(p => p.perSheet === 2).map(p => [p.id, 2])), slip: Object.fromEntries((printing.printers || []).filter(p => p.slip).map(p => [p.id, p.slip])), guide: Object.fromEntries((printing.printers || []).filter(p => p.guide || (p.slipMode && p.slipMode !== 'queue')).map(p => [p.id, { mode: p.slipMode || 'queue', layout: p.guide || null, w: p.guideW || 80, h: p.guideH || 0 }])), station: Object.fromEntries((printing.printers || []).filter(p => p.group || p.zone || p.kind || p.auto === false || p.locked).map(p => [p.id, { kind: p.kind || '', group: p.group || '', zone: p.zone || '', auto: p.auto !== false, locked: !!p.locked }])) })
const printerSig = (p, isDefault) => JSON.stringify([p.id, p.name, p.location ?? '', !!p.enabled, isDefault])
const jobSig = (j) => JSON.stringify([j.printerId, j.number, j.code, j.reason, j.status, j.createdAt, j.claimedAt ?? null, j.doneAt ?? null, j.error ?? null])
const screenSig = (id, s) => JSON.stringify([id, s.name ?? '', [...(s.depts || [])].sort(), s.layout ?? 'classic', [...(s.groups || [])].sort(), [...(s.zones || [])].sort(), [...(s.areas || [])].sort(), s.theme ?? 'dark', s.fontScale ?? null, s.videoVol ?? null, s.sizes ? [s.sizes.call, s.sizes.room, s.sizes.wait, s.sizes.board ?? 100] : null, s.colors ? [s.colors.bg, s.colors.accent, s.colors.accent2] : null])
const pendingSig = (p) => JSON.stringify([p.version, p.markedAt, p.attempts ?? 0, p.lastAttemptAt ?? null, p.lastError ?? null])
const videoSig = (v, order) => JSON.stringify([v.id, v.file, v.name, v.size, !!v.active, order])

export class SqlStorage {
  kind = 'sql'
  #pool
  #chain = Promise.resolve() // every database operation runs one after another
  #timer = null
  #retryMs = 0
  #lastOkAt = null
  #lastError = null
  #sources = new Map() // name -> function returning that area's current data (core = departments, doctors, state)
  #auditBuffer = []
  #auditTimer = null
  #usersImportedFromFile = false
  #hasLayoutColumn = false
  #hasFilterColumn = false // DisplayScreen.FilterJson (script 008): the groups / zones a screen shows
  #hasRoutingTable = false
  #counterHasDepartmentKey = true // until script 007 drops it, number counters of zones ('#A') cannot be stored: the table only accepts department codes
  #written = {
    departments: new Map(), doctors: new Map(), visits: new Map(), tickets: new Map(), counters: new Map(), assignments: new Map(),
    users: new Map(), sessions: new Map(), printers: new Map(), routes: { sig: null }, printingExtra: { sig: null }, jobs: new Map(),
    screens: new Map(), routing: { sig: null }, mediaSetting: { sig: null }, announcements: { sig: null }, videos: new Map(), onlinePending: new Map()
  }

  static async connect () {
    const pool = await new sql.ConnectionPool({
      server: process.env.MEDIQ_SQL_SERVER,
      port: process.env.MEDIQ_SQL_PORT ? Number(process.env.MEDIQ_SQL_PORT) : undefined,
      database: process.env.MEDIQ_SQL_DATABASE || 'MediQ',
      user: process.env.MEDIQ_SQL_USER,
      password: process.env.MEDIQ_SQL_PASSWORD,
      options: { encrypt: process.env.MEDIQ_SQL_ENCRYPT === 'true', trustServerCertificate: true },
      pool: { max: 5, min: 0, idleTimeoutMillis: 30000 },
      connectionTimeout: 10000,
      requestTimeout: 30000
    }).connect()
    return new SqlStorage(pool)
  }

  constructor (pool) { this.#pool = pool }

  // ------------------------------------------------------------------------------------------------ plumbing
  #run (fn) {
    const next = this.#chain.then(fn)
    this.#chain = next.catch(() => {})
    return next
  }

  #request (tx) {
    const r = (tx || this.#pool).request()
    return r
  }

  status () {
    return { kind: 'sql', ok: !this.#lastError, lastOkAt: this.#lastOkAt, lastError: this.#lastError, pendingWrite: !!this.#timer }
  }

  async close () { await this.#pool.close() }

  // ------------------------------------------------------------------------------------------------ reading
  async load ({ today, defaultDepartments }) {
    hasRouteColumns = (await this.#request().query("SELECT COL_LENGTH(N'dbo.QueueVisit', N'PatientGroupCode') AS n")).recordset[0]?.n != null
    this.#counterHasDepartmentKey = (await this.#request().query("SELECT COUNT(*) AS n FROM sys.foreign_keys WHERE parent_object_id = OBJECT_ID(N'dbo.QueueNumberCounter')")).recordset[0].n > 0
    if (!hasRouteColumns) console.warn('[storage] script 007 has not been run: patient groups and zones are kept in memory only and are lost when the server restarts')
    let departments = await this.#readDepartments()
    const anyDepartmentRow = (await this.#request().query('SELECT COUNT(*) AS n FROM dbo.Department')).recordset[0].n
    if (!anyDepartmentRow) { // first start on an empty database: take over the JSON file if there is one, else the built-in defaults
      const saved = readJson(process.env.DEPT_FILE || path.resolve('data/departments.json'))
      departments = Array.isArray(saved) && saved.length ? saved : defaultDepartments.map(d => ({ ...d }))
    }

    let doctors = await this.#readDoctors()
    if (!doctors.length) {
      const saved = readJson(process.env.DOCTORS_FILE || path.resolve('data/doctors.json'))
      if (Array.isArray(saved)) doctors = saved
    }

    let state = await this.#readState(today)
    if (!state) { // same for today's queue: continue the file's day instead of dropping people who are waiting
      const raw = readJson(process.env.DATA_FILE || path.resolve('data/queue.json'))
      if (raw?.date === today) state = { assignments: {}, ...raw }
    }

    // what is now in the database is the baseline; anything taken over from files differs from it and is written right away
    await this.#run(() => this.#write({ departments, doctors, state: state || { date: today, counters: {}, tickets: [], assignments: {} } }, true))
    return { departments, doctors, state }
  }

  async #readDepartments () {
    const d = (await this.#request().query(`
      SELECT DepartmentCode AS id, QueueNumberPrefix AS prefix, ThaiName AS name, EnglishName AS nameEn, ColorHexCode AS color,
             IconEmoji AS icon, AverageServiceMinutes AS avgMinutes, IsExamRoomDepartment AS entry, IsAdditionalService AS addon,
             AdditionalServiceOrder AS addonOrder
      FROM dbo.Department WHERE IsRetired = 0 ORDER BY DisplayOrder, DepartmentCode`)).recordset
    const c = (await this.#request().query('SELECT DepartmentCode, CounterName FROM dbo.DepartmentCounter ORDER BY DepartmentCode, DisplayOrder')).recordset
    const departments = d.map(row => ({
      id: row.id, prefix: row.prefix, name: row.name, nameEn: row.nameEn, color: row.color, icon: row.icon,
      counters: c.filter(x => x.DepartmentCode === row.id).map(x => x.CounterName),
      avgMinutes: row.avgMinutes, entry: !!row.entry, addon: !!row.addon,
      ...(row.addon ? { addonOrder: row.addonOrder } : {})
    }))
    departments.forEach((dep, i) => this.#written.departments.set(dep.id, departmentSig(dep, i)))
    return departments
  }

  async #readDoctors () {
    const d = (await this.#request().query('SELECT DoctorCode AS id, ThaiName AS name, IsActive AS active FROM dbo.Doctor ORDER BY DoctorCode')).recordset
    const links = (await this.#request().query('SELECT DoctorCode, DepartmentCode FROM dbo.DoctorDepartment')).recordset
    const doctors = d.map(row => ({ id: row.id, name: row.name, deptIds: links.filter(l => l.DoctorCode === row.id).map(l => l.DepartmentCode), active: !!row.active }))
    doctors.forEach(doc => this.#written.doctors.set(doc.id, doctorSig(doc)))
    return doctors
  }

  async #readState (date) {
    const q = (text) => this.#request().input('date', sql.VarChar(10), date).query(text)
    const tickets = (await q(`SELECT ${ticketColumns()} WHERE t.ServiceDate = @date ORDER BY v.CreatedAt, t.StepIndex`)).recordset.map(rowToTicket)
    const counterRows = (await q('SELECT DepartmentCode, LastNumber FROM dbo.QueueNumberCounter WHERE ServiceDate = @date')).recordset
    const assignmentRows = (await q('SELECT DepartmentCode, CounterName, DoctorCode FROM dbo.DoctorRoomAssignment WHERE ServiceDate = @date')).recordset
    if (!tickets.length && !counterRows.length && !assignmentRows.length) return null

    const counters = Object.fromEntries(counterRows.map(r => [r.DepartmentCode, r.LastNumber]))
    const assignments = {}
    for (const r of assignmentRows) (assignments[r.DepartmentCode] ||= {})[r.CounterName] = r.DoctorCode
    const state = { date, counters, tickets, assignments }

    for (const v of visitsOf(tickets)) this.#written.visits.set(`${date}|${v.code}`, visitSig(v))
    for (const t of tickets) this.#written.tickets.set(`${date}|${t.id}`, ticketSig(t))
    for (const [dept, n] of Object.entries(counters)) this.#written.counters.set(`${date}|${dept}`, String(n))
    this.#written.assignments.set(date, JSON.stringify(assignments))
    return state
  }

  // tickets of finished days, for the reports: Map(date -> tickets)
  async ticketsOn (dates) {
    const out = new Map(dates.map(d => [d, []]))
    if (!dates.length) return out
    const sorted = [...dates].sort()
    const rows = (await this.#request().input('from', sql.VarChar(10), sorted[0]).input('to', sql.VarChar(10), sorted.at(-1))
      .query(`SELECT ${ticketColumns()} WHERE t.ServiceDate BETWEEN @from AND @to ORDER BY v.CreatedAt, t.StepIndex`)).recordset
    for (const r of rows) out.get(r.serviceDate)?.push(rowToTicket(r))
    return out
  }

  // ------------------------------------------------------------------------------------------------ writing
  // the module that owns an area of data tells us how to read it; touch() = "something changed somewhere"
  register (name, getData) { this.#sources.set(name, getData) }

  touch () {
    if (this.#timer) return
    this.#timer = setTimeout(() => { this.#timer = null; this.flush().catch(() => {}) }, 100)
  }

  flush () {
    clearTimeout(this.#timer)
    this.#timer = null
    this.#flushAudit()
    if (!this.#sources.size) return Promise.resolve()
    return this.#run(async () => {
      try {
        const parts = {}
        for (const [name, getData] of this.#sources) {
          if (name === 'core') Object.assign(parts, getData())
          else parts[name] = getData()
        }
        await this.#write(parts)
        this.#lastOkAt = Date.now()
        this.#lastError = null
        this.#retryMs = 0
      } catch (e) {
        this.#lastError = e.message
        console.error('[storage] write to SQL Server failed, will retry:', e.message)
        this.#retryMs = Math.min((this.#retryMs || 1000) * 2, 30000)
        if (!this.#timer) this.#timer = setTimeout(() => { this.#timer = null; this.flush().catch(() => {}) }, this.#retryMs)
        throw e
      }
    })
  }

  // the day ended: its last changes go to the database under its own date
  archiveDay (day) {
    return this.#run(async () => {
      await this.#write({ state: day })
      this.#forget(day.date)
    }).catch(e => console.error('[storage] could not archive', day.date, e.message))
  }

  resetDay (date) {
    return this.#run(async () => {
      const r = this.#request().input('date', sql.VarChar(10), date)
      await r.query('DELETE FROM dbo.QueueTicket WHERE ServiceDate = @date; DELETE FROM dbo.QueueVisit WHERE ServiceDate = @date; DELETE FROM dbo.QueueNumberCounter WHERE ServiceDate = @date;')
      this.#forget(date, false)
    })
  }

  #forget (date, includeAssignments = true) {
    for (const key of ['visits', 'tickets', 'counters']) {
      for (const k of [...this.#written[key].keys()]) if (k.startsWith(date + '|')) this.#written[key].delete(k)
    }
    if (includeAssignments) this.#written.assignments.delete(date)
  }

  // What differs, for the areas owned by other modules. Returns { empty, run(tx), commit() }: run() writes inside the
  // caller's transaction, commit() moves the baseline once that transaction has committed.
  #diffAreas ({ users, sessions, printing, displays, routing, media, onlineSync }) {
    const w = this.#written
    const ops = []
    const commits = []
    const q = (tx) => tx.request()

    if (users) {
      const seen = new Set()
      const upserts = []
      for (const u of users) { seen.add(u.id); const sig = userSig(u); if (w.users.get(u.id) !== sig) upserts.push({ u, sig }) }
      const removed = [...w.users.keys()].filter(id => !seen.has(id))
      if (upserts.length || removed.length) {
        ops.push(async (tx) => {
          for (const id of removed) await q(tx).input('code', sql.VarChar(30), id).query('DELETE FROM dbo.AppUser WHERE UserCode = @code')
          for (const { u } of upserts) {
            await q(tx).input('code', sql.VarChar(30), u.id).input('name', sql.NVarChar(60), u.name).input('role', sql.VarChar(20), u.role)
              .input('doctor', sql.VarChar(20), u.doctorId ?? null).input('active', sql.Bit, !!u.active)
              .input('salt', sql.Char(32), u.salt).input('hash', sql.Char(128), u.hash).input('must', sql.Bit, !!u.mustChangePassword)
              .input('created', sql.VarChar(23), stamp(u.createdAt ?? Date.now())).input('last', sql.VarChar(23), stamp(u.lastLoginAt ?? null))
              .input('depts', sql.NVarChar(sql.MAX), JSON.stringify(u.deptIds || []))
              .query(`
                MERGE dbo.AppUser AS t USING (SELECT @code AS UserCode) AS s ON t.UserCode = s.UserCode
                WHEN MATCHED THEN UPDATE SET DisplayName = @name, RoleCode = @role, LinkedDoctorCode = @doctor, IsActive = @active,
                     PasswordSalt = @salt, PasswordHash = @hash, MustChangePassword = @must, LastLoginAt = @last
                WHEN NOT MATCHED THEN INSERT (UserCode, DisplayName, RoleCode, LinkedDoctorCode, IsActive, PasswordSalt, PasswordHash, MustChangePassword, CreatedAt, LastLoginAt)
                     VALUES (@code, @name, @role, @doctor, @active, @salt, @hash, @must, @created, @last);
                DELETE FROM dbo.AppUserDepartment WHERE UserCode = @code;
                INSERT dbo.AppUserDepartment (UserCode, DepartmentCode)
                  SELECT @code, value FROM OPENJSON(@depts) WHERE value IN (SELECT DepartmentCode FROM dbo.Department);`)
          }
        })
        commits.push(() => { removed.forEach(id => w.users.delete(id)); upserts.forEach(({ u, sig }) => w.users.set(u.id, sig)) })
      }
    }

    if (sessions) {
      const upserts = []
      for (const [hash, s] of Object.entries(sessions)) { const sig = sessionSig(s); if (w.sessions.get(hash) !== sig) upserts.push({ hash, s, sig }) }
      const removed = [...w.sessions.keys()].filter(h => !(h in sessions))
      if (upserts.length || removed.length) {
        ops.push(async (tx) => {
          if (removed.length) await q(tx).input('ids', sql.NVarChar(sql.MAX), JSON.stringify(removed)).query('DELETE FROM dbo.AppUserSession WHERE SessionTokenHash IN (SELECT value FROM OPENJSON(@ids))')
          if (upserts.length) {
            const json = JSON.stringify(upserts.map(({ hash, s }) => ({ h: hash, u: s.userId, e: stamp(s.expires) })))
            await q(tx).input('json', sql.NVarChar(sql.MAX), json).query(`
              MERGE dbo.AppUserSession AS t
              USING (SELECT j.* FROM OPENJSON(@json) WITH (h char(64) '$.h', u varchar(30) '$.u', e datetime2(3) '$.e') j
                     WHERE j.u IN (SELECT UserCode FROM dbo.AppUser)) AS s ON t.SessionTokenHash = s.h
              WHEN MATCHED THEN UPDATE SET UserCode = s.u, ExpiresAt = s.e
              WHEN NOT MATCHED THEN INSERT (SessionTokenHash, UserCode, ExpiresAt) VALUES (s.h, s.u, s.e);`)
          }
        })
        commits.push(() => { removed.forEach(h => w.sessions.delete(h)); upserts.forEach(({ hash, sig }) => w.sessions.set(hash, sig)) })
      }
    }

    if (printing) {
      const extra = JSON.stringify(printingExtra(printing))
      if (this.#hasRoutingTable && w.printingExtra.sig !== extra) {
        ops.push(async (tx) => {
          await q(tx).input('json', sql.NVarChar(sql.MAX), extra).query(`
            MERGE dbo.QueueRoutingSetting AS t USING (SELECT N'printing-extra' AS SettingCode) AS s ON t.SettingCode = s.SettingCode
            WHEN MATCHED THEN UPDATE SET SettingJson = @json, UpdatedAt = SYSDATETIME()
            WHEN NOT MATCHED THEN INSERT (SettingCode, SettingJson) VALUES (N'printing-extra', @json);`)
        })
        commits.push(() => { w.printingExtra.sig = extra })
      }
      const printers = printing.printers || []
      const ids = new Set(printers.map(p => p.id))
      const upserts = []
      for (const p of printers) { const sig = printerSig(p, p.id === printing.defaultPrinterId); if (w.printers.get(p.id) !== sig) upserts.push({ p, sig }) }
      const removed = [...w.printers.keys()].filter(id => !ids.has(id))
      const routes = printing.routes || []
      const routesSig = JSON.stringify([...routes].sort((a, b) => a.ip.localeCompare(b.ip)))
      const routesChanged = w.routes.sig !== routesSig
      const jobs = []
      for (const j of printing.jobs || []) { if (!ids.has(j.printerId)) continue; const sig = jobSig(j); if (w.jobs.get(j.id) !== sig) jobs.push({ j, sig }) }
      if (upserts.length || removed.length || routesChanged || jobs.length) {
        ops.push(async (tx) => {
          for (const id of removed) await q(tx).input('code', sql.VarChar(20), id).query('DELETE FROM dbo.Printer WHERE PrinterCode = @code')
          for (const { p } of upserts) {
            await q(tx).input('code', sql.VarChar(20), p.id).input('name', sql.NVarChar(60), p.name).input('loc', sql.NVarChar(80), p.location ?? '')
              .input('enabled', sql.Bit, !!p.enabled).input('isDefault', sql.Bit, p.id === printing.defaultPrinterId)
              .query(`
                MERGE dbo.Printer AS t USING (SELECT @code AS PrinterCode) AS s ON t.PrinterCode = s.PrinterCode
                WHEN MATCHED THEN UPDATE SET PrinterName = @name, LocationName = @loc, IsEnabled = @enabled, IsDefault = @isDefault
                WHEN NOT MATCHED THEN INSERT (PrinterCode, PrinterName, LocationName, IsEnabled, IsDefault) VALUES (@code, @name, @loc, @enabled, @isDefault);`)
          }
          if (routesChanged) {
            await q(tx).input('json', sql.NVarChar(sql.MAX), JSON.stringify(routes)).query(`
              DELETE FROM dbo.PrinterRoute;
              INSERT dbo.PrinterRoute (KioskIpAddress, PrinterCode)
                SELECT j.ip, j.printerId FROM OPENJSON(@json) WITH (ip varchar(45) '$.ip', printerId varchar(20) '$.printerId') j
                WHERE j.printerId IN (SELECT PrinterCode FROM dbo.Printer);`)
          }
          if (jobs.length) {
            const json = JSON.stringify(jobs.map(({ j }) => ({ ...j, createdAt: stamp(j.createdAt), claimedAt: stamp(j.claimedAt), doneAt: stamp(j.doneAt) })))
            await q(tx).input('json', sql.NVarChar(sql.MAX), json).query(`
              MERGE dbo.PrintJob AS t
              USING (SELECT j.* FROM OPENJSON(@json) WITH (PrintJobId uniqueidentifier '$.id', PrinterCode varchar(20) '$.printerId', VisitCode char(6) '$.code',
                     QueueNumber varchar(10) '$.number', ReasonCode varchar(10) '$.reason', StatusCode varchar(10) '$.status', ErrorMessage nvarchar(200) '$.error',
                     CreatedAt datetime2(3) '$.createdAt', ClaimedAt datetime2(3) '$.claimedAt', CompletedAt datetime2(3) '$.doneAt') j
                     WHERE j.PrinterCode IN (SELECT PrinterCode FROM dbo.Printer)) AS s ON t.PrintJobId = s.PrintJobId
              WHEN MATCHED THEN UPDATE SET StatusCode = s.StatusCode, ErrorMessage = s.ErrorMessage, ClaimedAt = s.ClaimedAt, CompletedAt = s.CompletedAt
              WHEN NOT MATCHED THEN INSERT (PrintJobId, PrinterCode, VisitCode, QueueNumber, ReasonCode, StatusCode, ErrorMessage, CreatedAt, ClaimedAt, CompletedAt)
                   VALUES (s.PrintJobId, s.PrinterCode, s.VisitCode, s.QueueNumber, s.ReasonCode, s.StatusCode, s.ErrorMessage, s.CreatedAt, s.ClaimedAt, s.CompletedAt);`)
          }
        })
        commits.push(() => {
          removed.forEach(id => w.printers.delete(id))
          upserts.forEach(({ p, sig }) => w.printers.set(p.id, sig))
          w.routes.sig = routesSig
          jobs.forEach(({ j, sig }) => w.jobs.set(j.id, sig))
        })
      }
    }

    if (displays) {
      const upserts = []
      for (const [id, s] of Object.entries(displays)) { const sig = screenSig(id, s); if (w.screens.get(id) !== sig) upserts.push({ id, s, sig }) }
      const removed = [...w.screens.keys()].filter(id => !(id in displays))
      if (upserts.length || removed.length) {
        ops.push(async (tx) => {
          for (const id of removed) await q(tx).input('code', sql.VarChar(30), id).query('DELETE FROM dbo.DisplayScreen WHERE ScreenCode = @code')
          for (const { id, s } of upserts) {
            // LayoutCode came with script 005; until it is run the look is kept in memory only and the rest is saved as before
            const withLayout = this.#hasLayoutColumn
            const withFilter = this.#hasFilterColumn
            await q(tx).input('code', sql.VarChar(30), id).input('name', sql.NVarChar(40), s.name ?? '').input('layout', sql.VarChar(20), s.layout ?? 'classic').input('depts', sql.NVarChar(sql.MAX), JSON.stringify(s.depts || []))
              .input('filter', sql.NVarChar(sql.MAX), JSON.stringify({ groups: s.groups || [], zones: s.zones || [], areas: s.areas || [], theme: s.theme || 'dark', fontScale: s.fontScale ?? null, videoVol: s.videoVol ?? null, sizes: s.sizes ?? null, colors: s.colors ?? null })) // the text sizes and the video's volume ride in the same JSON (they were lost at a restart before)
              .query(`
                MERGE dbo.DisplayScreen AS t USING (SELECT @code AS ScreenCode) AS s ON t.ScreenCode = s.ScreenCode
                WHEN MATCHED THEN UPDATE SET ScreenName = @name${withLayout ? ', LayoutCode = @layout' : ''}${withFilter ? ', FilterJson = @filter' : ''}
                WHEN NOT MATCHED THEN INSERT (ScreenCode, ScreenName${withLayout ? ', LayoutCode' : ''}${withFilter ? ', FilterJson' : ''}) VALUES (@code, @name${withLayout ? ', @layout' : ''}${withFilter ? ', @filter' : ''});
                DELETE FROM dbo.DisplayScreenDepartment WHERE ScreenCode = @code;
                INSERT dbo.DisplayScreenDepartment (ScreenCode, DepartmentCode)
                  SELECT @code, value FROM OPENJSON(@depts) WHERE value IN (SELECT DepartmentCode FROM dbo.Department);`)
          }
        })
        commits.push(() => { removed.forEach(id => w.screens.delete(id)); upserts.forEach(({ id, sig }) => w.screens.set(id, sig)) })
      }
    }

    if (routing) { // groups, zones and per-counter rules: one JSON document (table from script 007, a JSON file until then)
      const sig = JSON.stringify(routing)
      if (w.routing.sig !== sig) {
        ops.push(async (tx) => {
          if (!this.#hasRoutingTable) { writeJson(AREA_FILES.routing, routing); return }
          await q(tx).input('json', sql.NVarChar(sql.MAX), JSON.stringify(routing)).query(`
            MERGE dbo.QueueRoutingSetting AS t USING (SELECT N'routing' AS SettingCode) AS s ON t.SettingCode = s.SettingCode
            WHEN MATCHED THEN UPDATE SET SettingJson = @json, UpdatedAt = SYSDATETIME()
            WHEN NOT MATCHED THEN INSERT (SettingCode, SettingJson) VALUES (N'routing', @json);`)
        })
        commits.push(() => { w.routing.sig = sig })
      }
    }

    if (media) {
      const settingSig = JSON.stringify([media.orgName ?? '', media.logo?.file ?? null])
      const annSig = JSON.stringify((media.announcements || []).map(a => [a.text, !!a.active]))
      const upserts = []
      ;(media.videos || []).forEach((v, order) => { const sig = videoSig(v, order); if (w.videos.get(v.id) !== sig) upserts.push({ v, order, sig }) })
      const videoIds = new Set((media.videos || []).map(v => v.id))
      const removed = [...w.videos.keys()].filter(id => !videoIds.has(id))
      const settingChanged = w.mediaSetting.sig !== settingSig
      const annChanged = w.announcements.sig !== annSig
      if (settingChanged || annChanged || upserts.length || removed.length) {
        ops.push(async (tx) => {
          if (settingChanged) {
            await q(tx).input('org', sql.NVarChar(100), media.orgName ?? '').input('logo', sql.VarChar(80), media.logo?.file ?? null).query(`
              MERGE dbo.DisplaySetting AS t USING (SELECT 1 AS DisplaySettingId) AS s ON t.DisplaySettingId = s.DisplaySettingId
              WHEN MATCHED THEN UPDATE SET OrganizationName = @org, LogoFileName = @logo
              WHEN NOT MATCHED THEN INSERT (DisplaySettingId, OrganizationName, LogoFileName) VALUES (1, @org, @logo);`)
          }
          if (annChanged) {
            const json = JSON.stringify((media.announcements || []).map((a, i) => ({ text: a.text, active: !!a.active, order: i })))
            await q(tx).input('json', sql.NVarChar(sql.MAX), json).query(`
              DELETE FROM dbo.DisplayAnnouncement;
              INSERT dbo.DisplayAnnouncement (AnnouncementText, IsActive, DisplayOrder)
                SELECT j.AnnouncementText, j.IsShown, j.ShowOrder FROM OPENJSON(@json) WITH (AnnouncementText nvarchar(300) '$.text', IsShown bit '$.active', ShowOrder int '$.order') j;`)
          }
          if (removed.length) await q(tx).input('ids', sql.NVarChar(sql.MAX), JSON.stringify(removed)).query('DELETE FROM dbo.DisplayVideo WHERE DisplayVideoId IN (SELECT value FROM OPENJSON(@ids))')
          if (upserts.length) {
            const json = JSON.stringify(upserts.map(({ v, order }) => ({ id: v.id, file: v.file, name: v.name, size: v.size, active: !!v.active, order })))
            await q(tx).input('json', sql.NVarChar(sql.MAX), json).query(`
              MERGE dbo.DisplayVideo AS t
              USING (SELECT * FROM OPENJSON(@json) WITH (VideoId uniqueidentifier '$.id', StoredFileName varchar(80) '$.file', VideoTitle nvarchar(80) '$.name', SizeBytes bigint '$.size', IsShown bit '$.active', PlayPosition int '$.order')) AS s
                ON t.DisplayVideoId = s.VideoId
              WHEN MATCHED THEN UPDATE SET FileName = s.StoredFileName, VideoName = s.VideoTitle, FileSizeBytes = s.SizeBytes, IsActive = s.IsShown, PlayOrder = s.PlayPosition
              WHEN NOT MATCHED THEN INSERT (DisplayVideoId, FileName, VideoName, FileSizeBytes, IsActive, PlayOrder) VALUES (s.VideoId, s.StoredFileName, s.VideoTitle, s.SizeBytes, s.IsShown, s.PlayPosition);`)
          }
        })
        commits.push(() => {
          w.mediaSetting.sig = settingSig
          w.announcements.sig = annSig
          removed.forEach(id => w.videos.delete(id))
          upserts.forEach(({ v, sig }) => w.videos.set(v.id, sig))
        })
      }
    }

    if (onlineSync) { // visits waiting to be sent to the online site
      const upserts = []
      for (const [key, p] of Object.entries(onlineSync)) { const sig = pendingSig(p); if (w.onlinePending.get(key) !== sig) upserts.push({ key, p, sig }) }
      const removed = [...w.onlinePending.keys()].filter(k => !(k in onlineSync))
      if (upserts.length || removed.length) {
        ops.push(async (tx) => {
          if (removed.length) {
            const json = JSON.stringify(removed.map(k => { const [d, c] = k.split('|'); return { d, c } }))
            await q(tx).input('json', sql.NVarChar(sql.MAX), json).query(`
              DELETE t FROM dbo.OnlineSyncPendingVisit t
              JOIN OPENJSON(@json) WITH (d varchar(10) '$.d', c char(6) '$.c') j ON t.ServiceDate = j.d AND t.VisitCode = j.c;`)
          }
          if (upserts.length) {
            const json = JSON.stringify(upserts.map(({ p }) => ({ d: p.date, c: p.code, v: String(p.version), m: stamp(p.markedAt), n: p.attempts ?? 0, a: stamp(p.lastAttemptAt), e: p.lastError ?? null })))
            await q(tx).input('json', sql.NVarChar(sql.MAX), json).query(`
              MERGE dbo.OnlineSyncPendingVisit AS t
              USING (SELECT * FROM OPENJSON(@json) WITH (d varchar(10) '$.d', c char(6) '$.c', v bigint '$.v', m datetime2(3) '$.m', n int '$.n', a datetime2(3) '$.a', e nvarchar(300) '$.e')) AS s
                ON t.ServiceDate = s.d AND t.VisitCode = s.c
              WHEN MATCHED THEN UPDATE SET SnapshotVersion = s.v, MarkedAt = s.m, AttemptCount = s.n, LastAttemptAt = s.a, LastErrorMessage = s.e
              WHEN NOT MATCHED THEN INSERT (ServiceDate, VisitCode, SnapshotVersion, MarkedAt, AttemptCount, LastAttemptAt, LastErrorMessage)
                   VALUES (s.d, s.c, s.v, s.m, s.n, s.a, s.e);`)
          }
        })
        commits.push(() => { removed.forEach(k => w.onlinePending.delete(k)); upserts.forEach(({ key, sig }) => w.onlinePending.set(key, sig)) })
      }
    }

    return {
      empty: !ops.length,
      run: async (tx) => { for (const op of ops) await op(tx) },
      commit: () => commits.forEach(c => c())
    }
  }

  // ------------------------------------------------------------------------------------------------ areas: reading
  // Whatever the database holds for an area, in the shape its module uses. A brand-new empty database takes over the
  // module's old JSON file instead (that data then differs from the baseline and is written on the next flush).
  async loadArea (name) {
    const read = (text) => this.#request().query(text).then(r => r.recordset)
    const fileOr = (fallback) => { const f = readJson(AREA_FILES[name]); return f ?? fallback }

    if (name === 'users') {
      const rows = await read('SELECT UserCode, DisplayName, RoleCode, LinkedDoctorCode, IsActive, PasswordSalt, PasswordHash, MustChangePassword, CONVERT(varchar(23), CreatedAt, 126) AS createdAt, CONVERT(varchar(23), LastLoginAt, 126) AS lastLoginAt FROM dbo.AppUser ORDER BY CreatedAt, UserCode')
      if (!rows.length) { const f = readJson(AREA_FILES.users); this.#usersImportedFromFile = Array.isArray(f) && f.length > 0; return this.#usersImportedFromFile ? f : [] }
      const links = await read('SELECT UserCode, DepartmentCode FROM dbo.AppUserDepartment')
      const users = rows.map(r => ({
        id: r.UserCode, name: r.DisplayName, role: r.RoleCode, deptIds: links.filter(l => l.UserCode === r.UserCode).map(l => l.DepartmentCode),
        doctorId: r.LinkedDoctorCode, active: !!r.IsActive, salt: r.PasswordSalt, hash: r.PasswordHash, mustChangePassword: !!r.MustChangePassword,
        createdAt: unstamp(r.createdAt), lastLoginAt: unstamp(r.lastLoginAt)
      }))
      users.forEach(u => this.#written.users.set(u.id, userSig(u)))
      return users
    }

    if (name === 'sessions') {
      const rows = await read('SELECT SessionTokenHash, UserCode, CONVERT(varchar(23), ExpiresAt, 126) AS expires FROM dbo.AppUserSession')
      if (!rows.length) return this.#usersImportedFromFile ? fileOr({}) : {}
      const sessions = Object.fromEntries(rows.map(r => [r.SessionTokenHash, { userId: r.UserCode, expires: unstamp(r.expires) }]))
      for (const [h, s] of Object.entries(sessions)) this.#written.sessions.set(h, sessionSig(s))
      return sessions
    }

    if (name === 'printing') {
      const printers = await read('SELECT PrinterCode AS id, PrinterName AS name, LocationName AS location, IsEnabled AS enabled, IsDefault AS isDefault FROM dbo.Printer ORDER BY PrinterCode')
      const jobRows = await read(`SELECT TOP (300) PrintJobId AS id, PrinterCode AS printerId, QueueNumber AS number, VisitCode AS code, ReasonCode AS reason, StatusCode AS status, ErrorMessage AS error,
        CONVERT(varchar(23), CreatedAt, 126) AS createdAt, CONVERT(varchar(23), ClaimedAt, 126) AS claimedAt, CONVERT(varchar(23), CompletedAt, 126) AS doneAt FROM dbo.PrintJob ORDER BY CreatedAt DESC`)
      if (!printers.length && !jobRows.length) return fileOr(null)
      const routes = await read('SELECT KioskIpAddress AS ip, PrinterCode AS printerId FROM dbo.PrinterRoute ORDER BY KioskIpAddress')
      const jobs = jobRows.reverse().map(j => ({ ...j, id: String(j.id).toLowerCase(), createdAt: unstamp(j.createdAt), claimedAt: unstamp(j.claimedAt), doneAt: unstamp(j.doneAt) }))
      const data = {
        printers: printers.map(p => ({ id: p.id, name: p.name, location: p.location, enabled: !!p.enabled })),
        defaultPrinterId: printers.find(p => p.isDefault)?.id ?? null,
        routes,
        jobs
      }
      if ((await read("SELECT OBJECT_ID(N'dbo.QueueRoutingSetting', N'U') AS n"))[0]?.n != null) {
        const ex = await read("SELECT SettingJson FROM dbo.QueueRoutingSetting WHERE SettingCode = N'printing-extra'")
        if (ex.length) {
          const e = JSON.parse(ex[0].SettingJson)
          data.zonePrinters = e.zonePrinters || {}
          data.printers.forEach(p => { if (e.copies?.[p.id] > 1) p.copies = e.copies[p.id]; if (e.copiesReg?.[p.id] > 1) p.copiesReg = e.copiesReg[p.id]; if (e.perSheet?.[p.id] === 2) p.perSheet = 2; if (e.slip?.[p.id]) p.slip = e.slip[p.id]; if (e.guide?.[p.id]) { p.slipMode = e.guide[p.id].mode || 'queue'; p.guide = e.guide[p.id].layout || null; p.guideW = e.guide[p.id].w || 80; p.guideH = e.guide[p.id].h || 0 } if (e.paper?.[p.id]) { p.paperW = e.paper[p.id][0]; p.paperH = e.paper[p.id][1] }; if (e.station?.[p.id]) { p.kind = e.station[p.id].kind || ''; p.group = e.station[p.id].group || ''; p.zone = e.station[p.id].zone || ''; p.auto = e.station[p.id].auto !== false; p.locked = !!e.station[p.id].locked } })
          this.#written.printingExtra.sig = JSON.stringify(printingExtra(data))
        }
      }
      data.printers.forEach(p => this.#written.printers.set(p.id, printerSig(p, p.id === data.defaultPrinterId)))
      this.#written.routes.sig = JSON.stringify([...routes].sort((a, b) => a.ip.localeCompare(b.ip)))
      jobs.forEach(j => this.#written.jobs.set(j.id, jobSig(j)))
      return data
    }

    if (name === 'displays') {
      this.#hasLayoutColumn = (await read("SELECT COL_LENGTH(N'dbo.DisplayScreen', N'LayoutCode') AS n"))[0]?.n != null
      this.#hasFilterColumn = (await read("SELECT COL_LENGTH(N'dbo.DisplayScreen', N'FilterJson') AS n"))[0]?.n != null
      if (!this.#hasFilterColumn) console.warn('[storage] script 008 has not been run: which groups / zones a screen shows is not saved')
      const screens = await read(`SELECT ScreenCode, ScreenName${this.#hasLayoutColumn ? ', LayoutCode' : ''}${this.#hasFilterColumn ? ', FilterJson' : ''} FROM dbo.DisplayScreen`)
      if (!screens.length) return fileOr({})
      const links = await read('SELECT ScreenCode, DepartmentCode FROM dbo.DisplayScreenDepartment')
      const displays = Object.fromEntries(screens.map(s => [s.ScreenCode, { name: s.ScreenName, layout: s.LayoutCode || 'classic', ...(s.FilterJson ? JSON.parse(s.FilterJson) : {}), depts: links.filter(l => l.ScreenCode === s.ScreenCode).map(l => l.DepartmentCode) }]))
      for (const [id, s] of Object.entries(displays)) this.#written.screens.set(id, screenSig(id, s))
      return displays
    }

    if (name === 'routing') {
      this.#hasRoutingTable = (await read("SELECT OBJECT_ID(N'dbo.QueueRoutingSetting', N'U') AS n"))[0]?.n != null
      if (!this.#hasRoutingTable) { console.warn('[storage] script 007 has not been run: patient groups / zones are saved in data/routing.json for now'); return fileOr(null) }
      const rows = await read("SELECT SettingJson FROM dbo.QueueRoutingSetting WHERE SettingCode = N'routing'")
      const routing = rows.length ? JSON.parse(rows[0].SettingJson) : fileOr(null)
      if (rows.length) this.#written.routing.sig = JSON.stringify(routing)
      return routing
    }

    if (name === 'media') {
      const setting = await read('SELECT OrganizationName, LogoFileName FROM dbo.DisplaySetting')
      const ann = await read('SELECT DisplayAnnouncementId, AnnouncementText, IsActive FROM dbo.DisplayAnnouncement ORDER BY DisplayOrder, DisplayAnnouncementId')
      const vids = await read('SELECT DisplayVideoId AS id, FileName AS [file], VideoName AS [name], FileSizeBytes AS [size], IsActive AS [active] FROM dbo.DisplayVideo ORDER BY PlayOrder, CreatedAt')
      if (!setting.length && !ann.length && !vids.length) return fileOr(null)
      const media = {
        orgName: setting[0]?.OrganizationName ?? '',
        announcements: ann.map(a => ({ id: String(a.DisplayAnnouncementId), text: a.AnnouncementText, active: !!a.IsActive })),
        logo: setting[0]?.LogoFileName ? { file: setting[0].LogoFileName } : null,
        videos: vids.map(v => ({ id: String(v.id).toLowerCase(), file: v.file, name: v.name, size: Number(v.size), active: !!v.active }))
      }
      this.#written.mediaSetting.sig = JSON.stringify([media.orgName, media.logo?.file ?? null])
      this.#written.announcements.sig = JSON.stringify(media.announcements.map(a => [a.text, !!a.active]))
      media.videos.forEach((v, order) => this.#written.videos.set(v.id, videoSig(v, order)))
      return media
    }
    if (name === 'onlineSync') {
      const rows = await read(`SELECT CONVERT(char(10), ServiceDate, 23) AS d, VisitCode AS c, CAST(SnapshotVersion AS varchar(20)) AS v, CONVERT(varchar(23), MarkedAt, 126) AS m,
        AttemptCount AS n, CONVERT(varchar(23), LastAttemptAt, 126) AS a, LastErrorMessage AS e FROM dbo.OnlineSyncPendingVisit`)
      const pending = Object.fromEntries(rows.map(r => [`${r.d}|${r.c}`, { date: r.d, code: r.c, version: Number(r.v), markedAt: unstamp(r.m), attempts: r.n, lastAttemptAt: unstamp(r.a), lastError: r.e }]))
      for (const [key, p] of Object.entries(pending)) this.#written.onlinePending.set(key, pendingSig(p))
      return pending
    }
    return null
  }

  // ------------------------------------------------------------------------------------------------ audit trail
  appendAudit (entry) {
    this.#auditBuffer.push(entry)
    if (!this.#auditTimer) this.#auditTimer = setTimeout(() => this.#flushAudit(), 250)
  }

  #flushAudit () {
    clearTimeout(this.#auditTimer)
    this.#auditTimer = null
    if (!this.#auditBuffer.length) return
    const batch = this.#auditBuffer.splice(0)
    const json = JSON.stringify(batch.map(({ at, user, action, ...detail }) => ({
      at: stamp(at), user: String(user).slice(0, 30), action: String(action).slice(0, 40), detail: Object.keys(detail).length ? JSON.stringify(detail) : null
    })))
    this.#run(() => this.#request().input('json', sql.NVarChar(sql.MAX), json).query(`
      INSERT dbo.AuditLog (OccurredAt, UserCode, ActionName, DetailJson)
        SELECT j.at, j.u, j.a, j.d FROM OPENJSON(@json) WITH (at datetime2(3) '$.at', u varchar(30) '$.user', a varchar(40) '$.action', d nvarchar(max) '$.detail') j`))
      .catch(e => console.error('[storage] could not write audit entries (dropped):', e.message)) // auditing must never break a request
  }

  // today's HIS registrations -> the queue they belong to (table dbo.QueueHisRef, script 023). Skipped quietly until that script has been run.
  #hasHisRef = null
  #warnedRef = false
  #lastRefRows = -1
  async saveHisRefs (date, refs) {
    if (!refs?.length) return
    return this.#run(async () => {
      if (this.#hasHisRef === null || this.#hasHisRef === false) this.#hasHisRef = (await this.#request().query("SELECT OBJECT_ID(N'dbo.QueueHisRef', N'U') AS id")).recordset[0]?.id != null
      if (!this.#hasHisRef) { if (!this.#warnedRef) { this.#warnedRef = true; console.warn('[his] ตาราง dbo.QueueHisRef ไม่มีในฐานข้อมูล ' + (process.env.MEDIQ_SQL_DATABASE || 'MediQ') + ' ที่ queue-server ใช้ (ต้องรันสคริปต์ 023 ในฐานนี้)') } return }
      const res = await this.#request().input('date', sql.VarChar(10), date).input('json', sql.NVarChar(sql.MAX), JSON.stringify(refs)).query(`
        MERGE dbo.QueueHisRef AS t
        USING (SELECT j.ocm, j.code FROM OPENJSON(@json) WITH (ocm varchar(20) '$.ocm', code char(6) '$.code') j
               WHERE EXISTS (SELECT 1 FROM dbo.QueueVisit v WHERE v.ServiceDate = @date AND v.VisitCode = j.code)) AS s
          ON t.ServiceDate = @date AND t.OcmNum = s.ocm
        WHEN MATCHED AND t.VisitCode <> s.code THEN UPDATE SET VisitCode = s.code
        WHEN NOT MATCHED THEN INSERT (ServiceDate, OcmNum, VisitCode) VALUES (@date, s.ocm, s.code);`)
      const n = (res.rowsAffected || []).reduce((a, b) => a + b, 0)
      if (n !== this.#lastRefRows) { this.#lastRefRows = n; console.log(`[his] เลข OcmNum ส่งไป SQL ${refs.length} รายการ เขียนใหม่/แก้ ${n} แถว (ที่เหลือคือคิวที่ยังไม่ถูกบันทึกใน dbo.QueueVisit หรือมีอยู่แล้ว)`) }
    })
  }

  // drugCheck (script 024): the visits waiting for the drugs to be keyed go to dbo.QueueDrugCheck; another program reads them (usp_DrugCheck_Pending) and
  // confirms by HN (usp_DrugCheck_Confirm). Returns the visit codes that were confirmed and not yet taken over, or null when the script has not been run.
  #hasDrug = null
  #warnedDrug = false
  async drugCheckSync (date, waiting, applied = []) {
    return this.#run(async () => {
      if (!this.#hasDrug) this.#hasDrug = (await this.#request().query("SELECT OBJECT_ID(N'dbo.QueueDrugCheck', N'U') AS id")).recordset[0]?.id != null
      if (!this.#hasDrug) { if (!this.#warnedDrug) { this.#warnedDrug = true; console.warn('[drug] ตาราง dbo.QueueDrugCheck ไม่มีในฐานข้อมูล ' + (process.env.MEDIQ_SQL_DATABASE || 'MediQ') + ' ให้รันสคริปต์ sql/024_drug_check_MediQ.sql') } return null }
      const req = this.#request().input('date', sql.VarChar(10), date).input('json', sql.NVarChar(sql.MAX), JSON.stringify(waiting)).input('applied', sql.NVarChar(sql.MAX), JSON.stringify(applied))
      const res = await req.query(`
        MERGE dbo.QueueDrugCheck AS t
        USING (SELECT j.code, j.number, j.hn, j.name, j.at FROM OPENJSON(@json) WITH (code char(6) '$.code', number varchar(10) '$.number', hn varchar(20) '$.hn', name nvarchar(200) '$.name', at varchar(30) '$.at') j) AS s
          ON t.ServiceDate = @date AND t.VisitCode = s.code
        WHEN NOT MATCHED THEN INSERT (ServiceDate, VisitCode, QueueNumber, HospitalNumber, PatientName, RequestedAt) VALUES (@date, s.code, s.number, s.hn, s.name, CONVERT(datetime2(3), s.at, 126));
        UPDATE d SET AppliedAt = SYSDATETIME() FROM dbo.QueueDrugCheck d JOIN OPENJSON(@applied) WITH (code char(6) '$') j ON d.VisitCode = j.code WHERE d.ServiceDate = @date AND d.AppliedAt IS NULL;
        SELECT VisitCode AS code, ISNULL(HasDrug, 1) AS hasDrug FROM dbo.QueueDrugCheck WHERE ServiceDate = @date AND ReceivedAt IS NOT NULL AND AppliedAt IS NULL;`)
      return (res.recordset || []).map(r => ({ code: String(r.code).trim(), hasDrug: !!r.hasDrug }))
    })
  }

  // externalCall (script 027): another program calls dbo.usp_Qdee_Call / usp_Qdee_Complete, which only write a request row; Qdee takes the pending rows here,
  // does the call itself (same rules as /api/embed) and writes the result back. Returns null when the script has not been run.
  #hasExt = null
  #warnedExt = false
  async externalCallsPending () {
    return this.#run(async () => {
      if (!this.#hasExt) this.#hasExt = (await this.#request().query("SELECT OBJECT_ID(N'dbo.QueueExternalCall', N'U') AS id")).recordset[0]?.id != null
      if (!this.#hasExt) { if (!this.#warnedExt) { this.#warnedExt = true; console.warn('[ext] ตาราง dbo.QueueExternalCall ไม่มี (สคริปต์ 027): โปรแกรมอื่นยังเรียกผ่าน SQL ไม่ได้') } return null }
      const res = await this.#request().query(`
        UPDATE dbo.QueueExternalCall SET Status = 'error', ResultText = N'หมดเวลา: Qdee ไม่ได้รับคำสั่งภายใน 2 นาที', ProcessedAt = SYSDATETIME() WHERE Status = 'pending' AND RequestedAt < DATEADD(MINUTE, -2, SYSDATETIME());
        SELECT TOP (20) CallId, OcmNum, Uid, Action, DepartmentId, Counter, Lang, Addons, GroupId, ZoneId, FloorName, PrepState FROM dbo.QueueExternalCall WHERE Status = 'pending' ORDER BY CallId;`)
      return res.recordset || []
    })
  }
  async externalCallDone (id, ok, text, number = '') {
    return this.#run(async () => {
      await this.#request().input('id', sql.Int, id).input('st', sql.VarChar(10), ok ? 'done' : 'error').input('txt', sql.NVarChar(400), String(text || '').slice(0, 400)).input('num', sql.VarChar(10), String(number || '').slice(0, 10))
        .query('UPDATE dbo.QueueExternalCall SET Status = @st, ResultText = @txt, QueueNumber = @num, ProcessedAt = SYSDATETIME() WHERE CallId = @id')
    })
  }

  // the pharmacy as another program sees it (script 028): one row per visit with drugs (dbo.QueuePharmacyStatus) and the pharmacy counters (dbo.QueuePharmacyCounter),
  // replaced as a whole when something changed. Returns false when the script has not been run.
  #hasPha = null
  #warnedPha = false
  #phaSig = ''
  async pharmacySync (date, rows, counters) {
    const sig = JSON.stringify([date, rows, counters])
    if (sig === this.#phaSig) return true
    return this.#run(async () => {
      if (!this.#hasPha) this.#hasPha = (await this.#request().query("SELECT OBJECT_ID(N'dbo.QueuePharmacyStatus', N'U') AS id")).recordset[0]?.id != null
      if (!this.#hasPha) { if (!this.#warnedPha) { this.#warnedPha = true; console.warn('[pha] ตาราง dbo.QueuePharmacyStatus ไม่มี (สคริปต์ 028): โปรแกรมอื่นยังดูสถานะห้องยาผ่าน SQL ไม่ได้') } return false }
      const req = this.#request().input('date', sql.VarChar(10), date).input('json', sql.NVarChar(sql.MAX), JSON.stringify(rows)).input('cjson', sql.NVarChar(sql.MAX), JSON.stringify(counters))
      await req.query(`
        DELETE FROM dbo.QueuePharmacyStatus WHERE ServiceDate <> @date OR VisitCode NOT IN (SELECT code FROM OPENJSON(@json) WITH (code char(6) '$.code'));
        MERGE dbo.QueuePharmacyStatus AS t
        USING (SELECT * FROM OPENJSON(@json) WITH (
            ocm varchar(30) '$.ocm', code char(6) '$.code', number varchar(10) '$.number', hn varchar(20) '$.hn', name nvarchar(200) '$.name', hasDrug bit '$.hasDrug',
            stage varchar(12) '$.stage', stageText nvarchar(80) '$.stageText', prep varchar(8) '$.prep', prepText nvarchar(40) '$.prepText', statusText nvarchar(160) '$.statusText',
            dept varchar(20) '$.dept', deptName nvarchar(60) '$.deptName', counter nvarchar(60) '$.counter', grp nvarchar(60) '$.group', zone nvarchar(60) '$.zone', floor nvarchar(20) '$.floor',
            docAt varchar(30) '$.docAt', prepAt varchar(30) '$.prepAt', prepDoneAt varchar(30) '$.prepDoneAt', hardDoneAt varchar(30) '$.hardDoneAt', readyAt varchar(30) '$.readyAt',
            calledAt varchar(30) '$.calledAt', servedAt varchar(30) '$.servedAt', doneAt varchar(30) '$.doneAt', recalls int '$.recalls')) AS s
          ON t.ServiceDate = @date AND t.VisitCode = s.code
        WHEN MATCHED THEN UPDATE SET OcmNum = s.ocm, QueueNumber = s.number, HospitalNumber = s.hn, PatientName = s.name, HasDrug = s.hasDrug, Stage = s.stage, StageText = s.stageText, PrepState = s.prep, PrepText = s.prepText,
            StatusText = s.statusText, DepartmentId = s.dept, DepartmentName = s.deptName, CounterName = s.counter, GroupName = s.grp, ZoneName = s.zone, FloorName = s.floor,
            DocAt = CONVERT(datetime2(3), s.docAt, 126), PrepAt = CONVERT(datetime2(3), s.prepAt, 126), PrepDoneAt = CONVERT(datetime2(3), s.prepDoneAt, 126), HardDoneAt = CONVERT(datetime2(3), s.hardDoneAt, 126),
            ReadyAt = CONVERT(datetime2(3), s.readyAt, 126), CalledAt = CONVERT(datetime2(3), s.calledAt, 126), ServedAt = CONVERT(datetime2(3), s.servedAt, 126), DoneAt = CONVERT(datetime2(3), s.doneAt, 126),
            Recalls = s.recalls, UpdatedAt = SYSDATETIME()
        WHEN NOT MATCHED THEN INSERT (ServiceDate, OcmNum, VisitCode, QueueNumber, HospitalNumber, PatientName, HasDrug, Stage, StageText, PrepState, PrepText, StatusText, DepartmentId, DepartmentName, CounterName, GroupName, ZoneName, FloorName,
            DocAt, PrepAt, PrepDoneAt, HardDoneAt, ReadyAt, CalledAt, ServedAt, DoneAt, Recalls, UpdatedAt)
          VALUES (@date, s.ocm, s.code, s.number, s.hn, s.name, s.hasDrug, s.stage, s.stageText, s.prep, s.prepText, s.statusText, s.dept, s.deptName, s.counter, s.grp, s.zone, s.floor,
            CONVERT(datetime2(3), s.docAt, 126), CONVERT(datetime2(3), s.prepAt, 126), CONVERT(datetime2(3), s.prepDoneAt, 126), CONVERT(datetime2(3), s.hardDoneAt, 126), CONVERT(datetime2(3), s.readyAt, 126),
            CONVERT(datetime2(3), s.calledAt, 126), CONVERT(datetime2(3), s.servedAt, 126), CONVERT(datetime2(3), s.doneAt, 126), s.recalls, SYSDATETIME());
        DELETE FROM dbo.QueuePharmacyCounter;
        INSERT dbo.QueuePharmacyCounter (CounterName, AreaName, FloorName, GroupName, ZoneName, IsClosed)
          SELECT counter, area, floor, grp, zone, closed FROM OPENJSON(@cjson) WITH (counter nvarchar(60) '$.counter', area nvarchar(60) '$.area', floor nvarchar(40) '$.floor', grp nvarchar(60) '$.group', zone nvarchar(120) '$.zone', closed bit '$.closed');`)
      this.#phaSig = sig
      return true
    })
  }

  async readAudit (limit) {
    this.#flushAudit()
    await this.#chain
    const rows = (await this.#request().input('n', sql.Int, limit).query(
      'SELECT TOP (@n) CONVERT(varchar(23), OccurredAt, 126) AS at, UserCode, ActionName, DetailJson FROM dbo.AuditLog ORDER BY AuditLogId DESC')).recordset
    return rows.map(r => ({ at: unstamp(r.at), user: r.UserCode, action: r.ActionName, ...(r.DetailJson ? JSON.parse(r.DetailJson) : {}) }))
  }

  // Writes whatever differs from the baseline. Parts that are not given (undefined) are left alone.
  async #write ({ departments, doctors, state, ...areaParts }, initial = false) {
    const w = this.#written
    const change = { departments: [], retire: [], doctors: [], removedDoctors: [], visits: [], tickets: [], counters: [], assignments: null }

    if (departments) {
      const seen = new Set()
      departments.forEach((d, i) => {
        seen.add(d.id)
        const sig = departmentSig(d, i)
        if (w.departments.get(d.id) !== sig) change.departments.push({ d, i, sig })
      })
      for (const id of w.departments.keys()) if (!seen.has(id)) change.retire.push(id)
    }
    if (doctors) {
      const seen = new Set()
      for (const d of doctors) {
        seen.add(d.id)
        const sig = doctorSig(d)
        if (w.doctors.get(d.id) !== sig) change.doctors.push({ d, sig })
      }
      for (const id of w.doctors.keys()) if (!seen.has(id)) change.removedDoctors.push(id)
    }
    const date = state?.date
    if (state) {
      for (const v of visitsOf(state.tickets)) {
        const sig = visitSig(v)
        if (w.visits.get(`${date}|${v.code}`) !== sig) change.visits.push({ v, sig })
      }
      for (const t of state.tickets) {
        const sig = ticketSig(t)
        if (w.tickets.get(`${date}|${t.id}`) !== sig) change.tickets.push({ t, sig })
      }
      for (const [dept, n] of Object.entries(state.counters)) {
        if (dept.startsWith('#') && this.#counterHasDepartmentKey) continue // zone counter, script 007 not run yet (see load)
        if (w.counters.get(`${date}|${dept}`) !== String(n)) change.counters.push({ dept, n })
      }
      const aSig = JSON.stringify(state.assignments || {})
      if (w.assignments.get(date) !== aSig) change.assignments = aSig
    }

    const areas = this.#diffAreas(areaParts)
    const nothing = areas.empty && !change.departments.length && !change.retire.length && !change.doctors.length && !change.removedDoctors.length &&
      !change.visits.length && !change.tickets.length && !change.counters.length && change.assignments === null
    if (nothing) return

    const tx = new sql.Transaction(this.#pool)
    await tx.begin()
    try {
      const run = (build) => build(tx.request())

      // departments: retire first (frees a prefix for a new department), then create/update, then their rooms
      if (change.retire.length) {
        await run(r => r.input('ids', sql.NVarChar(sql.MAX), JSON.stringify(change.retire))
          .query('UPDATE dbo.Department SET IsRetired = 1 WHERE DepartmentCode IN (SELECT value FROM OPENJSON(@ids))'))
      }
      for (const { d, i } of change.departments) {
        await run(r => r
          .input('code', sql.VarChar(5), d.id).input('prefix', sql.Char(1), d.prefix).input('name', sql.NVarChar(60), d.name)
          .input('nameEn', sql.NVarChar(60), d.nameEn ?? '').input('color', sql.Char(7), d.color).input('icon', sql.NVarChar(8), d.icon ?? '')
          .input('avg', sql.Int, d.avgMinutes).input('entry', sql.Bit, !!d.entry).input('addon', sql.Bit, !!d.addon)
          .input('addonOrder', sql.Int, d.addon ? d.addonOrder ?? null : null).input('order', sql.Int, i)
          .input('names', sql.NVarChar(sql.MAX), JSON.stringify(d.counters))
          .query(`
            MERGE dbo.Department AS t USING (SELECT @code AS DepartmentCode) AS s ON t.DepartmentCode = s.DepartmentCode
            WHEN MATCHED THEN UPDATE SET QueueNumberPrefix = @prefix, ThaiName = @name, EnglishName = @nameEn, ColorHexCode = @color,
                 IconEmoji = @icon, AverageServiceMinutes = @avg, IsExamRoomDepartment = @entry, IsAdditionalService = @addon,
                 AdditionalServiceOrder = @addonOrder, DisplayOrder = @order, IsRetired = 0
            WHEN NOT MATCHED THEN INSERT (DepartmentCode, QueueNumberPrefix, ThaiName, EnglishName, ColorHexCode, IconEmoji, AverageServiceMinutes,
                 IsExamRoomDepartment, IsAdditionalService, AdditionalServiceOrder, DisplayOrder)
                 VALUES (@code, @prefix, @name, @nameEn, @color, @icon, @avg, @entry, @addon, @addonOrder, @order);

            DELETE FROM dbo.DepartmentCounter WHERE DepartmentCode = @code AND CounterName NOT IN (SELECT value FROM OPENJSON(@names));
            MERGE dbo.DepartmentCounter AS t
            USING (SELECT @code AS DepartmentCode, j.value AS CounterName, CAST(j.[key] AS int) AS DisplayOrder FROM OPENJSON(@names) j) AS s
               ON t.DepartmentCode = s.DepartmentCode AND t.CounterName = s.CounterName
            WHEN MATCHED THEN UPDATE SET DisplayOrder = s.DisplayOrder
            WHEN NOT MATCHED THEN INSERT (DepartmentCode, CounterName, DisplayOrder) VALUES (s.DepartmentCode, s.CounterName, s.DisplayOrder);`))
      }

      // doctors (deleting one also removes his department links and room assignments)
      for (const id of change.removedDoctors) await run(r => r.input('code', sql.VarChar(20), id).query('DELETE FROM dbo.Doctor WHERE DoctorCode = @code'))
      for (const { d } of change.doctors) {
        await run(r => r.input('code', sql.VarChar(20), d.id).input('name', sql.NVarChar(60), d.name).input('active', sql.Bit, !!d.active)
          .input('depts', sql.NVarChar(sql.MAX), JSON.stringify(d.deptIds))
          .query(`
            MERGE dbo.Doctor AS t USING (SELECT @code AS DoctorCode) AS s ON t.DoctorCode = s.DoctorCode
            WHEN MATCHED THEN UPDATE SET ThaiName = @name, IsActive = @active
            WHEN NOT MATCHED THEN INSERT (DoctorCode, ThaiName, IsActive) VALUES (@code, @name, @active);
            DELETE FROM dbo.DoctorDepartment WHERE DoctorCode = @code;
            INSERT dbo.DoctorDepartment (DoctorCode, DepartmentCode)
              SELECT @code, value FROM OPENJSON(@depts) WHERE value IN (SELECT DepartmentCode FROM dbo.Department);`))
      }

      // the day's queue
      if (change.visits.length) {
        const json = JSON.stringify(change.visits.map(({ v }) => ({ ...v, createdAt: stamp(v.createdAt) })))
        await run(r => r.input('date', sql.VarChar(10), date).input('json', sql.NVarChar(sql.MAX), json).query(`
          MERGE dbo.QueueVisit AS t
          USING (SELECT * FROM OPENJSON(@json) WITH (VisitCode char(6) '$.code', QueueNumber varchar(10) '$.number', PriorityCode varchar(12) '$.priority',
                 PatientName nvarchar(80) '$.patientName', HospitalNumber nvarchar(20) '$.hn', PhoneNumber nvarchar(20) '$.phone',
                 JourneyDepartmentCodes varchar(100) '$.journey', CreatedAt datetime2(3) '$.createdAt'${hasRouteColumns ? ", PatientGroupCode varchar(5) '$.group', ZoneCode varchar(5) '$.zone'" : ''})) AS s
            ON t.ServiceDate = @date AND t.VisitCode = s.VisitCode
          WHEN MATCHED THEN UPDATE SET QueueNumber = s.QueueNumber, PriorityCode = s.PriorityCode, PatientName = s.PatientName,
               HospitalNumber = s.HospitalNumber, PhoneNumber = s.PhoneNumber, JourneyDepartmentCodes = s.JourneyDepartmentCodes${hasRouteColumns ? ', PatientGroupCode = s.PatientGroupCode, ZoneCode = s.ZoneCode' : ''}
          WHEN NOT MATCHED THEN INSERT (ServiceDate, VisitCode, QueueNumber, PriorityCode, PatientName, HospitalNumber, PhoneNumber, JourneyDepartmentCodes, CreatedAt${hasRouteColumns ? ', PatientGroupCode, ZoneCode' : ''})
               VALUES (@date, s.VisitCode, s.QueueNumber, s.PriorityCode, s.PatientName, s.HospitalNumber, s.PhoneNumber, s.JourneyDepartmentCodes, s.CreatedAt${hasRouteColumns ? ', s.PatientGroupCode, s.ZoneCode' : ''});`))
      }
      if (change.tickets.length) {
        const json = JSON.stringify(change.tickets.map(({ t }) => ({
          id: t.id, code: t.code, stepIndex: t.stepIndex ?? 0, departmentId: t.departmentId, status: t.status, counter: t.counter ?? null,
          doctorId: t.doctorId ?? null, doctorName: t.doctorName ?? null, calledDoctorId: t.calledDoctorId ?? null, calledDoctorName: t.calledDoctorName ?? null,
          recalls: t.recalls ?? 0, createdAt: stamp(t.createdAt), calledAt: stamp(t.calledAt), servedAt: stamp(t.servedAt), doneAt: stamp(t.doneAt)
        })))
        await run(r => r.input('date', sql.VarChar(10), date).input('json', sql.NVarChar(sql.MAX), json).query(`
          MERGE dbo.QueueTicket AS t
          USING (SELECT * FROM OPENJSON(@json) WITH (QueueTicketId uniqueidentifier '$.id', VisitCode char(6) '$.code', StepIndex int '$.stepIndex',
                 DepartmentCode varchar(5) '$.departmentId', StatusCode varchar(12) '$.status', CounterName nvarchar(40) '$.counter',
                 RequestedDoctorCode varchar(20) '$.doctorId', RequestedDoctorName nvarchar(60) '$.doctorName',
                 CalledDoctorCode varchar(20) '$.calledDoctorId', CalledDoctorName nvarchar(60) '$.calledDoctorName', RecallCount int '$.recalls',
                 CreatedAt datetime2(3) '$.createdAt', CalledAt datetime2(3) '$.calledAt', ServedAt datetime2(3) '$.servedAt', CompletedAt datetime2(3) '$.doneAt')) AS s
            ON t.QueueTicketId = s.QueueTicketId
          WHEN MATCHED THEN UPDATE SET StepIndex = s.StepIndex, DepartmentCode = s.DepartmentCode, StatusCode = s.StatusCode, CounterName = s.CounterName,
               RequestedDoctorCode = s.RequestedDoctorCode, RequestedDoctorName = s.RequestedDoctorName, CalledDoctorCode = s.CalledDoctorCode,
               CalledDoctorName = s.CalledDoctorName, RecallCount = s.RecallCount, CreatedAt = s.CreatedAt, CalledAt = s.CalledAt,
               ServedAt = s.ServedAt, CompletedAt = s.CompletedAt
          WHEN NOT MATCHED THEN INSERT (QueueTicketId, ServiceDate, VisitCode, StepIndex, DepartmentCode, StatusCode, CounterName, RequestedDoctorCode,
               RequestedDoctorName, CalledDoctorCode, CalledDoctorName, RecallCount, CreatedAt, CalledAt, ServedAt, CompletedAt)
               VALUES (s.QueueTicketId, @date, s.VisitCode, s.StepIndex, s.DepartmentCode, s.StatusCode, s.CounterName, s.RequestedDoctorCode,
               s.RequestedDoctorName, s.CalledDoctorCode, s.CalledDoctorName, s.RecallCount, s.CreatedAt, s.CalledAt, s.ServedAt, s.CompletedAt);`))
      }
      if (change.counters.length) {
        await run(r => r.input('date', sql.VarChar(10), date).input('json', sql.NVarChar(sql.MAX), JSON.stringify(change.counters)).query(`
          MERGE dbo.QueueNumberCounter AS t
          USING (SELECT * FROM OPENJSON(@json) WITH (DepartmentCode varchar(5) '$.dept', LastNumber int '$.n')) AS s
            ON t.ServiceDate = @date AND t.DepartmentCode = s.DepartmentCode
          WHEN MATCHED THEN UPDATE SET LastNumber = s.LastNumber
          WHEN NOT MATCHED THEN INSERT (ServiceDate, DepartmentCode, LastNumber) VALUES (@date, s.DepartmentCode, s.LastNumber);`))
      }
      if (change.assignments !== null) {
        const rows = Object.entries(JSON.parse(change.assignments)).flatMap(([d, rooms]) => Object.entries(rooms).map(([c, doc]) => ({ d, c, doc })))
        await run(r => r.input('date', sql.VarChar(10), date).input('json', sql.NVarChar(sql.MAX), JSON.stringify(rows)).query(`
          DELETE FROM dbo.DoctorRoomAssignment WHERE ServiceDate = @date;
          INSERT dbo.DoctorRoomAssignment (ServiceDate, DepartmentCode, CounterName, DoctorCode)
            SELECT @date, j.d, j.c, j.doc FROM OPENJSON(@json) WITH (d varchar(5) '$.d', c nvarchar(40) '$.c', doc varchar(20) '$.doc') j
            WHERE j.doc IN (SELECT DoctorCode FROM dbo.Doctor) AND j.d IN (SELECT DepartmentCode FROM dbo.Department);`))
      }
      await areas.run(tx)
      await tx.commit()
    } catch (e) {
      await tx.rollback().catch(() => {})
      throw e
    }

    // only a committed write moves the baseline
    for (const id of change.retire) w.departments.delete(id)
    for (const { d, sig } of change.departments) w.departments.set(d.id, sig)
    for (const id of change.removedDoctors) w.doctors.delete(id)
    for (const { d, sig } of change.doctors) w.doctors.set(d.id, sig)
    for (const { v, sig } of change.visits) w.visits.set(`${date}|${v.code}`, sig)
    for (const { t, sig } of change.tickets) w.tickets.set(`${date}|${t.id}`, sig)
    for (const { dept, n } of change.counters) w.counters.set(`${date}|${dept}`, String(n))
    if (change.assignments !== null) w.assignments.set(date, change.assignments)
    areas.commit()
    if (!initial) this.#lastOkAt = Date.now()
  }
}
