use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::Json;
use reqwest::header::{ACCEPT, USER_AGENT};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::ApiError;
use crate::state::AppState;

const GITHUB_LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/DuyDev1205/GitTD/releases/latest";
const ALLOWED_DOWNLOAD_PREFIX: &str =
    "https://github.com/DuyDev1205/GitTD/releases/download/";

#[derive(Debug, Clone, Serialize)]
pub struct UpdateCheckResponse {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub sha256_url: Option<String>,
    pub can_self_update: bool,
    pub platform: &'static str,
}

#[derive(Debug, Deserialize)]
pub struct UpdateApplyRequest {
    pub asset_url: String,
    pub asset_name: String,
    pub sha256_url: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UpdateApplyResponse {
    pub ok: bool,
    pub status: String,
    pub downloaded_path: String,
    pub verified_sha256: String,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    html_url: String,
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GhAsset {
    pub name: String,
    pub browser_download_url: String,
    pub size: u64,
}

pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw.trim().trim_start_matches(['v', 'V']);
    let core = clean.split(['-', '+']).next()?.trim();
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => false,
    }
}

pub fn windows_nsis_update_args() -> &'static [&'static str] {
    &["/S", "/UPDATE", "/R"]
}

pub fn validate_release_asset_url(raw_url: &str) -> Result<(), ApiError> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(ApiError::bad_request("invalid release asset URL"));
    }
    if !trimmed.starts_with(ALLOWED_DOWNLOAD_PREFIX) {
        return Err(ApiError::forbidden(
            "untrusted release URL: only official DuyDev1205/GitTD GitHub release downloads are allowed",
        ));
    }
    let parsed = url::Url::parse(trimmed)
        .map_err(|_| ApiError::bad_request("malformed release asset URL"))?;
    if parsed.scheme() != "https" || parsed.host_str() != Some("github.com") {
        return Err(ApiError::forbidden(
            "untrusted release URL host or scheme",
        ));
    }
    if !parsed
        .path()
        .starts_with("/DuyDev1205/GitTD/releases/download/")
        || parsed.path().split('/').any(|seg| seg == "..")
    {
        return Err(ApiError::forbidden(
            "invalid release asset path",
        ));
    }
    Ok(())
}

pub fn validate_asset_name(name: &str) -> Result<String, ApiError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.chars().any(|c| c == '\0' || c.is_control())
    {
        return Err(ApiError::bad_request("invalid update asset filename"));
    }
    Ok(trimmed.to_string())
}

pub fn verify_sha256_against_sums(
    asset_bytes: &[u8],
    asset_name: &str,
    sums_text: &str,
) -> Result<String, ApiError> {
    let computed = hex::encode(Sha256::digest(asset_bytes));
    let mut expected: Option<String> = None;

    for line in sums_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let hash_part = parts.next().unwrap_or("").trim().to_ascii_lowercase();
        let file_part = parts
            .next()
            .unwrap_or("")
            .trim()
            .trim_start_matches('*')
            .trim();
        let file_basename = file_part
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(file_part);
        if file_basename == asset_name {
            expected = Some(hash_part);
            break;
        }
    }

    let expected_hash = expected.ok_or_else(|| {
        ApiError::bad_request(format!(
            "SHA256SUMS.txt does not contain a checksum entry for '{asset_name}'"
        ))
    })?;

    if expected_hash.len() != 64 || !expected_hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(ApiError::bad_request(
            "invalid SHA-256 checksum format in SHA256SUMS.txt",
        ));
    }

    if computed != expected_hash {
        return Err(ApiError::bad_request(format!(
            "SHA-256 verification failed for '{asset_name}': expected {expected_hash}, got {computed}"
        )));
    }

    Ok(computed)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn is_tauri_exe_name(exe_path: &Path) -> bool {
    let raw = exe_path.to_string_lossy();
    let name = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let lower = name.to_ascii_lowercase();
    lower == "git td.exe" || lower == "gittd-desktop.exe"
}

