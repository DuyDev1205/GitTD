use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::Json;
use gittd_security::{
    configure_gpg_signing, generate_ed25519_key, get_gpg_signing_config, list_gpg_secret_keys,
    list_ssh_keys, scan_staged_git_diff, scan_text, test_ssh_connection, AuditVerifyResult,
    SshKeyInfo,
};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::routes::git::SecretFindingDto;
use crate::state::AppState;

#[derive(Debug, Serialize)]
pub struct SecurityStatusDto {
    pub vault_initialized: bool,
    pub vault_unlocked: bool,
    pub os_keyring_enabled: bool,
    pub auto_lock_at: Option<String>,
    pub entry_count: usize,
    pub secret_guard_enabled: bool,
    pub gpg_signing_enabled: bool,
    pub gpg_key_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VaultInitRequest {
    pub master_password: Option<String>,
    pub password: Option<String>,
    #[serde(default = "default_true")]
    pub use_os_keyring: bool,
}

#[derive(Debug, Deserialize)]
pub struct VaultUnlockRequest {
    pub master_password: Option<String>,
    pub password: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ScanStagedRequest {
    pub repo: String,
}

#[derive(Debug, Deserialize)]
pub struct ScanTextRequest {
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct ScanResponseDto {
    pub findings: Vec<SecretFindingDto>,
}

#[derive(Debug, Serialize)]
pub struct SshKeysResponseDto {
    pub keys: Vec<SshKeyInfo>,
}

#[derive(Debug, Deserialize)]
pub struct SshGenerateRequest {
    pub name: String,
    pub comment: String,
    pub passphrase: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SshTestRequest {
    pub host: String,
    pub port: Option<u16>,
}

#[derive(Debug, Serialize)]
pub struct SshTestResponseDto {
    pub success: bool,
    pub output: String,
    pub exit_code: Option<i32>,
    pub authenticated_user: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GpgKeyItemDto {
    pub key_id: String,
    pub fingerprint: String,
    pub user_id: String,
    pub created_at: Option<String>,
    pub expires_at: Option<String>,
    pub secret_available: bool,
}

#[derive(Debug, Serialize)]
pub struct GpgKeysResponseDto {
    pub keys: Vec<GpgKeyItemDto>,
}

#[derive(Debug, Deserialize)]
pub struct GpgConfigureRequest {
    pub repo: Option<String>,
    pub key_id: String,
    pub enabled: bool,
    #[serde(default)]
    pub global: bool,
}

#[derive(Debug, Deserialize)]
pub struct AuditQuery {
    pub limit: Option<usize>,
}

fn default_true() -> bool {
    true
}

async fn build_security_status(state: &AppState) -> SecurityStatusDto {
    let vault_status = {
        let mut vault = state.vault.lock().await;
        vault.status()
    };

    let active_repo = state.active_repo.lock().await.clone();
    let gpg_cfg = match active_repo.as_deref() {
        Some(p) => get_gpg_signing_config(Some(PathBuf::from(p).as_path()), false)
            .or_else(|_| get_gpg_signing_config(None, true)),
        None => get_gpg_signing_config(None, true),
    };

    let (gpg_signing_enabled, gpg_key_id) = match gpg_cfg {
        Ok(cfg) => (cfg.commit_gpgsign, cfg.user_signingkey),
        Err(_) => (false, None),
    };

    SecurityStatusDto {
        vault_initialized: vault_status.initialized,
        vault_unlocked: vault_status.unlocked,
        os_keyring_enabled: vault_status.os_keyring_enabled,
        auto_lock_at: vault_status.auto_lock_at.map(|dt| dt.to_rfc3339()),
        entry_count: vault_status.entry_count,
        secret_guard_enabled: true,
        gpg_signing_enabled,
        gpg_key_id,
    }
}

pub async fn security_status_handler(
    State(state): State<Arc<AppState>>,
) -> Json<SecurityStatusDto> {
    Json(build_security_status(&state).await)
}

pub async fn vault_init_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<VaultInitRequest>,
) -> Result<Json<SecurityStatusDto>, ApiError> {
    let passphrase = req
        .master_password
        .or(req.password)
        .ok_or_else(|| ApiError::bad_request("master_password is required"))?;

    {
        let mut vault = state.vault.lock().await;
        vault.init(&passphrase, req.use_os_keyring)?;
    }

    state.record_audit(
        "vault.init",
        "user",
        "gittd.vault",
        "success",
        "Initialized Argon2id + AES-256-GCM credential vault",
    );
    Ok(Json(build_security_status(&state).await))
}

pub async fn vault_unlock_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<VaultUnlockRequest>,
) -> Result<Json<SecurityStatusDto>, ApiError> {
    let passphrase = req
        .master_password
        .or(req.password)
        .ok_or_else(|| ApiError::bad_request("master_password is required"))?;

    let unlock_res = {
        let mut vault = state.vault.lock().await;
        vault.unlock(&passphrase)
    };

    match unlock_res {
        Ok(_) => {
            state.hydrate_tokens_from_vault().await;
            state.record_audit(
                "vault.unlock",
                "user",
                "gittd.vault",
                "success",
                "Unlocked credential vault",
            );
            Ok(Json(build_security_status(&state).await))
        }
        Err(err) => {
            state.record_audit(
                "vault.unlock",
                "user",
                "gittd.vault",
                "failure",
                "Failed to unlock credential vault",
            );
            Err(err.into())
        }
    }
}

pub async fn vault_lock_handler(
    State(state): State<Arc<AppState>>,
) -> Json<SecurityStatusDto> {
    {
        let mut vault = state.vault.lock().await;
        vault.lock();
    }
    state.record_audit(
        "vault.lock",
        "user",
        "gittd.vault",
        "success",
        "Locked credential vault",
    );
    Json(build_security_status(&state).await)
}

pub async fn scan_staged_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ScanStagedRequest>,
) -> Result<Json<ScanResponseDto>, ApiError> {
    let report = scan_staged_git_diff(PathBuf::from(&req.repo).as_path())?;
    let findings: Vec<SecretFindingDto> =
        report.findings.iter().map(SecretFindingDto::from).collect();
    if !findings.is_empty() {
        state.record_audit(
            "security.scan_staged",
            "user",
            &req.repo,
            "warning",
            &format!("Detected {} potential secret(s) in staged diff", findings.len()),
        );
    }
    Ok(Json(ScanResponseDto { findings }))
}

pub async fn scan_text_handler(Json(req): Json<ScanTextRequest>) -> Json<ScanResponseDto> {
    let report = scan_text(&req.text);
    let findings: Vec<SecretFindingDto> =
        report.findings.iter().map(SecretFindingDto::from).collect();
    Json(ScanResponseDto { findings })
}

pub async fn ssh_keys_handler() -> Result<Json<SshKeysResponseDto>, ApiError> {
    let keys = list_ssh_keys(None)?;
    Ok(Json(SshKeysResponseDto { keys }))
}

pub async fn ssh_generate_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SshGenerateRequest>,
) -> Result<Json<SshKeyInfo>, ApiError> {
    let info = generate_ed25519_key(None, &req.name, &req.comment, req.passphrase.as_deref())?;
    state.record_audit(
        "ssh.generate",
        "user",
        &info.name,
        "success",
        &format!("Generated Ed25519 key {}", info.fingerprint),
    );
    Ok(Json(info))
}

pub async fn ssh_test_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SshTestRequest>,
) -> Result<Json<SshTestResponseDto>, ApiError> {
    let res = test_ssh_connection(&req.host, req.port, None)?;
    state.record_audit(
        "ssh.test",
        "user",
        &req.host,
        if res.success { "success" } else { "failure" },
        &res.message,
    );
    Ok(Json(SshTestResponseDto {
        success: res.success,
        output: res.message,
        exit_code: res.exit_code,
        authenticated_user: res.authenticated_user,
    }))
}

