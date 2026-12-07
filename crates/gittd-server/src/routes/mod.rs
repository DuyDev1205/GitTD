pub mod git;
pub mod providers;
pub mod repos;
pub mod security;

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

pub fn build_router(state: Arc<AppState>) -> Router {
    let api = Router::new()
        .route("/health", get(health_handler))
        .route("/auth/bootstrap", get(auth_bootstrap_handler))
        .route(
            "/ui/prefs",
            get(ui_prefs_get_handler).post(ui_prefs_post_handler),
        )
        .route("/system/open-url", post(open_external_url_handler))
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
    use super::validate_external_https_url;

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
}
