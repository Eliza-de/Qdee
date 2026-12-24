# Qdee ticket printer station that lives in the notification area (the ^ arrow at the bottom right of Windows).
# It opens the printer's page in a hidden Chrome window (that window does the printing, with no print dialog, to the Windows printer QUEUE) and shows
# only a small icon: its tooltip says what the station is doing, and a pop-up says which queue is being printed.
#   Run by printer-kiosk.bat:   printer-tray.ps1 -Url http://192.168.1.10:3000/printer/printer1 [-WinPrinter QUEUE] [-SetDefault]
param(
  [Parameter(Mandatory = $true)][string]$Url,
  [string]$WinPrinter = 'QUEUE',
  [switch]$SetDefault # the older way: QUEUE is made the Windows default printer
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class MqWin {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  // the top-level windows (visible or not) of these processes that have a title: { handle, title }
  public static List<KeyValuePair<long, string>> Of(HashSet<uint> pids) {
    var o = new List<KeyValuePair<long, string>>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (pids.Contains(p) && GetWindow(h, 4) == IntPtr.Zero && GetWindowTextLength(h) > 0) { var s = new StringBuilder(512); GetWindowText(h, s, 512); o.Add(new KeyValuePair<long, string>(h.ToInt64(), s.ToString())); } return true; }, IntPtr.Zero);
    return o;
  }
}
// The Windows print queue asked straight from the spooler (winspool): it answers in a few milliseconds (Get-Printer / Get-PrintJob / WMI take 0.3 - 3 s each,
// and the page asks several times for every slip). Snapshot = { status bits, attribute bits, jobs waiting or printing, the stuck jobs' states } or null.
public class MqSpool {
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool OpenPrinter(string name, out IntPtr h, IntPtr def);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetPrinter(IntPtr h, int level, IntPtr buf, int size, out int needed);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool EnumJobs(IntPtr h, int first, int count, int level, IntPtr buf, int size, out int needed, out int returned);
  [StructLayout(LayoutKind.Sequential)]
  struct JOB_INFO_1 { public uint JobId; public IntPtr pPrinterName, pMachineName, pUserName, pDocument, pDatatype, pStatus; public uint Status, Priority, Position, TotalPages, PagesPrinted; public ushort y, mo, dw, d, h, mi, s, ms; }
  public static object[] Snapshot(string printer) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) return null;
    try {
      uint status, attrs; int jobs = 0; var bad = new List<string>();
      int need, got;
      GetPrinter(h, 2, IntPtr.Zero, 0, out need);
      if (need <= 0) return null;
      IntPtr buf = Marshal.AllocHGlobal(need);
      try {
        if (!GetPrinter(h, 2, buf, need, out need)) return null;
        int o = 13 * IntPtr.Size; // PRINTER_INFO_2: 13 pointers, then Attributes, Priority, DefaultPriority, StartTime, UntilTime, Status, cJobs
        attrs = (uint)Marshal.ReadInt32(buf, o); status = (uint)Marshal.ReadInt32(buf, o + 20);
      } finally { Marshal.FreeHGlobal(buf); }
      EnumJobs(h, 0, 200, 1, IntPtr.Zero, 0, out need, out got);
      if (need > 0) {
        buf = Marshal.AllocHGlobal(need);
        try {
          if (EnumJobs(h, 0, 200, 1, buf, need, out need, out got)) {
            int size = Marshal.SizeOf(typeof(JOB_INFO_1));
            for (int i = 0; i < got; i++) {
              var j = (JOB_INFO_1)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + (long)i * size), typeof(JOB_INFO_1));
              if ((j.Status & 0x180) != 0) continue; // PRINTED / DELETED: it is on paper ("keep printed documents" leaves it in the list)
              jobs++;
              var b = new List<string>();
              if ((j.Status & 0x02) != 0) b.Add("Error");
              if ((j.Status & 0x20) != 0) b.Add("Offline");
              if ((j.Status & 0x40) != 0) b.Add("PaperOut");
              if ((j.Status & 0x200) != 0) b.Add("Blocked");
              if ((j.Status & 0x400) != 0) b.Add("UserIntervention");
              if (b.Count > 0) bad.Add(string.Join("+", b.ToArray()));
            }
          }
        } finally { Marshal.FreeHGlobal(buf); }
      }
      return new object[] { (long)status, (long)attrs, jobs, bad.ToArray() };
    } catch { return null; }
    finally { ClosePrinter(h); }
  }
}
'@

