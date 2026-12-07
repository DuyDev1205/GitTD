use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::AtomicU16;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::Utc;
use gittd_core::UndoManager;
use gittd_providers::{ProviderAccount, ProviderKind, SecretToken};
use gittd_security::{AuditLog, SecretString, Vault};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

use crate::dto::{CommitDetailDto, ProviderAccountDto};
use crate::os_store;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServerMode {
    Desktop,
    Web,
}

impl ServerMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ServerMode::Desktop => "desktop",
            ServerMode::Web => "web",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoSummaryDto {
    pub path: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_opened: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Clone)]
pub struct StoredAccount {
    pub metadata: ProviderAccount,
    pub label: String,
    pub host: String,
    pub created_at: String,
    pub token: SecretToken,
    pub username_for_git: String,
    pub oauth_client_id: Option<String>,
    pub oauth_redirect_uri: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PkcePending {
    pub client_id: String,
    pub code_verifier: String,
    pub redirect_uri: String,
    pub base_url: Option<String>,
    pub session_id: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Clone)]
pub struct OAuthSessionRecord {
    pub session_id: String,
    pub kind: ProviderKind,
    pub status: String,
    pub mode: String,
    pub message: String,
    pub authorize_url: Option<String>,
    pub account: Option<ProviderAccountDto>,
    pub error: Option<String>,
    pub abort_handle: Option<tokio::task::AbortHandle>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RecentReposFile {
    recent: Vec<RepoSummaryDto>,
    active_path: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PersistedAccountMeta {
    metadata: ProviderAccount,
    label: String,
    host: String,
    created_at: String,
    username_for_git: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    oauth_client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    oauth_redirect_uri: Option<String>,
}

const EPHEMERAL_HTTP_CRED_TTL: Duration = Duration::from_secs(20 * 60);

#[derive(Clone)]
pub struct CachedHttpCred {
    pub username: String,
    pub secret: SecretString,
    pub cached_at: Instant,
}

pub struct AppState {
    pub session_token: String,
    pub mode: ServerMode,
    pub version: String,
    pub git_version: String,
    pub data_dir: PathBuf,
    pub recent_repos: Mutex<Vec<RepoSummaryDto>>,
    pub active_repo: Mutex<Option<String>>,
    pub undo_mgr: UndoManager,
    pub vault: Mutex<Vault>,
    pub audit: AuditLog,
    pub accounts: Mutex<Vec<StoredAccount>>,
    pub pkce_states: Mutex<HashMap<String, PkcePending>>,
    pub oauth_sessions: Mutex<HashMap<String, OAuthSessionRecord>>,
    pub server_port: Arc<AtomicU16>,
    pub commit_detail_cache: Mutex<HashMap<(String, String), CommitDetailDto>>,
    pub ui_prefs: Mutex<serde_json::Map<String, serde_json::Value>>,
    pub ephemeral_http_creds: Mutex<HashMap<String, CachedHttpCred>>,
    pub warming_http_origins: Mutex<HashSet<String>>,
    pub stale_git_auth_accounts: Mutex<HashSet<String>>,
    pub terminal_sessions: Mutex<HashMap<String, Arc<crate::routes::terminal::TerminalSessionEntry>>>,
}

impl AppState {
    pub async fn new(mode: ServerMode, data_dir: PathBuf, session_token: String) -> Arc<Self> {
        let _ = fs::create_dir_all(&data_dir);
        let git_ver = gittd_core::git_version()
            .await
            .unwrap_or_else(|_| "unknown".to_string());

        let recent_file = load_recent_repos(&data_dir.join("recent_repos.json"));
        let vault = Vault::new(data_dir.join("gittd.vault"));
        let audit = AuditLog::new(data_dir.join("gittd-audit.jsonl"));
        let mut accounts = load_persisted_accounts(&data_dir.join("accounts.json"));
        for acc in &mut accounts {
            if acc.token.expose().is_empty() {
                if let Some(tok) = os_store::load_os_token(&data_dir, &acc.metadata.id) {
                    acc.token = SecretToken::new(tok);
                }
            }
        }
        let ui_prefs = load_ui_prefs(&data_dir.join("ui-prefs.json"));

        Arc::new(Self {
            session_token,
            mode,
            version: env!("CARGO_PKG_VERSION").to_string(),
            git_version: git_ver,
            data_dir,
            recent_repos: Mutex::new(recent_file.recent),
            active_repo: Mutex::new(recent_file.active_path),
            undo_mgr: UndoManager::new(),
            vault: Mutex::new(vault),
            audit,
            accounts: Mutex::new(accounts),
            pkce_states: Mutex::new(HashMap::new()),
            oauth_sessions: Mutex::new(HashMap::new()),
            server_port: Arc::new(AtomicU16::new(0)),
            commit_detail_cache: Mutex::new(HashMap::new()),
            ui_prefs: Mutex::new(ui_prefs),
            ephemeral_http_creds: Mutex::new(HashMap::new()),
            warming_http_origins: Mutex::new(HashSet::new()),
            stale_git_auth_accounts: Mutex::new(HashSet::new()),
            terminal_sessions: Mutex::new(HashMap::new()),
        })
    }

    pub fn record_audit(&self, action: &str, actor: &str, target: &str, outcome: &str, details: &str) {
        let _ = self.audit.append(action, actor, target, outcome, details);
    }

    pub async fn remember_repo(&self, path: String, name: String, branch: Option<String>) {
        let now = Utc::now().to_rfc3339();
        let mut recent = self.recent_repos.lock().await;
        if let Some(existing) = recent.iter_mut().find(|r| r.path == path) {
            existing.name = name;
            existing.branch = branch;
            existing.last_opened = Some(now);
        } else {
            recent.push(RepoSummaryDto {
                path: path.clone(),
                name,
                branch,
                last_opened: Some(now),
                alias: None,
                color: None,
            });
            if recent.len() > 20 {
                let overflow = recent.len() - 20;
                recent.drain(0..overflow);
            }
        }
        let mut active = self.active_repo.lock().await;
        *active = Some(path);
        save_recent_repos(&self.data_dir.join("recent_repos.json"), &recent, active.as_deref());
    }

    pub async fn set_repo_alias(
        &self,
        path: &str,
        alias: Option<String>,
        color: Option<String>,
    ) -> Result<bool, String> {
        let clean_alias = match alias.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(a) => {
                if a.chars().count() > 64 {
                    return Err("repo alias must be 64 characters or fewer".to_string());
                }
                if a.chars().any(|c| c == '\0' || c.is_control()) {
                    return Err("repo alias contains invalid control characters".to_string());
                }
                Some(a)
            }
            None => None,
        };

        let clean_color = match color.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(c) => {
                let valid_hex = c.starts_with('#')
                    && matches!(c.len(), 4 | 7 | 9)
                    && c[1..].chars().all(|ch| ch.is_ascii_hexdigit());
                let valid_preset = matches!(
                    c.as_str(),
                    "emerald" | "sky" | "indigo" | "violet" | "amber" | "rose" | "cyan" | "slate"
                );
                if !valid_hex && !valid_preset {
                    return Err("invalid repo color tag".to_string());
                }
                Some(c)
            }
            None => None,
        };

        let mut recent = self.recent_repos.lock().await;
        let Some(entry) = recent.iter_mut().find(|r| r.path == path) else {
            return Ok(false);
        };
        entry.alias = clean_alias;
        entry.color = clean_color;
        let active = self.active_repo.lock().await;
        save_recent_repos(&self.data_dir.join("recent_repos.json"), &recent, active.as_deref());
        Ok(true)
    }

