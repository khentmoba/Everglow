# Everglow fresh-machine setup (Windows): check Node 22+, install deps for all three packages.
# Secrets/env are never created here — follow README.md "Setup" (Firebase secrets + local assets/env.txt).
$ErrorActionPreference = 'Stop'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw "Node.js not found. Install Node 22 LTS from https://nodejs.org, then re-run install.ps1." }
$nodeVersion = (node --version) -replace '^v(\d+).*$', '$1'
if ([int]$nodeVersion -lt 22) { throw "Everglow needs Node 22+ (found v$nodeVersion). Upgrade Node, then re-run install.ps1." }

foreach ($dir in @('react', 'functions', 'cloudflare')) {
  Write-Host "Installing $dir dependencies..."
  npm --prefix $dir ci
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed in $dir." }
}

Write-Host "Done. Next: configure secrets per README.md, then run: npm --prefix react run build"
Write-Host "For deploys, merge to main (CI deploys) or run .\deploy.ps1 manually."
