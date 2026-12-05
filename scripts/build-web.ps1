# Build the Git TD Web frontend and package static web bundle into dist/releases/
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$WebDir = Join-Path $Root "web"
$DistDir = Join-Path $Root "dist\releases"
$Version = if ($env:GITTD_VERSION) { $env:GITTD_VERSION } else { "v0.3.0" }

Write-Host "==> Building Git TD Web UI in $WebDir"
Push-Location $WebDir
try {
    if (-not (Test-Path (Join-Path $WebDir "node_modules"))) {
        npm.cmd ci
        if ($LASTEXITCODE -ne 0) { throw "npm.cmd ci failed with exit code $LASTEXITCODE" }
    }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "npm.cmd run build failed with exit code $LASTEXITCODE" }
}
finally {
    Pop-Location
}

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
$WebZip = Join-Path $DistDir "gittd-web-$Version.zip"
if (Test-Path $WebZip) { Remove-Item -Force $WebZip }

Write-Host "==> Packaging static Web release to $WebZip"
Compress-Archive -Path (Join-Path $WebDir "dist\*") -DestinationPath $WebZip -CompressionLevel Optimal
Write-Host "==> Done: $WebZip"