pub async fn gpg_keys_handler() -> Result<Json<GpgKeysResponseDto>, ApiError> {
    let raw_keys = list_gpg_secret_keys().unwrap_or_default();
    let keys = raw_keys
        .into_iter()
        .map(|k| GpgKeyItemDto {
            key_id: k.key_id,
            fingerprint: k.fingerprint,
            user_id: k
                .user_ids
                .into_iter()
                .next()
                .unwrap_or_else(|| "Unknown GPG User".to_string()),
            created_at: k.created_at,
            expires_at: k.expires_at,
            secret_available: true,
        })
        .collect();
    Ok(Json(GpgKeysResponseDto { keys }))
}

pub async fn gpg_configure_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<GpgConfigureRequest>,
) -> Result<Json<SecurityStatusDto>, ApiError> {
    let repo_path = req.repo.as_deref().map(PathBuf::from);
    configure_gpg_signing(repo_path.as_deref(), &req.key_id, req.enabled, req.global)?;
    state.record_audit(
        "gpg.configure",
        "user",
        &req.key_id,
        "success",
        &format!(
            "Configured GPG signing (enabled={}, global={})",
            req.enabled, req.global
        ),
    );
    Ok(Json(build_security_status(&state).await))
}

pub async fn audit_log_handler(
    State(state): State<Arc<AppState>>,
    Query(q): Query<AuditQuery>,
) -> Result<Json<AuditVerifyResult>, ApiError> {
    let limit = q.limit.unwrap_or(100).clamp(1, 2000);
    let result = state.audit.verify_and_tail(limit)?;
    Ok(Json(result))
}
