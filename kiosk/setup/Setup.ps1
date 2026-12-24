# Qdee Setup: one program for every PC. Tick what this PC is, give the address of the Qdee server once, press install.
#   [x] ticket printer station      [x] registration kiosk (full screen)      [x] queue display / TV (full screen)      [x] call window (small, folds to an icon)
# Each one opens by itself whenever Windows starts, and gets an icon on the Desktop to open it again.
# The kiosk, the display and the call window are the Qdee program (MediQ-App folder next to this Setup): Electron, no Chrome.
#   Silent use:  Setup.ps1 -Server http://192.168.1.10:3000 [-Printer printer1] [-Kiosk] [-Display lobby | -Display *] [-Call] [-NoStart] [-NoDesktop]
#   Remove:      Setup.ps1 -Uninstall
param(
  [string]$Server,
  [string]$Printer,
  [switch]$Kiosk,
  [string]$Display,
  [string]$AppSource, # the MediQ-App folder (MediQ.exe) to copy in; the Setup program finds the one next to itself
  [switch]$Call,
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'MediQ'),
  [string]$StartupDir = [Environment]::GetFolderPath('Startup'),
  [string]$DesktopDir = [Environment]::GetFolderPath('Desktop'),
  [switch]$NoStart,
  [switch]$NoDesktop,
  [switch]$NoStop, # for tests: do not stop what already runs
  [string]$OldDir = (Join-Path $env:LOCALAPPDATA 'MediQ-Printer'), # where the printer-only Setup of the first version installed
  [switch]$Uninstall,
  [switch]$Doctor # a small window for doctors: server address + call window only (Qdee-Setup-Doctor.exe)
)
$ErrorActionPreference = 'Stop'
$here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$winPrinter = 'QUEUE'
$oldDir = $OldDir
# role -> shortcut file name
$LINKS = [ordered]@{ printer = 'Qdee Printer.lnk'; kiosk = 'Qdee Kiosk.lnk'; display = 'Qdee Display.lnk'; call = 'Qdee Call.lnk' }
# the names before the product was renamed: removed together with the new ones, so an upgrade leaves no second icon
$OLDLINKS = @{ printer = @('MediQ Printer.lnk', 'ASPMediQ Printer.lnk'); kiosk = @('MediQ Kiosk.lnk', 'ASPMediQ Kiosk.lnk'); display = @('MediQ Display.lnk', 'ASPMediQ Display.lnk'); call = @('MediQ Call.lnk', 'ASPMediQ Call.lnk') }

function Find-File ([string]$name) { @((Join-Path $here $name), (Join-Path (Split-Path -Parent $here) $name)) | Where-Object { Test-Path $_ } | Select-Object -First 1 } # next to this file inside the Setup program, one folder up in the source tree
# Windows PowerShell 5.1 hands a JSON list back as ONE object: hand it on item by item, or the printer / screen lists show one long entry
function Get-Json ([string]$url) { $r = Invoke-RestMethod $url -TimeoutSec 4; if ($r -is [array]) { foreach ($x in $r) { $x } } else { $r } }
function Get-PrinterList ([string]$server) { Get-Json ($server.TrimEnd('/') + '/api/printers') }
function Get-DisplayList ([string]$server) { Get-Json ($server.TrimEnd('/') + '/api/displays') }

# stop what a role runs: its browser (the profile folder is in its command line) and, for the call window and the printer, the little program that looks after it
function Stop-Role ([string]$role) {
  if ($NoStop) { return }
  if ($role -eq 'printer') {
    Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match 'MediQ-Printer-' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine.Contains('printer-tray.ps1') -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  } else { # the Qdee program started for this role (and the browser versions of the first releases)
    Get-CimInstance Win32_Process -Filter "Name='MediQ.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -match ('--role[ =]"?' + $role + '\b') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match ('MediQ-' + $role + '-|MediQ-Call') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  }
}

# the Desktop must show at once that an icon is gone (otherwise it stays on the screen until the next refresh)
Add-Type -Namespace MqSh -Name N -MemberDefinition '[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);'
function Refresh-Shell { try { [MqSh.N]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero) } catch { } }
# every Qdee program that runs from the install folder (whatever its role): closed before the files are removed or replaced
function Stop-AppFiles {
  if ($NoStop) { return }
  Get-Process MediQ -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like ($InstallDir + '\app\*') } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 700
}
function Set-Link ([string]$path, [string]$target, [string]$arguments, [string]$desc) {
  $ws = New-Object -ComObject WScript.Shell
  $s = $ws.CreateShortcut($path)
  $s.TargetPath = $target; $s.Arguments = $arguments; $s.WorkingDirectory = $InstallDir; $s.WindowStyle = 7; $s.Description = $desc
  $ico = Join-Path $InstallDir 'mediq.ico'
  if (Test-Path $ico) { $s.IconLocation = $ico }
  $s.Save()
}
function Remove-Links ([string]$role) {
  foreach ($d in @($StartupDir, $DesktopDir)) { Remove-Item (Join-Path $d $LINKS[$role]) -Force -ErrorAction SilentlyContinue; foreach ($old in $OLDLINKS[$role]) { Remove-Item (Join-Path $d $old) -Force -ErrorAction SilentlyContinue } }
}