fn is_tauri_installed_windows() -> bool {
    #[cfg(windows)]
    {
        std::env::current_exe()
            .map(|p| is_tauri_exe_name(&p))
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn pick_platform_asset_with_mode<'a>(
    assets: &'a [GhAsset],
    os: &str,
    prefer_installer: bool,
) -> (Option<&'a GhAsset>, bool) {
    match os {
        "windows" => {
            let setup = assets
                .iter()
                .find(|a| a.name.starts_with("Git-TD-") && a.name.ends_with("-windows-x64-setup.exe"));
            let portable = assets.iter().find(|a| {
                a.name.starts_with("Git-TD-")
                    && a.name.ends_with("-windows-x64.exe")
                    && !a.name.ends_with("-setup.exe")
            });
            if prefer_installer {
                if let Some(a) = setup {
                    return (Some(a), true);
                }
                if let Some(a) = portable {
                    return (Some(a), false);
                }
            } else {
                if let Some(a) = portable {
                    return (Some(a), true);
                }
                if let Some(a) = setup {
                    return (Some(a), false);
                }
            }
        }
        "macos" => {
            if let Some(a) = assets
                .iter()
                .find(|a| a.name.starts_with("Git-TD-") && a.name.ends_with("-macos-universal.dmg"))
            {
                return (Some(a), true);
            }
        }
        _ => {}
    }
    (None, false)
}

fn pick_platform_asset<'a>(assets: &'a [GhAsset], os: &str) -> (Option<&'a GhAsset>, bool) {
    pick_platform_asset_with_mode(assets, os, is_tauri_installed_windows())
}

fn build_http_client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| ApiError::internal(format!("failed to initialize HTTP client: {e}")))
}

pub async fn update_check_handler(
    State(state): State<Arc<AppState>>,
) -> Result<Json<UpdateCheckResponse>, ApiError> {
    let client = build_http_client()?;
    let ua = format!("Git-TD/{}", state.version);

    let resp = client
        .get(GITHUB_LATEST_RELEASE_URL)
        .header(USER_AGENT, ua)
        .header(ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| ApiError::internal(format!("update check request failed: {e}")))?;

    if !resp.status().is_success() {
        return Err(ApiError::bad_request(format!(
            "GitHub release check returned HTTP {}",
            resp.status().as_u16()
        )));
    }

    let rel: GhRelease = resp
        .json()
        .await
        .map_err(|e| ApiError::internal(format!("failed to parse GitHub release JSON: {e}")))?;

    let latest_version = rel.tag_name.trim_start_matches(['v', 'V']).to_string();
    let update_available = is_newer_version(&state.version, &latest_version);
    let os = std::env::consts::OS;
    let (picked, can_self_update) = pick_platform_asset(&rel.assets, os);
    let sha_asset = rel.assets.iter().find(|a| a.name == "SHA256SUMS.txt");

    Ok(Json(UpdateCheckResponse {
        current_version: state.version.clone(),
        latest_version,
        update_available,
        release_name: rel.name.unwrap_or_else(|| rel.tag_name.clone()),
        release_notes: rel.body.unwrap_or_default(),
        release_url: rel.html_url,
        published_at: rel.published_at,
        asset_name: picked.map(|a| a.name.clone()),
        asset_url: picked.map(|a| a.browser_download_url.clone()),
        asset_size: picked.map(|a| a.size),
        sha256_url: sha_asset.map(|a| a.browser_download_url.clone()),
        can_self_update,
        platform: os,
    }))
}

