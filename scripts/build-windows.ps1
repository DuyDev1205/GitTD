# Build and verify Git TD frontend + pure-Rust backend on Windows x64 (native NSIS installers are built via `cargo tauri build --bundles nsis` / GitHub Actions)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$WebDir = Join-Path $Root "web"
$DistDir = Join-Path $Root "dist\releases"
$Version = if ($env:GITTD_VERSION) { $env:GITTD_VERSION } else { "v0.5.19" }

Write-Host "==> Building Git TD Desktop frontend in $WebDir"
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

Push-Location $Root
try {
    Write-Host "==> Running workspace tests"
    cargo test --workspace
    if ($LASTEXITCODE -ne 0) { throw "cargo test --workspace failed with exit code $LASTEXITCODE" }

    Write-Host "==> Building release binary (gittd-server)"
    cargo build --release -p gittd-server
    if ($LASTEXITCODE -ne 0) { throw "cargo build --release -p gittd-server failed with exit code $LASTEXITCODE" }

    New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
    Get-ChildItem -File $DistDir -Filter "gittd-web-*.zip" -ErrorAction SilentlyContinue | Remove-Item -Force
    Get-ChildItem -File $DistDir -Filter "Git-TD-*-windows-x64.exe" -ErrorAction SilentlyContinue | Remove-Item -Force
    Get-ChildItem -File $DistDir -Filter "SHA256SUMS.txt" -ErrorAction SilentlyContinue | Remove-Item -Force

    $ExeSrc = Join-Path $Root "target\release\gittd-server.exe"
    Write-Host "==> Built pure-Rust engine binary: $ExeSrc ($([IO.FileInfo]::new($ExeSrc).Length) bytes)"
    Write-Host "==> Note: Standalone portable EXEs are retired; native Desktop installers (-windows-x64-setup.exe) are built via Tauri / GitHub Actions ($Version)."
}
finally {
    Pop-Location
}