# what each role starts: { target, arguments, description }
function Role-Command ([string]$role, [string]$url) {
  $exe = Join-Path $InstallDir 'app\MediQ.exe'
  switch ($role) {
    'printer' { @{ target = (Join-Path $InstallDir 'printer-kiosk.bat'); args = '"' + $url + '"'; desc = 'MediQ - จุดพิมพ์บัตรคิว' } }
    'kiosk' { @{ target = $exe; args = '--role kiosk --url "' + $url + '"'; desc = 'Qdee - ตู้ลงทะเบียน' } }
    'display' { @{ target = $exe; args = '--role display --url "' + $url + '"'; desc = 'Qdee - จอแสดงคิว' } }
    'call' { @{ target = $exe; args = '--role call --url "' + $url + '"'; desc = 'Qdee - โปรแกรมเรียกคิว' } }
  }
}

# cfg: @{ server; printer ('' = not this PC); kiosk (bool); display ('' = no, '-' = the page that keeps its setup in this browser, else a screen id); call (bool) }
function Install-All ($cfg) {
  $server = $cfg.server.TrimEnd('/')
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  foreach ($f in 'printer-kiosk.bat', 'printer-tray.ps1', 'mediq.ico') {
    $src = Find-File $f
    if (-not $src) { throw "$f not found" }
    Copy-Item $src (Join-Path $InstallDir $f) -Force
  }
  Remove-Item (Join-Path $InstallDir 'tray.ver') -Force -ErrorAction SilentlyContinue # a fresh install starts from its own script: the self-update looks at the server again
  # the Qdee program for the kiosk / display / call window: copied once (and again when a newer one is given), after what runs it has been stopped
  if ($cfg.kiosk -or $cfg.display -or $cfg.call) {
    $appDst = Join-Path $InstallDir 'app'
    $src = @($AppSource, (Join-Path $here 'MediQ-App'), (Join-Path (Split-Path -Parent $here) 'release\MediQ-App')) | Where-Object { $_ -and (Test-Path (Join-Path $_ 'MediQ.exe')) } | Select-Object -First 1
    if ($src) {
      foreach ($r in 'kiosk', 'display', 'call') { Stop-Role $r }
      robocopy $src $appDst /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
      if ($LASTEXITCODE -ge 8) { throw 'copying the Qdee program failed' }
    } elseif (-not (Test-Path (Join-Path $appDst 'MediQ.exe'))) { throw 'ไม่พบโฟลเดอร์ MediQ-App (ต้องวางไว้ข้างๆ Qdee-Setup.exe)' }
  }
  # the first version of Setup (printer only) lived in another folder: take it away so that nothing starts twice
  if (Test-Path $oldDir) { Stop-Role 'printer'; Remove-Item $oldDir -Recurse -Force -ErrorAction SilentlyContinue }
  $urls = @{
    printer = if ($cfg.printer) { $server + '/printer/' + $cfg.printer } else { '' }
    kiosk = if ($cfg.kiosk) { $server + '/kiosk' } else { '' }
    display = if ($cfg.display -eq '-' -or $cfg.display -eq '*') { $server + '/display' } elseif ($cfg.display) { $server + '/display/' + $cfg.display } else { '' }
    call = if ($cfg.call) { $server + '/staff' } else { '' }
  }
  foreach ($role in $LINKS.Keys) {
    Stop-Role $role
    if (-not $urls[$role]) { Remove-Links $role; continue }
    $c = Role-Command $role $urls[$role]
    Set-Link (Join-Path $StartupDir $LINKS[$role]) $c.target $c.args $c.desc # opens when Windows starts
    if ($NoDesktop) { Remove-Item (Join-Path $DesktopDir $LINKS[$role]) -Force -ErrorAction SilentlyContinue } else { Set-Link (Join-Path $DesktopDir $LINKS[$role]) $c.target $c.args $c.desc } # to open it again
  }
  # what the printer station (printer-tray.ps1) reads and keeps up to date when this PC is switched to another printer
  if ($cfg.printer) { @{ server = $server; printer = $cfg.printer; url = $urls.printer } | ConvertTo-Json | Set-Content (Join-Path $InstallDir 'config.json') -Encoding UTF8 } else { Remove-Item (Join-Path $InstallDir 'config.json') -Force -ErrorAction SilentlyContinue }
  @{ server = $server; printer = [string]$cfg.printer; kiosk = [bool]$cfg.kiosk; display = [string]$cfg.display; call = [bool]$cfg.call } | ConvertTo-Json | Set-Content (Join-Path $InstallDir 'setup.json') -Encoding UTF8
  if (-not $NoStart) {
    foreach ($role in $LINKS.Keys) {
      if (-not $urls[$role]) { continue }
      $c = Role-Command $role $urls[$role]
      Start-Process $c.target -ArgumentList $c.args -WindowStyle Hidden
      Start-Sleep -Milliseconds 700
    }
  }
  Refresh-Shell
  return $urls
}

