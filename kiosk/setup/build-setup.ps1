# Builds Qdee-Printer.exe (the printer station) and Qdee-Setup.exe (the installer that carries it) from the C# sources, with the queue icon on the files.
# Neither program uses PowerShell when it runs: they are .NET programs. This build script needs nothing but Windows (the C# compiler that is part of .NET Framework).
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File build-setup.ps1
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw 'csc.exe (.NET Framework 4) not found' }
if (-not (Test-Path (Join-Path $here 'mediq.ico'))) { & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'make-icon.ps1') | Out-Null }
$ico = Join-Path $here 'mediq.ico'
# the folder to hand out: Qdee-Setup.exe + MediQ-App (made by ..\..\desktop\build-app.ps1)
$relDir = [IO.Path]::GetFullPath((Join-Path $here '..\release'))
New-Item -ItemType Directory -Force -Path $relDir | Out-Null
$refs = @('/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Management.dll', '/r:System.Web.Extensions.dll')

# 1) the printer station
$printer = Join-Path $relDir 'Qdee-Printer.exe'
if (Test-Path $printer) { Remove-Item $printer -Force }
$log = & $csc @('/nologo', '/target:winexe', '/codepage:65001', "/out:$printer", "/win32icon:$ico", '/optimize+') $refs (Join-Path $here 'PrinterTray.cs') 2>&1 | Out-String
if (-not (Test-Path $printer)) { throw ("compile failed (Qdee-Printer.exe):`n" + $log) }

# 2) the installer: carries Qdee-Printer.exe and the icon inside it
$out = Join-Path $relDir 'Qdee-Setup.exe'
if (Test-Path $out) { Remove-Item $out -Force }
$res = @("/resource:$printer,Qdee-Printer.exe", "/resource:$ico,mediq.ico")
$log = & $csc @('/nologo', '/target:winexe', '/codepage:65001', "/out:$out", "/win32icon:$ico", '/optimize+') $refs $res (Join-Path $here 'Setup.cs') 2>&1 | Out-String
if (-not (Test-Path $out)) { throw ("compile failed (Qdee-Setup.exe):`n" + $log) }
# the doctor's Setup is the same program under another name (it opens the small doctor window when its name has "Doctor" in it)
Copy-Item $out (Join-Path $relDir 'Qdee-Setup-Doctor.exe') -Force
Write-Output ('built: ' + $printer + ' (' + [math]::Round((Get-Item $printer).Length / 1KB) + ' KB), ' + $out + ' (' + [math]::Round((Get-Item $out).Length / 1KB) + ' KB)')
