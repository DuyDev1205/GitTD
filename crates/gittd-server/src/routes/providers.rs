use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::{Html, IntoResponse, Response};
use axum::Json;
use chrono::Utc;
use gittd_providers::{
    parse_remote_url_with_policy, BitbucketClient, CiCheck, CreatePullRequest, DetectedProvider,
    DeviceCodePollResult, DeviceCodeStart, GitHubClient, GitLabClient, IssueItem, MergeMethod,
    MergePullRequestResult, PkceStart, ProviderAccount, ProviderError, ProviderKind, PullRequest,
    RemoteRepo, SecretToken, SshKeyRecord,
};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::dto::{DeviceCodePollDto, ProviderAccountDto};
use crate::error::ApiError;
use crate::routes::{spawn_external_browser, validate_external_https_url};
use crate::state::{
    format_default_account_label, generate_session_token, parse_git_credential_output,
    provider_host_from_base, run_git_credential_fill_with_timeout,
    run_local_cred_command_with_timeout, AccountTokenLookup, AppState, OAuthSessionRecord,
    PkcePending, StoredAccount,
};

#[derive(Debug, Serialize)]
pub struct AccountsListDto {
    pub accounts: Vec<ProviderAccountDto>,
}

#[derive(Debug, Deserialize)]
pub struct ConnectPatRequest {
    pub kind: ProviderKind,
    pub token: String,
    pub label: Option<String>,
    pub base_url: Option<String>,
    pub username: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GithubDeviceStartRequest {
    pub client_id: String,
    pub base_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GithubDevicePollRequest {
    pub client_id: String,
    pub device_code: String,
    pub base_url: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GitlabPkceStartRequest {
    pub client_id: String,
    pub redirect_uri: String,
    pub base_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GitlabPkceExchangeRequest {
    pub client_id: String,
    pub code: String,
    pub state: String,
    pub redirect_uri: String,
    pub base_url: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RepoSearchQuery {
    pub search: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RepoParamQuery {
    pub repo: String,
}

#[derive(Debug, Deserialize)]
pub struct CiParamQuery {
    pub repo: String,
    #[serde(rename = "ref")]
    pub git_ref: String,
}

#[derive(Debug, Deserialize)]
pub struct CreatePullRequestBody {
    pub repo: String,
    pub title: String,
    pub body: Option<String>,
    pub head: String,
    pub base: String,
    #[serde(default)]
    pub draft: bool,
}

#[derive(Debug, Deserialize)]
pub struct MergePullRequestBody {
    pub repo: String,
    pub number: u64,
    pub method: MergeMethod,
}

#[derive(Debug, Deserialize)]
pub struct UploadSshKeyBody {
    pub title: String,
    pub key: String,
}

#[derive(Debug, Serialize)]
pub struct RemoteReposDto {
    pub repos: Vec<RemoteRepo>,
}

#[derive(Debug, Serialize)]
pub struct PullRequestsDto {
    pub pulls: Vec<PullRequest>,
}

#[derive(Debug, Serialize)]
pub struct IssuesDto {
    pub issues: Vec<IssueItem>,
}

#[derive(Debug, Serialize)]
pub struct CiChecksDto {
    pub checks: Vec<CiCheck>,
}

fn split_owner_repo(repo_full: &str) -> Result<(&str, &str), ApiError> {
    repo_full
        .split_once('/')
        .ok_or_else(|| ApiError::bad_request("repo must be in owner/name format"))
}

async fn save_connected_account(
    state: &AppState,
    metadata: gittd_providers::ProviderAccount,
    label: Option<String>,
    token: String,
) -> ProviderAccountDto {
    let host = provider_host_from_base(&metadata.base_url, metadata.provider);
    let display_label = label
        .filter(|l| !l.trim().is_empty())
        .unwrap_or_else(|| {
            format_default_account_label(metadata.provider, &metadata.username, &host)
        });
    let username_for_git = metadata.username.clone();
    let stored = StoredAccount {
        metadata,
        label: display_label,
        host,
        created_at: Utc::now().to_rfc3339(),
        token: SecretToken::new(token.clone()),
        username_for_git,
    };
    let dto = ProviderAccountDto::from(&stored);
    state.save_token_to_os_store(&dto.id, &token);
    state.try_save_token_to_vault(&dto.id, &token).await;

    {
        let mut accounts = state.accounts.lock().await;
        accounts.retain(|a| a.metadata.id != stored.metadata.id);
        accounts.push(stored);
    }
    state.persist_accounts().await;
    state.record_audit(
        "provider.connect",
        "user",
        &dto.id,
        "success",
        &format!("Connected {} account {}", dto.kind, dto.username),
    );
    dto
}

async fn get_account(state: &AppState, account_id: &str) -> Result<StoredAccount, ApiError> {
    match state.ensure_account_token(account_id).await {
        AccountTokenLookup::Ready(acc) => Ok(*acc),
        AccountTokenLookup::NotFound => Err(ApiError::not_found(format!(
            "provider account '{account_id}' not found"
        ))),
        AccountTokenLookup::Unavailable => Err(ApiError::unauthorized(
            "account token is unavailable; reconnect account",
        )),
    }
}

pub async fn list_accounts_handler(State(state): State<Arc<AppState>>) -> Json<AccountsListDto> {
    let accounts = state.accounts.lock().await;
    let dtos = accounts.iter().map(ProviderAccountDto::from).collect();
    Json(AccountsListDto { accounts: dtos })
}

pub async fn connect_pat_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ConnectPatRequest>,
) -> Result<Json<ProviderAccountDto>, ApiError> {
    let token = req.token.trim().to_string();
    if token.is_empty() {
        return Err(ApiError::bad_request("token is required"));
    }

    let metadata = match req.kind {
        ProviderKind::GitHub => {
            let client = match req
                .base_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(url) => GitHubClient::with_base_url(url, Some(token.clone()))?,
                None => GitHubClient::new(Some(token.clone()))?,
            };
            client.verify_pat().await?
        }
        ProviderKind::GitLab => {
            let client = match req
                .base_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(url) => GitLabClient::with_base_url(url, Some(token.clone()))?,
                None => GitLabClient::new(Some(token.clone()))?,
            };
            client.verify_pat().await?
        }
        ProviderKind::Bitbucket => {
            let client = if let Some(url) = req
                .base_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                BitbucketClient::with_custom_base_and_token(
                    url,
                    req.username.as_deref(),
                    &token,
                    false,
                )?
            } else if let Some(user) = req
                .username
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                BitbucketClient::with_app_password(user, token.clone())?
            } else if let Some((user, app_pw)) = token.split_once(':') {
                BitbucketClient::with_app_password(user, app_pw)?
            } else {
                BitbucketClient::with_bearer_token(token.clone())?
            };
            client.verify_account().await?
        }
    };

    let dto = save_connected_account(&state, metadata, req.label, token).await;
    Ok(Json(dto))
}

pub async fn github_device_start_handler(
    Json(req): Json<GithubDeviceStartRequest>,
) -> Result<Json<DeviceCodeStart>, ApiError> {
    let client = match req
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(url) => GitHubClient::with_base_url(url, None)?,
        None => GitHubClient::new(None)?,
    };
    let res = client
        .start_device_flow(&req.client_id, &["repo", "read:user", "write:public_key"])
        .await?;
    Ok(Json(res))
}