# one station per page address
$mutexName = 'Local\MediQPrinterTray-' + ($Url -replace '[^A-Za-z0-9]', '_')
$mutex = New-Object System.Threading.Mutex($false, $mutexName)
if (-not $mutex.WaitOne(0)) { return }

$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { [System.Windows.Forms.MessageBox]::Show('ไม่พบ Chrome หรือ Edge ในเครื่องนี้', 'Qdee'); return }

# The station's browser is told to print to QUEUE by its name (its own print settings, see Set-NoHeaderFooter), so the Windows default printer is left to the
# other programs of this PC ($script:byName). Only when that could not be set (or with -SetDefault) QUEUE is made the default, as before.
$script:byName = $false
$script:defCheck = [datetime]::MinValue; $script:defOk = $true
# QUEUE's name exactly as Windows has it (the browser knows a printer by that), $null when it is not on this PC
function Installed-Name { try { [System.Drawing.Printing.PrinterSettings]::InstalledPrinters | Where-Object { $_ -ieq $WinPrinter } | Select-Object -First 1 } catch { $null } }
# QUEUE is made the default again whenever it is not (another program or Windows can move it), so a slip never goes to the office printer.
# $false = QUEUE is not on this PC, or it cannot be made the default: nothing is printed then.
function Ensure-Default {
  if ($script:byName) { return $true } # the browser prints to QUEUE by name: whichever printer is the Windows default is none of this program's business
  if (((Get-Date) - $script:defCheck).TotalSeconds -lt 2) { return $script:defOk }
  $script:defCheck = Get-Date
  $flt = "Name='" + ($WinPrinter -replace "'", "''") + "'"
  try {
    $q = Get-CimInstance Win32_Printer -Filter $flt -ErrorAction Stop
    if ($q -and -not $q.Default) {
      Start-Process rundll32.exe -ArgumentList 'printui.dll,PrintUIEntry', '/y', '/n', ('"' + $WinPrinter + '"') -Wait -WindowStyle Hidden
      $q = Get-CimInstance Win32_Printer -Filter $flt -ErrorAction Stop
    }
    $script:defOk = [bool]($q -and $q.Default)
  } catch { $script:defOk = $true } # Windows cannot be asked: do not stop the printing for that
  $script:defOk
}