    pub async fn close_repo(&self, path: &str) {
        let mut recent = self.recent_repos.lock().await;
        recent.retain(|r| r.path != path);
        let mut active = self.active_repo.lock().await;
        if active.as_deref() == Some(path) {
            *active = recent.first().map(|r| r.path.clone());
        }
        save_recent_repos(&self.data_dir.join("recent_repos.json"), &recent, active.as_deref());
    }

    pub async fn get_cached_commit_detail(
        &self,
        repo_key: &str,
        sha: &str,
    ) -> Option<CommitDetailDto> {
        let cache = self.commit_detail_cache.lock().await;
        cache
            .get(&(repo_key.to_string(), sha.to_string()))
            .cloned()
    }

    pub async fn put_cached_commit_detail(
        &self,
        repo_key: String,
        sha: String,
        detail: CommitDetailDto,
    ) {
        const MAX_COMMIT_CACHE: usize = 512;
        let mut cache = self.commit_detail_cache.lock().await;
        if cache.len() >= MAX_COMMIT_CACHE {
            let to_remove: Vec<(String, String)> =
                cache.keys().take(MAX_COMMIT_CACHE / 2).cloned().collect();
            for k in to_remove {
                cache.remove(&k);
            }
        }
        cache.insert((repo_key, sha), detail);
    }