pub async fn github_device_poll_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<GithubDevicePollRequest>,
) -> Result<Json<DeviceCodePollDto>, ApiError> {
    let client = match req
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(url) => GitHubClient::with_base_url(url, None)?,
        None => GitHubClient::new(None)?,
    };
    let poll = client.poll_device_flow(&req.client_id, &req.device_code).await?;
    match poll {
        DeviceCodePollResult::Authorized { access_token, .. } => {
            let authed = match req
                .base_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(url) => GitHubClient::with_base_url(url, Some(access_token.clone()))?,
                None => GitHubClient::new(Some(access_token.clone()))?,
            };
            let metadata = authed.verify_pat().await?;
            let account = save_connected_account(&state, metadata, req.label, access_token).await;
            Ok(Json(DeviceCodePollDto {
                status: "authorized",
                account: Some(account),
                error: None,
            }))
        }
        other => Ok(Json(DeviceCodePollDto::from_non_auth(&other))),
    }
}

pub async fn gitlab_pkce_start_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<GitlabPkceStartRequest>,
) -> Result<Json<PkceStart>, ApiError> {
    let client = match req
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(url) => GitLabClient::with_base_url(url, None)?,
        None => GitLabClient::new(None)?,
    };
    let pkce = client.start_pkce(
        &req.client_id,
        &req.redirect_uri,
        &["api", "read_user", "write_repository"],
    )?;
    state.pkce_states.lock().await.insert(
        pkce.state.clone(),
        PkcePending {
            client_id: req.client_id,
            code_verifier: pkce.code_verifier.clone(),
            redirect_uri: req.redirect_uri,
            base_url: req.base_url,
            session_id: None,
            label: None,
        },
    );
    Ok(Json(pkce))
}

pub async fn gitlab_pkce_exchange_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<GitlabPkceExchangeRequest>,
) -> Result<Json<ProviderAccountDto>, ApiError> {
    let pending = state
        .pkce_states
        .lock()
        .await
        .remove(&req.state)
        .ok_or_else(|| ApiError::bad_request("unknown or expired PKCE state"))?;

    let base_url = req.base_url.as_deref().or(pending.base_url.as_deref());
    let client = match base_url.map(str::trim).filter(|s| !s.is_empty()) {
        Some(url) => GitLabClient::with_base_url(url, None)?,
        None => GitLabClient::new(None)?,
    };
    let tok = client
        .exchange_pkce_code(
            &req.client_id,
            &req.redirect_uri,
            &req.code,
            &pending.code_verifier,
        )
        .await?;

    let authed = match base_url.map(str::trim).filter(|s| !s.is_empty()) {
        Some(url) => GitLabClient::with_oauth_token(url, tok.access_token.clone())?,
        None => GitLabClient::with_oauth_token("https://gitlab.com", tok.access_token.clone())?,
    };
    let metadata = authed.verify_pat().await?;
    let dto = save_connected_account(&state, metadata, req.label, tok.access_token).await;
    Ok(Json(dto))
}

pub async fn disconnect_account_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    {
        let mut accounts = state.accounts.lock().await;
        accounts.retain(|a| a.metadata.id != id);
    }
    {
        let mut vault = state.vault.lock().await;
        if vault.status().unlocked {
            let _ = vault.delete_secret(&format!("provider:{id}"));
        }
    }
    state.delete_token_from_os_store(&id);
    state.persist_accounts().await;
    state.record_audit("provider.disconnect", "user", &id, "success", "Disconnected account");
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn list_repos_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(account_id): AxumPath<String>,
    Query(q): Query<RepoSearchQuery>,
) -> Result<Json<RemoteReposDto>, ApiError> {
    let acc = get_account(&state, &account_id).await?;
    let search = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let repos = match acc.metadata.provider {
        ProviderKind::GitHub => {
            let client =
                GitHubClient::with_base_url(&acc.metadata.base_url, Some(acc.token.expose().to_string()))?;
            if let Some(term) = search {
                client.search_repos(term, 1, 30).await?
            } else {
                client.list_repos(1, 50).await?
            }
        }
        ProviderKind::GitLab => {
            let client = gitlab_client_for(&acc)?;
            client.list_projects(search, 1, 50).await?
        }
        ProviderKind::Bitbucket => {
            let client = bitbucket_client_for(&acc)?;
            client.list_repos(None, 1, 50).await?
        }
    };
    Ok(Json(RemoteReposDto { repos }))
}

pub async fn list_pulls_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(account_id): AxumPath<String>,
    Query(q): Query<RepoParamQuery>,
) -> Result<Json<PullRequestsDto>, ApiError> {
    let acc = get_account(&state, &account_id).await?;
    let pulls = match acc.metadata.provider {
        ProviderKind::GitHub => {
            let (owner, repo) = split_owner_repo(&q.repo)?;
            let client =
                GitHubClient::with_base_url(&acc.metadata.base_url, Some(acc.token.expose().to_string()))?;
            client.list_pull_requests(owner, repo, Some("open")).await?
        }
        ProviderKind::GitLab => {
            let client = gitlab_client_for(&acc)?;
            client.list_merge_requests(&q.repo, Some("opened")).await?
        }
        ProviderKind::Bitbucket => {
            let (owner, repo) = split_owner_repo(&q.repo)?;
            let client = bitbucket_client_for(&acc)?;
            client.list_pull_requests(owner, repo, Some("OPEN")).await?
        }
    };
    Ok(Json(PullRequestsDto { pulls }))
}

pub async fn create_pull_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(account_id): AxumPath<String>,
    Json(req): Json<CreatePullRequestBody>,
) -> Result<Json<PullRequest>, ApiError> {
    let acc = get_account(&state, &account_id).await?;
    let payload = CreatePullRequest {
        title: req.title,
        body: req.body,
        source_branch: req.head,
        target_branch: req.base,
        draft: req.draft,
    };
    let pr = match acc.metadata.provider {
        ProviderKind::GitHub => {
            let (owner, repo) = split_owner_repo(&req.repo)?;
            let client =
                GitHubClient::with_base_url(&acc.metadata.base_url, Some(acc.token.expose().to_string()))?;
            client.create_pull_request(owner, repo, &payload).await?
        }
        ProviderKind::GitLab => {
            let client = gitlab_client_for(&acc)?;
            client.create_merge_request(&req.repo, &payload).await?
        }
        ProviderKind::Bitbucket => {
            let (owner, repo) = split_owner_repo(&req.repo)?;
            let client = bitbucket_client_for(&acc)?;
            client.create_pull_request(owner, repo, &payload).await?
        }
    };
    Ok(Json(pr))
}

