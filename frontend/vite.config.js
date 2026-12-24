import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
// the version of the program (one place: server/src/version.js) is built into every page
const APP_VERSION = (fs.readFileSync(path.join(here, '..', 'server', 'src', 'version.js'), 'utf8').match(/APP_VERSION = '([^']+)'/) || [])[1] || 'dev'
const API = process.env.API_URL || 'http://localhost:3000'

// APP=<name> builds just that app (scripts/build-all.mjs runs this once per app); without it this is the dev server.
const app = process.env.APP

// URL prefix -> app. The dev server below and server/src/index.js (production) route pages the same way.
const PREFIXES = [['/kiosk', 'kiosk'], ['/display', 'display'], ['/staff', 'staff'], ['/printer', 'printer'], ['/dashboard', 'dashboard'], ['/track', 'patient']]

function appRouting () {
  return {
    name: 'mediq-app-routing',
    configureServer (server) {
      server.middlewares.use((req, res, next) => {
        const [url, query = ''] = req.url.split('?')
        if (req.method !== 'GET' || /\.[a-z0-9]+$/i.test(url) || /^\/(@|src\/|node_modules\/|api\/|manual|socket\.io|apps\/)/.test(url)) return next()
        const match = PREFIXES.find(([p]) => url === p || url.startsWith(p + '/'))
        req.url = `/apps/${match ? match[1] : 'patient'}/index.html${query ? '?' + query : ''}`
        next()
      })
    }
  }
}

export default defineConfig({
  root: app ? path.join(here, 'apps', app) : here,
  publicDir: path.join(here, 'public'),
  // Built assets live under /_apps/<app>/ so six apps can share one server; APP_BASE=/ builds for a host of its own.
  base: app ? (process.env.APP_BASE || `/_apps/${app}/`) : '/',
  appType: 'mpa',
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  plugins: [vue(), appRouting()],
  build: app ? { outDir: process.env.OUT_DIR || path.join(here, 'dist', app), emptyOutDir: true, target: 'es2022' } : undefined,
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': API,
      '/manual': API, // the user manual (and its videos) are served by the API server
      '/socket.io': { target: API, ws: true }
    }
  }
})
