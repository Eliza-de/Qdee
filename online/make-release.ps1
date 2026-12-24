# Makes the folder to put on the online server: online\release\MediQ-Online
#   (the online app + the tracking page + start.bat + the install guide). Run on the development PC:
#   powershell -NoProfile -ExecutionPolicy Bypass -File online\make-release.ps1
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$out = Join-Path $here 'release\MediQ-Online'
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force -Path $out | Out-Null

# the tracking page (built for its own site: assets at the root, the same address as the API)
Push-Location (Join-Path $here '..\frontend')
try { npm run build:standalone -- track | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'building the tracking page failed' } } finally { Pop-Location }
Copy-Item (Join-Path $here '..\frontend\dist-standalone\track') (Join-Path $out 'track') -Recurse

Copy-Item (Join-Path $here 'src') (Join-Path $out 'src') -Recurse

# the same tracking page ready for Cloudflare Pages (static files only; it calls the API at the address in config.json)
$pages = Join-Path $here 'release\pages-track'
if (Test-Path $pages) { Remove-Item $pages -Recurse -Force }
Copy-Item (Join-Path $here '..\frontend\dist-standalone\track') $pages -Recurse
'{ "apiUrl": "https://queonline-api.smartaspd.com", "appUrls": {} }' | Set-Content (Join-Path $pages 'config.json') -Encoding ASCII
'/*  /index.html  200' | Set-Content (Join-Path $pages '_redirects') -Encoding ASCII
Copy-Item (Join-Path $here 'package.json'), (Join-Path $here 'package-lock.json'), (Join-Path $here '.env.example') $out
Copy-Item (Join-Path $here 'ecosystem.config.cjs') $out
Copy-Item (Join-Path $here '..\deploy\nginx\online-site.conf') (Join-Path $out 'nginx-online-site.conf')
Copy-Item (Join-Path $here 'INSTALL-th.txt') (Join-Path $out 'INSTALL-th.txt')

# start.bat: run it by hand to try; for every day use the service (see the guide)
@'
@echo off
rem Qdee Online. First time: run  npm ci --omit=dev  in this folder, copy .env.example to .env and fill it in.
cd /d "%~dp0"
set ONLINE_PUBLIC_DIST=%~dp0track
node src\index.js
pause
'@ | Set-Content (Join-Path $out 'start.bat') -Encoding ASCII
Write-Output ('made: ' + $out + '  (' + [math]::Round(((Get-ChildItem $out -Recurse | Measure-Object Length -Sum).Sum) / 1KB) + ' KB, without node_modules: install them on the server with npm ci --omit=dev)')