function Uninstall-All {
  foreach ($role in $LINKS.Keys) { Stop-Role $role; Remove-Links $role }
  Stop-AppFiles
  Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item $oldDir -Recurse -Force -ErrorAction SilentlyContinue
  if (-not $NoStop) { foreach ($r in 'kiosk', 'display', 'call') { Remove-Item (Join-Path $env:APPDATA ('MediQ-' + $r)) -Recurse -Force -ErrorAction SilentlyContinue } } # what the programs remembered on this PC
  Refresh-Shell
}

# take away only these roles (what was ticked): they stop, and their icons are removed from the Startup folder and from the Desktop.
# When nothing is left installed, the program files go too. Returns the roles that are still installed.
function Uninstall-Roles ([string[]]$roles) {
  foreach ($role in $roles) { Stop-Role $role; Remove-Links $role; if (-not $NoStop -and $role -ne 'printer') { Remove-Item (Join-Path $env:APPDATA ('MediQ-' + $role)) -Recurse -Force -ErrorAction SilentlyContinue } }
  Refresh-Shell
  $left = @($LINKS.Keys | Where-Object { Test-Path (Join-Path $StartupDir $LINKS[$_]) })
  $stateFile = Join-Path $InstallDir 'setup.json'
  if ($left.Count -eq 0) { Uninstall-All; return @() }
  if (Test-Path $stateFile) {
    try {
      $s = Get-Content $stateFile -Raw | ConvertFrom-Json
      if ($roles -contains 'printer') { $s.printer = ''; Remove-Item (Join-Path $InstallDir 'config.json') -Force -ErrorAction SilentlyContinue }
      if ($roles -contains 'kiosk') { $s.kiosk = $false }
      if ($roles -contains 'display') { $s.display = '' }
      if ($roles -contains 'call') { $s.call = $false }
      $s | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
    } catch { }
  }
  return $left
}

$hasQueue = [bool](Get-Printer -Name $winPrinter -ErrorAction SilentlyContinue)

if ($Uninstall) {
  # -Uninstall alone removes everything; with -Printer x / -Kiosk / -Display x / -Call only those
  $some = @(); if ($Printer) { $some += 'printer' }; if ($Kiosk) { $some += 'kiosk' }; if ($Display) { $some += 'display' }; if ($Call) { $some += 'call' }
  if ($some.Count) { $left = Uninstall-Roles $some; Write-Output ('removed: ' + ($some -join ', ') + $(if ($left.Count) { ' ; still installed: ' + ($left -join ', ') } else { ' ; nothing left, program files removed' })) }
  else { Uninstall-All; Write-Output 'removed' }
  return
}
if ($Server -and ($Printer -or $Kiosk -or $Display -or $Call)) {
  $r = Install-All @{ server = $Server; printer = $Printer; kiosk = [bool]$Kiosk; display = $Display; call = [bool]$Call }
  $r.GetEnumerator() | Where-Object { $_.Value } | ForEach-Object { Write-Output ($_.Key + ' ' + $_.Value) }
  return
}