$profileDir = Join-Path $env:LOCALAPPDATA ('MediQ-Printer-' + ($Url -replace '[:/\\?&=]', '_'))
# no header and footer (date, page title, address) on the slip: the browser's own print settings of this station's profile say so
function Set-NoHeaderFooter ([string]$dir) {
  $prefFile = Join-Path (Join-Path $dir 'Default') 'Preferences'
  New-Item -ItemType Directory -Force -Path (Split-Path $prefFile) | Out-Null
  $o = if (Test-Path $prefFile) { try { Get-Content $prefFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $null } } else { $null }
  if (-not $o) { $o = New-Object psobject }
  $set = { param($obj, $name, $val) if ($obj.PSObject.Properties[$name]) { $obj.$name = $val } else { $obj | Add-Member -NotePropertyName $name -NotePropertyValue $val } }
  if (-not $o.PSObject.Properties['printing']) { & $set $o 'printing' (New-Object psobject) }
  & $set $o.printing 'print_header_footer' $false
  if (-not $o.PSObject.Properties['translate']) { & $set $o 'translate' (New-Object psobject) }
  & $set $o.translate 'enabled' $false # no "translate this page?" bubble
  # the print settings the browser remembers (it keeps them as JSON text inside the preferences file)
  if (-not $o.printing.PSObject.Properties['print_preview_sticky_settings']) { & $set $o.printing 'print_preview_sticky_settings' (New-Object psobject) }
  $sticky = $o.printing.print_preview_sticky_settings
  $app = if ($sticky.PSObject.Properties['appState'] -and $sticky.appState) { try { $sticky.appState | ConvertFrom-Json } catch { $null } } else { $null }
  if (-not $app) { $app = [pscustomobject]@{ version = 2 } }
  & $set $app 'isHeaderFooterEnabled' $false
  # The printer the browser prints to: with --kiosk-printing it takes the first of the printers it "used lately", and only when there is none the Windows
  # default one. QUEUE is written there as the only one, so the slip goes to QUEUE whatever the default printer of this PC is.
  $name = Installed-Name
  if ($name) {
    $mine = if ($app.PSObject.Properties['recentDestinations']) { @($app.recentDestinations) | Where-Object { $_ -and $_.id -ieq $name } | Select-Object -First 1 } else { $null } # what the browser knows of it already (paper sizes...) is kept
    if (-not $mine) { $mine = [pscustomobject]@{ id = $name; origin = 'local'; account = ''; displayName = $name; extensionId = ''; extensionName = ''; icon = '' } }
    & $set $app 'recentDestinations' @($mine)
  }
  & $set $sticky 'appState' ($app | ConvertTo-Json -Depth 30 -Compress)
  ($o | ConvertTo-Json -Depth 30 -Compress) | Set-Content -Path $prefFile -Encoding UTF8
}
# do the print settings of this browser profile name QUEUE as the printer to print to?
function Pref-Targets ([string]$dir) {
  try {
    $name = Installed-Name
    $prefFile = Join-Path (Join-Path $dir 'Default') 'Preferences'
    if (-not $name -or -not (Test-Path $prefFile)) { return $false }
    $app = (Get-Content $prefFile -Raw -Encoding UTF8 | ConvertFrom-Json).printing.print_preview_sticky_settings.appState | ConvertFrom-Json
    $first = @($app.recentDestinations) | Select-Object -First 1 # the first one is the one printed to
    return [bool]($first -and $first.id -ieq $name)
  } catch { return $false }
}
function Browser-Runs ([string]$dir) { [bool](Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($dir) -and -not $_.CommandLine.Contains($dir + '-panel') }) }
# Before the station's browser starts: its print settings are written (only while it is not running: it rewrites the file when it closes). A browser that is
# already running with settings that do not name QUEUE (started by an older version of this script) is closed first.
function Prepare-Profile ([string]$dir) {
  if (-not $SetDefault -and (Browser-Runs $dir) -and -not (Pref-Targets $dir)) {
    Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($dir) -and -not $_.CommandLine.Contains($dir + '-panel') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 1200
  }
  if (-not (Browser-Runs $dir)) { try { Set-NoHeaderFooter $dir } catch { } }
  $script:byName = (-not $SetDefault) -and (Pref-Targets $dir)
}
Prepare-Profile $profileDir
if (-not $script:byName) {
  # (Windows' own "Let Windows manage my default printer" moves the default to the last printer used, so it is switched off for this user)
  try { Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Windows' -Name LegacyDefaultPrinterMode -Value 1 -Type DWord -ErrorAction Stop } catch { }
  [void](Ensure-Default)
}
$sep = if ($Url.Contains('?')) { '&' } else { '?' }
$chromeArgs = @("--app=$Url${sep}mini=1", '--window-size=300,100', '--window-position=-2400,-2400', "--user-data-dir=$profileDir", '--kiosk-printing',
  '--no-first-run', '--noerrdialogs', '--disable-infobars', '--disable-session-crashed-bubble', '--disable-features=Translate',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows')
[void](Start-Process $chrome -ArgumentList $chromeArgs)

function Station-Pids {
  $set = New-Object 'System.Collections.Generic.HashSet[uint32]'
  Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($profileDir) -and -not $_.CommandLine.Contains($profileDir + '-panel') } | ForEach-Object { [void]$set.Add([uint32]$_.ProcessId) }
  , $set
}
function Station-Window {
  $pids = Station-Pids
  if ($pids.Count -eq 0) { return $null }
  [MqWin]::Of($pids) | Where-Object { $_.Value -match '·|เครื่องพิมพ์|Qdee' -and $_.Value -notlike 'ควบคุม*' } | Select-Object -First 1 # not the control window
}

# the icon: the Qdee queue ticket (the same picture as the Setup program and the browser tab), with a dot in the corner: green = ready, orange = printing, red = trouble
function New-Icon ([System.Drawing.Color]$dot) {
  $size = 32; $u = $size / 64.0
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'
  $r = 14 * $u; $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, 2 * $r, 2 * $r, 180, 90); $path.AddArc($size - 2 * $r, 0, 2 * $r, 2 * $r, 270, 90)
  $path.AddArc($size - 2 * $r, $size - 2 * $r, 2 * $r, 2 * $r, 0, 90); $path.AddArc(0, $size - 2 * $r, 2 * $r, 2 * $r, 90, 90); $path.CloseFigure()
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush ([System.Drawing.PointF]::new(0, 0)), ([System.Drawing.PointF]::new($size, $size)), ([System.Drawing.Color]::FromArgb(34, 211, 238)), ([System.Drawing.Color]::FromArgb(99, 102, 241))
  $g.FillPath($grad, $path)
  $g.FillRectangle([System.Drawing.Brushes]::White, 12 * $u, 18 * $u, 40 * $u, 28 * $u)
  $g.FillRectangle((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(99, 102, 241))), 18 * $u, 23 * $u, 28 * $u, 4 * $u)
  $g.FillRectangle((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(15, 23, 42))), 18 * $u, 31 * $u, 20 * $u, 9 * $u)
  $g.FillEllipse([System.Drawing.Brushes]::White, 40 * $u, 40 * $u, 22 * $u, 22 * $u)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush $dot), 43 * $u, 43 * $u, 16 * $u, 16 * $u)
  $g.Dispose()
  [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$iconOk = New-Icon ([System.Drawing.Color]::LimeGreen)
$iconBad = New-Icon ([System.Drawing.Color]::Red)
$iconBusy = New-Icon ([System.Drawing.Color]::Orange)

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $iconBad; $tray.Text = 'Qdee เครื่องพิมพ์ - กำลังเริ่ม'; $tray.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miShow = $menu.Items.Add('เปิดหน้าต่างควบคุม (เลือกกลุ่ม / พิมพ์เอง)')
[void]$menu.Items.Add('-')
$miExit = $menu.Items.Add('ออกจากโปรแกรมพิมพ์')
$tray.ContextMenuStrip = $menu

$script:hidden = $false
$script:last = ''
$script:gone = 0
$script:relaunches = 0
$script:lastRelaunch = Get-Date
$script:spoolTick = 0
$script:blocked = ''
function Hide-Window ($h) { [void][MqWin]::ShowWindow([IntPtr]$h, 0); $script:hidden = $true }
# the control window: the same page with ?panel=1 in a normal window (it only shows and sets; the hidden station window keeps doing the printing)
$miShow.Add_Click({
  # a browser of its own for the control window (its own profile): closing it must not close the one that prints
  $panelProfile = $profileDir + '-panel'
  if (-not (Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($panelProfile) })) { Set-NoHeaderFooter $panelProfile }
  $c = @('--app=' + $Url + $sep + 'panel=1', '--window-size=520,740', '--user-data-dir=' + $panelProfile, '--no-first-run', '--disable-features=Translate')
  [void](Start-Process $chrome -ArgumentList $c)
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 400
    $set = New-Object 'System.Collections.Generic.HashSet[uint32]'
    Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($panelProfile) } | ForEach-Object { [void]$set.Add([uint32]$_.ProcessId) }
    $w = if ($set.Count) { [MqWin]::Of($set) | Where-Object { $_.Value -like 'ควบคุม*' } | Select-Object -First 1 }
    if ($w) {
      $a = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
      [void][MqWin]::SetWindowPos([IntPtr]$w.Key, [IntPtr]::Zero, [Math]::Max(0, $a.Left + ($a.Width - 520) / 2), [Math]::Max(0, $a.Top + ($a.Height - 740) / 2), 520, [Math]::Min(740, $a.Height), 0x0040)
      [void][MqWin]::SetForegroundWindow([IntPtr]$w.Key)
      break
    }
  }
})
$miExit.Add_Click({ $timer.Stop(); foreach ($pid_ in (Station-Pids)) { Stop-Process -Id $pid_ -Force -ErrorAction SilentlyContinue }; Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($profileDir + '-panel') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })
$tray.Add_DoubleClick({ $miShow.PerformClick() })

