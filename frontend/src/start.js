import '@fontsource/ibm-plex-sans-thai/thai-300.css'
import '@fontsource/ibm-plex-sans-thai/latin-300.css'
import '@fontsource/ibm-plex-sans-thai/thai-400.css'
import '@fontsource/ibm-plex-sans-thai/latin-400.css'
import '@fontsource/ibm-plex-sans-thai/thai-500.css'
import '@fontsource/ibm-plex-sans-thai/latin-500.css'
import '@fontsource/ibm-plex-sans-thai/thai-600.css'
import '@fontsource/ibm-plex-sans-thai/latin-600.css'
import '@fontsource/ibm-plex-sans-thai/thai-700.css'
import '@fontsource/ibm-plex-sans-thai/latin-700.css'
import '@fontsource/prompt/thai-600.css'
import '@fontsource/prompt/latin-600.css'
import '@fontsource/prompt/thai-700.css'
import '@fontsource/prompt/latin-700.css'
// symbols for computers whose system has no (or an old) emoji font, e.g. an offline PC with an old Windows: used only for what the system fonts cannot draw
import '@fontsource/noto-emoji/400.css'
import './style.css'
import { loadConfig, config } from './config.js'

// Every app starts here. `loadRoutes` is a dynamic import of that app's own routes file, so only its pages are bundled.
// The config is read first, because api.js (imported by App.vue and the views) takes the server address at load time,
// so nothing that imports it may load before this.
export async function start (app, loadRoutes) {
  await loadConfig()
  // this computer's own light/dark + accent colour, put on before the page is drawn (no flash of the other look after a refresh)
  // white by default: the staff pages, the dashboard, the home page with its sign-in, the kiosk and the printer station (the TV display and the tracking
  // page have their own colours, chosen by an admin)
  const isTrack = app === 'track' || (app === 'patient' && location.pathname.startsWith('/track'))
  if (['staff', 'dashboard', 'kiosk', 'printer'].includes(app) || (app === 'patient' && !isTrack)) {
    const { applyPrefs, setHospitalColor } = await import('./prefs.js')
    applyPrefs()
    // the hospital's colour (page "AIA-GO · หน้าคิวออนไลน์"), the same as the patients' phones and the TV: asked without waiting, put on when it comes
    Promise.all([fetch((config.apiUrl || '') + '/api/hospitals', { cache: 'no-store' }).then(r => r.json()), import('./trackTheme.js')]).then(([h, { TRACK_THEMES }]) => {
      const id = { dark: 'light', lightgreen: 'green' }[h.theme] || h.theme || 'light'
      const th = TRACK_THEMES.find(x => x.id === id && !x.own)
      if (th) setHospitalColor(th.vars.light['--accent'], th.vars.dark['--accent'])
    }).catch(() => { /* offline: the last one kept, or the Qdee blue */ })
  }
  // the patient's own colours on the tracking page
  if (app === 'track' || (app === 'patient' && location.pathname.startsWith('/track'))) { const { applyTrackTheme, applyTrackStyle } = await import('./trackTheme.js'); applyTrackStyle(); applyTrackTheme() }
  const [{ createApp }, { createRouter, createWebHistory }, { default: App }, { default: routes }] = await Promise.all([
    import('vue'),
    import('vue-router'),
    import('./App.vue'),
    loadRoutes()
  ])
  const router = createRouter({ history: createWebHistory(), routes })
  createApp(App, { app }).use(router).mount('#app')
  watchVersion(app)
}

// A page that stays open for days (display, kiosk, printer station, call window) loads a new version by itself: it asks the server when its app was last built
// (every 20 s, and at once when the live connection comes back, which is what an update's server restart does) and reloads when that has changed since it
// started. A page that is busy (the printer station while a slip is printing: window.__qdeeBusy) reloads once it is done. A server that cannot be reached
// changes nothing.
function watchVersion (app) {
  const url = (config.apiUrl || '') + '/api/build?app=' + encodeURIComponent(app)
  let first = null
  let stale = false
  const check = async () => {
    try {
      if (!stale) {
        const r = await (await fetch(url, { cache: 'no-store' })).json()
        if (!r.id) return
        if (first === null) first = r.id
        else if (r.id !== first) stale = true
      }
      if (stale && !(typeof window.__qdeeBusy === 'function' && window.__qdeeBusy())) location.reload()
    } catch { /* offline: try again at the next check */ }
  }
  check()
  setInterval(check, 20000)
  import('./api.js').then(({ socket }) => socket?.on?.('connect', () => setTimeout(check, 3000))).catch(() => {})
}
