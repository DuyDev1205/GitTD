# Code Signing & Build Provenance for Git TD

This document explains why Windows SmartScreen and macOS Gatekeeper display warnings on unsigned community builds, how Git TD ensures cryptographic integrity today, and how maintainers can enable full OS-trusted code signing in `.github/workflows/release.yml`.

---

## Why Does Windows SmartScreen Show a Blue Warning?

When an `.exe` downloaded from the internet does not carry an Authenticode digital signature from a recognized Certificate Authority (CA), **Microsoft Defender SmartScreen** flags it as an *"unrecognized app"* until either:
1. It is signed with a trusted code-signing identity (Trusted Signing, OV/EV Authenticode, or SignPath), **or**
2. Thousands of users download and run the exact same binary hash over time.

Signing builds from GitHub Actions automatically requires an external identity/certificate (free GitHub accounts do not include an Authenticode CA certificate). **Without a signing secret configured**, Git TD still publishes:
- **SLSA Build Provenance Attestations** (`actions/attest-build-provenance@v2`) proving every `.exe` and `.dmg` was built directly from this public repository's exact commit on GitHub-hosted runners.
- **`SHA256SUMS.txt`** verified both by the built-in self-updater (`crates/gittd-server/src/updater.rs`) and [`scripts/install-windows.ps1`](../scripts/install-windows.ps1).

---

## Verify Release Integrity Today

### Option 1: Verified Windows PowerShell Installer
```powershell
irm https://raw.githubusercontent.com/DuyDev1205/GitTD/main/scripts/install-windows.ps1 | iex
```
The script downloads the latest `Git-TD-*-windows-x64-setup.exe` and `SHA256SUMS.txt`, strictly verifies the SHA-256 hash (aborting immediately on mismatch), and launches the installer.

### Option 2: GitHub SLSA Build Provenance Verification (`gh` CLI)
```powershell
gh attestation verify Git-TD-v0.5.0-windows-x64-setup.exe -R DuyDev1205/GitTD
gh attestation verify Git-TD-v0.5.0-windows-x64.exe -R DuyDev1205/GitTD
gh attestation verify Git-TD-v0.5.0-macos-universal.dmg -R DuyDev1205/GitTD
```

---

## Eliminating SmartScreen & Gatekeeper Warnings Permanently

`.github/workflows/release.yml` is already pre-wired for all three Windows signing options and Apple Developer notarization. Adding the repository secrets under **Settings → Secrets and variables → Actions** activates signing automatically on the next `v*` tag release.

### Option A (FREE for Open Source): SignPath Foundation
[SignPath Foundation](https://signpath.io/) offers free Authenticode code signing for eligible open-source projects using trusted certificates, eliminating SmartScreen warnings at zero cost once enrolled.

### Option B (Instant SmartScreen Trust, ~$9.99/mo): Microsoft Azure Trusted Signing
Microsoft Azure Trusted Signing (Artifact Signing) provides instant SmartScreen reputation. Set these **6 GitHub Actions Secrets** (already wired to `azure/trusted-signing-action@v0.5.0` in `release.yml`):

| Secret Name | Description |
| :--- | :--- |
| `AZURE_CLIENT_ID` | Entra ID App Registration Client ID |
| `AZURE_TENANT_ID` | Entra ID Directory (Tenant) ID |
| `AZURE_CLIENT_SECRET` | Entra ID App Registration Client Secret |
| `AZURE_SIGNING_ENDPOINT` | Account URI (e.g. `https://eus.codesigning.azure.net/`) |
| `AZURE_SIGNING_ACCOUNT` | Trusted Signing Account Name |
| `AZURE_SIGNING_PROFILE` | Certificate Profile Name |

### Option C (Standard OV / EV Certificate `.pfx`): DigiCert / Sectigo
If using a traditional Authenticode `.pfx` certificate (with `AZURE_CLIENT_ID` unset), set these **2 GitHub Actions Secrets** (already wired to `signtool.exe` in `release.yml`):

| Secret Name | Description |
| :--- | :--- |
| `WINDOWS_CERTIFICATE` | Base64-encoded `.pfx` code-signing certificate |
| `WINDOWS_CERTIFICATE_PASSWORD` | Password protecting the `.pfx` file |

### macOS Gatekeeper (Apple Developer ID + Notarization)
To sign and notarize `Git-TD-*-macos-universal.dmg` cleanly for macOS Gatekeeper, set these **6 Apple Developer Secrets** (already passed to `tauri-apps/tauri-action@v0` in `release.yml`):

| Secret Name | Description |
| :--- | :--- |
| `APPLE_CERTIFICATE` | Base64-encoded `.p12` Developer ID Application certificate |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the `.p12` certificate |
| `APPLE_SIGNING_IDENTITY` | Signing identity string (e.g. `Developer ID Application: Name (TEAMID)`) |
| `APPLE_ID` | Apple ID email used for notarization |
| `APPLE_PASSWORD` | App-specific password for notarization (`notarytool`) |
| `APPLE_TEAM_ID` | 10-character Apple Developer Team ID |
