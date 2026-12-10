pub mod changelog;
pub mod git;
pub mod providers;
pub mod repos;
pub mod security;
pub mod terminal;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use axum::middleware;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::assets::static_asset_handler;
use crate::error::ApiError;
use crate::security_mw::{loopback_and_auth_middleware, security_headers_middleware};
use crate::state::AppState;
use crate::updater::{update_apply_handler, update_check_handler};

#[derive(Debug, Serialize)]
pub struct HealthResponseDto {
    pub status: &'static str,
    pub version: String,
    pub mode: &'static str,
    pub git_version: String,
    pub os: &'static str,
    pub arch: &'static str,
}

#[derive(Debug, Serialize)]
pub struct AuthBootstrapDto {
    pub token: String,
    pub mode: &'static str,
    pub version: String,
}

async fn health_handler(State(state): State<Arc<AppState>>) -> Json<HealthResponseDto> {
    Json(HealthResponseDto {
        status: "ok",
        version: state.version.clone(),
        mode: state.mode.as_str(),
        git_version: state.git_version.clone(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    })
}

async fn auth_bootstrap_handler(State(state): State<Arc<AppState>>) -> Json<AuthBootstrapDto> {
    Json(AuthBootstrapDto {
        token: state.session_token.clone(),
        mode: state.mode.as_str(),
        version: state.version.clone(),
    })
}

async fn ui_prefs_get_handler(State(state): State<Arc<AppState>>) -> Json<serde_json::Value> {
    Json(serde_json::Value::Object(state.get_ui_prefs().await))
}

async fn ui_prefs_post_handler(
    State(state): State<Arc<AppState>>,
    body: Bytes,
) -> Result<Json<serde_json::Value>, ApiError> {
    const MAX_UI_PREFS_BYTES: usize = 64 * 1024;
    if body.len() > MAX_UI_PREFS_BYTES {
        return Err(ApiError::bad_request("ui prefs payload exceeds 64KB limit"));
    }
    let parsed: serde_json::Value = serde_json::from_slice(&body)
        .map_err(|e| ApiError::bad_request(format!("invalid ui prefs JSON: {e}")))?;
    let patch = match parsed {
        serde_json::Value::Object(map) => map,
        _ => return Err(ApiError::bad_request("ui prefs payload must be a JSON object")),
    };
    let merged = state
        .merge_ui_prefs(patch)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(serde_json::Value::Object(merged)))
}

#[derive(Debug, Deserialize)]
pub struct OpenExternalUrlRequest {
    pub url: String,
}

#[derive(Debug, Serialize)]
pub struct OpenExternalUrlResponse {
    pub ok: bool,
}

pub fn validate_external_https_url(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.chars().any(|c| c == '\0' || c.is_control())
    {
        return Err(ApiError::bad_request(
            "URL must be non-empty, <= 2048 chars, and free of control characters",
        ));
    }
    let parsed = url::Url::parse(trimmed)
        .map_err(|_| ApiError::bad_request("malformed URL"))?;
    if parsed.scheme() != "https" || trimmed.starts_with("https:///") {
        return Err(ApiError::bad_request(
            "only https:// URLs with a valid host are permitted for external browser launch",
        ));
    }
    if parsed.host_str().is_none_or(|h| h.trim().is_empty()) {
        return Err(ApiError::bad_request("URL must contain a valid host"));
    }
    Ok(trimmed.to_string())
}

#[cfg(windows)]
fn win_shell_execute_open(url: &str) -> Result<(), ApiError> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut core::ffi::c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> *mut core::ffi::c_void;
    }

    const SW_SHOWNORMAL: i32 = 1;
    let op_wide: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
    let url_wide: Vec<u16> = OsStr::new(url).encode_wide().chain(Some(0)).collect();

    let hinst = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            op_wide.as_ptr(),
            url_wide.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    let code = hinst as isize;
    if code <= 32 {
        return Err(ApiError::internal(format!(
            "failed to open browser via ShellExecuteW (code {code})"
        )));
    }
    Ok(())
}

pub(crate) fn spawn_external_browser(validated_url: &str) -> Result<(), ApiError> {
    #[cfg(windows)]
    {
        win_shell_execute_open(validated_url)?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(validated_url)
            .spawn()
            .map_err(|e| ApiError::internal(format!("failed to open browser: {e}")))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(validated_url)
            .spawn()
            .map_err(|e| ApiError::internal(format!("failed to open browser: {e}")))?;
    }
    Ok(())
}

