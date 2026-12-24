// Qdee station app (Electron): the queue display (TV), the registration kiosk and the call window, one program, no Chrome.
//   MediQ.exe --role display --url http://192.168.1.10:3000/display/lobby
//   MediQ.exe --role kiosk   --url http://192.168.1.10:3000/kiosk
//   MediQ.exe --role call    --url http://192.168.1.10:3000/staff
// display / kiosk: full screen (Esc or F11 leaves it, F11 goes back), opens again by itself after a restart (the Setup program makes the start-up link).
// call: a small always-on-top pill (drag it anywhere, it remembers the place) that shows the number of waiting queues and blinks; a click opens / hides
// the call window, which also remembers its place and size.
const { app, BrowserWindow, Menu, Tray, ipcMain, screen, nativeImage, shell } = require('electron')
const path = require('path')
const fs = require('fs')

function arg (name) {
  const eq = process.argv.find(a => a.startsWith('--' + name + '='))
  if (eq) return eq.slice(name.length + 3)
  const i = process.argv.indexOf('--' + name)
  return i >= 0 ? process.argv[i + 1] || '' : ''
}
const role = ['display', 'kiosk', 'call'].includes(arg('role')) ? arg('role') : ''
const url = arg('url')
const testMode = process.argv.includes('--selftest') // loads the page, prints what it found and quits (for checking an install)
const ICON = path.join(__dirname, 'mediq.ico')

// one profile (and one running copy) per role: the page settings (screen lock, floor, video on / off) stay with this PC
app.setPath('userData', path.join(app.getPath('appData'), 'MediQ-' + (role || 'station')))
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required') // the call-out voice plays without a tap
app.commandLine.appendSwitch('disable-features', 'Translate')