# ---- the window ----
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$old = $null
$stateFile = Join-Path $InstallDir 'setup.json'
if (Test-Path $stateFile) { try { $old = Get-Content $stateFile -Raw | ConvertFrom-Json } catch { } }
elseif (Test-Path (Join-Path $oldDir 'config.json')) { try { $o = Get-Content (Join-Path $oldDir 'config.json') -Raw | ConvertFrom-Json; $old = [pscustomobject]@{ server = $o.server; printer = $o.printer; kiosk = $false; display = ''; call = $false } } catch { } }

if ($Doctor) {
  # the doctor's Setup (Qdee-Setup-Doctor.exe): only the server address and the call window; whatever else this PC already runs is kept as it is
  $d = New-Object System.Windows.Forms.Form
  $d.Text = 'Qdee - ติดตั้งโปรแกรมเรียกคิวสำหรับแพทย์'
  $d.Size = New-Object System.Drawing.Size(540, 330); $d.StartPosition = 'CenterScreen'; $d.FormBorderStyle = 'FixedDialog'; $d.MaximizeBox = $false; $d.MinimizeBox = $true
  $d.Font = New-Object System.Drawing.Font('Segoe UI', 10)
  $dIco = Join-Path $here 'mediq.ico'; if (Test-Path $dIco) { $d.Icon = New-Object System.Drawing.Icon($dIco) }
  $mk = { param($t, $x, $y, $w, $h) $l = New-Object System.Windows.Forms.Label; $l.Text = $t; $l.Location = New-Object System.Drawing.Point($x, $y); $l.Size = New-Object System.Drawing.Size($w, $h); $d.Controls.Add($l); $l }
  [void](& $mk '1. ที่อยู่เซิร์ฟเวอร์ Qdee (ถามฝ่าย IT)' 20 16 480 24)
  $dServer = New-Object System.Windows.Forms.TextBox; $dServer.Location = New-Object System.Drawing.Point(20, 44); $dServer.Size = New-Object System.Drawing.Size(480, 26)
  $dServer.Text = if ($old.server) { $old.server } else { 'http://192.168.1.10:3000' }; $d.Controls.Add($dServer)
  [void](& $mk '2. กดติดตั้ง แล้วเข้าสู่ระบบด้วยรหัส HIS ของตัวเอง จะเห็นเฉพาะคนไข้ของแพทย์ท่านนั้น' 20 84 480 44)
  [void](& $mk 'โปรแกรมเรียกคิวเป็นหน้าต่างเล็ก พับเป็นไอคอนที่มีเลขคิวกระพริบ และเปิดเองทุกครั้งที่เปิดเครื่อง' 20 124 480 44)
  $dStatus = & $mk $(if ($old.call) { 'ติดตั้งไว้แล้วในเครื่องนี้ (กดติดตั้งอีกครั้งเพื่อเปลี่ยนที่อยู่เซิร์ฟเวอร์)' } else { '' }) 20 176 480 48
  $dOk = New-Object System.Windows.Forms.Button; $dOk.Text = 'ติดตั้ง'; $dOk.Location = New-Object System.Drawing.Point(20, 236); $dOk.Size = New-Object System.Drawing.Size(150, 36); $d.Controls.Add($dOk)
  $dDel = New-Object System.Windows.Forms.Button; $dDel.Text = 'ถอนโปรแกรม'; $dDel.Location = New-Object System.Drawing.Point(190, 236); $dDel.Size = New-Object System.Drawing.Size(150, 36); $dDel.Enabled = [bool]$old.call; $d.Controls.Add($dDel)
  $dClose = New-Object System.Windows.Forms.Button; $dClose.Text = 'ปิด'; $dClose.Location = New-Object System.Drawing.Point(350, 236); $dClose.Size = New-Object System.Drawing.Size(150, 36); $d.Controls.Add($dClose)
  $d.CancelButton = $dClose
  $dClose.Add_Click({ $d.Close() })
  $dOk.Add_Click({
    $dStatus.ForeColor = [System.Drawing.Color]::Black
    if (-not $dServer.Text.Trim()) { $dStatus.ForeColor = [System.Drawing.Color]::Firebrick; $dStatus.Text = 'ใส่ที่อยู่เซิร์ฟเวอร์ก่อน'; return }
    try {
      $dStatus.Text = 'กำลังติดตั้ง...'; $d.Refresh()
      $keep = @{ printer = [string]$old.printer; kiosk = [bool]$old.kiosk; display = [string]$old.display }
      [void](Install-All @{ server = $dServer.Text.Trim(); printer = $keep.printer; kiosk = $keep.kiosk; display = $keep.display; call = $true })
      $dDel.Enabled = $true
      $dStatus.ForeColor = [System.Drawing.Color]::DarkGreen
      $dStatus.Text = 'ติดตั้งแล้ว - โปรแกรมเรียกคิวกำลังเปิด (มีไอคอนบน Desktop และเปิดเองตอนเปิดเครื่อง)'
    } catch { $dStatus.ForeColor = [System.Drawing.Color]::Firebrick; $dStatus.Text = 'ติดตั้งไม่สำเร็จ: ' + $_.Exception.Message }
  })
  $dDel.Add_Click({
    if ([System.Windows.Forms.MessageBox]::Show('ถอนโปรแกรมเรียกคิวออกจากเครื่องนี้?', 'Qdee', 'YesNo', 'Question') -ne 'Yes') { return }
    [void](Uninstall-Roles @('call'))
    $dDel.Enabled = $false; $dStatus.ForeColor = [System.Drawing.Color]::DarkGreen; $dStatus.Text = 'ถอนโปรแกรมเรียกคิวแล้ว'
  })
  [void]$d.ShowDialog()
  return
}