pub async fn merge_pull_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(account_id): AxumPath<String>,
    Json(req): Json<MergePullRequestBody>,
) -> Result<Json<MergePullRequestResult>, ApiError> {
    let acc = get_account(&state, &account_id).await?;
    let res = match acc.metadata.provider {
        ProviderKind::GitHub => {
            let (owner, repo) = split_owner_repo(&req.repo)?;
            let client =
                GitHubClient::with_base_url(&acc.metadata.base_url, Some(acc.token.expose().to_string()))?;
            client
                .merge_pull_request(owner, repo, req.number, req.method, None, None)
                .await?
        }
        ProviderKind::GitLab => {
            let client = gitlab_client_for(&acc)?;
            client.merge_merge_request(&req.repo, req.number, req.method).await?
        }
        ProviderKind::Bitbucket => {
            return Err(ApiError::bad_request(
                "Bitbucket merge via API is not supported in this client",
            ));
        }
    };
    Ok(Json(res))
}

pub async fn list_issues_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(account_id): AxumPath<String>,
    Query(q): Query<RepoParamQuery>,
) -> Result<Json<IssuesDto>, ApiError> {
    let acc = get_account(&state, &account_id).await?;
    let issues = match acc.metadata.provider {
        ProviderKind::GitHub => {
            let (owner, repo) = split_owner_repo(&q.repo)?;
            let client =
                GitHubClient::with_base_url(&acc.metadata.base_url, Some(acc.token.expose().to_string()))?;
            client.list_issues(owner, repo, Some("open")).await?
        }
        ProviderKind::GitLab => {
            let client = gitlab_client_for(&acc)?;
            client.list_issues(&q.repo, Some("opened")).await?
        }
        ProviderKind::Bitbucket => Vec::new(),
    };
    Ok(Json(IssuesDto { issues }))
}

pub async fn list_ci_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(account_id): AxumPath<String>,
    Query(q): Query<CiParamQuery>,
) -> Result<Json<CiChecksDto>, ApiError> {
    let acc = get_account(&state, &account_id).await?;
    let checks = match acc.metadata.provider {
        ProviderKind::GitHub => {
            let (owner, repo) = split_owner_repo(&q.repo)?;
            let client =
                GitHubClient::with_base_url(&acc.metadata.base_url, Some(acc.token.expose().to_string()))?;
            client.get_ci_checks(owner, repo, &q.git_ref).await?
        }
        ProviderKind::GitLab => {
            let client = gitlab_client_for(&acc)?;
            client.get_pipelines(&q.repo, Some(&q.git_ref)).await?
        }
        ProviderKind::Bitbucket => Vec::new(),
    };
    Ok(Json(CiChecksDto { checks }))
}

pub async fn upload_ssh_key_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(account_id): AxumPath<String>,
    Json(req): Json<UploadSshKeyBody>,
) -> Result<Json<SshKeyRecord>, ApiError> {
    let acc = get_account(&state, &account_id).await?;
    let rec = match acc.metadata.provider {
        ProviderKind::GitHub => {
            let client =
                GitHubClient::with_base_url(&acc.metadata.base_url, Some(acc.token.expose().to_string()))?;
            client.upload_ssh_key(&req.title, &req.key).await?
        }
        ProviderKind::GitLab => {
            let client = gitlab_client_for(&acc)?;
            client.upload_ssh_key(&req.title, &req.key).await?
        }
        ProviderKind::Bitbucket => {
            let client = bitbucket_client_for(&acc)?;
            client.upload_ssh_key(&acc.metadata.username, &req.title, &req.key).await?
        }
    };
    state.record_audit(
        "provider.ssh_upload",
        "user",
        &req.title,
        "success",
        &format!("Uploaded SSH key to {}", acc.metadata.provider),
    );
    Ok(Json(rec))
}

fn gitlab_client_for(acc: &StoredAccount) -> Result<GitLabClient, ApiError> {
    if acc.metadata.auth_method.starts_with("oauth") {
        Ok(GitLabClient::with_oauth_token(
            &acc.metadata.base_url,
            acc.token.expose().to_string(),
        )?)
    } else {
        Ok(GitLabClient::with_base_url(
            &acc.metadata.base_url,
            Some(acc.token.expose().to_string()),
        )?)
    }
}

async fn build_and_verify_gitlab(
    base_url: Option<&str>,
    token: &str,
    oauth: bool,
) -> Result<ProviderAccount, ProviderError> {
    let client = if oauth {
        let url = base_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://gitlab.com");
        GitLabClient::with_oauth_token(url, token.to_string())?
    } else {
        match base_url.map(str::trim).filter(|s| !s.is_empty()) {
            Some(url) => GitLabClient::with_base_url(url, Some(token.to_string()))?,
            None => GitLabClient::new(Some(token.to_string()))?,
        }
    };
    let mut acc = client.verify_pat().await?;
    if oauth {
        acc.auth_method = "oauth".to_string();
    }
    Ok(acc)
}

fn gitlab_repo_scope_fallback(
    base_url: Option<&str>,
    host: &str,
    username_hint: Option<&str>,
) -> ProviderAccount {
    let resolved_base = base_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_end_matches('/').to_string())
        .unwrap_or_else(|| "https://gitlab.com".to_string());
    let clean_user = username_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("oauth2")
        .to_string();
    ProviderAccount {
        id: format!(
            "gitlab:{}:{}",
            host.to_ascii_lowercase(),
            clean_user.to_ascii_lowercase()
        ),
        provider: ProviderKind::GitLab,
        username: clean_user,
        display_name: None,
        email: None,
        avatar_url: None,
        base_url: resolved_base,
        auth_method: "oauth".to_string(),
        scopes: vec!["read_repository".to_string(), "write_repository".to_string()],
    }
}

async fn verify_gitlab_token(
    base_url: Option<&str>,
    host: &str,
    token: &str,
    username_hint: Option<&str>,
    prefer_oauth: bool,
) -> Result<ProviderAccount, ProviderError> {
    if prefer_oauth {
        match build_and_verify_gitlab(base_url, token, true).await {
            Ok(acc) => Ok(acc),
            Err(ProviderError::Forbidden(_)) => {
                Ok(gitlab_repo_scope_fallback(base_url, host, username_hint))
            }
            Err(ProviderError::Unauthorized(_)) => {
                build_and_verify_gitlab(base_url, token, false).await
            }
            Err(err) => Err(err),
        }
    } else {
        match build_and_verify_gitlab(base_url, token, false).await {
            Ok(acc) => Ok(acc),
            Err(ProviderError::Unauthorized(_) | ProviderError::Forbidden(_)) => {
                match build_and_verify_gitlab(base_url, token, true).await {
                    Ok(acc) => Ok(acc),
                    Err(ProviderError::Forbidden(_)) => {
                        Ok(gitlab_repo_scope_fallback(base_url, host, username_hint))
                    }
                    Err(err) => Err(err),
                }
            }
            Err(err) => Err(err),
        }
    }
}