async fn open_external_url_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<OpenExternalUrlRequest>,
) -> Result<Json<OpenExternalUrlResponse>, ApiError> {
    let validated_url = validate_external_https_url(&req.url)?;
    spawn_external_browser(&validated_url)?;

    state.record_audit(
        "system.open_url",
        "user",
        &validated_url,
        "success",
        "Opened external HTTPS URL in system browser",
    );
    Ok(Json(OpenExternalUrlResponse { ok: true }))
}

#[derive(Debug, Deserialize)]
pub struct OpenTerminalRequest {
    pub path: String,
    pub shell: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct OpenTerminalResponse {
    pub ok: bool,
    pub shell: String,
    pub path: String,
}

fn strip_non_root_trailing_separators(mut s: String) -> String {
    while s.len() > 1 && (s.ends_with('/') || s.ends_with('\\')) {
        #[cfg(windows)]
        {
            let bytes = s.as_bytes();
            if bytes.len() == 3 && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/') {
                break;
            }
        }
        s.pop();
    }
    s
}

pub fn validate_terminal_dir(raw: &str) -> Result<PathBuf, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(ApiError::bad_request(
            "directory path must be non-empty and free of control characters",
        ));
    }
    let candidate = Path::new(trimmed);
    let canon = std::fs::canonicalize(candidate).map_err(|_| {
        ApiError::bad_request(format!(
            "directory does not exist or is inaccessible: {trimmed}"
        ))
    })?;
    if !canon.is_dir() {
        return Err(ApiError::bad_request(format!(
            "path is not a directory: {trimmed}"
        )));
    }
    let display = gittd_core::clean_display_path(&canon);
    let cleaned = strip_non_root_trailing_separators(display);
    let final_path = PathBuf::from(&cleaned);
    if !final_path.is_dir() {
        return Err(ApiError::bad_request(format!(
            "path is not a directory: {cleaned}"
        )));
    }
    Ok(final_path)
}

pub fn normalize_terminal_shell(raw: Option<&str>) -> Result<&'static str, ApiError> {
    match raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("auto") => Ok("auto"),
        Some("wt") => Ok("wt"),
        Some("powershell") => Ok("powershell"),
        Some("pwsh") => Ok("pwsh"),
        Some("git-bash") => Ok("git-bash"),
        Some("cmd") => Ok("cmd"),
        Some("explorer") => Ok("explorer"),
        Some("terminal") => Ok("terminal"),
        Some("iterm") => Ok("iterm"),
        Some("finder") => Ok("finder"),
        Some("folder") => Ok("folder"),
        Some(other) => Err(ApiError::bad_request(format!(
            "unsupported terminal shell '{other}'"
        ))),
    }
}

#[cfg(windows)]
fn try_spawn_wt(dir: &Path) -> bool {
    if std::process::Command::new("wt.exe")
        .arg("-d")
        .arg(dir)
        .spawn()
        .is_ok()
    {
        return true;
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let wt_path = PathBuf::from(local_app_data)
            .join("Microsoft")
            .join("WindowsApps")
            .join("wt.exe");
        if wt_path.is_file()
            && std::process::Command::new(wt_path)
                .arg("-d")
                .arg(dir)
                .spawn()
                .is_ok()
        {
            return true;
        }
    }
    false
}

#[cfg(windows)]
fn try_spawn_console_shell(program: &str, args: &[&str], dir: &Path) -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

    std::process::Command::new(program)
        .args(args)
        .current_dir(dir)
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .is_ok()
}

#[cfg(windows)]
fn find_git_bash_exe() -> Option<PathBuf> {
    let mut exec_cmd = std::process::Command::new("git");
    exec_cmd.arg("--exec-path");
    crate::hide_std_console_window(&mut exec_cmd);
    if let Ok(out) = exec_cmd.output() {
        if out.status.success() {
            let exec_path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !exec_path.is_empty() {
                let mut cur = PathBuf::from(exec_path);
                for _ in 0..3 {
                    let candidate = cur.join("git-bash.exe");
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                    if !cur.pop() {
                        break;
                    }
                }
            }
        }
    }

    let mut static_candidates = vec![
        PathBuf::from(r"C:\Program Files\Git\git-bash.exe"),
        PathBuf::from(r"C:\Program Files (x86)\Git\git-bash.exe"),
    ];
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        static_candidates.push(
            PathBuf::from(local_app_data)
                .join("Programs")
                .join("Git")
                .join("git-bash.exe"),
        );
    }
    static_candidates.into_iter().find(|p| p.is_file())
}