$f = New-Object System.Windows.Forms.Form
$f.Text = 'Qdee - ติดตั้งโปรแกรมในเครื่องนี้'
$f.Size = New-Object System.Drawing.Size(620, 640)
$f.StartPosition = 'CenterScreen'
$f.FormBorderStyle = 'FixedDialog'
$f.MaximizeBox = $false
$f.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$ico = Join-Path $here 'mediq.ico'
if (Test-Path $ico) { $f.Icon = New-Object System.Drawing.Icon($ico) } # the queue icon on the window

function Add-Label ($text, $x, $y, $w = 560, $h = 24) { $l = New-Object System.Windows.Forms.Label; $l.Text = $text; $l.Location = New-Object System.Drawing.Point($x, $y); $l.Size = New-Object System.Drawing.Size($w, $h); $f.Controls.Add($l); $l }
function Add-Check ($text, $x, $y) { $c = New-Object System.Windows.Forms.CheckBox; $c.Text = $text; $c.Location = New-Object System.Drawing.Point($x, $y); $c.Size = New-Object System.Drawing.Size(560, 26); $f.Controls.Add($c); $c }

Add-Label '1. ที่อยู่เซิร์ฟเวอร์ Qdee (ใส่ครั้งเดียว ทุกโปรแกรมในเครื่องนี้ใช้ที่อยู่นี้)' 20 14 | Out-Null
$tbServer = New-Object System.Windows.Forms.TextBox
$tbServer.Location = New-Object System.Drawing.Point(20, 40); $tbServer.Size = New-Object System.Drawing.Size(430, 26)
$tbServer.Text = if ($old.server) { $old.server } else { 'http://localhost:3000' }
$f.Controls.Add($tbServer)
$btnLoad = New-Object System.Windows.Forms.Button
$btnLoad.Text = 'ตรวจ / โหลดรายการ'; $btnLoad.Location = New-Object System.Drawing.Point(460, 38); $btnLoad.Size = New-Object System.Drawing.Size(130, 30)
$f.Controls.Add($btnLoad)
Add-Label 'เครื่องนี้เป็นเซิร์ฟเวอร์เอง: http://localhost:3000   ·   เครื่องอื่น: http://192.168.x.x:3000' 20 70 | Out-Null

Add-Label '2. เครื่องนี้ทำหน้าที่อะไร (ติ๊กได้หลายอย่าง)' 20 104 | Out-Null

$ckPrinter = Add-Check '🖨  จุดพิมพ์บัตรคิว (เครื่องที่ต่อกับเครื่องพิมพ์ใบคิว)' 20 132
$cbPrinter = New-Object System.Windows.Forms.ComboBox
$cbPrinter.DropDownStyle = 'DropDownList'; $cbPrinter.Location = New-Object System.Drawing.Point(48, 160); $cbPrinter.Size = New-Object System.Drawing.Size(540, 28); $f.Controls.Add($cbPrinter)
$lbPrn = Add-Label '' 48 190 540 22
$lbPrn.Text = if ($hasQueue) { "พบเครื่องพิมพ์ใน Windows ชื่อ $winPrinter" } else { "ไม่พบเครื่องพิมพ์ชื่อ $winPrinter ในเครื่องนี้ - ตั้งชื่อเครื่องพิมพ์ใน Windows ให้เป็น $winPrinter ก่อนใช้งาน" }
$lbPrn.ForeColor = if ($hasQueue) { [System.Drawing.Color]::DarkGreen } else { [System.Drawing.Color]::Firebrick }