const stateFile = () => path.join(app.getPath('userData'), 'state.json')
function readState () { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) } catch { return {} } }
let stateTimer
function saveState (patch) { // small and often changed: written a moment after the last change
  const s = Object.assign(readState(), patch)
  clearTimeout(stateTimer)
  stateTimer = setTimeout(() => { try { fs.mkdirSync(path.dirname(stateFile()), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)) } catch { /* the place is just not remembered */ } }, 400)
}
// ---------------------------------------------------------------- self-update from the server named by --url
// The server (desktop-app folder, /api/desktop/manifest) lists this program's own files with their sha256. A file that differs is downloaded, checked
// (sha256, and for .js that it compiles) and written over the old one; the old ones are kept in <profile>\previous. Then the program starts again.
// If the new version does not get as far as a healthy start (20 s), the next start puts the old files back and does not try that version again.
const http = require('http')
const https = require('https')
const crypto = require('crypto')
const vm = require('vm')
const APP_DIR = __dirname
const PREV_DIR = path.join(app.getPath('userData'), 'previous')
const writeStateNow = (patch) => { try { const s = Object.assign(readState(), patch); fs.mkdirSync(path.dirname(stateFile()), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)) } catch { /* nothing to do */ } }
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
function httpGet (u) {
  return new Promise((resolve, reject) => {
    const req = (u.startsWith('https') ? https : http).get(u, { rejectUnauthorized: false, timeout: 15000 }, (res) => { // the server's own certificate is self-signed
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)) }
      const chunks = []
      res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks)))
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}
// an update was installed and the first start with it (the trial) did not become healthy: this start puts the old files back
;(function rollbackIfBroken () {
  const st = readState()
  if (!st.pendingUpdate) return
  if (!st.trial) { writeStateNow({ trial: true }); return } // this is the trial start itself
  try {
    for (const n of fs.readdirSync(PREV_DIR)) fs.copyFileSync(path.join(PREV_DIR, n), path.join(APP_DIR, n))
    writeStateNow({ pendingUpdate: '', trial: false, updateFailed: st.pendingUpdate })
    restartSelf()
  } catch { writeStateNow({ pendingUpdate: '', trial: false }) }
})()
// start the same program again by ourselves (app.relaunch was not reliable when the old copy was still holding the single-instance lock)
function restartSelf () {
  app.releaseSingleInstanceLock()
  try { require('child_process').spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore' }).unref() } catch { app.relaunch() }
  app.exit(0)
}
let updating = false
let restartNeeded = false
async function checkUpdate () {
  if (!url || updating || restartNeeded) return
  updating = true
  try {
    const origin = new URL(url).origin
    const m = JSON.parse((await httpGet(origin + '/api/desktop/manifest')).toString('utf8'))
    if (!m.version || !Array.isArray(m.files) || !m.files.length || readState().updateFailed === m.version) return
    const differs = (f) => { try { return sha(fs.readFileSync(path.join(APP_DIR, f.name))) !== f.sha256 } catch { return true } }
    const stale = m.files.filter(f => /^[\w.-]+$/.test(f.name) && differs(f))
    if (!stale.length) return
    const got = []
    for (const f of stale) {
      const b = await httpGet(origin + '/api/desktop/files/' + encodeURIComponent(f.name))
      if (sha(b) !== f.sha256) throw new Error('checksum ' + f.name)
      if (f.name.endsWith('.js')) new vm.Script(b.toString('utf8'), { filename: f.name }) // throws on a syntax error: a broken file is never installed
      got.push([f.name, b])
    }
    fs.rmSync(PREV_DIR, { recursive: true, force: true }); fs.mkdirSync(PREV_DIR, { recursive: true })
    for (const [n] of got) { try { fs.copyFileSync(path.join(APP_DIR, n), path.join(PREV_DIR, n)) } catch { /* a new file has no old copy */ } }
    try { for (const [n, b] of got) fs.writeFileSync(path.join(APP_DIR, n), b) } catch (e) {
      for (const n of fs.readdirSync(PREV_DIR)) { try { fs.copyFileSync(path.join(PREV_DIR, n), path.join(APP_DIR, n)) } catch { /* best effort */ } }
      writeStateNow({ updateFailed: m.version }); return
    }
    writeStateNow({ pendingUpdate: m.version, trial: false, updateFailed: '' })
    restartNeeded = true
  } catch (e) { console.log('update check:', e.message) } finally { updating = false }
}
function restartIfReady () {
  if (!restartNeeded) return
  if (role === 'call' && win && win.isVisible()) return // someone is using the call window: restart when it is put away
  restartSelf()
}
function startUpdater () {
  if (testMode || !url) return
  setTimeout(() => { writeStateNow({ pendingUpdate: '', trial: false }) }, 20000) // alive for 20 s = this version is healthy
  const tick = async () => { await checkUpdate(); restartIfReady() }
  setTimeout(tick, 6000)
  setInterval(tick, 30 * 60 * 1000)
}

const onScreen = (b) => b && screen.getAllDisplays().some(d => { const a = d.workArea; const cx = b.x + b.width / 2; const cy = b.y + b.height / 2; return cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height })

let win, pill, tray
let quitting = false

// ---------------------------------------------------------------- no role given: ask once
function askSetup () {
  const w = new BrowserWindow({ width: 460, height: 440, useContentSize: true, center: true, resizable: true, minimizable: false, autoHideMenuBar: true, icon: ICON, title: 'Qdee', webPreferences: { preload: path.join(__dirname, 'preload.js') } })
  w.loadFile(path.join(__dirname, 'setup.html'))
  ipcMain.once('mediq-setup', (e, r, u) => { app.relaunch({ args: ['--role', r, '--url', u] }); app.exit(0) })
}

// ---------------------------------------------------------------- display / kiosk: full screen
// Which monitor: --screen N (1, 2, 3 ... counted left to right), or the one chosen with Ctrl+Shift+M and remembered for this PC.
// Nothing chosen ("auto"): one monitor = that monitor; several = the display (TV) goes to the first monitor that is not the main one (the main one stays
// for the person at the PC), the kiosk stays on the main one. A monitor that is no longer there falls back to the main one.
const screenList = () => screen.getAllDisplays().slice().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
function pickDisplay () {
  const primary = screen.getPrimaryDisplay()
  const all = screenList()
  if (all.length < 2) return primary
  const pref = String(arg('screen') || readState().screen || 'auto')
  const n = Number(pref)
  if (n >= 1 && all[n - 1]) return all[n - 1]
  if (role === 'display') return all.find(d => d.id !== primary.id) || primary
  return primary
}
function fullScreenApp () {
  const first = !readState().seen
  const d0 = pickDisplay()
  win = new BrowserWindow({ x: d0.bounds.x, y: d0.bounds.y, width: d0.bounds.width, height: d0.bounds.height, fullscreen: true, autoHideMenuBar: true, icon: ICON, backgroundColor: '#05080f', title: 'Qdee', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true } })
  if (testMode) win.setFullScreen(false)
  const placeOn = (d) => { if (!win || win.isDestroyed()) return; const was = win.isFullScreen(); win.setFullScreen(false); win.setBounds(d.bounds); if (was || !testMode) win.setFullScreen(true) }
  const nextScreen = () => { // Ctrl+Shift+M: the next monitor, and the choice is remembered
    const all = screenList(); if (all.length < 2) return
    const cur = all.findIndex(d => d.id === screen.getDisplayMatching(win.getBounds()).id)
    const n = (cur + 1) % all.length
    saveState({ screen: String(n + 1) }); placeOn(all[n])
  }
  const replace = () => { if (!String(arg('screen')) && !Number(readState().screen)) placeOn(pickDisplay()) } // a monitor was plugged in / out: "auto" looks again
  screen.on('display-added', () => setTimeout(replace, 1500)); screen.on('display-removed', () => setTimeout(replace, 1500))
  const load = () => win.loadURL(url).catch(() => {})
  load()
  // the server may not be up yet when the PC has just started: try again every 5 seconds
  win.webContents.on('did-fail-load', (e, code, desc, u, isMain) => { if (isMain && code !== -3) setTimeout(load, 5000) })
  win.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' } })
  const toggle = () => win.setFullScreen(!win.isFullScreen())
  // A big TV (4K at 100%) is thousands of CSS pixels wide, so the page looks small. The page is made for about 1920 px: zoom to fit (Ctrl + / Ctrl - to adjust
  // and remember it for this PC, Ctrl 0 = automatic again).
  let zoomPref = Number(readState().zoom) || 0
  const applyZoom = () => {
    if (!win || win.isDestroyed()) return
    let f = zoomPref
    if (!f) { const d = screen.getDisplayMatching(win.getBounds()); const cssW = d.size.width / (d.scaleFactor || 1); f = cssW >= 2400 ? cssW / 1920 : 1 }
    win.webContents.setZoomFactor(Math.min(4, Math.max(0.5, f)))
  }
  const nudgeZoom = (by) => { zoomPref = by === 0 ? 0 : Math.round(Math.min(4, Math.max(0.5, (win.webContents.getZoomFactor() + by))) * 100) / 100; saveState({ zoom: zoomPref }); applyZoom() }
  win.webContents.on('did-finish-load', applyZoom)
  win.on('enter-full-screen', applyZoom); win.on('leave-full-screen', applyZoom); screen.on('display-metrics-changed', applyZoom)
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'Escape' && win.isFullScreen()) { win.setFullScreen(false); e.preventDefault() }
    else if (input.key === 'F11') { toggle(); e.preventDefault() }
    else if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) { win.webContents.reload(); e.preventDefault() }
    else if (input.control && (input.key === '+' || input.key === '=')) { nudgeZoom(0.1); e.preventDefault() }
    else if (input.control && (input.key === '-' || input.key === '_')) { nudgeZoom(-0.1); e.preventDefault() }
    else if (input.control && input.key === '0') { nudgeZoom(0); e.preventDefault() }
    else if (input.control && input.shift && input.key.toLowerCase() === 'm') { nextScreen(); e.preventDefault() }
    else if (input.control && input.shift && input.key.toLowerCase() === 'q') { quitting = true; app.quit() }
  })
  win.on('enter-full-screen', () => win.webContents.send('mediq-fullscreen', true))
  win.on('leave-full-screen', () => win.webContents.send('mediq-fullscreen', false))
  ipcMain.on('mediq-toggle-fullscreen', toggle)
  ipcMain.handle('mediq-is-fullscreen', () => win.isFullScreen())
  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: 'Qdee',
    submenu: [
      { label: 'โหลดหน้าใหม่', accelerator: 'F5', click: () => win.webContents.reload() },
      { label: 'เต็มจอ / ย่อ (F11 หรือ Esc)', accelerator: 'F11', click: toggle },
      { label: 'ขยายหน้าจอ (Ctrl +)', click: () => nudgeZoom(0.1) },
      { label: 'ย่อหน้าจอ (Ctrl -)', click: () => nudgeZoom(-0.1) },
      { label: 'ขนาดอัตโนมัติ (Ctrl 0)', click: () => nudgeZoom(0) },
      { label: 'ย้ายไปจอถัดไป (Ctrl Shift M)', click: nextScreen },
      { type: 'separator' },
      { label: 'ออกจากโปรแกรม', accelerator: 'CmdOrCtrl+Shift+Q', click: () => { quitting = true; app.quit() } }
    ]
  }]))
  win.on('closed', () => { win = null; app.quit() })
  if (first) saveState({ seen: true })
}

