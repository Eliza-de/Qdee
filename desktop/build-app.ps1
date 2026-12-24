# Builds the Qdee station program (Electron) into ..\kiosk\release\MediQ-App: the Electron runtime of the Smart-Que apps (nothing to download), renamed MediQ.exe
# with the Qdee icon, plus the files of this folder. Run:  powershell -NoProfile -ExecutionPolicy Bypass -File build-app.ps1
param(
  [string]$ElectronDist = 'D:\Project\Smart-Que_app_Ver วิภาราม\Smart-Que_app_Ver1.5วิภารามNew\InstallAppQueue\DisplayQ\node_modules\electron\dist',
  [string]$Rcedit = 'D:\Project\Smart-Que_app_Ver วิภาราม\Smart-Que_app_Ver1.5วิภารามNew\InstallAppQueue\DisplayQ\node_modules\electron-winstaller\vendor\rcedit.exe',
  [string]$Out = (Join-Path $PSScriptRoot '..\kiosk\release\MediQ-App')
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path (Join-Path $ElectronDist 'electron.exe'))) { throw "Electron runtime not found: $ElectronDist (install it with: npm i electron in this folder, then pass -ElectronDist node_modules\electron\dist)" }
$Out = [IO.Path]::GetFullPath($Out)
if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
robocopy $ElectronDist $Out /E /NFL /NDL /NJH /NJS /NP | Out-Null
Rename-Item (Join-Path $Out 'electron.exe') 'MediQ.exe'
Remove-Item (Join-Path $Out 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue
$app = Join-Path $Out 'resources\app'
New-Item -ItemType Directory -Force -Path $app | Out-Null
foreach ($f in 'main.js', 'preload.js', 'pill.html', 'setup.html', 'package.json', 'mediq.ico') { Copy-Item (Join-Path $PSScriptRoot $f) $app -Force }
if (Test-Path $Rcedit) {
  & $Rcedit (Join-Path $Out 'MediQ.exe') --set-icon (Join-Path $PSScriptRoot 'mediq.ico') --set-version-string ProductName 'Qdee' --set-version-string FileDescription 'Qdee queue station' --set-version-string CompanyName 'Qdee' --set-version-string OriginalFilename 'MediQ.exe' --set-file-version 1.1.0 --set-product-version 1.1.0
} else { Write-Warning 'rcedit.exe not found: MediQ.exe keeps the Electron icon (the windows and the shortcuts still show the Qdee icon)' }
Write-Output ('built: ' + $Out + '  (' + [math]::Round(((Get-ChildItem $Out -Recurse | Measure-Object Length -Sum).Sum) / 1MB) + ' MB)')