async fn verify_provider_token(
    kind: ProviderKind,
    base_url: Option<&str>,
    host: &str,
    token: &str,
    username_hint: Option<&str>,
    prefer_oauth: bool,
) -> Result<ProviderAccount, ProviderError> {
    match kind {
        ProviderKind::GitHub => {
            let client = match base_url.map(str::trim).filter(|s| !s.is_empty()) {
                Some(url) => GitHubClient::with_base_url(url, Some(token.to_string()))?,
                None => GitHubClient::new(Some(token.to_string()))?,
            };
            let mut acc = client.verify_pat().await?;
            if prefer_oauth {
                acc.auth_method = "oauth".to_string();
            }
            Ok(acc)
        }
        ProviderKind::GitLab => {
            verify_gitlab_token(base_url, host, token, username_hint, prefer_oauth).await
        }
        ProviderKind::Bitbucket => {
            let clean_user = username_hint
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .filter(|u| !matches!(*u, "x-token-auth" | "oauth2"));

            let bearer_first = prefer_oauth || clean_user.is_none();
            if bearer_first {
                let bearer_client = if let Some(url) = base_url.map(str::trim).filter(|s| !s.is_empty())
                {
                    BitbucketClient::with_custom_base_and_token(url, None, token, false)?
                } else {
                    BitbucketClient::with_bearer_token(token.to_string())?
                };
                match bearer_client.verify_account().await {
                    Ok(mut acc) => {
                        if prefer_oauth {
                            acc.auth_method = "oauth".to_string();
                        }
                        Ok(acc)
                    }
                    Err(ProviderError::Unauthorized(_)) if clean_user.is_some() => {
                        let user = clean_user.unwrap_or_default();
                        let app_client =
                            if let Some(url) = base_url.map(str::trim).filter(|s| !s.is_empty()) {
                                BitbucketClient::with_custom_base_and_token(
                                    url,
                                    Some(user),
                                    token,
                                    false,
                                )?
                            } else {
                                BitbucketClient::with_app_password(user, token.to_string())?
                            };
                        app_client.verify_account().await
                    }
                    Err(err) => Err(err),
                }
            } else {
                let user = clean_user.unwrap_or_default();
                let app_client = if let Some(url) = base_url.map(str::trim).filter(|s| !s.is_empty()) {
                    BitbucketClient::with_custom_base_and_token(url, Some(user), token, false)?
                } else {
                    BitbucketClient::with_app_password(user, token.to_string())?
                };
                match app_client.verify_account().await {
                    Ok(acc) => Ok(acc),
                    Err(ProviderError::Unauthorized(_)) => {
                        let bearer_client =
                            if let Some(url) = base_url.map(str::trim).filter(|s| !s.is_empty()) {
                                BitbucketClient::with_custom_base_and_token(url, None, token, false)?
                            } else {
                                BitbucketClient::with_bearer_token(token.to_string())?
                            };
                        bearer_client.verify_account().await
                    }
                    Err(err) => Err(err),
                }
            }
        }
    }
}

fn bitbucket_client_for(acc: &StoredAccount) -> Result<BitbucketClient, ApiError> {
    let tok = acc.token.expose();
    if let Some((user, pw)) = tok.split_once(':') {
        Ok(BitbucketClient::with_app_password(user, pw)?)
    } else {
        Ok(BitbucketClient::with_bearer_token(tok.to_string())?)
    }
}

