# Puts the current tracking page on Cloudflare Pages (the frontend runs there, not on this PC):
#   builds the page -> copies it into a clone of the Pages repo (client\site) -> commit -> push; Cloudflare then publishes it by itself (about a minute).
#   powershell -NoProfile -ExecutionPolicy Bypass -File online\publish-pages.ps1 [-Api https://queonline-api.smartaspd.com] [-Message "what changed"]
# The page talks to the API at "apiUrl" of client\site\config.json: for testing that is this PC through the tunnel, for real use the real API.
param(
  [string]$Api = 'https://queonline-api.smartaspd.com',
  [string]$Message = 'Update the tracking page',
  [string]$Repo = 'https://github.com/Nuttawout/QueOnline.git'
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = Split-Path -Parent $here

# 1) build the page for its own host (assets at the root)
Push-Location (Join-Path $root 'frontend')
try { npm run build:standalone -- track | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'building the tracking page failed' } } finally { Pop-Location }
$built = Join-Path $root 'frontend\dist-standalone\track'

# 2) a clean clone of the Pages repo
$work = Join-Path $env:TEMP ('qdee-pages-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
git clone --quiet $Repo $work
if ($LASTEXITCODE -ne 0) { throw 'cannot clone the Pages repo' }
try {
  $site = Join-Path $work 'client\site'
  if (Test-Path $site) { Remove-Item $site -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $site | Out-Null
  Copy-Item (Join-Path $built '*') $site -Recurse
  ('{ "apiUrl": "' + $Api + '", "appUrls": {} }') | Set-Content (Join-Path $site 'config.json') -Encoding ASCII
  '/*  /index.html  200' | Set-Content (Join-Path $site '_redirects') -Encoding ASCII
  Push-Location $work
  try {
    git add -A
    git diff --cached --quiet
    if ($LASTEXITCODE -eq 0) { Write-Output 'nothing changed: the page on Cloudflare is already this one'; return }
    git commit --quiet -m $Message
    git push --quiet origin main
    if ($LASTEXITCODE -ne 0) { throw 'push failed (check the GitHub sign-in of this PC)' }
    Write-Output ('pushed: Cloudflare Pages publishes it in about a minute. API = ' + $Api)
  } finally { Pop-Location }
} finally { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