$ckKiosk = Add-Check '📝  ตู้ลงทะเบียนให้ผู้ป่วยกดบัตรคิวเอง (เปิดเต็มจอ ล็อกชั้นได้ที่หน้าตู้)' 20 224
$ckDisplay = Add-Check '📺  จอแสดงคิว / ทีวี (เปิดเต็มจอเองทุกครั้งที่เปิดเครื่อง)' 20 258
$cbDisplay = New-Object System.Windows.Forms.ComboBox
$cbDisplay.DropDownStyle = 'DropDown'; $cbDisplay.Location = New-Object System.Drawing.Point(48, 286); $cbDisplay.Size = New-Object System.Drawing.Size(540, 28); $f.Controls.Add($cbDisplay)
Add-Label 'เลือกรหัสจอที่ตั้งไว้ใน ตั้งค่า > จอเรียกคิว (หรือเว้นว่าง = จอที่จำค่าไว้ในเครื่องนี้)' 48 316 540 22 | Out-Null
$ckCall = Add-Check '🩺  โปรแกรมเรียกคิว (หน้าต่างเล็ก พับเป็นไอคอนที่มีเลขคิวกระพริบ ลากไปวางตรงไหนก็ได้)' 20 350

Add-Label '3. ตัวเลือก' 20 394 | Out-Null
$ckDesktop = Add-Check 'วางไอคอนไว้ที่ Desktop (เผื่อปิดโปรแกรมไปแล้ว จะเปิดใหม่ได้)' 20 420
$ckDesktop.Checked = $true
$lbWin = Add-Label 'ทุกโปรแกรมที่ติ๊กจะเปิดเองเมื่อเปิดเครื่องและล็อกอิน Windows (ถ้าอยากให้เปิดเองโดยไม่ต้องล็อกอิน ให้ตั้ง Windows เข้าสู่ระบบอัตโนมัติ)' 20 450 560 44
$lbWin.ForeColor = [System.Drawing.Color]::DimGray

$lbStatus = Add-Label '' 20 502 570 50
$btnInstall = New-Object System.Windows.Forms.Button
$btnInstall.Text = 'ติดตั้ง'; $btnInstall.Location = New-Object System.Drawing.Point(20, 560); $btnInstall.Size = New-Object System.Drawing.Size(160, 36)
$f.Controls.Add($btnInstall)
$btnRemove = New-Object System.Windows.Forms.Button
$btnRemove.Text = 'ถอนที่ติ๊กไว้'; $btnRemove.Location = New-Object System.Drawing.Point(200, 560); $btnRemove.Size = New-Object System.Drawing.Size(160, 36)
$btnRemove.Enabled = [bool]$old
$f.Controls.Add($btnRemove)
$btnClose = New-Object System.Windows.Forms.Button
$btnClose.Text = 'ปิด'; $btnClose.Location = New-Object System.Drawing.Point(430, 560); $btnClose.Size = New-Object System.Drawing.Size(160, 36)
$btnClose.Add_Click({ $f.Close() })
$f.Controls.Add($btnClose)

# what was installed before is ticked again
if ($old) {
  $ckPrinter.Checked = [bool]$old.printer; $ckKiosk.Checked = [bool]$old.kiosk; $ckDisplay.Checked = [bool]$old.display; $ckCall.Checked = [bool]$old.call
  if ($old.display -and $old.display -ne '-' -and $old.display -ne '*') { $cbDisplay.Text = [string]$old.display }
  $lbStatus.Text = 'ติดตั้งไว้แล้วในเครื่องนี้ (ติ๊กใหม่แล้วกดติดตั้งเพื่อเปลี่ยน)'
} else { $ckKiosk.Checked = $false }