// ---------------------------------------------------------------- call: the pill + the call window
function callApp () {
  const st = readState()
  const base = st.bounds && onScreen(st.bounds) ? st.bounds : (() => { const a = screen.getPrimaryDisplay().workArea; return { width: 520, height: Math.min(780, a.height - 40), x: a.x + a.width - 540, y: a.y + 20 } })()
  win = new BrowserWindow({ ...base, show: false, autoHideMenuBar: true, icon: ICON, title: 'Qdee เรียกคิว', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true } })
  win.setMenuBarVisibility(false)
  const sep = url.includes('?') ? '&' : '?'
  const load = () => win.loadURL(url + sep + 'widget=1').catch(() => {})
  load()
  win.webContents.on('did-fail-load', (e, code, desc, u, isMain) => { if (isMain && code !== -3) setTimeout(load, 5000) })
  const keepBounds = () => { if (!win.isMinimized() && !win.isMaximized()) saveState({ bounds: win.getBounds() }) }
  win.on('moved', keepBounds); win.on('resized', keepBounds)
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); hideMain() } }) // the X only puts it away: the pill stays
  win.on('page-title-updated', (e) => e.preventDefault())

  const pw = 124; const ph = 38
  const pb = st.pill && onScreen({ x: st.pill.x, y: st.pill.y, width: pw, height: ph }) ? st.pill : (() => { const a = screen.getPrimaryDisplay().workArea; return { x: Math.round(a.x + a.width * 0.7 - pw / 2), y: a.y } })()
  pill = new BrowserWindow({ x: pb.x, y: pb.y, width: pw, height: ph, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: false, focusable: true, hasShadow: false, icon: ICON, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true } })
  pill.setAlwaysOnTop(true, 'screen-saver')
  pill.loadFile(path.join(__dirname, 'pill.html'))
  pill.on('moved', () => { const b = pill.getBounds(); saveState({ pill: { x: b.x, y: b.y } }) })
  pill.on('closed', () => { pill = null })

  const showMain = () => { win.show(); win.focus(); saveState({ mainVisible: true }); pill && pill.webContents.send('mediq-main', true) }
  function hideMain () { win.hide(); saveState({ mainVisible: false }); pill && pill.webContents.send('mediq-main', false) }
  ipcMain.on('mediq-toggle-main', () => (win.isVisible() ? hideMain() : showMain()))
  ipcMain.on('mediq-hide-main', hideMain)
  ipcMain.on('mediq-queue-count', (e, count, next) => { pill && pill.webContents.send('mediq-count', count, next) })
  ipcMain.on('mediq-pill-menu', () => trayMenu.popup({ window: pill }))
  ipcMain.handle('mediq-main-visible', () => win.isVisible())

  const resetPlace = () => { const a = screen.getPrimaryDisplay().workArea; win.setBounds({ x: a.x + a.width - 540, y: a.y + 20, width: 520, height: Math.min(780, a.height - 40) }); pill.setPosition(Math.round(a.x + a.width * 0.7 - pw / 2), a.y); saveState({ bounds: win.getBounds(), pill: { x: pill.getBounds().x, y: pill.getBounds().y } }) }
  const trayMenu = Menu.buildFromTemplate([
    { label: 'เปิด / ซ่อนหน้าต่างเรียกคิว', click: () => (win.isVisible() ? hideMain() : showMain()) },
    { label: 'จัดตำแหน่งใหม่ (มุมขวาบน)', click: resetPlace },
    { type: 'separator' },
    { label: 'ปิดโปรแกรมเรียกคิว', click: () => { quitting = true; app.quit() } }
  ])
  tray = new Tray(nativeImage.createFromPath(ICON))
  tray.setToolTip('Qdee เรียกคิว')
  tray.setContextMenu(trayMenu)
  tray.on('click', () => (win.isVisible() ? hideMain() : showMain()))

  // first start (nobody has signed in yet): the call window is open so the person can sign in; afterwards it opens as it was left
  if (st.mainVisible !== false) win.once('ready-to-show', showMain)
}

// ---------------------------------------------------------------- start
let lock = app.requestSingleInstanceLock()
for (let i = 0; !lock && i < 20; i++) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); lock = app.requestSingleInstanceLock() } // a copy that is just closing may still hold it: wait up to 10 s
if (!lock) app.quit()
else {
  app.on('second-instance', () => { const w = win; if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus() } }) // started again from the Desktop icon: bring the open one forward
  app.whenReady().then(() => {
    if (!role || !url) return askSetup()
    if (role === 'call') callApp()
    else fullScreenApp()
    startUpdater()
    if (testMode) {
      win.webContents.once('did-finish-load', async () => {
        const t = await win.webContents.executeJavaScript('document.title + " | " + document.body.innerText.slice(0, 80).replace(/\\s+/g, " ")').catch(e => 'error ' + e.message)
        console.log('SELFTEST role=' + role + ' title/body=' + t + ' preload=' + (await win.webContents.executeJavaScript('typeof window.mediq')))
        app.exit(0)
      })
      setTimeout(() => { console.log('SELFTEST timeout'); app.exit(2) }, 20000)
    }
  })
  app.on('window-all-closed', () => { if (role !== 'call' || quitting) app.quit() })
}