    pub async fn reorder_repos(&self, ordered_paths: &[String]) {
        let mut recent = self.recent_repos.lock().await;
        let mut reordered = Vec::with_capacity(recent.len());
        let mut remaining = std::mem::take(&mut *recent);

        for target in ordered_paths {
            if let Some(pos) = remaining.iter().position(|r| &r.path == target) {
                reordered.push(remaining.remove(pos));
            }
        }
        reordered.extend(remaining);
        *recent = reordered;

        let active = self.active_repo.lock().await;
        save_recent_repos(&self.data_dir.join("recent_repos.json"), &recent, active.as_deref());
    }

    pub async fn persist_accounts(&self) {
        let guard = self.accounts.lock().await;
        let metas: Vec<PersistedAccountMeta> = guard
            .iter()
            .map(|a| PersistedAccountMeta {
                metadata: a.metadata.clone(),
                label: a.label.clone(),
                host: a.host.clone(),
                created_at: a.created_at.clone(),
                username_for_git: a.username_for_git.clone(),
                oauth_client_id: a.oauth_client_id.clone(),
                oauth_redirect_uri: a.oauth_redirect_uri.clone(),
            })
            .collect();
        if let Ok(json) = serde_json::to_string_pretty(&metas) {
            let _ = fs::write(self.data_dir.join("accounts.json"), json);
        }
    }

    pub fn save_token_to_os_store(&self, account_id: &str, token: &str) {
        let _ = os_store::save_os_token(&self.data_dir, account_id, token);
    }

    pub fn load_token_from_os_store(&self, account_id: &str) -> Option<String> {
        os_store::load_os_token(&self.data_dir, account_id)
    }

    pub fn delete_token_from_os_store(&self, account_id: &str) {
        os_store::delete_os_token(&self.data_dir, account_id);
    }

    pub async fn ensure_account_token(&self, account_id: &str) -> AccountTokenLookup {
        let (kind, host, id) = {
            let accounts = self.accounts.lock().await;
            let Some(acc) = accounts.iter().find(|a| a.metadata.id == account_id) else {
                return AccountTokenLookup::NotFound;
            };
            if !acc.token.expose().is_empty() {
                return AccountTokenLookup::Ready(Box::new(acc.clone()));
            }
            (acc.metadata.provider, acc.host.clone(), acc.metadata.id.clone())
        };

        // 1. Check unlocked Argon2id vault
        {
            let mut vault = self.vault.lock().await;
            if vault.status().unlocked {
                if let Ok(Some(secret)) = vault.get_secret(&format!("provider:{id}")) {
                    let tok = secret.expose_secret().to_string();
                    if !tok.is_empty() {
                        drop(vault);
                        let _ = os_store::save_os_token(&self.data_dir, &id, &tok);
                        if let Some(acc) = self.cache_rehydrated_token(&id, tok, None).await {
                            return AccountTokenLookup::Ready(Box::new(acc));
                        }
                    }
                }
            }
        }

        // 2. Check OS-protected token store (DPAPI / Keychain)
        if let Some(tok) = os_store::load_os_token(&self.data_dir, &id) {
            self.try_save_token_to_vault(&id, &tok).await;
            if let Some(acc) = self.cache_rehydrated_token(&id, tok, None).await {
                return AccountTokenLookup::Ready(Box::new(acc));
            }
        }

        // 3. Silent non-interactive local CLI / GCM rehydration (upgrade recovery)
        let rehydrated: Option<(Option<String>, String)> = match kind {
            ProviderKind::GitHub => {
                if let Some(tok) =
                    run_local_cred_command_with_timeout("gh", &["auth", "token", "--hostname", &host], 3)
                        .await
                {
                    Some((None, tok))
                } else {
                    run_git_credential_fill_with_timeout(&host, 3).await
                }
            }
            ProviderKind::GitLab => {
                if let Some(tok) = run_local_cred_command_with_timeout(
                    "glab",
                    &["config", "get", "token", "--host", &host],
                    3,
                )
                .await
                {
                    Some((None, tok))
                } else {
                    run_git_credential_fill_with_timeout(&host, 3).await
                }
            }
            ProviderKind::Bitbucket => run_git_credential_fill_with_timeout(&host, 3).await,
        };

        if let Some((user_hint, tok)) = rehydrated {
            let _ = os_store::save_os_token(&self.data_dir, &id, &tok);
            self.try_save_token_to_vault(&id, &tok).await;
            if let Some(acc) = self.cache_rehydrated_token(&id, tok, user_hint).await {
                self.persist_accounts().await;
                return AccountTokenLookup::Ready(Box::new(acc));
            }
        }

        AccountTokenLookup::Unavailable
    }

