// Runtime settings, read from config.json that sits next to the app (edit it per deployment, no rebuild needed):
//   apiUrl   address of the queue server when this app is hosted elsewhere, e.g. "http://192.168.1.10:3000" ("" = same origin)
//   appUrls  where the other apps live, e.g. { "patient": "https://q.hospital.example" } (missing = same origin)
//   trackTheme  the colours of the patients' tracking page, the same for everybody (ids in trackTheme.js; missing = the default there)
export const config = { apiUrl: import.meta.env.VITE_API_URL || '', appUrls: {}, trackTheme: '' }

export async function loadConfig () {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' })
    if (res.ok) {
      const c = await res.json()
      config.apiUrl = String(c.apiUrl ?? config.apiUrl).replace(/\/$/, '')
      config.appUrls = { ...config.appUrls, ...(c.appUrls || {}) }
      config.trackTheme = String(c.trackTheme || '')
  config.trackStyle = String(c.trackStyle || '')
    }
  } catch { /* no config.json, or not JSON: defaults (same origin) */ }
}

// absolute URL of a page in another app (or in this one)
export const appUrl = (app, path = '/') => (config.appUrls[app] || location.origin).replace(/\/$/, '') + path

// URLs the server hands out are server-relative (/api/media/files/...): add the API origin when it is a different one
export const serverUrl = (url) => (url ? config.apiUrl + url : url)