# ---- which printer this PC is: the control window asks this program (on 127.0.0.1 only) to switch ----
$agentPort = $null
$listener = $null
foreach ($port in 47631..47634) {
  try { $l = New-Object System.Net.HttpListener; $l.Prefixes.Add("http://127.0.0.1:$port/"); $l.Start(); $listener = $l; $agentPort = $port; break } catch { }
}
$script:ctxTask = if ($listener) { $listener.GetContextAsync() } else { $null }
$script:pendingSwitch = ''
$script:pendingExit = $false
function Printer-Of ([string]$u) { (($u -split '/printer/')[1] -replace '[?#].*$', '') }
function Test-Switch ([string]$to) { # throws a message the window shows when this PC may not switch
  $server = $script:Url -replace '/printer/.*$', ''
  try { $st = Invoke-RestMethod ($server + '/api/printers/' + (Printer-Of $script:Url) + '/station') -TimeoutSec 6 } catch { throw 'ติดต่อเซิร์ฟเวอร์ไม่ได้' }
  if ($st.printer.locked) { throw 'ล็อกอยู่ ปลดล็อกก่อนจึงจะเปลี่ยนเครื่องพิมพ์ได้' }
  try { $list = Invoke-RestMethod ($server + '/api/printers') -TimeoutSec 6 } catch { throw 'ติดต่อเซิร์ฟเวอร์ไม่ได้' }
  if (-not ($list | Where-Object { $_.id -eq $to })) { throw 'ไม่พบเครื่องพิมพ์นี้ในระบบ' }
}
function Do-Switch ([string]$to) { # the browser that prints moves to the new printer's page; the install (config + start-up link) follows
  $server = $script:Url -replace '/printer/.*$', ''
  foreach ($pid_ in (Station-Pids)) { Stop-Process -Id $pid_ -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 800
  $script:Url = $server + '/printer/' + $to
  $script:profileDir = Join-Path $env:LOCALAPPDATA ('MediQ-Printer-' + ($script:Url -replace '[:/\?&=]', '_'))
  Prepare-Profile $script:profileDir
  $a = @("--app=$($script:Url)?mini=1", '--window-size=300,100', '--window-position=-2400,-2400', "--user-data-dir=$($script:profileDir)", '--kiosk-printing',
    '--no-first-run', '--noerrdialogs', '--disable-infobars', '--disable-session-crashed-bubble', '--disable-features=Translate',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows')
  [void](Start-Process $chrome -ArgumentList $a)
  $script:last = ''; $script:hidden = $false; $script:gone = 0
  try { # the install of this PC follows (so it comes back as the new printer after a restart too)
    $cfgFile = Join-Path $PSScriptRoot 'config.json'
    if (Test-Path $cfgFile) { $c = Get-Content $cfgFile -Raw | ConvertFrom-Json; $c.printer = $to; $c.url = $script:Url; ($c | ConvertTo-Json) | Set-Content $cfgFile -Encoding UTF8 }
    $lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Qdee Printer.lnk'
    if (Test-Path $lnk) { $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk); $sc.Arguments = '"' + $script:Url + '"'; $sc.Save() }
  } catch { }
}
# The browser that prints (hidden, in the corner): started again when it is gone, so a closed or crashed browser does not leave the station off-line
function Start-Station {
  Prepare-Profile $script:profileDir
  $sep2 = if ($script:Url.Contains('?')) { '&' } else { '?' }
  $a = @("--app=$($script:Url)${sep2}mini=1", '--window-size=300,100', '--window-position=-2400,-2400', "--user-data-dir=$($script:profileDir)", '--kiosk-printing',
    '--no-first-run', '--noerrdialogs', '--disable-infobars', '--disable-session-crashed-bubble', '--disable-features=Translate',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows')
  [void](Start-Process $chrome -ArgumentList $a)
  $script:last = ''; $script:hidden = $false; $script:gone = 0
}
# The Windows printer: its state and what is still in its queue. blocked = it cannot print now (off / out of paper / door open / paused / not there)
function Get-Spool {
  $name = Installed-Name
  $snap = $null
  if ($name) { try { $snap = [MqSpool]::Snapshot($name) } catch { $snap = $null } }
  if ($snap) { # straight from the spooler (fast)
    $ps = [long]$snap[0]; $pa = [long]$snap[1]; $badList = @($snap[3])
    $st = if (($pa -band 0x400) -or ($ps -band 0x80)) { 'Offline' } elseif ($ps -band 0x10) { 'PaperOut' } elseif ($ps -band 0x08) { 'PaperJam' } elseif ($ps -band 0x400000) { 'DoorOpen' } elseif ($ps -band 0x01) { 'Paused' } elseif ($ps -band 0x02) { 'Error' } elseif ($ps -band 0x1000) { 'NotAvailable' } else { 'Normal' }
    if ($st -ne 'Offline' -and -not (Ensure-Default)) { $st = 'NotDefault' }
    return @{ printer = $WinPrinter; status = $st; jobs = [int]$snap[2]; bad = $badList.Count; badStatus = ($badList -join ','); blocked = ($st -match 'Offline|Error|PaperOut|PaperJam|Paused|DoorOpen|NotAvailable|Missing|NotDefault') }
  }
  # the spooler did not answer (or the printer is not there): the same through the print cmdlets (slower)
  $pr = Get-Printer -Name $WinPrinter -ErrorAction SilentlyContinue
  $jobs = @(Get-PrintJob -PrinterName $WinPrinter -ErrorAction SilentlyContinue)
  $bad = @($jobs | Where-Object { [string]$_.JobStatus -match 'Error|Offline|PaperOut|UserIntervention|Blocked' })
  $st = if ($pr) { [string]$pr.PrinterStatus } else { 'Missing' }
  # "Use Printer Offline" and a USB printer that was switched off show up here even when the status above still says Normal
  try { $w = Get-CimInstance Win32_Printer -Filter ("Name='" + ($WinPrinter -replace "'", "''") + "'") -ErrorAction Stop; if ($w -and $w.WorkOffline) { $st = 'Offline' } } catch { }
  if ($pr -and $st -ne 'Offline' -and -not (Ensure-Default)) { $st = 'NotDefault' } # the browser prints to the default printer: it must be QUEUE or the slip goes elsewhere
  @{ printer = $WinPrinter; status = $st; jobs = $jobs.Count; bad = $bad.Count; badStatus = (($bad | ForEach-Object { [string]$_.JobStatus }) -join ','); blocked = ($st -match 'Offline|Error|PaperOut|PaperJam|Paused|DoorOpen|NotAvailable|Missing|NotDefault') }
}
function Handle-Agent ($ctx) {
  $req = $ctx.Request; $res = $ctx.Response
  $res.Headers.Add('Access-Control-Allow-Origin', '*'); $res.Headers.Add('Access-Control-Allow-Headers', 'content-type'); $res.Headers.Add('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  $res.Headers.Add('Access-Control-Allow-Private-Network', 'true')
  $code = 200; $body = @{}
  try {
    if ($req.HttpMethod -eq 'OPTIONS') { $code = 204 }
    elseif ($req.Url.AbsolutePath -eq '/info') { $body = @{ agent = 'mediq-printer'; printer = (Printer-Of $script:Url); url = $script:Url } }
    elseif ($req.Url.AbsolutePath -eq '/spool') { # the Windows printer: its state and what is still in its queue (the page waits for it to empty after each slip)
      $body = Get-Spool
    }
    elseif ($req.Url.AbsolutePath -eq '/exit' -and $req.HttpMethod -eq 'POST') { $script:pendingExit = $true; $body = @{ ok = $true } } # the control window's "quit" button
    elseif ($req.Url.AbsolutePath -eq '/switch' -and $req.HttpMethod -eq 'POST') {
      $sr = New-Object System.IO.StreamReader($req.InputStream, [Text.Encoding]::UTF8); $in = $sr.ReadToEnd() | ConvertFrom-Json; $to = [string]$in.printer
      if ($to -notmatch '^[a-z0-9-]{1,20}$') { throw 'รหัสเครื่องพิมพ์ไม่ถูกต้อง' }
      Test-Switch $to
      if ($to -ne (Printer-Of $script:Url)) { $script:pendingSwitch = $to }
      $body = @{ ok = $true }
    } else { $code = 404; $body = @{ error = 'not found' } }
  } catch { $code = 409; $body = @{ error = $_.Exception.Message } }
  $res.StatusCode = $code
  if ($code -ne 204) { $bytes = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Compress)); $res.ContentType = 'application/json; charset=utf-8'; $res.OutputStream.Write($bytes, 0, $bytes.Length) }
  $res.Close()
}

# The script keeps itself up to date from the server (/api/agent/printer-tray.ps1), so a new version does not need Setup on every PC. Only while idle; a download that
# fails, or a file that is not the one the server named or does not parse, is dropped and the running one carries on. tray.ver remembers which version was taken.
$script:selfPath = $PSCommandPath
$script:updTick = 800 # about 40 s after the start the first look, then every ~10 min (700 ms per tick)
function Update-Self {
  $log = Join-Path $env:LOCALAPPDATA 'MediQ-Printer\tray.log'
  try {
    $server = $script:Url -replace '/printer/.*$', ''
    $verFile = Join-Path (Split-Path $script:selfPath) 'tray.ver'
    $mine = if (Test-Path $verFile) { (Get-Content $verFile -Raw).Trim() } else { '' }
    $info = Invoke-RestMethod ($server + '/api/agent/printer-tray/version') -TimeoutSec 6
    if (-not $info.hash -or $info.hash -eq $mine) { return }
    $tmp = $script:selfPath + '.new'
    Invoke-WebRequest ($server + '/api/agent/printer-tray.ps1') -OutFile $tmp -UseBasicParsing -TimeoutSec 30
    $err = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($tmp, [ref]$null, [ref]$err)
    if ((Get-FileHash $tmp -Algorithm SHA256).Hash -ne $info.hash -or ($err -and $err.Count)) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue; return }
    Move-Item $tmp $script:selfPath -Force
    Set-Content -Path $verFile -Value $info.hash -Encoding ASCII
    Add-Content -Path $log -Value ((Get-Date -Format s) + ' updated from the server: ' + $info.hash) -ErrorAction SilentlyContinue
    # the new one starts a few seconds after this one has quit (its single-instance lock is gone by then)
    $q = '"'
    $cmd = "Start-Sleep 5; Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File','" + $q + $script:selfPath + $q + "','-Url','" + $q + $script:Url + $q + "','-WinPrinter','" + $q + $WinPrinter + $q + "'"
    Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd)))
    $miExit.PerformClick()
  } catch { Add-Content -Path $log -Value ((Get-Date -Format s) + ' update check: ' + $_.Exception.Message) -ErrorAction SilentlyContinue }
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 700
$timer.Add_Tick({
  try {
  if ($script:ctxTask -and $script:ctxTask.IsCompleted) { try { Handle-Agent $script:ctxTask.Result } catch { }; $script:ctxTask = $listener.GetContextAsync() }
  if ($script:pendingExit) { $script:pendingExit = $false; $miExit.PerformClick(); return }
  if ($script:pendingSwitch) { $to = $script:pendingSwitch; $script:pendingSwitch = ''; Do-Switch $to; return }
  $w = Station-Window
  if (-not $w -and $script:gone -eq 0) { $pp = Station-Pids; $all = if ($pp.Count) { [MqWin]::Of($pp) } else { @() }; Add-Content -Path (Join-Path (Join-Path $env:LOCALAPPDATA 'MediQ-Printer') 'tray.log') -Value ((Get-Date -Format s) + " no window: pids=" + $pp.Count + " windows=" + $all.Count + " titles=" + (($all | ForEach-Object { $_.Value }) -join "|")) -Encoding UTF8 }
  if (-not $w) {
    # the browser was closed or crashed (or shows no window): start it again instead of leaving the station off-line. About 10 s of waiting for the first
    # tries; after five tries in a row without a stable window, about 2 minutes between tries (a PC that cannot start the browser must not loop)
    $script:gone++
    $tray.Icon = $iconBad; $tray.Text = 'Qdee เครื่องพิมพ์ - ไม่พบหน้าต่างพิมพ์ กำลังเปิดใหม่'
    $limit = if ($script:relaunches -lt 5) { 14 } else { 170 }
    if ($script:gone -gt $limit) {
      foreach ($pid_ in (Station-Pids)) { Stop-Process -Id $pid_ -Force -ErrorAction SilentlyContinue } # a browser that is there but shows no window is of no use
      Start-Sleep -Milliseconds 800
      Start-Station
      $script:relaunches++; $script:lastRelaunch = Get-Date
      Add-Content -Path (Join-Path $env:LOCALAPPDATA 'MediQ-Printer\tray.log') -Value ((Get-Date -Format s) + ' browser started again (try ' + $script:relaunches + ')') -ErrorAction SilentlyContinue
    }
    return
  }
  $script:gone = 0
  if ($script:relaunches -gt 0 -and ((Get-Date) - $script:lastRelaunch).TotalSeconds -gt 120) { $script:relaunches = 0 } # stable for 2 minutes: the tries start over
  if (-not $script:hidden -and $w.Value) { Hide-Window $w.Key } # first sight of the window: out of sight (it prints from the background)
  # the Windows printer, looked at every ~5 s: the icon is red while it cannot print (off / out of paper / door open), whatever the page says
  $script:spoolTick++
  if ($script:spoolTick -ge 7) { $script:spoolTick = 0; try { $sp = Get-Spool; $script:blocked = if ($sp.blocked) { [string]$sp.status } else { '' } } catch { } }
  $script:updTick++
  if ($script:updTick -ge 857 -and $w.Value -like 'พร้อมพิมพ์*' -and -not $script:blocked) { $script:updTick = 0; Update-Self } # idle and ready: nothing is cut off by the restart
  $title = $w.Value
  $key = $title + '|' + $script:blocked
  if ($key -eq $script:last) { return }
  $script:last = $key
  if ($script:blocked) {
    $tray.Icon = $iconBad
    $tray.Text = ('เครื่องพิมพ์ไม่พร้อม (' + $script:blocked + ') · ' + $title).Substring(0, [Math]::Min(62, ('เครื่องพิมพ์ไม่พร้อม (' + $script:blocked + ') · ' + $title).Length))
    $tray.ShowBalloonTip(3000, 'Qdee', 'เครื่องพิมพ์ใบคิวไม่พร้อม (' + $script:blocked + ') ตรวจกระดาษ / สายไฟ / สาย USB', [System.Windows.Forms.ToolTipIcon]::Warning)
    return
  }
  $tray.Text = $title.Substring(0, [Math]::Min($title.Length, 62))
  if ($title -like 'กำลังพิมพ์*') { $tray.Icon = $iconBusy; $tray.ShowBalloonTip(1500, 'Qdee', $title, [System.Windows.Forms.ToolTipIcon]::Info) }
  elseif ($title -like 'พร้อมพิมพ์*') { $tray.Icon = $iconOk }
  else { $tray.Icon = $iconBad }
  } catch { Add-Content -Path (Join-Path $env:LOCALAPPDATA 'MediQ-Printer\tray.log') -Value ((Get-Date -Format s) + ' ' + $_.Exception.Message) -ErrorAction SilentlyContinue }
})
$timer.Start()
New-Item -ItemType Directory -Force -Path (Join-Path $env:LOCALAPPDATA 'MediQ-Printer') | Out-Null
[System.Windows.Forms.Application]::Run()
$tray.Dispose()