    async fn cache_rehydrated_token(
        &self,
        account_id: &str,
        token: String,
        username_hint: Option<String>,
    ) -> Option<StoredAccount> {
        let mut accounts = self.accounts.lock().await;
        let acc = accounts.iter_mut().find(|a| a.metadata.id == account_id)?;
        acc.token = SecretToken::new(token);
        if acc.username_for_git.trim().is_empty() {
            if let Some(u) = username_hint.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                acc.username_for_git = u;
            }
        }
        Some(acc.clone())
    }

    pub async fn resolve_askpass_credentials(
        &self,
        account_id: Option<&str>,
        remote_url: Option<&str>,
    ) -> Option<(String, String)> {
        let target_id = {
            let accounts = self.accounts.lock().await;
            if let Some(id) = account_id {
                accounts
                    .iter()
                    .find(|a| a.metadata.id == id)
                    .map(|a| a.metadata.id.clone())
            } else if let Some(url_str) = remote_url {
                if let Ok(parsed) = gittd_providers::parse_remote_url_with_policy(url_str, true) {
                    let host_lower = parsed.host.to_ascii_lowercase();
                    accounts
                        .iter()
                        .find(|a| {
                            a.host.eq_ignore_ascii_case(&host_lower) && !a.token.expose().is_empty()
                        })
                        .or_else(|| {
                            accounts
                                .iter()
                                .find(|a| a.host.eq_ignore_ascii_case(&host_lower))
                        })
                        .map(|a| a.metadata.id.clone())
                } else {
                    None
                }
            } else {
                None
            }
        }?;

        match self.ensure_account_token(&target_id).await {
            AccountTokenLookup::Ready(acc) => {
                Some((git_username_for(&acc), acc.token.expose().to_string()))
            }
            AccountTokenLookup::NotFound | AccountTokenLookup::Unavailable => None,
        }
    }

    pub async fn get_ephemeral_http_cred(&self, origin: &str) -> Option<(String, String)> {
        let mut cache = self.ephemeral_http_creds.lock().await;
        if let Some(entry) = cache.get(origin) {
            if entry.cached_at.elapsed() >= EPHEMERAL_HTTP_CRED_TTL {
                cache.remove(origin);
                return None;
            }
            return Some((
                entry.username.clone(),
                entry.secret.expose_secret().to_string(),
            ));
        }
        None
    }

    pub async fn put_ephemeral_http_cred(&self, origin: String, username: String, secret: String) {
        let mut cache = self.ephemeral_http_creds.lock().await;
        if secret.is_empty() {
            cache.remove(&origin);
            return;
        }
        cache.insert(
            origin,
            CachedHttpCred {
                username,
                secret: SecretString::new(secret),
                cached_at: Instant::now(),
            },
        );
    }

    pub async fn evict_ephemeral_http_cred(&self, origin: &str) {
        self.ephemeral_http_creds.lock().await.remove(origin);
    }

    pub async fn mark_git_auth_account_stale(&self, account_id: &str) {
        self.stale_git_auth_accounts
            .lock()
            .await
            .insert(account_id.to_string());
    }

    pub async fn clear_git_auth_account_stale(&self, account_id: &str) {
        self.stale_git_auth_accounts.lock().await.remove(account_id);
    }

    pub fn spawn_warm_http_cred_from_system(self: &Arc<Self>, origin: String) {
        let Ok(parsed) = url::Url::parse(&origin) else {
            return;
        };
        if parsed.scheme() != "https" {
            return;
        }
        let Some(host_str) = parsed.host_str() else {
            return;
        };
        let host = match parsed.port() {
            Some(port) => format!("{host_str}:{port}"),
            None => host_str.to_string(),
        };

        let state = Arc::clone(self);
        tokio::spawn(async move {
            if state.get_ephemeral_http_cred(&origin).await.is_some() {
                return;
            }
            {
                let mut warming = state.warming_http_origins.lock().await;
                if !warming.insert(origin.clone()) {
                    return;
                }
            }

            let filled = run_git_credential_fill_with_timeout(&host, 3).await;
            if let Some((user_opt, pass)) = filled {
                if !pass.is_empty() {
                    let username = user_opt
                        .map(|u| u.trim().to_string())
                        .filter(|u| !u.is_empty())
                        .unwrap_or_else(|| "oauth2".to_string());
                    state
                        .put_ephemeral_http_cred(origin.clone(), username, pass)
                        .await;
                }
            }
            state.warming_http_origins.lock().await.remove(&origin);
        });
    }

    pub async fn resolve_remote_auth_accounts(
        &self,
        account_id: Option<&str>,
        remote_urls: &[String],
    ) -> Vec<(String, StoredAccount)> {
        let mut seen_origins = HashSet::new();
        let mut matched = Vec::new();
        let allow_any_host_for_explicit_id = remote_urls.len() <= 1;
        let stale_ids = self.stale_git_auth_accounts.lock().await.clone();

        for url_str in remote_urls {
            let Some(origin) = gittd_security::extract_http_origin(url_str) else {
                continue;
            };
            if !seen_origins.insert(origin.clone()) {
                continue;
            }
            let origin_host = url::Url::parse(&origin)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));

            let target_id = {
                let accounts = self.accounts.lock().await;
                if let Some(id) = account_id {
                    accounts
                        .iter()
                        .find(|a| {
                            a.metadata.id == id
                                && (allow_any_host_for_explicit_id
                                    || origin_host
                                        .as_deref()
                                        .is_some_and(|h| a.host.eq_ignore_ascii_case(h)))
                        })
                        .or_else(|| {
                            origin_host.as_deref().and_then(|h| {
                                accounts
                                    .iter()
                                    .find(|a| {
                                        !stale_ids.contains(&a.metadata.id)
                                            && a.host.eq_ignore_ascii_case(h)
                                            && !a.token.expose().is_empty()
                                    })
                                    .or_else(|| {
                                        accounts.iter().find(|a| {
                                            !stale_ids.contains(&a.metadata.id)
                                                && a.host.eq_ignore_ascii_case(h)
                                        })
                                    })
                            })
                        })
                        .map(|a| a.metadata.id.clone())
                } else if let Some(ref host_lower) = origin_host {
                    accounts
                        .iter()
                        .find(|a| {
                            !stale_ids.contains(&a.metadata.id)
                                && a.host.eq_ignore_ascii_case(host_lower)
                                && !a.token.expose().is_empty()
                        })
                        .or_else(|| {
                            accounts.iter().find(|a| {
                                !stale_ids.contains(&a.metadata.id)
                                    && a.host.eq_ignore_ascii_case(host_lower)
                            })
                        })
                        .map(|a| a.metadata.id.clone())
                } else {
                    None
                }
            };

            if let Some(id) = target_id {
                if let AccountTokenLookup::Ready(acc) = self.ensure_account_token(&id).await {
                    if !acc.token.expose().is_empty() {
                        matched.push((origin, *acc));
                    }
                }
            }
        }

        matched
    }

    pub async fn try_save_token_to_vault(&self, account_id: &str, token: &str) {
        let mut vault = self.vault.lock().await;
        if vault.status().unlocked {
            let _ = vault.set_secret(&format!("provider:{account_id}"), token);
        }
    }

    pub async fn hydrate_tokens_from_vault(&self) {
        let hydrated_pairs: Vec<(String, String)> = {
            let mut vault = self.vault.lock().await;
            if !vault.status().unlocked {
                return;
            }
            let mut accounts = self.accounts.lock().await;
            let mut pairs = Vec::new();
            for acc in accounts.iter_mut() {
                if acc.token.expose().is_empty() {
                    if let Ok(Some(secret)) =
                        vault.get_secret(&format!("provider:{}", acc.metadata.id))
                    {
                        let tok = secret.expose_secret().to_string();
                        acc.token = SecretToken::new(tok.clone());
                        pairs.push((acc.metadata.id.clone(), tok));
                    }
                }
            }
            pairs
        };
        for (id, tok) in hydrated_pairs {
            let _ = os_store::save_os_token(&self.data_dir, &id, &tok);
        }
    }

    pub async fn get_ui_prefs(&self) -> serde_json::Map<String, serde_json::Value> {
        self.ui_prefs.lock().await.clone()
    }

    pub async fn merge_ui_prefs(
        &self,
        patch: serde_json::Map<String, serde_json::Value>,
    ) -> Result<serde_json::Map<String, serde_json::Value>, String> {
        let mut guard = self.ui_prefs.lock().await;
        let mut next = guard.clone();
        for (k, v) in patch {
            next.insert(k, v);
        }
        save_ui_prefs_atomic(&self.data_dir.join("ui-prefs.json"), &next)?;
        *guard = next.clone();
        Ok(next)
    }
}

