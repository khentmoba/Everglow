# Everglow manual deploy — same gates as CI, backend first, then hosting.
# Normal path: merge to main (deploy.yml). Use this only when you must deploy by hand.
$ErrorActionPreference = 'Stop'

$allowedClientKeys = @('FCM_VAPID_KEY', 'SPOTIFY_CLIENT_ID')
if (Test-Path "assets/env.txt") {
  Get-Content "assets/env.txt" | ForEach-Object {
    if ($_ -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$') {
      if ($allowedClientKeys -contains $matches[1]) {
        [Environment]::SetEnvironmentVariable("VITE_$($matches[1])", $matches[2], "Process")
      }
    }
  }
}
foreach ($key in $allowedClientKeys) {
  if (-not [Environment]::GetEnvironmentVariable("VITE_$key", "Process")) {
    Write-Host "VITE_$key is missing (set it in assets/env.txt or the environment); refusing to deploy a degraded client."
    exit 1
  }
}

Write-Host "Running full verification..."
node tool/ci/verify_all.mjs --install
if ($LASTEXITCODE -ne 0) { Write-Host "Verification failed; not deploying."; exit 1 }

Write-Host "Deploying backend (functions, rules, indexes, storage)..."
firebase deploy --only functions,firestore:rules,firestore:indexes,storage --project everglow-1c6db --force
if ($LASTEXITCODE -ne 0) { Write-Host "Backend deploy failed; hosting not touched."; exit 1 }

Write-Host "Deploying hosting..."
firebase deploy --only hosting --project everglow-1c6db --force
if ($LASTEXITCODE -ne 0) { Write-Host "Hosting deploy failed."; exit 1 }

$ver = (Get-Content "react/package.json" -Raw | ConvertFrom-Json).version
$commitHash = (git rev-parse --short HEAD 2>$null)
if (-not $commitHash) { $commitHash = "unknown" }
$live = $false
for ($attempt = 1; $attempt -le 10; $attempt++) {
  try {
    $versionJson = (Invoke-WebRequest -UseBasicParsing "https://everglow-1c6db.web.app/version.json?attempt=$attempt").Content
    if ($versionJson -match [regex]::Escape($commitHash)) { $live = $true; break }
  } catch { }
  Start-Sleep -Seconds 10
}
if (-not $live) { Write-Host "Deployed build does not match commit $commitHash yet (version.json check failed)."; exit 1 }
Write-Host "Done. BUILD=$ver-$commitHash is live."