pub async fn update_apply_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<UpdateApplyRequest>,
) -> Result<Json<UpdateApplyResponse>, ApiError> {
    let asset_name = validate_asset_name(&req.asset_name)?;
    validate_release_asset_url(&req.asset_url)?;

    let sha_url = match req.sha256_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(u) => {
            validate_release_asset_url(u)?;
            u.to_string()
        }
        None => {
            let base = req
                .asset_url
                .rsplit_once('/')
                .map(|(prefix, _)| prefix)
                .ok_or_else(|| ApiError::bad_request("cannot infer SHA256SUMS.txt URL"))?;
            let derived = format!("{base}/SHA256SUMS.txt");
            validate_release_asset_url(&derived)?;
            derived
        }
    };

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| ApiError::internal(format!("failed to create download client: {e}")))?;

    let ua = format!("Git-TD/{}", state.version);
    let sums_resp = client
        .get(&sha_url)
        .header(USER_AGENT, &ua)
        .send()
        .await
        .map_err(|e| ApiError::internal(format!("failed to download SHA256SUMS.txt: {e}")))?;
    if !sums_resp.status().is_success() {
        return Err(ApiError::bad_request(format!(
            "failed to fetch SHA256SUMS.txt (HTTP {})",
            sums_resp.status().as_u16()
        )));
    }
    let sums_text = sums_resp
        .text()
        .await
        .map_err(|e| ApiError::internal(format!("failed to read SHA256SUMS.txt: {e}")))?;

    let asset_resp = client
        .get(&req.asset_url)
        .header(USER_AGENT, &ua)
        .send()
        .await
        .map_err(|e| ApiError::internal(format!("failed to download update asset: {e}")))?;
    if !asset_resp.status().is_success() {
        return Err(ApiError::bad_request(format!(
            "failed to download update asset (HTTP {})",
            asset_resp.status().as_u16()
        )));
    }
    let asset_bytes = asset_resp
        .bytes()
        .await
        .map_err(|e| ApiError::internal(format!("failed to read update bytes: {e}")))?;

    let verified_sha256 = verify_sha256_against_sums(&asset_bytes, &asset_name, &sums_text)?;

    #[cfg(windows)]
    if asset_name.ends_with(".exe") && !asset_name.ends_with("-setup.exe") {
        let staged_path = stage_windows_self_update(&asset_bytes, &asset_name)?;
        state.record_audit(
            "app.update",
            "user",
            &asset_name,
            "success",
            &format!("Verified SHA-256 {verified_sha256}; restarting with updated executable"),
        );

        let staged_str = staged_path.to_string_lossy().into_owned();
        tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(450)).await;
            std::process::exit(0);
        });

        return Ok(Json(UpdateApplyResponse {
            ok: true,
            status: "restarting".to_string(),
            downloaded_path: staged_str,
            verified_sha256,
            message: "Update verified via SHA-256. Replacing executable and restarting Git TD..."
                .to_string(),
        }));
    }

    #[cfg(windows)]
    if asset_name.ends_with("-setup.exe") {
        let staged_path = stage_windows_nsis_update(&asset_bytes, &asset_name)?;
        state.record_audit(
            "app.update",
            "user",
            &asset_name,
            "success",
            &format!(
                "Verified SHA-256 {verified_sha256}; staged silent NSIS updater {}",
                staged_path.display()
            ),
        );

        let staged_str = staged_path.to_string_lossy().into_owned();
        tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(450)).await;
            std::process::exit(0);
        });

        return Ok(Json(UpdateApplyResponse {
            ok: true,
            status: "restarting".to_string(),
            downloaded_path: staged_str,
            verified_sha256,
            message:
                "Update verified via SHA-256. Installing silently in background and restarting Git TD..."
                    .to_string(),
        }));
    }

    let downloads_dir = resolve_downloads_dir();
    let _ = std::fs::create_dir_all(&downloads_dir);
    let dest_path = downloads_dir.join(&asset_name);
    std::fs::write(&dest_path, &asset_bytes)
        .map_err(|e| ApiError::internal(format!("failed to write downloaded update: {e}")))?;

    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&dest_path).spawn();
    }

    state.record_audit(
        "app.update",
        "user",
        &asset_name,
        "success",
        &format!(
            "Downloaded & verified SHA-256 {verified_sha256} to {}",
            dest_path.display()
        ),
    );

    Ok(Json(UpdateApplyResponse {
        ok: true,
        status: "downloaded".to_string(),
        downloaded_path: dest_path.to_string_lossy().into_owned(),
        verified_sha256,
        message: format!("Verified SHA-256 and saved update to {}", dest_path.display()),
    }))
}

#[cfg(windows)]
fn spawn_hidden_powershell(script_path: &Path) -> Result<(), ApiError> {
    let mut cmd = std::process::Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
    ])
    .arg(script_path);
    crate::hide_std_console_window(&mut cmd);
    cmd.spawn()
        .map_err(|e| ApiError::internal(format!("failed to spawn updater script: {e}")))?;
    Ok(())
}

#[cfg(windows)]
fn ps_escape_single_quoted(p: &Path) -> String {
    p.to_string_lossy().replace('\'', "''")
}