pub fn default_data_dir() -> PathBuf {
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        return PathBuf::from(local).join("GitTD");
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        return PathBuf::from(home).join(".gittd");
    }
    std::env::temp_dir().join("gittd")
}

/// Generate a 256-bit CSPRNG ephemeral session token (64 lowercase hex characters).
pub fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub fn normalize_provider_host(host: &str, kind: ProviderKind) -> String {
    let lower = host.trim().to_ascii_lowercase();
    match lower.as_str() {
        "api.github.com" => "github.com".to_string(),
        "api.bitbucket.org" => "bitbucket.org".to_string(),
        "" => match kind {
            ProviderKind::GitHub => "github.com".to_string(),
            ProviderKind::GitLab => "gitlab.com".to_string(),
            ProviderKind::Bitbucket => "bitbucket.org".to_string(),
        },
        _ => lower,
    }
}

pub fn provider_host_from_base(base_url: &str, kind: ProviderKind) -> String {
    if let Ok(parsed) = url::Url::parse(base_url) {
        if let Some(host) = parsed.host_str() {
            return normalize_provider_host(host, kind);
        }
    }
    normalize_provider_host("", kind)
}

pub fn default_provider_display_name(kind: ProviderKind) -> &'static str {
    match kind {
        ProviderKind::GitHub => "GitHub",
        ProviderKind::GitLab => "GitLab",
        ProviderKind::Bitbucket => "Bitbucket",
    }
}