$script:items = @()
function Load-Lists {
  $lbStatus.ForeColor = [System.Drawing.Color]::Black
  $lbStatus.Text = 'กำลังตรวจเซิร์ฟเวอร์...'; $f.Refresh()
  try {
    $script:items = @(Get-PrinterList $tbServer.Text | Where-Object { $_ -and $_.id })
    $cbPrinter.Items.Clear()
    foreach ($p in $script:items) { [void]$cbPrinter.Items.Add(('{0}  [{1}]{2}{3}{4}' -f $p.name, $p.id, $(if ($p.location) { ' - ' + $p.location } else { '' }), $(if ($p.kind -eq 'reg') { '  ◆ ลงทะเบียน' } else { '' }), $(if ($p.online) { '  (มีเครื่องเปิดอยู่แล้ว)' } else { '' }))) }
    if ($script:items.Count) { $sel = 0; if ($old -and $old.printer) { for ($i = 0; $i -lt $script:items.Count; $i++) { if ($script:items[$i].id -eq $old.printer) { $sel = $i } } }; $cbPrinter.SelectedIndex = $sel }
    $keep = $cbDisplay.Text
    $cbDisplay.Items.Clear()
    foreach ($d in @(Get-DisplayList $tbServer.Text)) { if ($d -and $d.id) { [void]$cbDisplay.Items.Add([string]$d.id) } } # an empty list comes back as one null item in Windows PowerShell 5.1: skip it
    $cbDisplay.Text = $keep
    $lbStatus.ForeColor = [System.Drawing.Color]::DarkGreen
    $lbStatus.Text = "เชื่อมต่อเซิร์ฟเวอร์ได้ - พบจุดพิมพ์ $($script:items.Count) จุด"
  } catch {
    $lbStatus.ForeColor = [System.Drawing.Color]::Firebrick
    $lbStatus.Text = 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้: ' + $_.Exception.Message
  }
}
$btnLoad.Add_Click({ Load-Lists })
# the registration kiosk prints its tickets through a printer point on the same PC: ticking the kiosk ticks that too (and picks the printer made for registration)
$ckKiosk.Add_CheckedChanged({
  if (-not $ckKiosk.Checked) { return }
  $ckPrinter.Checked = $true
  for ($i = 0; $i -lt $script:items.Count; $i++) { if ($script:items[$i].kind -eq 'reg') { $cbPrinter.SelectedIndex = $i; break } }
})