#[derive(Debug, Deserialize)]
pub struct ImportLocalProviderRequest {
    pub kind: ProviderKind,
    pub base_url: Option<String>,
    pub label: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ImportLocalProviderResponse {
    pub account: ProviderAccountDto,
    pub source: &'static str,
}

#[derive(Debug, Deserialize)]
pub struct HostStatusQuery {
    pub repo: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ActiveRepoHostDto {
    pub host: String,
    pub provider: Option<ProviderKind>,
    pub remote_name: String,
}

#[derive(Debug, Serialize)]
pub struct CliAvailableDto {
    pub gh: bool,
    pub glab: bool,
    pub git_credential: bool,
}

#[derive(Debug, Serialize)]
pub struct ProviderHostStatusDto {
    pub active_repo_hosts: Vec<ActiveRepoHostDto>,
    pub cli_available: CliAvailableDto,
}

fn resolve_target_host_and_base(
    kind: ProviderKind,
    raw_base_url: Option<&str>,
) -> Result<(String, Option<String>), ApiError> {
    let cleaned_base = raw_base_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    if let Some(ref base) = cleaned_base {
        let parsed = url::Url::parse(base)
            .map_err(|_| ApiError::bad_request("invalid provider base_url"))?;
        if parsed.scheme() != "https" {
            return Err(ApiError::bad_request("provider base_url must use https://"));
        }
        let raw_host = parsed
            .host_str()
            .filter(|h| {
                !h.is_empty()
                    && !h.starts_with('-')
                    && !h.chars().any(|c| c.is_whitespace() || c.is_control())
            })
            .ok_or_else(|| ApiError::bad_request("invalid host in provider base_url"))?;
        let host = crate::state::normalize_provider_host(raw_host, kind);
        if crate::state::is_default_provider_host(kind, &host) {
            Ok((host, None))
        } else {
            Ok((host, cleaned_base))
        }
    } else {
        let default_host = match kind {
            ProviderKind::GitHub => "github.com",
            ProviderKind::GitLab => "gitlab.com",
            ProviderKind::Bitbucket => "bitbucket.org",
        };
        Ok((default_host.to_string(), None))
    }
}

async fn run_local_cred_command(program: &str, args: &[&str]) -> Option<String> {
    run_local_cred_command_with_timeout(program, args, 5).await
}

async fn run_git_credential_fill(host: &str) -> Option<(Option<String>, String)> {
    run_git_credential_fill_with_timeout(host, 5).await
}

async fn check_cli_available(program: &str, args: &[&str]) -> bool {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::hide_tokio_console_window(&mut cmd);

    matches!(
        tokio::time::timeout(Duration::from_secs(2), cmd.status()).await,
        Ok(Ok(status)) if status.success()
    )
}

pub async fn import_local_provider_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ImportLocalProviderRequest>,
) -> Result<Json<ImportLocalProviderResponse>, ApiError> {
    let (host, base_url) = resolve_target_host_and_base(req.kind, req.base_url.as_deref())?;

    let mut found_username: Option<String> = None;
    let mut found_token: Option<String> = None;
    let mut source: &'static str = "git-credential-manager";

    match req.kind {
        ProviderKind::GitHub => {
            if let Some(tok) = run_local_cred_command("gh", &["auth", "token", "--hostname", &host]).await {
                found_token = Some(tok);
                source = "gh-cli";
            } else if let Some((u, pw)) = run_git_credential_fill(&host).await {
                found_username = u;
                found_token = Some(pw);
                source = "git-credential-manager";
            }
        }
        ProviderKind::GitLab => {
            if let Some(tok) = run_local_cred_command("glab", &["config", "get", "token", "--host", &host]).await {
                found_token = Some(tok);
                source = "glab-cli";
            } else if let Some((u, pw)) = run_git_credential_fill(&host).await {
                found_username = u;
                found_token = Some(pw);
                source = "git-credential-manager";
            }
        }
        ProviderKind::Bitbucket => {
            if let Some((u, pw)) = run_git_credential_fill(&host).await {
                found_username = u;
                found_token = Some(pw);
                source = "git-credential-manager";
            }
        }
    }

    let token = found_token.ok_or_else(|| {
        ApiError::not_found(format!(
            "No local {host} credential found in CLI or Git Credential Manager. Use the 1-click browser token button to connect."
        ))
    })?;

    let prefer_oauth = found_username.as_deref() == Some("oauth2")
        || found_username.as_deref() == Some("x-token-auth")
        || (!token.starts_with("glpat-") && source == "git-credential-manager");

    let auth_result = verify_provider_token(
        req.kind,
        base_url.as_deref(),
        &host,
        &token,
        found_username.as_deref(),
        prefer_oauth,
    )
    .await;

    let metadata = auth_result.map_err(|err| {
        ApiError::bad_request(format!(
            "Found local {host} credential via {source}, but the API rejected it ({err}). Use the 1-click browser token button instead."
        ))
    })?;

    let account = save_connected_account(&state, metadata, req.label, token).await;
    Ok(Json(ImportLocalProviderResponse { account, source }))
}

pub async fn host_status_handler(
    Query(q): Query<HostStatusQuery>,
) -> Json<ProviderHostStatusDto> {
    let repo_arg = q
        .repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let active_fut = async move {
        let mut hosts = Vec::new();
        if let Some(repo_str) = repo_arg {
            if let Ok(refs) = gittd_core::get_refs(Path::new(&repo_str)).await {
                for r in refs.remotes {
                    if let Ok(parsed) = parse_remote_url_with_policy(&r.fetch_url, true) {
                        let provider = match parsed.provider {
                            DetectedProvider::GitHub => Some(ProviderKind::GitHub),
                            DetectedProvider::GitLab => Some(ProviderKind::GitLab),
                            DetectedProvider::Bitbucket => Some(ProviderKind::Bitbucket),
                            DetectedProvider::Generic => None,
                        };
                        let host_lower = parsed.host.to_ascii_lowercase();
                        if !hosts.iter().any(|h: &ActiveRepoHostDto| {
                            h.host == host_lower && h.remote_name == r.name
                        }) {
                            hosts.push(ActiveRepoHostDto {
                                host: host_lower,
                                provider,
                                remote_name: r.name,
                            });
                        }
                    }
                }
            }
        }
        hosts
    };

    let (active_repo_hosts, gh, glab, git_credential) = tokio::join!(
        active_fut,
        check_cli_available("gh", &["--version"]),
        check_cli_available("glab", &["--version"]),
        check_cli_available("git", &["--version"]),
    );

    Json(ProviderHostStatusDto {
        active_repo_hosts,
        cli_available: CliAvailableDto {
            gh,
            glab,
            git_credential,
        },
    })
}

#[derive(Debug, Deserialize)]
pub struct OAuthBrowserLoginRequest {
    pub kind: ProviderKind,
    pub base_url: Option<String>,
    pub label: Option<String>,
    pub client_id: Option<String>,
    #[serde(default)]
    pub force_reauth: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct OAuthSessionStatusDto {
    pub session_id: String,
    pub kind: ProviderKind,
    pub status: String,
    pub mode: String,
    pub message: String,
    pub authorize_url: Option<String>,
    pub account: Option<ProviderAccountDto>,
    pub error: Option<String>,
}

impl OAuthSessionRecord {
    pub fn to_dto(&self) -> OAuthSessionStatusDto {
        OAuthSessionStatusDto {
            session_id: self.session_id.clone(),
            kind: self.kind,
            status: self.status.clone(),
            mode: self.mode.clone(),
            message: self.message.clone(),
            authorize_url: self.authorize_url.clone(),
            account: self.account.clone(),
            error: self.error.clone(),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct OAuthCallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

pub(crate) fn gcm_auth_mode_env(kind: ProviderKind) -> (&'static str, &'static str) {
    match kind {
        ProviderKind::GitHub => ("GCM_GITHUB_AUTHMODES", "browser"),
        ProviderKind::GitLab => ("GCM_GITLAB_AUTHMODES", "browser"),
        ProviderKind::Bitbucket => ("GCM_BITBUCKET_AUTHMODES", "oauth"),
    }
}

pub(crate) fn gcm_browser_oauth_env(kind: ProviderKind) -> Vec<(&'static str, &'static str)> {
    let provider_id = match kind {
        ProviderKind::GitHub => "github",
        ProviderKind::GitLab => "gitlab",
        ProviderKind::Bitbucket => "bitbucket",
    };
    vec![
        gcm_auth_mode_env(kind),
        ("GCM_PROVIDER", provider_id),
        ("GCM_INTERACTIVE", "always"),
        ("GCM_GUI_PROMPT", "false"),
        ("GIT_TERMINAL_PROMPT", "1"),
    ]
}

async fn run_git_credential_reject(host: &str) {
    let mut cmd = tokio::process::Command::new("git");
    cmd.args(["credential", "reject"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::hide_tokio_console_window(&mut cmd);

    if let Ok(mut child) = cmd.spawn() {
        if let Some(mut stdin) = child.stdin.take() {
            let payload = format!("protocol=https\nhost={host}\n\n");
            let _ = stdin.write_all(payload.as_bytes()).await;
            drop(stdin);
        }
        let _ = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
    }
}

async fn run_git_credential_browser_oauth(
    kind: ProviderKind,
    host: &str,
) -> Result<(Option<String>, String), String> {
    let mut cmd = tokio::process::Command::new("git");
    cmd.args(["credential", "fill"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in gcm_browser_oauth_env(kind) {
        cmd.env(k, v);
    }
    crate::hide_tokio_console_window(&mut cmd);

    let mut child = cmd.spawn().map_err(|err| {
        format!("Failed to launch Git Credential Manager (`git credential fill`): {err}")
    })?;

    if let Some(mut stdin) = child.stdin.take() {
        let payload = format!("protocol=https\nhost={host}\n\n");
        let _ = stdin.write_all(payload.as_bytes()).await;
        drop(stdin);
    }

    let out = match tokio::time::timeout(Duration::from_secs(180), child.wait_with_output()).await {
        Ok(Ok(o)) => o,
        Ok(Err(err)) => {
            return Err(format!("Git Credential Manager process failed: {err}"));
        }
        Err(_) => {
            return Err("Browser sign-in timed out after 180 seconds.".to_string());
        }
    };

    if !out.status.success() {
        let stderr_line = String::from_utf8_lossy(&out.stderr)
            .lines()
            .find(|l| !l.trim().is_empty())
            .map(|l| l.trim().to_string());
        return Err(match stderr_line {
            Some(detail) => format!(
                "Browser OAuth sign-in did not complete for {host} ({detail}). You can retry or paste a Personal Access Token."
            ),
            None => format!(
                "Browser OAuth sign-in was cancelled or unavailable for {host}. Install/update Git for Windows (with Git Credential Manager) or paste a Personal Access Token."
            ),
        });
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let (username, password) = parse_git_credential_output(&stdout);
    match password {
        Some(pw) => Ok((username, pw)),
        None => Err(format!(
            "Git Credential Manager completed for {host}, but no access token was returned. Try signing in again or paste a Personal Access Token."
        )),
    }
}

async fn update_oauth_session(
    state: &AppState,
    session_id: &str,
    status: &str,
    message: String,
    account: Option<ProviderAccountDto>,
    error: Option<String>,
) {
    let mut sessions = state.oauth_sessions.lock().await;
    if let Some(rec) = sessions.get_mut(session_id) {
        if rec.status == "cancelled" {
            return;
        }
        rec.status = status.to_string();
        rec.message = message;
        rec.account = account;
        rec.error = error;
        rec.abort_handle = None;
    }
}

pub async fn oauth_browser_login_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<OAuthBrowserLoginRequest>,
) -> Result<Json<OAuthSessionStatusDto>, ApiError> {
    let (host, base_url) = resolve_target_host_and_base(req.kind, req.base_url.as_deref())?;
    let session_id = generate_session_token();

    if req.kind == ProviderKind::GitLab {
        let effective_client_id = req
            .client_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                std::env::var("GITTD_GITLAB_CLIENT_ID")
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            });
        let port = state.server_port.load(Ordering::Relaxed);

        if let Some(client_id) = effective_client_id.filter(|_| port != 0) {
            let redirect_uri = format!("http://127.0.0.1:{port}/oauth/callback");
            let client = match base_url.as_deref() {
                Some(url) => GitLabClient::with_base_url(url, None)?,
                None => GitLabClient::new(None)?,
            };
            let pkce = client.start_pkce(
                &client_id,
                &redirect_uri,
                &["api", "read_user", "write_repository"],
            )?;
            let validated_url = validate_external_https_url(&pkce.authorize_url)?;

            state.pkce_states.lock().await.insert(
                pkce.state.clone(),
                PkcePending {
                    client_id,
                    code_verifier: pkce.code_verifier.clone(),
                    redirect_uri,
                    base_url: base_url.clone(),
                    session_id: Some(session_id.clone()),
                    label: req.label.clone(),
                },
            );

            let mut message = format!("Opened browser to authorize {host}...");
            if spawn_external_browser(&validated_url).is_err() {
                message = format!(
                    "Open the authorization link in your browser to connect {host}."
                );
            }

            let record = OAuthSessionRecord {
                session_id: session_id.clone(),
                kind: req.kind,
                status: "pending".to_string(),
                mode: "pkce_loopback".to_string(),
                message,
                authorize_url: Some(validated_url),
                account: None,
                error: None,
                abort_handle: None,
            };
            let dto = record.to_dto();
            state
                .oauth_sessions
                .lock()
                .await
                .insert(session_id, record);
            return Ok(Json(dto));
        }
    }

    let initial = OAuthSessionRecord {
        session_id: session_id.clone(),
        kind: req.kind,
        status: "pending".to_string(),
        mode: "gcm_browser".to_string(),
        message: format!("Opening browser sign-in for {host}..."),
        authorize_url: None,
        account: None,
        error: None,
        abort_handle: None,
    };
    let dto = initial.to_dto();
    state
        .oauth_sessions
        .lock()
        .await
        .insert(session_id.clone(), initial);

    let state_bg = Arc::clone(&state);
    let session_bg = session_id.clone();
    let label_bg = req.label.clone();
    let kind_bg = req.kind;
    let force_reauth = req.force_reauth;

    let handle = tokio::spawn(async move {
        if force_reauth {
            run_git_credential_reject(&host).await;
        } else {
            let cli_token = match kind_bg {
                ProviderKind::GitHub => {
                    run_local_cred_command("gh", &["auth", "token", "--hostname", &host]).await
                }
                ProviderKind::GitLab => {
                    run_local_cred_command("glab", &["config", "get", "token", "--host", &host])
                        .await
                }
                ProviderKind::Bitbucket => None,
            };
            if let Some(tok) = cli_token {
                if let Ok(metadata) = verify_provider_token(
                    kind_bg,
                    base_url.as_deref(),
                    &host,
                    &tok,
                    None,
                    false,
                )
                .await
                {
                    let acc = save_connected_account(&state_bg, metadata, label_bg.clone(), tok).await;
                    let msg = format!("Connected {} ({})", acc.username, host);
                    update_oauth_session(&state_bg, &session_bg, "authorized", msg, Some(acc), None)
                        .await;
                    return;
                }
            }
        }

        match run_git_credential_browser_oauth(kind_bg, &host).await {
            Ok((username, token)) => {
                match verify_provider_token(
                    kind_bg,
                    base_url.as_deref(),
                    &host,
                    &token,
                    username.as_deref(),
                    true,
                )
                .await
                {
                    Ok(metadata) => {
                        let acc = save_connected_account(&state_bg, metadata, label_bg, token).await;
                        let msg = format!("Connected {} ({})", acc.username, host);
                        update_oauth_session(
                            &state_bg,
                            &session_bg,
                            "authorized",
                            msg,
                            Some(acc),
                            None,
                        )
                        .await;
                    }
                    Err(err) => {
                        let msg = format!(
                            "Browser sign-in returned a credential for {host}, but API verification failed ({err})."
                        );
                        update_oauth_session(
                            &state_bg,
                            &session_bg,
                            "error",
                            msg.clone(),
                            None,
                            Some(msg),
                        )
                        .await;
                    }
                }
            }
            Err(err_msg) => {
                update_oauth_session(
                    &state_bg,
                    &session_bg,
                    "error",
                    err_msg.clone(),
                    None,
                    Some(err_msg),
                )
                .await;
            }
        }
    });

    if let Some(rec) = state.oauth_sessions.lock().await.get_mut(&session_id) {
        if rec.status == "pending" {
            rec.abort_handle = Some(handle.abort_handle());
        } else {
            handle.abort();
        }
    }

    Ok(Json(dto))
}

pub async fn oauth_status_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(session_id): AxumPath<String>,
) -> Result<Json<OAuthSessionStatusDto>, ApiError> {
    let sessions = state.oauth_sessions.lock().await;
    let rec = sessions
        .get(&session_id)
        .ok_or_else(|| ApiError::not_found(format!("OAuth session '{session_id}' not found")))?;
    Ok(Json(rec.to_dto()))
}

pub async fn oauth_cancel_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(session_id): AxumPath<String>,
) -> Result<Json<OAuthSessionStatusDto>, ApiError> {
    let mut sessions = state.oauth_sessions.lock().await;
    let rec = sessions
        .get_mut(&session_id)
        .ok_or_else(|| ApiError::not_found(format!("OAuth session '{session_id}' not found")))?;
    if let Some(handle) = rec.abort_handle.take() {
        handle.abort();
    }
    if rec.status == "pending" {
        rec.status = "cancelled".to_string();
        rec.message = "Browser sign-in cancelled.".to_string();
        rec.error = Some("Cancelled by user".to_string());
    }
    Ok(Json(rec.to_dto()))
}

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn oauth_callback_html(success: bool, title: &str, detail: &str) -> String {
    let accent = if success { "#23c48e" } else { "#f15b6c" };
    let badge = if success { "CONNECTED" } else { "ERROR" };
    let safe_title = escape_html(title);
    let safe_detail = escape_html(detail);
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{safe_title} - Git TD</title>
<style>
  :root {{ color-scheme: dark; }}
  body {{
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #0b0e14;
    color: #e6edf3;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }}
  .card {{
    max-width: 440px;
    padding: 28px 32px;
    border-radius: 14px;
    background: #141923;
    border: 1px solid #263042;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
  }}
  .badge {{
    display: inline-block;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    padding: 4px 10px;
    border-radius: 999px;
    color: #0b0e14;
    background: {accent};
    margin-bottom: 14px;
  }}
  h1 {{ margin: 0 0 10px; font-size: 20px; font-weight: 600; }}
  p {{ margin: 0; line-height: 1.55; color: #9fb0c7; font-size: 14px; }}
</style>
</head>
<body>
  <main class="card">
    <span class="badge">{badge}</span>
    <h1>{safe_title}</h1>
    <p>{safe_detail}</p>
  </main>
</body>
</html>"#
    )
}

pub async fn oauth_callback_handler(
    State(state): State<Arc<AppState>>,
    Query(q): Query<OAuthCallbackQuery>,
) -> Response {
    let Some(oauth_state) = q.state.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Html(oauth_callback_html(
                false,
                "Invalid OAuth Callback",
                "Missing OAuth state parameter. Return to Git TD and start sign-in again.",
            )),
        )
            .into_response();
    };

    let Some(pending) = state.pkce_states.lock().await.remove(oauth_state) else {
        return (
            StatusCode::BAD_REQUEST,
            Html(oauth_callback_html(
                false,
                "Invalid or Expired OAuth State",
                "This OAuth sign-in state has already been used or expired. Return to Git TD and try again.",
            )),
        )
            .into_response();
    };

    if let Some(err_code) = q.error.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let detail = q
            .error_description
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|d| format!("{err_code}: {d}"))
            .unwrap_or_else(|| err_code.to_string());
        if let Some(sid) = pending.session_id.as_deref() {
            update_oauth_session(
                &state,
                sid,
                "error",
                detail.clone(),
                None,
                Some(detail.clone()),
            )
            .await;
        }
        return (
            StatusCode::BAD_REQUEST,
            Html(oauth_callback_html(false, "Sign-In Not Completed", &detail)),
        )
            .into_response();
    }

    let Some(code) = q.code.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        let msg = "Authorization callback did not include an authorization code.";
        if let Some(sid) = pending.session_id.as_deref() {
            update_oauth_session(
                &state,
                sid,
                "error",
                msg.to_string(),
                None,
                Some(msg.to_string()),
            )
            .await;
        }
        return (
            StatusCode::BAD_REQUEST,
            Html(oauth_callback_html(false, "Missing Authorization Code", msg)),
        )
            .into_response();
    };

    let base_url = pending.base_url.as_deref();
    let client = match base_url.map(str::trim).filter(|s| !s.is_empty()) {
        Some(url) => match GitLabClient::with_base_url(url, None) {
            Ok(c) => c,
            Err(err) => {
                let msg = err.to_string();
                if let Some(sid) = pending.session_id.as_deref() {
                    update_oauth_session(&state, sid, "error", msg.clone(), None, Some(msg.clone()))
                        .await;
                }
                return (
                    StatusCode::BAD_REQUEST,
                    Html(oauth_callback_html(false, "Provider Error", &msg)),
                )
                    .into_response();
            }
        },
        None => match GitLabClient::new(None) {
            Ok(c) => c,
            Err(err) => {
                let msg = err.to_string();
                if let Some(sid) = pending.session_id.as_deref() {
                    update_oauth_session(&state, sid, "error", msg.clone(), None, Some(msg.clone()))
                        .await;
                }
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Html(oauth_callback_html(false, "Provider Error", &msg)),
                )
                    .into_response();
            }
        },
    };

