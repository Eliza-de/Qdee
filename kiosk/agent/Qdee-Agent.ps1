# Qdee Agent: runs on each PC that registers patients. The person at the PC says who they are (HIS user code); the server then knows
# the queue slips of that person print at the printer of this PC's Location. One person is at one PC at a time: when the same user
# identifies on another PC, this one is released.
#
#   Install (once per PC, as administrator):   powershell -ExecutionPolicy Bypass -File Qdee-Agent.ps1 -Setup
#   Remove:                                     powershell -ExecutionPolicy Bypass -File Qdee-Agent.ps1 -Uninstall
#   Run (the install makes it start with Windows): powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File Qdee-Agent.ps1
#
# The Location key is typed into the prompt of -Setup (hidden) and kept in C:\ProgramData\Qdee-Agent\agent.json, encrypted for this PC only.
param([switch]$Setup, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Security
$dir = Join-Path $env:ProgramData 'Qdee-Agent'
$cfgFile = Join-Path $dir 'agent.json'
$lnk = Join-Path ([Environment]::GetFolderPath('CommonStartup')) 'Qdee Agent.lnk'

function Protect ([string]$text) { [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($text), $null, 'LocalMachine')) }
function Unprotect ([string]$b64) { [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($b64), $null, 'LocalMachine')) }

if ($Uninstall) {
  Remove-Item $lnk -Force -ErrorAction SilentlyContinue
  Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host 'ถอน Qdee Agent แล้ว (ปิดโปรแกรมที่กำลังทำงานอยู่ด้วยตัวเอง หรือรีสตาร์ทเครื่อง)'
  return
}

if ($Setup) {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $admin) { Write-Host 'ต้องรันแบบ Run as administrator'; return }
  $server = (Read-Host 'ที่อยู่เซิร์ฟเวอร์ Qdee เช่น http://192.168.0.92:3055').Trim().TrimEnd('/')
  if ($server -notmatch '^https?://') { Write-Host 'ที่อยู่ต้องขึ้นต้นด้วย http:// หรือ https://'; return }
  $sec = Read-Host 'รหัสของ Location (พิมพ์แล้วจะไม่แสดง)' -AsSecureString
  $key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  if (-not $key) { Write-Host 'ไม่ได้ใส่รหัส'; return }
  New-Item -ItemType Directory -Force $dir | Out-Null
  $old = $null; if (Test-Path $cfgFile) { try { $old = Get-Content $cfgFile -Raw | ConvertFrom-Json } catch { } }
  $clientId = if ($old.clientId) { $old.clientId } else { [guid]::NewGuid().ToString('N') }
  @{ server = $server; clientId = $clientId; key = (Protect $key) } | ConvertTo-Json | Set-Content -Encoding UTF8 $cfgFile
  $ws = New-Object -ComObject WScript.Shell
  $s = $ws.CreateShortcut($lnk)
  $s.TargetPath = (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
  $s.Arguments = "-WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  $s.WorkingDirectory = Split-Path $PSCommandPath
  $s.Save()
  Write-Host "ติดตั้งแล้ว: จะเปิดเองทุกครั้งที่เปิดเครื่อง (ย้ายไฟล์ Qdee-Agent.ps1 ไปที่อื่นไม่ได้ ถ้าย้ายให้รัน -Setup ใหม่)"
  Write-Host 'เปิดตอนนี้เลย: powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File Qdee-Agent.ps1'
  return
}

if (-not (Test-Path $cfgFile)) { [void][Windows.Forms.MessageBox]::Show('ยังไม่ได้ติดตั้ง Qdee Agent (รัน -Setup ก่อน)', 'Qdee Agent'); return }
$cfg = Get-Content $cfgFile -Raw | ConvertFrom-Json
$key = Unprotect $cfg.key
$base = $cfg.server.TrimEnd('/')
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if ($base -like 'https://*') { [Net.ServicePointManager]::ServerCertificateValidationCallback = { $true } } # the hospital's own server uses its own certificate; this process only talks to it

$mutex = New-Object Threading.Mutex($false, 'Local\QdeeAgent')
if (-not $mutex.WaitOne(0)) { return } # already running for this Windows user

function Call ([string]$path, $body) {
  $json = ConvertTo-Json -Compress -InputObject $body
  try {
    Invoke-RestMethod -Method Post -Uri ($base + $path) -Headers @{ 'x-agent-key' = $key } -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 8
  } catch {
    $msg = $null
    if ($_.ErrorDetails.Message) { try { $msg = ($_.ErrorDetails.Message | ConvertFrom-Json).error } catch { } }
    throw $(if ($msg) { $msg } else { 'ติดต่อเซิร์ฟเวอร์ไม่ได้' })
  }
}

$script:uid = $null        # who the server says is at this PC
$script:lastUid = $null    # whom to sign in again silently if the server restarted (only without a password)
$script:needPwd = $false
$hostName = $env:COMPUTERNAME

