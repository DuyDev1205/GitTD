# Security Policy & Architecture — Git TD

Git TD is a security-first Git desktop and web client built in Rust. It is designed to protect source code, developer credentials, SSH/GPG keys, and local repository state against credential leakage, command injection, DNS rebinding, CSRF, and tampering.

---

## Threat Model

Git TD operates under the following threat assumptions:

1. **Localhost Browser / Webview Threats**: Malicious websites running in a user's browser attempting to reach the local Git TD daemon via Cross-Site Request Forgery (CSRF) or DNS rebinding.
2. **Accidental Secret Commits**: Developers inadvertently staging API keys, private keys, cloud credentials, or high-entropy tokens into Git history.
3. **Credential Exposure at Rest & In Process**: Credentials written to `.git/config`, shell history, CLI arguments (`ps`/`Get-Process`), logs, or unencrypted disk files.
4. **Git Argument & Path Injection**: Untrusted branch names, file paths, or remote URLs crafted with leading flags (`--upload-pack=...`), `ext::` remote helpers, `file://` URLs, NUL bytes, or `../` path traversal.
5. **Audit Tampering**: Silent modification or deletion of sensitive operation logs (vault unlock, secret override, key generation, force push).

---

## Security Controls

### 1. Encrypted Credential Vault (Argon2id + AES-256-GCM)
- **Key Derivation**: Master passphrases are stretched using **Argon2id** (`m = 65536 KiB`, `t = 3` iterations, `p = 1` lane) with a unique cryptographically random 128-bit salt.
- **Authenticated Encryption**: Secrets are encrypted with **AES-256-GCM** using fresh 96-bit CSPRNG nonces per encryption operation, providing both confidentiality and integrity verification against ciphertext tampering.
- **Memory Hygiene**: Key material and plaintext secrets are wrapped in `zeroize::Zeroizing` / `SecretString` types so sensitive bytes are wiped from memory on drop. Plaintext tokens are redacted in `Debug`, `Display`, and error types.
- **Auto-Lock & Atomic Persistence**: The vault enforces configurable auto-lock expiration and persists via atomic write-and-rename with restricted file permissions.

### 2. Native OS Keyring Integration
- **Windows**: Uses `keyring` with `windows-native` backend (Windows Credential Manager / DPAPI) to wrap/store the vault key or master secret without keeping raw keys on disk.
- **macOS**: Uses `keyring` with `apple-native` backend (macOS Keychain Services).
- **Fallback**: Other targets fall back safely to encrypted vault storage rather than plaintext files.

### 3. Pre-Commit Secret Leak Guard
- Before every commit (`POST /api/v1/git/commit`) and via on-demand scans (`scan-staged`, `scan-text`), Git TD inspects staged diffs and text using **20+ high-precision detectors** plus **Shannon entropy analysis**:
  - GitHub (`ghp_`, `github_pat_`, `gho_`, `ghu_`, `ghs_`)
  - GitLab (`glpat-`)
  - AWS Access Keys (`AKIA...`) & Secret Access Keys
  - PEM Private Keys (`-----BEGIN ... PRIVATE KEY-----`)
  - Slack (`xox[baprs]-`), Stripe (`sk_live_`, `rk_live_`), OpenAI (`sk-`, `sk-proj-`), Google (`AIza...`)
  - Twilio, SendGrid, Discord, npm, PyPI tokens, JWTs, database connection URLs with embedded passwords, and high-entropy secrets.
- Findings always redact middle characters in previews and block commits unless the user explicitly acknowledges and overrides (`allow_secrets: true`), which is recorded in the audit log.

### 4. Ephemeral `GIT_ASKPASS` Credential Injection
- Git TD **never** embeds tokens into `.git/config`, remote URLs, or `git` CLI arguments.
- For authenticated `clone`, `fetch`, `pull`, and `push` operations, `EphemeralAskpass` creates a temporary askpass script with restricted permissions, passes the secret via an isolated environment variable (`GITTD_ASKPASS_SECRET`) to the child `git` process only, and immediately deletes the script on `Drop` (even on error or panic).

### 5. Loopback Binding, DNS-Rebinding & CSRF Protection
- `gittd-server` binds strictly to `127.0.0.1` (`127.0.0.1:0` in desktop mode, `127.0.0.1:<port>` in web mode).
- **256-bit CSPRNG Session Token**: Generated on server startup and required via `Authorization: Bearer <token>` on all `/api/v1/*` routes (except `/api/v1/health` and `/api/v1/auth/bootstrap`). Token verification uses constant-time comparison (`subtle::ConstantTimeEq`) to prevent timing side-channels.
- **Host & Origin Validation**: Middleware validates the `Host` header against loopback addresses (`127.0.0.1`, `localhost`, `[::1]`) to block DNS-rebinding attacks, and validates `Origin` / `Referer` on mutating requests (and API calls) to reject cross-origin requests with `403 Forbidden`.

### 6. Hardened HTTP Security Headers & CSP
All responses served by `gittd-server` and the Tauri v2 desktop shell enforce strict security headers:
- `Content-Security-Policy`: Restricts scripts/styles/connections to `'self'` (plus explicit HTTPS provider endpoints where applicable in Web Mode) and blocks `object-src 'none'` and `frame-ancestors 'none'`.
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`

### 7. Command, Path, & URL Sanitization
- All `git` invocations set `GIT_TERMINAL_PROMPT=0`, validate that target repository paths are valid directories, separate flags from refs/paths with `--`, and reject leading `-` flag injection, NUL bytes, control characters, `ext::`, and `file://` schemes.
- Provider integrations enforce HTTPS for remote hosts and reject embedded URL credentials and SSRF-unsafe schemes.
- SSH connectivity tests (`ssh -T`) enforce `BatchMode=yes` and strict host-key checking (`StrictHostKeyChecking` is never disabled).

### 8. Tamper-Evident SHA-256 Hash-Chained Audit Log
- Sensitive security events (vault init/unlock/lock/fail, secret guard findings/overrides, SSH key generation, GPG signing config, account connection/removal, destructive Git operations) are appended to a SHA-256 hash-chained log (`prev_hash` + entry fields -> `hash`).
- `GET /api/v1/security/audit` verifies the entire cryptographic chain on read and reports `chain_valid: true|false` so any retrospective tampering is immediately detectable.

---

## Reporting a Vulnerability

If you discover a security vulnerability in Git TD:
1. **Do not** open a public GitHub issue with exploit details.
2. Report privately via GitHub Security Advisories on the repository (`DuyDev1205/GitTD`) with reproduction steps, affected version, and impact assessment.
3. Please allow reasonable time for triage and a coordinated fix before public disclosure.