#[cfg(windows)]
fn spawn_external_terminal(dir: &Path, shell: &str) -> Result<String, ApiError> {
    match shell {
        "auto" | "terminal" | "iterm" => {
            if try_spawn_wt(dir) {
                Ok("wt".to_string())
            } else if try_spawn_console_shell("pwsh.exe", &["-NoExit"], dir) {
                Ok("pwsh".to_string())
            } else if try_spawn_console_shell("powershell.exe", &["-NoExit"], dir) {
                Ok("powershell".to_string())
            } else if try_spawn_console_shell("cmd.exe", &["/K"], dir) {
                Ok("cmd".to_string())
            } else {
                Err(ApiError::internal(
                    "failed to launch any supported terminal (wt, pwsh, powershell, cmd)",
                ))
            }
        }
        "wt" => {
            if try_spawn_wt(dir) {
                Ok("wt".to_string())
            } else {
                Err(ApiError::internal(
                    "failed to launch Windows Terminal (wt.exe)",
                ))
            }
        }
        "powershell" | "pwsh" => {
            if try_spawn_console_shell("pwsh.exe", &["-NoExit"], dir) {
                Ok("pwsh".to_string())
            } else if try_spawn_console_shell("powershell.exe", &["-NoExit"], dir) {
                Ok("powershell".to_string())
            } else {
                Err(ApiError::internal(
                    "failed to launch PowerShell (pwsh.exe / powershell.exe)",
                ))
            }
        }
        "git-bash" => {
            let bash_exe = find_git_bash_exe().ok_or_else(|| {
                ApiError::internal("Git Bash (git-bash.exe) could not be located on this system")
            })?;
            let mut cd_arg = std::ffi::OsString::from("--cd=");
            cd_arg.push(dir.as_os_str());
            std::process::Command::new(bash_exe)
                .arg(cd_arg)
                .spawn()
                .map_err(|e| ApiError::internal(format!("failed to launch Git Bash: {e}")))?;
            Ok("git-bash".to_string())
        }
        "cmd" => {
            if try_spawn_console_shell("cmd.exe", &["/K"], dir) {
                Ok("cmd".to_string())
            } else {
                Err(ApiError::internal("failed to launch cmd.exe"))
            }
        }
        "explorer" | "folder" | "finder" => {
            std::process::Command::new("explorer.exe")
                .arg(dir)
                .spawn()
                .map_err(|e| ApiError::internal(format!("failed to open Explorer: {e}")))?;
            Ok("explorer".to_string())
        }
        other => Err(ApiError::bad_request(format!(
            "unsupported terminal shell '{other}'"
        ))),
    }
}

