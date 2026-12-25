// `npm run check` at the root: the project's rules that a program can check (the rest is read by the agents of /review-changes). Reads files only.
// Each rule says what goes wrong when it is broken. Exit code 1 = something has to be fixed before a commit or a release.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n')
const exists = (f) => fs.existsSync(path.join(root, f))
// tracked files and new ones that are not ignored: node_modules, dist and a site's data stay out by themselves
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 1e8 }).split('\n').filter(f => f && exists(f))
const under = (dir, ext) => files.filter(f => f.startsWith(dir) && ext.test(f))
const lines = (f, re) => read(f).split('\n').flatMap((l, i) => (re.test(l) ? [`${f}:${i + 1}`] : []))

const rules = {
  'ไฟล์คู่เหมือนกันทั้งสองที่ (ต่างกัน = เสียงเรียก/ชื่ออังกฤษ/การค้นคิวออนไลน์/คำบอกจุดรอผิด)': () =>
    [['server', 'frontend', 'roomWords.js'], ['server', 'frontend', 'counterEn.js'], ['server', 'online', 'lookupKey.js'], ['frontend', 'online', 'waitPlace.js']]
      .filter(([a, b, f]) => read(`${a}/src/${f}`) !== read(`${b}/src/${f}`)).map(([a, b, f]) => `${a}/src/${f} ≠ ${b}/src/${f}`),

  'route /api อยู่ก่อนตัวตอบ 404 (อยู่หลัง = เรียกไม่ได้)': () => {
    const s = read('server/src/index.js').split('\n')
    const end = s.findIndex(l => /^app\.use\('\/api', \(req, res\) => res\.status\(404\)/.test(l))
    return end < 0 ? ['ไม่พบตัวตอบ 404 ของ /api ใน server/src/index.js'] : s.flatMap((l, i) => (i > end && /^app\.(get|post|put|patch|delete)\(\s*\[?'\/api/.test(l) ? [`server/src/index.js:${i + 1}`] : []))
  },

  'HIS อ่านอย่างเดียว': () => under('server/src/his', /\.js$/).flatMap(f => lines(f, /\b(INSERT\s+(INTO\s+)?[\w.[\]]+\s*(\(|SELECT|VALUES)|UPDATE\s+[\w.[\]]+\s+SET\b|DELETE\s+(FROM\s+)?(dbo|\[)|DELETE\s+FROM\b|MERGE\s+(INTO\s+)?(dbo|\[)|EXEC(UTE)?\s+(dbo|\[|sp_|usp_))/i)),

  'หน้าจอไม่ใช้ฟอนต์หรือไฟล์จากอินเทอร์เน็ต (ใน LAN ไม่มีเน็ต)': () =>
    under('frontend/', /\.(vue|js|css|html)$/).flatMap(f => lines(f, /https?:\/\/[^\s'"]*(fonts\.g|googleapis|gstatic|cdn\.|cdnjs|jsdelivr|unpkg)/i)),

  'รหัสในบันทึกการใช้งานมีคำไทย (frontend/src/auditWords.js)': async () => {
    // a code that is put together ('pharmacy.' + state) cannot be seen here: whoever adds one adds its words by hand
    const { what } = await import(pathToFileURL(path.join(root, 'frontend/src/auditWords.js')))
    const codes = new Set(under('server/src/', /\.js$/).flatMap(f => [...read(f).matchAll(/\baudit\((?:[^\n]*?\{|[^\n]*)/g)].flatMap(m => [...m[0].matchAll(/'([a-z][\w-]*\.[\w-]+)'/gi)].map(q => q[1]))))
    return [...codes].filter(c => what({ action: c }) === c)
  },

  'สวิตช์ฟีเจอร์มีค่าเริ่มต้นทั้งสองฝั่ง (server features.js · frontend api.js)': () => {
    const keys = (s) => [...s.matchAll(/(\w+):/g)].map(m => m[1])
    const page = keys(read('frontend/src/api.js').match(/export const features = reactive\(\{([^}]*)\}/)[1])
    return keys(read('server/src/features.js').match(/FEATURE_DEFAULTS = \{([^}]*)\}/)[1]).filter(k => !page.includes(k)).map(k => `${k} ไม่มีใน frontend/src/api.js`)
  },

  'สคริปต์ SQL เลขไม่ซ้ำ': () => {
    const n = under('server/sql/', /\/\d{3}_[^/]*\.sql$/).map(f => path.basename(f).slice(0, 3))
    return [...new Set(n.filter((x, i) => n.indexOf(x) !== i))].map(x => `server/sql/${x}_*`)
  },

  'เลขรุ่น (server/src/version.js) ตรงกับหัวบนสุดของ docs/CHANGELOG.md': () => {
    const v = read('server/src/version.js').match(/APP_VERSION = '([^']+)'/)?.[1]
    const top = read('docs/CHANGELOG.md').match(/^## (\S+) — \d{4}-\d{2}-\d{2} · .+ · SQL: .+$/m)?.[1]
    return v === top ? [] : [`version.js = ${v} · CHANGELOG = ${top || 'หัวไม่ตรงรูปแบบ "## รุ่น — วันที่ · สถานะ · SQL: …"'}`]
  },

  'ไม่มีความลับหรือข้อมูลสาขาใน git (repo เป็นสาธารณะ)': () =>
    files.filter(f => (/(^|\/)\.env(\.|$)/.test(f) && !f.endsWith('.env.example')) || (/(^|\/)config\.json$/.test(f) && f !== 'frontend/public/config.json') || /^(server|online)\/data\//.test(f) || /\.(pfx|pem|key)$/i.test(f)),

  'ไม่มีไฟล์ชั่วคราวค้าง': () => files.filter(f => /(^|\/)(__preview|_tmp_)|\.(bak|old|tmp)$/.test(f))
}

let bad = 0
for (const [name, find] of Object.entries(rules)) {
  let found
  try { found = await find() } catch (e) { found = ['ตรวจไม่ได้: ' + e.message] }
  if (found.length) bad++
  console.log(`${found.length ? '✖' : '✔'} ${name}${found.map(x => '\n    ' + x).join('')}`)
}
console.log(bad ? `\nต้องแก้ ${bad} ข้อ` : `\nผ่านทั้ง ${Object.keys(rules).length} ข้อ`)
process.exit(bad ? 1 : 0)