pub fn is_default_provider_host(kind: ProviderKind, host: &str) -> bool {
    let norm = normalize_provider_host(host, kind);
    matches!(
        (kind, norm.as_str()),
        (ProviderKind::GitHub, "github.com")
            | (ProviderKind::GitLab, "gitlab.com")
            | (ProviderKind::Bitbucket, "bitbucket.org")
    )
}

pub fn format_default_account_label(kind: ProviderKind, username: &str, host: &str) -> String {
    let provider_name = default_provider_display_name(kind);
    let norm_host = normalize_provider_host(host, kind);
    let clean_user = username.trim();
    let is_generic = clean_user.is_empty()
        || matches!(
            clean_user.to_ascii_lowercase().as_str(),
            "oauth2" | "x-token-auth" | "git"
        );
    if is_generic {
        format!("{provider_name} · {norm_host}")
    } else if is_default_provider_host(kind, &norm_host) {
        format!("{provider_name} · @{clean_user}")
    } else {
        format!("{provider_name} · @{clean_user} ({norm_host})")
    }
}

pub fn normalize_legacy_account_label(
    label: &str,
    kind: ProviderKind,
    username: &str,
    host: &str,
) -> String {
    let trimmed = label.trim();
    let norm_host = normalize_provider_host(host, kind);
    let lower = trimmed.to_ascii_lowercase();
    let is_legacy = trimmed.is_empty()
        || lower.ends_with("(api.github.com)")
        || lower.ends_with("(api.bitbucket.org)")
        || lower.starts_with("oauth2 (")
        || lower.starts_with("x-token-auth (")
        || lower.starts_with("git (")
        || trimmed == format!("{username} ({norm_host})");
    if is_legacy {
        format_default_account_label(kind, username, &norm_host)
    } else {
        trimmed.to_string()
    }
}

fn load_recent_repos(path: &Path) -> RecentReposFile {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<RecentReposFile>(&s).ok())
        .unwrap_or_default()
}

fn save_recent_repos(path: &Path, recent: &[RepoSummaryDto], active_path: Option<&str>) {
    let data = RecentReposFile {
        recent: recent.to_vec(),
        active_path: active_path.map(ToString::to_string),
    };
    if let Ok(json) = serde_json::to_string_pretty(&data) {
        let _ = fs::write(path, json);
    }
}

fn load_persisted_accounts(path: &Path) -> Vec<StoredAccount> {
    let metas: Vec<PersistedAccountMeta> = fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    metas
        .into_iter()
        .map(|m| {
            let host = if m.host.trim().is_empty() {
                provider_host_from_base(&m.metadata.base_url, m.metadata.provider)
            } else {
                normalize_provider_host(&m.host, m.metadata.provider)
            };
            let label = normalize_legacy_account_label(
                &m.label,
                m.metadata.provider,
                &m.metadata.username,
                &host,
            );
            StoredAccount {
                metadata: m.metadata,
                label,
                host,
                created_at: m.created_at,
                token: SecretToken::new(""),
                username_for_git: m.username_for_git,
                oauth_client_id: m.oauth_client_id,
                oauth_redirect_uri: m.oauth_redirect_uri,
            }
        })
        .collect()
}

