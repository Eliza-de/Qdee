// Where the queue data lives. MEDIQ_SQL_SERVER set -> SQL Server (database MediQ); otherwise JSON files in server/data.
//
// A storage object offers:
//   load({ today, defaultDepartments }) -> { departments, doctors, state|null }   what was saved
//   scheduleSave(getModel)                                                        "something changed": persist soon (write-behind)
//   flush()                                                                       persist now (shutdown, tests)
//   archiveDay(state)                                                             the day ended: keep its tickets for the reports
//   resetDay(date)                                                                staff wiped the day
//   ticketsOn(dates) -> Map(date -> tickets)                                      past days, for the reports
//   status()                                                                      for /api/health
// The queue logic itself stays synchronous and in memory; storage just follows it.
export async function createStorage () {
  if (process.env.MEDIQ_SQL_SERVER) {
    const { SqlStorage } = await import('./sql.js')
    return SqlStorage.connect()
  }
  const { FileStorage } = await import('./file.js')
  return new FileStorage()
}
