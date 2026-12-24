// Host one standalone-built app on its own port (a kiosk PC, a TV box...):
//   npm run build:standalone -- kiosk      then      npm run serve:app -- kiosk 8080
// Point it at the queue server by editing dist-standalone/<app>/config.json ("apiUrl").
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [app, port = '8080'] = process.argv.slice(2)
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist-standalone', app || '')
if (!app || !fs.existsSync(path.join(dir, 'index.html'))) {
  console.error('Usage: npm run serve:app -- <app> [port]   (build it first with: npm run build:standalone -- <app>)')
  process.exit(1)
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }

http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0])
  let file = path.normalize(path.join(dir, url))
  if (!file.startsWith(dir)) { res.writeHead(403); return res.end() }
  // a path with no file behind it is an app route (/kiosk, /staff/GEN/5 ...): give the app its page
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dir, 'index.html')
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': file.endsWith('config.json') || file.endsWith('.html') ? 'no-store' : 'public, max-age=3600' })
  fs.createReadStream(file).pipe(res)
}).listen(Number(port), () => console.log(`${app} → http://localhost:${port}`))