    let tok = match client
        .exchange_pkce_code(
            &pending.client_id,
            &pending.redirect_uri,
            code,
            &pending.code_verifier,
        )
        .await
    {
        Ok(tok) => tok,
        Err(err) => {
            let msg = format!("Failed to exchange authorization code: {err}");
            if let Some(sid) = pending.session_id.as_deref() {
                update_oauth_session(&state, sid, "error", msg.clone(), None, Some(msg.clone()))
                    .await;
            }
            return (
                StatusCode::BAD_GATEWAY,
                Html(oauth_callback_html(false, "Token Exchange Failed", &msg)),
            )
                .into_response();
        }
    };

    let host = provider_host_from_base(
        base_url.unwrap_or("https://gitlab.com"),
        ProviderKind::GitLab,
    );
    let metadata = match verify_gitlab_token(base_url, &host, &tok.access_token, None, true).await {
        Ok(mut acc) => {
            acc.auth_method = "oauth_pkce".to_string();
            acc
        }
        Err(err) => {
            let msg = format!("Token received, but profile verification failed: {err}");
            if let Some(sid) = pending.session_id.as_deref() {
                update_oauth_session(&state, sid, "error", msg.clone(), None, Some(msg.clone()))
                    .await;
            }
            return (
                StatusCode::BAD_GATEWAY,
                Html(oauth_callback_html(false, "Verification Failed", &msg)),
            )
                .into_response();
        }
    };