$btnInstall.Add_Click({
  $lbStatus.ForeColor = [System.Drawing.Color]::Black
  if (-not ($ckPrinter.Checked -or $ckKiosk.Checked -or $ckDisplay.Checked -or $ckCall.Checked)) { $lbStatus.ForeColor = [System.Drawing.Color]::Firebrick; $lbStatus.Text = 'ติ๊กอย่างน้อย 1 อย่างที่เครื่องนี้ต้องทำ'; return }
  if ($ckPrinter.Checked -and $cbPrinter.SelectedIndex -lt 0) { $lbStatus.ForeColor = [System.Drawing.Color]::Firebrick; $lbStatus.Text = 'เลือกจุดพิมพ์ก่อน (กด "ตรวจ / โหลดรายการ")'; return }
  if ($ckKiosk.Checked -and -not $ckPrinter.Checked -and [System.Windows.Forms.MessageBox]::Show('ตู้ลงทะเบียนต้องมีจุดพิมพ์บัตรคิวที่เครื่องนี้ ไม่อย่างนั้นกดแล้วบัตรไม่ออก (ขึ้นว่าเครื่องพิมพ์ไม่ตอบสนอง)`nติดตั้งตู้โดยไม่มีจุดพิมพ์ใช่หรือไม่? (ใช้เมื่อเครื่องพิมพ์อยู่ที่เครื่องอื่น)', 'Qdee', 'YesNo', 'Warning') -ne 'Yes') { return }
  $disp = if ($ckDisplay.Checked) { $(if ($cbDisplay.Text.Trim()) { $cbDisplay.Text.Trim().ToLower() } else { '-' }) } else { '' }
  if ($disp -and $disp -ne '-' -and $disp -notmatch '^[a-z0-9-]{1,30}$') { $lbStatus.ForeColor = [System.Drawing.Color]::Firebrick; $lbStatus.Text = 'รหัสจอใช้ได้เฉพาะ a-z 0-9 และ -'; return }
  $script:NoDesktop = -not $ckDesktop.Checked # read by Install-All
  try {
    $lbStatus.Text = 'กำลังติดตั้ง...'; $f.Refresh()
    $prn = if ($ckPrinter.Checked) { $script:items[$cbPrinter.SelectedIndex].id } else { '' }
    [void](Install-All @{ server = $tbServer.Text; printer = $prn; kiosk = $ckKiosk.Checked; display = $disp; call = $ckCall.Checked })
    $btnRemove.Enabled = $true
    $lbStatus.ForeColor = [System.Drawing.Color]::DarkGreen
    $script:okText = 'ติดตั้งแล้ว - โปรแกรมที่ติ๊กกำลังเปิด และจะเปิดเองทุกครั้งที่เปิดเครื่อง' + $(if ($ckDesktop.Checked) { ' (มีไอคอนบน Desktop)' } else { '' })
    $script:closeIn = 6
    $lbStatus.Text = $script:okText + "`n(หน้าต่างนี้ปิดเองใน $($script:closeIn) วินาที - กดปุ่มใดก็ได้เพื่อไม่ให้ปิด)"
    $script:closeTimer.Start()
  } catch { $lbStatus.ForeColor = [System.Drawing.Color]::Firebrick; $lbStatus.Text = 'ติดตั้งไม่สำเร็จ: ' + $_.Exception.Message }
})
$btnRemove.Add_Click({
  # what is ticked is taken away (the program stops and its icons leave the Desktop and the Startup folder); nothing ticked = everything
  $names = @{ printer = 'จุดพิมพ์บัตรคิว'; kiosk = 'ตู้ลงทะเบียน'; display = 'จอแสดงคิว'; call = 'โปรแกรมเรียกคิว' }
  $picked = @(); if ($ckPrinter.Checked) { $picked += 'printer' }; if ($ckKiosk.Checked) { $picked += 'kiosk' }; if ($ckDisplay.Checked) { $picked += 'display' }; if ($ckCall.Checked) { $picked += 'call' }
  $all = $picked.Count -eq 0
  $ask = if ($all) { 'ไม่ได้ติ๊กอะไรไว้ - ถอนการติดตั้งทั้งหมดในเครื่องนี้ใช่หรือไม่?' } else { 'ถอนการติดตั้ง: ' + (($picked | ForEach-Object { $names[$_] }) -join ', ') + "`nไอคอนที่ Desktop และที่เปิดเองตอนเปิดเครื่องจะถูกลบด้วย" }
  if ([System.Windows.Forms.MessageBox]::Show($ask, 'Qdee', 'YesNo', 'Question') -ne 'Yes') { return }
  $lbStatus.ForeColor = [System.Drawing.Color]::Black
  if ($all) { Uninstall-All; $left = @() } else { $left = Uninstall-Roles $picked }
  foreach ($r in $picked) { switch ($r) { 'printer' { $ckPrinter.Checked = $false } 'kiosk' { $ckKiosk.Checked = $false } 'display' { $ckDisplay.Checked = $false } 'call' { $ckCall.Checked = $false } } }
  if ($all) { $ckPrinter.Checked = $false; $ckKiosk.Checked = $false; $ckDisplay.Checked = $false; $ckCall.Checked = $false }
  $lbStatus.Text = if ($left.Count -eq 0) { 'ถอนการติดตั้งแล้วทั้งหมด (ลบโปรแกรมและไอคอนแล้ว)' } else { 'ถอนแล้ว: ' + (($picked | ForEach-Object { $names[$_] }) -join ', ') + ' - ยังติดตั้งอยู่: ' + (($left | ForEach-Object { $names[$_] }) -join ', ') }
  $btnRemove.Enabled = $left.Count -gt 0
})
# a good install closes this window by itself (nothing else to do here); touching any button keeps it open
$script:closeIn = 0
$script:okText = ''
$script:closeTimer = New-Object System.Windows.Forms.Timer
$script:closeTimer.Interval = 1000
$script:closeTimer.Add_Tick({
  $script:closeIn--
  if ($script:closeIn -le 0) { $script:closeTimer.Stop(); $f.Close(); return }
  $lbStatus.Text = $script:okText + "`n(หน้าต่างนี้ปิดเองใน $($script:closeIn) วินาที - กดปุ่มใดก็ได้เพื่อไม่ให้ปิด)"
})
foreach ($b in @($btnLoad, $btnRemove, $ckPrinter, $ckKiosk, $ckDisplay, $ckCall, $ckDesktop)) { $b.Add_Click({ $script:closeTimer.Stop() }) }
$f.Add_Shown({ if ($old) { Load-Lists } else { $lbStatus.Text = 'ใส่ที่อยู่เซิร์ฟเวอร์ ติ๊กสิ่งที่เครื่องนี้ต้องทำ แล้วกดติดตั้ง' } })
[void]$f.ShowDialog()