fn load_ui_prefs(path: &Path) -> serde_json::Map<String, serde_json::Value> {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| match v {
            serde_json::Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default()
}

fn save_ui_prefs_atomic(
    path: &Path,
    prefs: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    let json = serde_json::to_string_pretty(&serde_json::Value::Object(prefs.clone()))
        .map_err(|e| format!("failed to serialize ui prefs: {e}"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create ui prefs dir: {e}"))?;
    }
    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, json).map_err(|e| format!("failed to write temp ui prefs: {e}"))?;
    fs::rename(&tmp_path, path).map_err(|e| format!("failed to persist ui prefs: {e}"))?;
    Ok(())
}

pub enum AccountTokenLookup {
    Ready(Box<StoredAccount>),
    NotFound,
    Unavailable,
}

pub fn git_username_for(acc: &StoredAccount) -> String {
    match acc.metadata.provider {
        ProviderKind::GitLab => "oauth2".to_string(),
        ProviderKind::GitHub => {
            let u = acc.username_for_git.trim();
            if u.is_empty() {
                "x-access-token".to_string()
            } else {
                u.to_string()
            }
        }
        ProviderKind::Bitbucket => {
            let u = acc.username_for_git.trim();
            if u.is_empty() {
                "x-token-auth".to_string()
            } else {
                u.to_string()
            }
        }
    }
}

pub fn parse_git_credential_output(stdout: &str) -> (Option<String>, Option<String>) {
    let mut username = None;
    let mut password = None;
    for line in stdout.lines() {
        let trimmed = line.trim_end_matches('\r');
        if let Some(u) = trimmed.strip_prefix("username=") {
            if !u.trim().is_empty() {
                username = Some(u.trim().to_string());
            }
        } else if let Some(p) = trimmed.strip_prefix("password=") {
            if !p.trim().is_empty() {
                password = Some(p.trim().to_string());
            }
        }
    }
    (username, password)
}

pub(crate) async fn run_local_cred_command_with_timeout(
    program: &str,
    args: &[&str],
    timeout_secs: u64,
) -> Option<String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::hide_tokio_console_window(&mut cmd);

    let out = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output())
        .await
        .ok()?
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let val = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if val.is_empty() {
        None
    } else {
        Some(val)
    }
}

