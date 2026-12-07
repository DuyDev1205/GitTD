# Git TD

**Git TD** is a fast, security-first, GitKraken-inspired **native Desktop Git client** built in **100% pure Rust** and **React 19 + TypeScript**. It is distributed exclusively for Desktop as a **Windows `.exe`** (NSIS installer & portable standalone executable) and a **macOS Universal `.dmg`** (Apple Silicon + Intel via Tauri v2).

---

## Highlights & Architecture

Git TD separates pure-Rust core logic from platform packaging so the local Windows GNU toolchain, Linux servers, Windows MSVC NSIS installers, and macOS Universal bundles share the exact same Git, security, and provider engines:

```text
GitTD/
├── crates/
│   ├── gittd-core/        # Pure-Rust async git CLI wrapper, swimlane graph layout, diff/hunk & 3-way conflict parser
│   ├── gittd-security/    # Argon2id+AES-256-GCM vault, OS keyring, 20+ rule Secret Guard, SSH/GPG, SHA-256 audit chain
│   ├── gittd-providers/   # GitHub, GitLab (Cloud + Self-Hosted), Bitbucket clients (PAT, Device Flow, PKCE S256)
│   └── gittd-server/      # Axum HTTP API + rust-embed web UI + desktop chromeless launcher (--app)
├── web/                   # Vite + React 19 + Tailwind CSS v4 + SVG Bezier Commit Graph UI
├── src-tauri/             # Tauri v2 native desktop packaging (Windows NSIS .exe + macOS Universal .dmg)
├── scripts/               # Build & packaging scripts (Web, Windows, macOS Universal DMG, icon generator)
└── .github/workflows/     # CI & automated multi-platform release pipelines
```

