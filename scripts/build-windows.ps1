# Build and package Git TD for Windows x64 (pure-Rust gittd-server + web bundle + SHA256SUMS.txt)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$DistDir = Join-Path $Root "dist\releases"
$Version = if ($env:GITTD_VERSION) { $env:GITTD_VERSION } else { "v0.4.0" }

& (Join-Path $PSScriptRoot "build-web.ps1")

Push-Location $Root
try {
    Write-Host "==> Running workspace tests"
    cargo test --workspace
    if ($LASTEXITCODE -ne 0) { throw "cargo test --workspace failed with exit code $LASTEXITCODE" }

    Write-Host "==> Building release binary (gittd-server)"
    cargo build --release -p gittd-server
    if ($LASTEXITCODE -ne 0) { throw "cargo build --release -p gittd-server failed with exit code $LASTEXITCODE" }

    New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
    $ExeSrc = Join-Path $Root "target\release\gittd-server.exe"
    $ExeDst = Join-Path $DistDir "Git-TD-$Version-windows-x64.exe"
    Copy-Item -Force $ExeSrc $ExeDst

    Write-Host "==> Generating SHA256SUMS.txt"
    $SumsPath = Join-Path $DistDir "SHA256SUMS.txt"
    $Files = Get-ChildItem -File $DistDir | Where-Object { $_.Name -ne "SHA256SUMS.txt" } | Sort-Object Name
    $Lines = foreach ($f in $Files) {
        $hash = (Get-FileHash -Algorithm SHA256 -Path $f.FullName).Hash.ToLowerInvariant()
        "$hash  $($f.Name)"
    }
    Set-Content -Path $SumsPath -Value $Lines -Encoding Ascii

    Write-Host "==> Release artifacts in ${DistDir}:"
    Get-ChildItem -File $DistDir | ForEach-Object { Write-Host "  $($_.Name) ($($_.Length) bytes)" }
}
finally {
    Pop-Location
}