#[cfg(windows)]
fn stage_windows_nsis_update(bytes: &[u8], asset_name: &str) -> Result<PathBuf, ApiError> {
    let pid = std::process::id();
    let tmp = std::env::temp_dir();
    let staged_setup = tmp.join(format!("gittd-update-{pid}-{asset_name}"));
    std::fs::write(&staged_setup, bytes)
        .map_err(|e| ApiError::internal(format!("failed to write staged installer: {e}")))?;

    let script_path = tmp.join(format!("gittd-apply-nsis-{pid}.ps1"));
    let script = format!(
        "$ErrorActionPreference = 'Stop'\n\
         $pidToWait = {pid}\n\
         $installer = '{installer}'\n\
         try {{\n\
           for ($i = 0; $i -lt 100; $i++) {{\n\
             if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) {{ break }}\n\
             Start-Sleep -Milliseconds 300\n\
           }}\n\
           Start-Process -FilePath $installer -ArgumentList '/S','/UPDATE','/R' -Wait\n\
         }} finally {{\n\
           Remove-Item -Force -ErrorAction SilentlyContinue -Path $installer\n\
           Remove-Item -Force -ErrorAction SilentlyContinue -Path $MyInvocation.MyCommand.Path\n\
         }}\n",
        installer = ps_escape_single_quoted(&staged_setup),
    );

    std::fs::write(&script_path, script)
        .map_err(|e| ApiError::internal(format!("failed to write NSIS updater script: {e}")))?;
    spawn_hidden_powershell(&script_path)?;
    Ok(staged_setup)
}

#[cfg(windows)]
fn stage_windows_self_update(bytes: &[u8], asset_name: &str) -> Result<PathBuf, ApiError> {
    let pid = std::process::id();
    let tmp = std::env::temp_dir();
    let staged_exe = tmp.join(format!("gittd-update-{pid}-{asset_name}"));
    std::fs::write(&staged_exe, bytes)
        .map_err(|e| ApiError::internal(format!("failed to write staged update: {e}")))?;

    let current_exe = std::env::current_exe()
        .map_err(|e| ApiError::internal(format!("failed to locate current exe: {e}")))?;
    let backup_exe = PathBuf::from(format!("{}.bak", current_exe.display()));
    let script_path = tmp.join(format!("gittd-apply-update-{pid}.ps1"));

    let script = format!(
        "$ErrorActionPreference = 'Stop'\n\
         $pidToWait = {pid}\n\
         $staged = '{staged}'\n\
         $target = '{target}'\n\
         $backup = '{backup}'\n\
         for ($i = 0; $i -lt 100; $i++) {{\n\
           if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) {{ break }}\n\
           Start-Sleep -Milliseconds 300\n\
         }}\n\
         if (Test-Path $target) {{ Copy-Item -Force -Path $target -Destination $backup }}\n\
         Copy-Item -Force -Path $staged -Destination $target\n\
         Remove-Item -Force -ErrorAction SilentlyContinue -Path $staged\n\
         Start-Process -FilePath $target\n\
         Remove-Item -Force -ErrorAction SilentlyContinue -Path $MyInvocation.MyCommand.Path\n",
        staged = ps_escape_single_quoted(&staged_exe),
        target = ps_escape_single_quoted(&current_exe),
        backup = ps_escape_single_quoted(&backup_exe),
    );

    std::fs::write(&script_path, script)
        .map_err(|e| ApiError::internal(format!("failed to write updater script: {e}")))?;
    spawn_hidden_powershell(&script_path)?;

    Ok(staged_exe)
}