#[cfg(target_os = "macos")]
fn spawn_external_terminal(dir: &Path, shell: &str) -> Result<String, ApiError> {
    match shell {
        "iterm" => {
            if let Ok(status) = std::process::Command::new("open")
                .args(["-a", "iTerm"])
                .arg(dir)
                .status()
            {
                if status.success() {
                    return Ok("iterm".to_string());
                }
            }
            std::process::Command::new("open")
                .args(["-a", "Terminal"])
                .arg(dir)
                .spawn()
                .map_err(|e| ApiError::internal(format!("failed to open Terminal.app: {e}")))?;
            Ok("terminal".to_string())
        }
        "finder" | "folder" | "explorer" => {
            std::process::Command::new("open")
                .arg(dir)
                .spawn()
                .map_err(|e| ApiError::internal(format!("failed to open Finder: {e}")))?;
            Ok("finder".to_string())
        }
        _ => {
            std::process::Command::new("open")
                .args(["-a", "Terminal"])
                .arg(dir)
                .spawn()
                .map_err(|e| ApiError::internal(format!("failed to open Terminal.app: {e}")))?;
            Ok("terminal".to_string())
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn spawn_external_terminal(dir: &Path, shell: &str) -> Result<String, ApiError> {
    if matches!(shell, "folder" | "explorer" | "finder") {
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| ApiError::internal(format!("failed to open folder: {e}")))?;
        return Ok("folder".to_string());
    }

    let mut gnome_arg = std::ffi::OsString::from("--working-directory=");
    gnome_arg.push(dir.as_os_str());
    let mut alacritty_arg = std::ffi::OsString::from("--working-directory=");
    alacritty_arg.push(dir.as_os_str());
    let mut kitty_arg = std::ffi::OsString::from("--directory=");
    kitty_arg.push(dir.as_os_str());

    let candidates: &[(&str, &[&std::ffi::OsStr], &str)] = &[
        ("x-terminal-emulator", &[], "x-terminal-emulator"),
        (
            "gnome-terminal",
            &[gnome_arg.as_os_str()],
            "gnome-terminal",
        ),
        (
            "konsole",
            &[std::ffi::OsStr::new("--workdir"), dir.as_os_str()],
            "konsole",
        ),
        ("alacritty", &[alacritty_arg.as_os_str()], "alacritty"),
        ("kitty", &[kitty_arg.as_os_str()], "kitty"),
        ("xterm", &[], "xterm"),
    ];

    for (bin, args, label) in candidates {
        if std::process::Command::new(bin)
            .args(*args)
            .current_dir(dir)
            .spawn()
            .is_ok()
        {
            return Ok((*label).to_string());
        }
    }

    Err(ApiError::internal(
        "failed to launch any supported terminal emulator",
    ))
}

async fn open_terminal_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<OpenTerminalRequest>,
) -> Result<Json<OpenTerminalResponse>, ApiError> {
    let dir = validate_terminal_dir(&req.path)?;
    let shell = normalize_terminal_shell(req.shell.as_deref())?;
    let launched_shell = spawn_external_terminal(&dir, shell)?;
    let clean_path = dir.to_string_lossy().to_string();

    state.record_audit(
        "system.open_terminal",
        "user",
        &clean_path,
        "success",
        &format!("Opened terminal ({launched_shell}) at directory"),
    );
    Ok(Json(OpenTerminalResponse {
        ok: true,
        shell: launched_shell,
        path: clean_path,
    }))
}

pub fn build_router(state: Arc<AppState>) -> Router {
    let api = Router::new()
        .route("/health", get(health_handler))
        .route("/auth/bootstrap", get(auth_bootstrap_handler))
        .route(
            "/ui/prefs",
            get(ui_prefs_get_handler).post(ui_prefs_post_handler),
        )
        .route("/system/open-url", post(open_external_url_handler))
        .route("/system/open-terminal", post(open_terminal_handler))
        // Integrated Terminal Sessions & PTY WebSocket
        .route(
            "/terminal/sessions",
            post(terminal::create_terminal_session_handler),
        )
        .route(
            "/terminal/sessions/:id/ticket",
            post(terminal::issue_terminal_ticket_handler),
        )
        .route(
            "/terminal/sessions/:id",
            delete(terminal::close_terminal_session_handler),
        )
        .route("/terminal/ws", get(terminal::terminal_ws_handler))
        // Repositories
        .route("/repos", get(repos::list_repos))
        .route("/repos/open", post(repos::open_repo_handler))
        .route("/repos/init", post(repos::init_repo_handler))
        .route("/repos/clone", post(repos::clone_repo_handler))
        .route("/repos/browse", post(repos::browse_handler))
        .route("/repos/close", post(repos::close_repo_handler))
        .route("/repos/reorder", post(repos::reorder_repos_handler))
        .route("/repos/alias", post(repos::set_repo_alias_handler))
        .route("/repos/pick-folder", post(repos::pick_folder_handler))
        // Auto-Updater
        .route("/update/check", get(update_check_handler))
        .route("/update/apply", post(update_apply_handler))
        // Auto Changelog & AI Commit Message
        .route("/changelog/provider", get(changelog::get_provider_handler).post(changelog::save_provider_handler))
        .route("/changelog/provider/test", post(changelog::test_provider_handler))
        .route("/changelog/config", get(changelog::get_config_handler).post(changelog::save_config_handler))
        .route("/changelog/generate", post(changelog::generate_handler))
        .route("/changelog/entries", get(changelog::list_entries_handler))
        .route("/changelog/entries/:id", delete(changelog::delete_entry_handler))
        .route("/changelog/export", post(changelog::export_handler))
        .route("/changelog/commit-message", post(changelog::commit_message_handler))
        // Git graph, inspection & staging
        .route("/git/graph", get(git::graph_handler))
        .route("/git/status", get(git::status_handler))
        .route("/git/refs", get(git::refs_handler))
        .route("/git/snapshot", get(git::snapshot_handler))
        .route("/git/commit/:sha", get(git::commit_detail_handler))
        .route("/git/diff", get(git::diff_handler))
        .route("/git/blame", get(git::blame_handler))
        .route("/git/reflog", get(git::reflog_handler))
        .route("/git/conflicts", get(git::conflicts_handler))
        .route("/git/conflicts/resolve", post(git::resolve_conflict_handler))
        .route("/git/file/restore", post(git::restore_file_handler))
        .route("/git/compare", get(git::compare_handler))
        .route("/git/file-history", get(git::file_history_handler))
        .route("/git/stage", post(git::stage_handler))
        .route("/git/unstage", post(git::unstage_handler))
        .route("/git/discard", post(git::discard_handler))
        .route("/git/commit", post(git::commit_handler))
        .route("/git/undo", post(git::undo_handler))
        .route("/git/redo", post(git::redo_handler))
        // Git branches, merges, tags, stashes, remotes
        .route("/git/branch/create", post(git::branch_create_handler))
        .route("/git/branch/checkout", post(git::branch_checkout_handler))
        .route("/git/branch/delete", post(git::branch_delete_handler))
        .route("/git/branch/rename", post(git::branch_rename_handler))
        .route("/git/merge", post(git::merge_handler))
        .route("/git/rebase", post(git::rebase_handler))
        .route("/git/cherry-pick", post(git::cherry_pick_handler))
        .route("/git/revert", post(git::revert_handler))
        .route("/git/reset", post(git::reset_handler))
        .route("/git/tag/create", post(git::tag_create_handler))
        .route("/git/tag/delete", post(git::tag_delete_handler))
        .route("/git/stash/save", post(git::stash_save_handler))
        .route("/git/stash/apply", post(git::stash_apply_handler))
        .route("/git/stash/drop", post(git::stash_drop_handler))
        .route("/git/remote/fetch", post(git::remote_fetch_handler))
        .route("/git/remote/pull", post(git::remote_pull_handler))
        .route(
            "/git/remote/pull-and-push",
            post(git::remote_pull_and_push_handler),
        )
        .route("/git/remote/push", post(git::remote_push_handler))
        .route("/git/remote/add", post(git::remote_add_handler))
        .route("/git/remote/remove", post(git::remote_remove_handler))
        .route(
            "/git/config",
            get(git::git_config_get_handler).post(git::git_config_set_handler),
        )
        // Security Center
        .route("/security/status", get(security::security_status_handler))
        .route("/security/vault/init", post(security::vault_init_handler))
        .route("/security/vault/unlock", post(security::vault_unlock_handler))
        .route("/security/vault/lock", post(security::vault_lock_handler))
        .route("/security/scan-staged", post(security::scan_staged_handler))
        .route("/security/scan-text", post(security::scan_text_handler))
        .route("/security/ssh/keys", get(security::ssh_keys_handler))
        .route("/security/ssh/generate", post(security::ssh_generate_handler))
        .route("/security/ssh/test", post(security::ssh_test_handler))
        .route("/security/gpg/keys", get(security::gpg_keys_handler))
        .route("/security/gpg/configure", post(security::gpg_configure_handler))
        .route("/security/audit", get(security::audit_log_handler))
        // Providers Hub
        .route("/providers/accounts", get(providers::list_accounts_handler))
        .route("/providers/host-status", get(providers::host_status_handler))
        .route(
            "/providers/import-local",
            post(providers::import_local_provider_handler),
        )
        .route(
            "/providers/oauth/browser-login",
            post(providers::oauth_browser_login_handler),
        )
        .route(
            "/providers/oauth/status/:session_id",
            get(providers::oauth_status_handler),
        )
        .route(
            "/providers/oauth/cancel/:session_id",
            post(providers::oauth_cancel_handler),
        )
        .route("/providers/connect/pat", post(providers::connect_pat_handler))
        .route(
            "/providers/connect/github-device/start",
            post(providers::github_device_start_handler),
        )
        .route(
            "/providers/connect/github-device/poll",
            post(providers::github_device_poll_handler),
        )
        .route(
            "/providers/connect/gitlab-pkce/start",
            post(providers::gitlab_pkce_start_handler),
        )
        .route(
            "/providers/connect/gitlab-pkce/exchange",
            post(providers::gitlab_pkce_exchange_handler),
        )
        .route(
            "/providers/accounts/:id",
            delete(providers::disconnect_account_handler),
        )
        .route(
            "/providers/:account_id/repos",
            get(providers::list_repos_handler),
        )
        .route(
            "/providers/:account_id/pulls",
            get(providers::list_pulls_handler).post(providers::create_pull_handler),
        )
        .route(
            "/providers/:account_id/pulls/merge",
            post(providers::merge_pull_handler),
        )
        .route(
            "/providers/:account_id/issues",
            get(providers::list_issues_handler),
        )
        .route(
            "/providers/:account_id/ci",
            get(providers::list_ci_handler),
        )
        .route(
            "/providers/:account_id/ssh-keys",
            post(providers::upload_ssh_key_handler),
        );

    Router::new()
        .nest("/api/v1", api)
        .route("/oauth/callback", get(providers::oauth_callback_handler))
        .fallback(static_asset_handler)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            loopback_and_auth_middleware,
        ))
        .layer(middleware::from_fn(security_headers_middleware))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::{normalize_terminal_shell, validate_external_https_url, validate_terminal_dir};
    use tempfile::TempDir;

    #[test]
    fn validate_external_https_url_allows_token_urls_and_rejects_unsafe() {
        let gitlab = "https://gitlab.com/-/user_settings/personal_access_tokens?name=Git%20TD&scopes=api,read_user,read_repository,write_repository";
        let github = "https://github.com/settings/tokens/new?description=Git%20TD&scopes=repo,read:user,user:email";
        assert_eq!(validate_external_https_url(gitlab).unwrap(), gitlab);
        assert_eq!(validate_external_https_url(github).unwrap(), github);

        let gitlab_pkce = "https://gitlab.com/oauth/authorize?client_id=12862e65c4b4486946beb0d3a6b5e25a09d72dd9c1002eb0d7d8df19b379e247&redirect_uri=http%3A%2F%2F127.0.0.1%3A47831%2Foauth%2Fcallback&response_type=code&state=abcdef1234567890abcdef1234567890&scope=api%20read_user%20read_repository%20write_repository&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256";
        assert!(gitlab_pkce.len() > 260);
        assert_eq!(
            validate_external_https_url(gitlab_pkce).unwrap(),
            gitlab_pkce
        );

        for bad in [
            "",
            "http://gitlab.com",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "https://gitlab.com/\nwhoami",
            "https:///missing-host",
            &format!("https://gitlab.com/{}", "a".repeat(2040)),
        ] {
            assert!(
                validate_external_https_url(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn validate_terminal_dir_and_shell_allowlist() {
        let tmp = TempDir::new().expect("create temp dir");
        let dir_path = tmp.path().to_path_buf();
        let dir_with_slash = format!("{}{}", dir_path.display(), std::path::MAIN_SEPARATOR);

        let cleaned = validate_terminal_dir(&dir_with_slash).expect("valid dir should succeed");
        let cleaned_str = cleaned.to_string_lossy();
        assert!(cleaned.is_dir());
        assert!(!cleaned_str.starts_with(r"\\?\"));
        assert!(!cleaned_str.ends_with('\\') && !cleaned_str.ends_with('/'));

        let file_path = dir_path.join("not-a-dir.txt");
        std::fs::write(&file_path, "hello").unwrap();
        assert!(validate_terminal_dir(&file_path.to_string_lossy()).is_err());

        for bad_path in [
            "",
            "   ",
            "path\0with-nul",
            "path\nwith-newline",
            &dir_path.join("does-not-exist").to_string_lossy(),
        ] {
            assert!(
                validate_terminal_dir(bad_path).is_err(),
                "expected path '{bad_path}' to be rejected"
            );
        }

        assert_eq!(normalize_terminal_shell(None).unwrap(), "auto");
        for allowed in [
            "auto",
            "wt",
            "powershell",
            "pwsh",
            "git-bash",
            "cmd",
            "explorer",
            "terminal",
            "iterm",
            "finder",
            "folder",
            " PowerShell ",
        ] {
            assert!(
                normalize_terminal_shell(Some(allowed)).is_ok(),
                "expected shell '{allowed}' to be accepted"
            );
        }
        for bad_shell in ["bash -c id", "zsh;rm -rf /", "calc.exe", "unknown"] {
            assert!(
                normalize_terminal_shell(Some(bad_shell)).is_err(),
                "expected shell '{bad_shell}' to be rejected"
            );
        }
    }
}