    let account = save_connected_account(&state, metadata, pending.label, tok.access_token).await;
    if let Some(sid) = pending.session_id.as_deref() {
        let msg = format!("Connected {} ({})", account.username, host);
        update_oauth_session(&state, sid, "authorized", msg, Some(account.clone()), None).await;
    }

    (
        StatusCode::OK,
        Html(oauth_callback_html(
            true,
            "Connected to Git TD",
            "Authorization succeeded. You can close this browser tab and return to Git TD.",
        )),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_git_credential_output_extracts_user_and_password() {
        let raw = "protocol=https\nhost=gitlab.com\nusername=oauth2\npassword=glpat-test-123\n";
        let (u, p) = parse_git_credential_output(raw);
        assert_eq!(u.as_deref(), Some("oauth2"));
        assert_eq!(p.as_deref(), Some("glpat-test-123"));
    }

    #[test]
    fn gcm_auth_mode_env_matches_official_gcm_vars() {
        assert_eq!(
            gcm_auth_mode_env(ProviderKind::GitHub),
            ("GCM_GITHUB_AUTHMODES", "browser")
        );
        assert_eq!(
            gcm_auth_mode_env(ProviderKind::GitLab),
            ("GCM_GITLAB_AUTHMODES", "browser")
        );
        assert_eq!(
            gcm_auth_mode_env(ProviderKind::Bitbucket),
            ("GCM_BITBUCKET_AUTHMODES", "oauth")
        );
    }

    #[test]
    fn gitlab_client_for_uses_bearer_for_oauth_and_pat_otherwise() {
        let make_account = |auth_method: &str| StoredAccount {
            metadata: ProviderAccount {
                id: "gitlab:gitlab.com:alice".to_string(),
                provider: ProviderKind::GitLab,
                username: "alice".to_string(),
                display_name: None,
                email: None,
                avatar_url: None,
                base_url: "https://gitlab.com".to_string(),
                auth_method: auth_method.to_string(),
                scopes: vec![],
            },
            label: "alice (gitlab.com)".to_string(),
            host: "gitlab.com".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            token: SecretToken::new("tok-secret-123"),
            username_for_git: "alice".to_string(),
        };

        let oauth_client = gitlab_client_for(&make_account("oauth")).unwrap();
        assert!(format!("{oauth_client:?}").contains("Bearer"));

        let pkce_client = gitlab_client_for(&make_account("oauth_pkce")).unwrap();
        assert!(format!("{pkce_client:?}").contains("Bearer"));

        let pat_client = gitlab_client_for(&make_account("pat")).unwrap();
        assert!(format!("{pat_client:?}").contains("Pat"));
    }

    #[test]
    fn provider_host_and_default_account_labels_are_normalized() {
        assert_eq!(
            provider_host_from_base("https://api.github.com", ProviderKind::GitHub),
            "github.com"
        );
        assert_eq!(
            provider_host_from_base("https://api.bitbucket.org/2.0", ProviderKind::Bitbucket),
            "bitbucket.org"
        );
        assert_eq!(
            format_default_account_label(ProviderKind::GitHub, "DuyDev1205", "api.github.com"),
            "GitHub · @DuyDev1205"
        );
        assert_eq!(
            format_default_account_label(ProviderKind::GitLab, "oauth2", "gitlab.com"),
            "GitLab · gitlab.com"
        );
        assert_eq!(
            format_default_account_label(ProviderKind::GitLab, "alice", "git.example.com"),
            "GitLab · @alice (git.example.com)"
        );
        assert_eq!(
            crate::state::normalize_legacy_account_label(
                "DuyDev1205 (api.github.com)",
                ProviderKind::GitHub,
                "DuyDev1205",
                "github.com"
            ),
            "GitHub · @DuyDev1205"
        );
        assert_eq!(
            crate::state::normalize_legacy_account_label(
                "oauth2 (gitlab.com)",
                ProviderKind::GitLab,
                "oauth2",
                "gitlab.com"
            ),
            "GitLab · gitlab.com"
        );
        assert_eq!(
            crate::state::normalize_legacy_account_label(
                "Work GitHub",
                ProviderKind::GitHub,
                "DuyDev1205",
                "github.com"
            ),
            "Work GitHub"
        );
    }

    #[test]
    fn resolve_target_host_and_base_strips_default_cloud_api_hosts() {
        assert_eq!(
            resolve_target_host_and_base(ProviderKind::GitHub, Some("https://api.github.com"))
                .unwrap(),
            ("github.com".to_string(), None)
        );
        assert_eq!(
            resolve_target_host_and_base(
                ProviderKind::Bitbucket,
                Some("https://api.bitbucket.org")
            )
            .unwrap(),
            ("bitbucket.org".to_string(), None)
        );
        assert_eq!(
            resolve_target_host_and_base(ProviderKind::GitLab, Some("https://gitlab.com")).unwrap(),
            ("gitlab.com".to_string(), None)
        );
        assert_eq!(
            resolve_target_host_and_base(
                ProviderKind::GitLab,
                Some("https://gitlab.company.com")
            )
            .unwrap(),
            (
                "gitlab.company.com".to_string(),
                Some("https://gitlab.company.com".to_string())
            )
        );
    }

    #[test]
    fn gcm_browser_oauth_env_forces_direct_browser_without_gui_dialog() {
        let gl_env = gcm_browser_oauth_env(ProviderKind::GitLab);
        assert!(gl_env.contains(&("GCM_GUI_PROMPT", "false")));
        assert!(gl_env.contains(&("GIT_TERMINAL_PROMPT", "1")));
        assert!(gl_env.contains(&("GCM_GITLAB_AUTHMODES", "browser")));
        assert!(gl_env.contains(&("GCM_PROVIDER", "gitlab")));

        let gh_env = gcm_browser_oauth_env(ProviderKind::GitHub);
        assert!(gh_env.contains(&("GCM_GUI_PROMPT", "false")));
        assert!(gh_env.contains(&("GIT_TERMINAL_PROMPT", "1")));
        assert!(gh_env.contains(&("GCM_GITHUB_AUTHMODES", "browser")));
        assert!(gh_env.contains(&("GCM_PROVIDER", "github")));

        let bb_env = gcm_browser_oauth_env(ProviderKind::Bitbucket);
        assert!(bb_env.contains(&("GCM_BITBUCKET_AUTHMODES", "oauth")));
        assert!(bb_env.contains(&("GCM_PROVIDER", "bitbucket")));
    }
}