fn resolve_downloads_dir() -> PathBuf {
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home_dir = PathBuf::from(home);
        let dl = home_dir.join("Downloads");
        if dl.exists() {
            return dl;
        }
        return home_dir;
    }
    std::env::temp_dir()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_works() {
        assert!(is_newer_version("0.2.0", "0.2.1"));
        assert!(is_newer_version("0.2.0", "v1.0.0"));
        assert!(is_newer_version("v0.1.1", "v0.2.0"));
        assert!(!is_newer_version("0.2.0", "0.2.0"));
        assert!(!is_newer_version("0.2.0", "v0.1.9"));
        assert!(!is_newer_version("invalid", "0.2.1"));
    }

    #[test]
    fn sha256_verification_accepts_match_and_rejects_mismatch_and_missing() {
        let data = b"hello git td update";
        let actual = hex::encode(Sha256::digest(data));
        let sums = format!(
            "0000000000000000000000000000000000000000000000000000000000000000  other.zip\n\
             {actual}  Git-TD-v0.2.0-windows-x64.exe\n"
        );
        let ok = verify_sha256_against_sums(data, "Git-TD-v0.2.0-windows-x64.exe", &sums)
            .expect("matching checksum should succeed");
        assert_eq!(ok, actual);

        let err_mismatch =
            verify_sha256_against_sums(b"tampered", "Git-TD-v0.2.0-windows-x64.exe", &sums)
                .unwrap_err();
        assert_eq!(err_mismatch.status, axum::http::StatusCode::BAD_REQUEST);

        let err_missing = verify_sha256_against_sums(data, "nonexistent.exe", &sums).unwrap_err();
        assert_eq!(err_missing.status, axum::http::StatusCode::BAD_REQUEST);
    }

    #[test]
    fn release_url_allowlist_blocks_untrusted_hosts_and_traversal() {
        assert!(validate_release_asset_url(
            "https://github.com/DuyDev1205/GitTD/releases/download/v0.2.0/Git-TD-v0.2.0-windows-x64.exe"
        )
        .is_ok());

        for bad in [
            "https://evil.example/Git-TD-v0.2.0-windows-x64.exe",
            "http://github.com/DuyDev1205/GitTD/releases/download/v0.2.0/a.exe",
            "https://github.com/OtherUser/OtherRepo/releases/download/v0.2.0/a.exe",
            "https://github.com/DuyDev1205/GitTD/releases/download/v0.2.0/../../evil.exe",
            "file:///C:/Windows/System32/calc.exe",
        ] {
            assert!(
                validate_release_asset_url(bad).is_err(),
                "expected URL '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn pick_platform_asset_switches_between_installer_and_portable() {
        let assets = vec![
            GhAsset {
                name: "Git-TD-v0.4.2-windows-x64.exe".to_string(),
                browser_download_url: "https://github.com/DuyDev1205/GitTD/releases/download/v0.4.2/Git-TD-v0.4.2-windows-x64.exe".to_string(),
                size: 11_700_000,
            },
            GhAsset {
                name: "Git-TD-v0.4.2-windows-x64-setup.exe".to_string(),
                browser_download_url: "https://github.com/DuyDev1205/GitTD/releases/download/v0.4.2/Git-TD-v0.4.2-windows-x64-setup.exe".to_string(),
                size: 5_279_000,
            },
            GhAsset {
                name: "Git-TD-v0.4.2-macos-universal.dmg".to_string(),
                browser_download_url: "https://github.com/DuyDev1205/GitTD/releases/download/v0.4.2/Git-TD-v0.4.2-macos-universal.dmg".to_string(),
                size: 15_388_000,
            },
            GhAsset {
                name: "gittd-web-v0.4.2.zip".to_string(),
                browser_download_url: "https://github.com/DuyDev1205/GitTD/releases/download/v0.4.2/gittd-web-v0.4.2.zip".to_string(),
                size: 624_000,
            },
        ];

        let (picked_setup, can_self_setup) = pick_platform_asset_with_mode(&assets, "windows", true);
        assert!(can_self_setup);
        assert_eq!(
            picked_setup.map(|a| a.name.as_str()),
            Some("Git-TD-v0.4.2-windows-x64-setup.exe")
        );

        let (picked_portable, can_self_portable) =
            pick_platform_asset_with_mode(&assets, "windows", false);
        assert!(can_self_portable);
        assert_eq!(
            picked_portable.map(|a| a.name.as_str()),
            Some("Git-TD-v0.4.2-windows-x64.exe")
        );

        let (picked_mac, can_self_mac) = pick_platform_asset_with_mode(&assets, "macos", false);
        assert!(can_self_mac);
        assert_eq!(
            picked_mac.map(|a| a.name.as_str()),
            Some("Git-TD-v0.4.2-macos-universal.dmg")
        );

        let (picked_linux, can_self_linux) = pick_platform_asset_with_mode(&assets, "linux", false);
        assert!(picked_linux.is_none());
        assert!(!can_self_linux);

        assert!(is_tauri_exe_name(Path::new(r"C:\Users\dev\AppData\Local\Git TD\Git TD.exe")));
        assert!(is_tauri_exe_name(Path::new("gittd-desktop.exe")));
        assert!(!is_tauri_exe_name(Path::new("Git-TD-v0.4.2-windows-x64.exe")));
        assert!(!is_tauri_exe_name(Path::new("gittd-server.exe")));
    }

    #[test]
    fn windows_nsis_update_args_uses_quiet_update_relaunch() {
        assert_eq!(windows_nsis_update_args(), ["/S", "/UPDATE", "/R"]);
    }
}
