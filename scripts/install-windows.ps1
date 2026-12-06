# Git TD — SHA-256 Verified Windows Installer Script
# Downloads the latest Git TD NSIS setup executable and SHA256SUMS.txt from GitHub Releases,
# verifies the cryptographic SHA-256 checksum, and launches the installer cleanly.

$ErrorActionPreference = "Stop"

$ApiUrl = "https://api.github.com/repos/DuyDev1205/GitTD/releases/latest"
$Headers = @{
    "User-Agent" = "Git-TD-Installer"
    "Accept"     = "application/vnd.github+json"
}

Write-Host "==> Querying latest Git TD Desktop release..."
$Release = Invoke-RestMethod -Uri $ApiUrl -Headers $Headers -UseBasicParsing

$SetupAsset = $Release.assets | Where-Object { $_.name -like "Git-TD-*-windows-x64-setup.exe" } | Select-Object -First 1
if (-not $SetupAsset) {
    $SetupAsset = $Release.assets | Where-Object { $_.name -like "Git-TD-*-windows-x64.exe" } | Select-Object -First 1
}
$SumsAsset = $Release.assets | Where-Object { $_.name -eq "SHA256SUMS.txt" } | Select-Object -First 1

if (-not $SetupAsset) {
    throw "No Windows release asset found in $($Release.tag_name)."
}
if (-not $SumsAsset) {
    throw "SHA256SUMS.txt not found in $($Release.tag_name); aborting for safety."
}

$TempDir = Join-Path $env:TEMP ("gittd-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null

$SumsPath = Join-Path $TempDir "SHA256SUMS.txt"
$InstallerPath = Join-Path $TempDir $SetupAsset.name

try {
    Write-Host "==> Downloading $($Release.tag_name) ($($SetupAsset.name))..."
    Invoke-WebRequest -Uri $SumsAsset.browser_download_url -OutFile $SumsPath -Headers $Headers -UseBasicParsing
    Invoke-WebRequest -Uri $SetupAsset.browser_download_url -OutFile $InstallerPath -Headers $Headers -UseBasicParsing

    Write-Host "==> Verifying SHA-256 checksum against SHA256SUMS.txt..."
    $SumsLines = Get-Content -Path $SumsPath
    $ExpectedHash = $null
    foreach ($Line in $SumsLines) {
        if ($Line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$') {
            $FilePart = [IO.Path]::GetFileName($Matches[2].Trim())
            if ($FilePart -eq $SetupAsset.name) {
                $ExpectedHash = $Matches[1].ToLowerInvariant()
                break
            }
        }
    }

    if (-not $ExpectedHash) {
        throw "No checksum entry found for $($SetupAsset.name) in SHA256SUMS.txt."
    }

    $ActualHash = (Get-FileHash -Algorithm SHA256 -Path $InstallerPath).Hash.ToLowerInvariant()
    if ($ActualHash -ne $ExpectedHash) {
        throw "SHA-256 verification FAILED! Expected $ExpectedHash, got $ActualHash."
    }

    Write-Host "==> Verified SHA-256: $ActualHash"
    Write-Host "==> Launching $($SetupAsset.name)..."
    if ($SetupAsset.name -like '*-setup.exe') {
        Start-Process -FilePath $InstallerPath -ArgumentList '/S', '/UPDATE', '/R' -Wait
        Remove-Item -Recurse -Force -Path $TempDir -ErrorAction SilentlyContinue
    } else {
        Start-Process -FilePath $InstallerPath
    }
} catch {
    Remove-Item -Recurse -Force -Path $TempDir -ErrorAction SilentlyContinue
    throw
}