pub(crate) async fn run_git_credential_fill_with_timeout(
    host: &str,
    timeout_secs: u64,
) -> Option<(Option<String>, String)> {
    let mut cmd = tokio::process::Command::new("git");
    cmd.args(["credential", "fill"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::hide_tokio_console_window(&mut cmd);

    let mut child = cmd.spawn().ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let payload = format!("protocol=https\nhost={host}\n\n");
        let _ = stdin.write_all(payload.as_bytes()).await;
        drop(stdin);
    }

    let out = match tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output())
        .await
    {
        Ok(Ok(o)) => o,
        _ => return None,
    };
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let (username, password) = parse_git_credential_output(&stdout);
    password.map(|pw| (username, pw))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[tokio::test]
    async fn ephemeral_http_creds_put_get_evict_and_ttl() {
        let tmp = TempDir::new().expect("create temp dir");
        let state = AppState::new(ServerMode::Web, tmp.path().join("data"), "tok".to_string()).await;
        let origin = "https://gitlab.com/".to_string();

        assert!(state.get_ephemeral_http_cred(&origin).await.is_none());

        state
            .put_ephemeral_http_cred(origin.clone(), "oauth2".to_string(), "sec-123".to_string())
            .await;
        assert_eq!(
            state.get_ephemeral_http_cred(&origin).await,
            Some(("oauth2".to_string(), "sec-123".to_string()))
        );

        state.evict_ephemeral_http_cred(&origin).await;
        assert!(state.get_ephemeral_http_cred(&origin).await.is_none());

        {
            let mut cache = state.ephemeral_http_creds.lock().await;
            cache.insert(
                origin.clone(),
                CachedHttpCred {
                    username: "oauth2".to_string(),
                    secret: SecretString::new("expired"),
                    cached_at: Instant::now() - EPHEMERAL_HTTP_CRED_TTL - Duration::from_secs(1),
                },
            );
        }
        assert!(state.get_ephemeral_http_cred(&origin).await.is_none());
        assert!(!state.ephemeral_http_creds.lock().await.contains_key(&origin));
    }

    #[tokio::test]
    async fn stale_git_auth_accounts_skip_until_cleared() {
        let tmp = TempDir::new().expect("create temp dir");
        let state = AppState::new(ServerMode::Web, tmp.path().join("data"), "tok".to_string()).await;
        let acc_id = "gitlab:gitlab.com:alice".to_string();
        let stored = StoredAccount {
            metadata: ProviderAccount {
                id: acc_id.clone(),
                provider: ProviderKind::GitLab,
                username: "alice".to_string(),
                display_name: Some("Alice".to_string()),
                email: None,
                avatar_url: None,
                base_url: "https://gitlab.com".to_string(),
                scopes: vec!["api".to_string()],
                auth_method: "oauth".to_string(),
            },
            label: "GitLab (alice)".to_string(),
            host: "gitlab.com".to_string(),
            created_at: Utc::now().to_rfc3339(),
            token: SecretToken::new("tok-alice"),
            username_for_git: "alice".to_string(),
            oauth_client_id: None,
            oauth_redirect_uri: None,
        };
        state.accounts.lock().await.push(stored);

        let urls = vec!["https://gitlab.com/team/webapp.git".to_string()];
        let initial = state.resolve_remote_auth_accounts(None, &urls).await;
        assert_eq!(initial.len(), 1);
        assert_eq!(initial[0].1.metadata.id, acc_id);

        state.mark_git_auth_account_stale(&acc_id).await;
        let while_stale = state.resolve_remote_auth_accounts(None, &urls).await;
        assert!(while_stale.is_empty(), "stale account must be skipped automatically");

        let explicit = state
            .resolve_remote_auth_accounts(Some(&acc_id), &urls)
            .await;
        assert_eq!(explicit.len(), 1, "explicit account_id still resolves");

        state.clear_git_auth_account_stale(&acc_id).await;
        let restored = state.resolve_remote_auth_accounts(None, &urls).await;
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].1.metadata.id, acc_id);
    }

    #[tokio::test]
    async fn remember_repo_preserves_custom_tab_order_and_appends_new() {
        let tmp = TempDir::new().expect("create temp dir");
        let state = AppState::new(ServerMode::Web, tmp.path().join("data"), "tok".to_string()).await;

        state
            .remember_repo("/repos/a".to_string(), "a".to_string(), Some("main".to_string()))
            .await;
        state
            .remember_repo("/repos/b".to_string(), "b".to_string(), Some("main".to_string()))
            .await;
        state
            .remember_repo("/repos/c".to_string(), "c".to_string(), Some("main".to_string()))
            .await;

        let initial: Vec<String> = state
            .recent_repos
            .lock()
            .await
            .iter()
            .map(|r| r.path.clone())
            .collect();
        assert_eq!(initial, vec!["/repos/a", "/repos/b", "/repos/c"]);

        assert!(state
            .set_repo_alias(
                "/repos/a",
                Some("Alpha".to_string()),
                Some("cyan".to_string())
            )
            .await
            .unwrap());

        state
            .reorder_repos(&[
                "/repos/c".to_string(),
                "/repos/a".to_string(),
                "/repos/b".to_string(),
            ])
            .await;
        let reordered: Vec<String> = state
            .recent_repos
            .lock()
            .await
            .iter()
            .map(|r| r.path.clone())
            .collect();
        assert_eq!(reordered, vec!["/repos/c", "/repos/a", "/repos/b"]);

        // Re-opening / switching back to /repos/a updates branch in place without changing tab order
        state
            .remember_repo(
                "/repos/a".to_string(),
                "a".to_string(),
                Some("feat/dnd".to_string()),
            )
            .await;
        {
            let recent = state.recent_repos.lock().await;
            let paths: Vec<&str> = recent.iter().map(|r| r.path.as_str()).collect();
            assert_eq!(paths, vec!["/repos/c", "/repos/a", "/repos/b"]);
            assert_eq!(recent[1].branch.as_deref(), Some("feat/dnd"));
            assert_eq!(recent[1].alias.as_deref(), Some("Alpha"));
            assert_eq!(recent[1].color.as_deref(), Some("cyan"));
        }
        assert_eq!(
            state.active_repo.lock().await.as_deref(),
            Some("/repos/a")
        );

        // Brand-new repo appends at the right edge next to '+'
        state
            .remember_repo("/repos/d".to_string(), "d".to_string(), Some("main".to_string()))
            .await;
        let appended: Vec<String> = state
            .recent_repos
            .lock()
            .await
            .iter()
            .map(|r| r.path.clone())
            .collect();
        assert_eq!(appended, vec!["/repos/c", "/repos/a", "/repos/b", "/repos/d"]);
    }
}