# ---- window ----
$form = New-Object Windows.Forms.Form
$form.Text = 'Qdee Agent'; $form.TopMost = $true; $form.FormBorderStyle = 'FixedToolWindow'; $form.ShowInTaskbar = $false
$form.ClientSize = New-Object Drawing.Size(320, 190); $form.StartPosition = 'Manual'
$wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$form.Location = New-Object Drawing.Point(($wa.Right - 340), ($wa.Bottom - 230))
$font = New-Object Drawing.Font('Segoe UI', 10)
$form.Font = $font
function Add-Control ($ctl, $x, $y, $w, $h, $text) { $ctl.Location = New-Object Drawing.Point($x, $y); $ctl.Size = New-Object Drawing.Size($w, $h); $ctl.Text = $text; $form.Controls.Add($ctl); $ctl }
$lblState = Add-Control (New-Object Windows.Forms.Label) 10 8 300 24 'กำลังเชื่อมต่อ…'
$lblUid = Add-Control (New-Object Windows.Forms.Label) 10 40 90 24 'รหัสผู้ใช้ HIS'
$txtUid = Add-Control (New-Object Windows.Forms.TextBox) 105 38 200 26 ''
$lblPwd = Add-Control (New-Object Windows.Forms.Label) 10 72 90 24 'รหัสผ่าน'
$txtPwd = Add-Control (New-Object Windows.Forms.TextBox) 105 70 200 26 ''
$txtPwd.UseSystemPasswordChar = $true
$btnIn = Add-Control (New-Object Windows.Forms.Button) 105 104 95 30 'ระบุตัวตน'
$btnOut = Add-Control (New-Object Windows.Forms.Button) 210 104 95 30 'ออก'
$lblMsg = Add-Control (New-Object Windows.Forms.Label) 10 142 300 44 ''
$lblMsg.ForeColor = [Drawing.Color]::Firebrick
$form.AcceptButton = $btnIn

$tray = New-Object Windows.Forms.NotifyIcon
$tray.Icon = [Drawing.SystemIcons]::Application; $tray.Text = 'Qdee Agent'; $tray.Visible = $true
$menu = New-Object Windows.Forms.ContextMenuStrip
[void]$menu.Items.Add('เปิดหน้าต่าง', $null, { $form.Show(); $form.Activate() })
[void]$menu.Items.Add('ปิดโปรแกรม', $null, { $script:quit = $true; $form.Close() })
$tray.ContextMenuStrip = $menu
$tray.add_DoubleClick({ $form.Show(); $form.Activate() })

function Render ($loc) {
  $signed = [bool]$script:uid
  $lblState.Text = if ($signed) { "Location: $loc  ·  ผู้ใช้: $($script:uid)" } else { "Location: $loc  ·  ยังไม่มีผู้ใช้" }
  $lblUid.Visible = $txtUid.Visible = $btnIn.Visible = -not $signed
  $lblPwd.Visible = $txtPwd.Visible = (-not $signed) -and $script:needPwd
  $btnOut.Visible = $signed
  $tray.Text = if ($signed) { "Qdee: $($script:uid) @ $loc" } else { 'Qdee: ยังไม่มีผู้ใช้' }
}
$script:loc = ''
function Apply ($r) {
  $script:loc = $r.location
  if ($null -ne $r.requirePassword) { $script:needPwd = [bool]$r.requirePassword }
  $had = $script:uid
  $script:uid = $r.uid
  if ($r.uid) { $script:lastUid = $r.uid }
  if (-not $r.uid -and $r.released) {
    $script:lastUid = $null
    $lblMsg.Text = "ผู้ใช้ $($r.released.uid) ไปใช้เครื่อง $($r.released.host) แล้ว"
    $tray.ShowBalloonTip(5000, 'Qdee Agent', $lblMsg.Text, 'Info')
    $form.Show(); $form.Activate()
  } elseif ($had -and -not $r.uid) { $form.Show() }
  Render $r.location
}

$btnIn.Add_Click({
  $lblMsg.Text = ''
  $id = $txtUid.Text.Trim().ToUpper()
  if (-not $id) { $lblMsg.Text = 'ใส่รหัสผู้ใช้'; return }
  try {
    $r = Call '/api/agent/identify' @{ uid = $id; password = $txtPwd.Text; clientId = $cfg.clientId; host = $hostName }
    $txtPwd.Text = ''; $txtUid.Text = ''
    Apply $r
    $form.Hide()
  } catch { $lblMsg.Text = $_.Exception.Message }
})
$btnOut.Add_Click({
  try { [void](Call '/api/agent/signout' @{ clientId = $cfg.clientId }); $script:lastUid = $null; Apply (Call '/api/agent/beat' @{ clientId = $cfg.clientId }) } catch { $lblMsg.Text = $_.Exception.Message }
})

$timer = New-Object Windows.Forms.Timer
$timer.Interval = 15000
function Beat {
  try {
    $r = Call '/api/agent/beat' @{ clientId = $cfg.clientId }
    # the server forgot us (restarted) and no password is needed: sign in again by ourselves
    if (-not $r.uid -and -not $r.released -and $script:lastUid -and -not $r.requirePassword) {
      try { $r = Call '/api/agent/identify' @{ uid = $script:lastUid; clientId = $cfg.clientId; host = $hostName } } catch { }
    }
    Apply $r
    if ($lblMsg.Text -eq 'ติดต่อเซิร์ฟเวอร์ไม่ได้') { $lblMsg.Text = '' }
  } catch { $lblMsg.Text = $_.Exception.Message; $lblState.Text = 'ติดต่อเซิร์ฟเวอร์ไม่ได้ (ลองใหม่ทุก 15 วินาที)' }
}
$timer.Add_Tick({ Beat })
$form.Add_FormClosing({ param($s, $e) if (-not $script:quit) { $e.Cancel = $true; $form.Hide() } })
$form.Add_Shown({ Beat; if ($script:uid) { $form.Hide() } })
$timer.Start()
[void][Windows.Forms.Application]::Run($form)
$tray.Visible = $false; $tray.Dispose()