### Core Capabilities
- **Linear / Zed Studio Workspace & Configurable Tab Shortcuts**: Single repo tab strip with numbered slot badges (`1`–`9`), configurable **`Ctrl+1..9` / `Alt+1..9` / `Ctrl+Shift+1..9`** instant repo switching + drag/reorder slots, custom **Repo Aliases & Color Tags**, labeled icon toolbar, customizable Graph columns (`⚙`), offline **Plus Jakarta Sans + JetBrains Mono** typography, Welcome Dashboard, and `Path | Tree` file inspector.
- **Unified Settings, Git Config & Connections (`Ctrl+,`)**: 2-pane Settings modal covering Appearance & Clone preferences, live **Global (`~/.gitconfig`) & Repository (`.git/config`)** inspection/editing (blocking dangerous command-execution keys), GitHub/GitLab/Bitbucket connections & SSH key management, Shortcut & Tab Slot ordering, and Security/Updater controls.
- **Silky Metro-Rail Commit Graph & Pro Inspection**: Multi-lane cubic S-curve metro rails with depth halos & hover lineage animation, `Columns ⚙` customization, Pinned Branches, Revision Compare (`compare`), Single-File History (`file-history`), Restore File to Working Tree, 5-pip proportional diff heatbars, and word-level inline diff highlighting.
- **Native OS Folder Picker & Drive Explorer**: `Choose Folder...` OS dialog (Windows/macOS/Linux), clean `C:\` / `D:\` drive chips (zero `\\?\` UNC prefixes), Quick Path shortcuts, clickable breadcrumbs, and instant `Open Current Folder as Git Repo` detection.
- **Fast-Forward Pull & Pull-Before-Push**: Split Pull/Push menus (`Pull (fast-forward if possible)`, `Pull (fast-forward only)`, `Pull (rebase)`, `Pull (fast-forward) & Push`) plus an automatic **Push Behind** recovery banner when a push is rejected because the local branch is behind upstream.
- **SHA-256 Verified Auto-Updater**: Built-in `Check for Updates` modal verifying GitHub Release assets against `SHA256SUMS.txt` before staging, backing up, and relaunching on Windows (or downloading & opening `.dmg` on macOS).
- **Staging, Hunk Diffs, Blame & 3-Way Conflict Resolver**: Unified & split diff views, per-hunk stage/unstage (`git apply --cached`), `git blame`, reflog viewer, undo/redo history stack, and interactive Ours/Theirs/Both/Custom merge conflict resolution.
- **Themes**: Switchable **Studio Dark**, **Zed Obsidian**, and **Studio Light** themes with `⌘K`/`Ctrl+K` Command Palette and `?` Keyboard Shortcuts.

---

## Security Features

See [SECURITY.md](SECURITY.md) for the complete threat model and control details:
- **Master Vault**: Argon2id (`m=65536, t=3, p=1`) + AES-256-GCM encryption with `zeroize` memory wiping and OS Keyring integration (Windows DPAPI / macOS Keychain).
- **Pre-Commit Secret Leak Guard**: Scans staged diffs and text for 20+ secret formats (GitHub, GitLab, AWS, PEM keys, Slack, Stripe, OpenAI, Google, JWTs, high-entropy strings) with redacted previews.
- **Zero-Persistence Git Auth**: Ephemeral `GIT_ASKPASS` injection cleans up automatically on drop — credentials never touch `.git/config` or CLI arguments.
- **Hardened Local Server**: 256-bit CSPRNG bearer token (constant-time comparison), strict loopback `Host`/`Origin` validation against DNS rebinding & CSRF, strict CSP headers, and a tamper-evident SHA-256 hash-chained audit log.

---

## Provider Integrations

- **GitHub & GitHub Enterprise Server**: Personal Access Token verification, OAuth2 Device Flow, repository browse/search/clone, Pull Requests (list/create/merge), Issues, Commit/PR CI Checks, and SSH public key upload.
- **GitLab.com & Self-Hosted GitLab**: PAT verification, OAuth2 PKCE (S256), project search/clone (including nested subgroups), Merge Requests, Issues, CI/CD Pipelines, and SSH key upload.
- **Bitbucket Cloud**: App Password / PAT verification, repositories, Pull Requests, and SSH key upload.

---

## Running Git TD

### 1. Windows Desktop (`Git-TD-v0.5.14-windows-x64-setup.exe` / `Git-TD-v0.5.14-windows-x64.exe`)
Install via the SHA-256 verified PowerShell installer script:
```powershell
powershell -ExecutionPolicy Bypass -File ./scripts/install-windows.ps1
```
Or download the Windows NSIS installer (`Git-TD-v0.5.14-windows-x64-setup.exe`) or portable executable (`Git-TD-v0.5.14-windows-x64.exe`) directly from the [GitHub Releases](https://github.com/DuyDev1205/GitTD/releases) page:
- **Desktop Mode (Default)**: Double-click or run `.\Git-TD-v0.5.14-windows-x64.exe` — binds `127.0.0.1:47831` (falling back across `47832..=47839` / `:0`) with a fresh 256-bit token and opens a chromeless desktop window (`1440x900`).
- **Headless / Local Server Mode**: `.\Git-TD-v0.5.14-windows-x64.exe --web --port 3141 --no-open`

See [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md) for SLSA Build Provenance verification (`gh attestation verify`) and configuring Azure Trusted Signing / SignPath / Apple Developer notarization secrets.

### 2. macOS Universal `.dmg` (`Git-TD-v0.5.14-macos-universal.dmg`)
Download `Git-TD-v0.5.14-macos-universal.dmg` (Apple Silicon + Intel Universal) from [GitHub Releases](https://github.com/DuyDev1205/GitTD/releases), or build locally on macOS (`./scripts/build-macos-dmg.sh`).

---

## Building from Source

### Prerequisites
- **Rust** (`stable`, e.g. `1.85+` / `1.100.0`)
- **Node.js** `20+` and `npm`

### Build the Embedded Desktop Frontend
```powershell
cd web
npm.cmd ci
npm.cmd run build
```

### Build Pure-Rust Desktop Server & Launcher
```powershell
cargo test --workspace
cargo build --release -p gittd-server
```
Or package the Windows portable `.exe` + `SHA256SUMS.txt` into `dist/releases/`:
```powershell
powershell -ExecutionPolicy Bypass -File ./scripts/build-windows.ps1
```

### Build Tauri v2 Native Installer (Windows NSIS `.exe` or macOS Universal `.dmg`)
> **Note**: Building `src-tauri` requires MSVC build tools + WebView2 on Windows, or Xcode Command Line Tools on macOS (`rustup target add aarch64-apple-darwin x86_64-apple-darwin`).
```bash
# macOS Universal .dmg (Apple Silicon + Intel)
./scripts/build-macos-dmg.sh
```
```powershell
# Windows Tauri v2 NSIS .exe (requires MSVC toolchain)
cargo tauri build --bundles nsis
```

### Enabling GitHub Actions CI Builds (macOS `.dmg` & Windows NSIS `.exe`)
If your GitHub CLI OAuth token lacks the `workflow` scope when pushing `.github/workflows/*.yml`, run:
```bash
gh auth refresh -s workflow
```
Then ensure `.github/workflows/ci.yml` and `.github/workflows/release.yml` are present on `main` to trigger automated builds for Windows NSIS/portable `.exe` and macOS Universal `.dmg`.
