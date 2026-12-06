use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path as AxumPath, Query, State};
use axum::Json;
use chrono::Utc;
use gittd_providers::{
    parse_remote_url_with_policy, BitbucketClient, CiCheck, CreatePullRequest, DetectedProvider,
    DeviceCodePollResult, DeviceCodeStart, GitHubClient, GitLabClient, IssueItem, MergeMethod,
    MergePullRequestResult, PkceStart, ProviderKind, PullRequest, RemoteRepo, SecretToken,
    SshKeyRecord,
};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::dto::{DeviceCodePollDto, ProviderAccountDto};
use crate::error::ApiError;
use crate::state::{provider_host_from_base, AppState, PkcePending, StoredAccount};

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
        .unwrap_or_else(|| format!("{} ({})", metadata.username, host));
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
    let accounts = state.accounts.lock().await;
    let acc = accounts
        .iter()
        .find(|a| a.metadata.id == account_id)
        .cloned()
        .ok_or_else(|| ApiError::not_found(format!("provider account '{account_id}' not found")))?;
    if acc.token.expose().is_empty() {
        return Err(ApiError::unauthorized(
            "account token is locked in vault or unavailable; unlock vault or reconnect account",
        ));
    }
    Ok(acc)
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
    if acc.metadata.auth_method == "oauth_pkce" {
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
        let host = parsed
            .host_str()
            .filter(|h| {
                !h.is_empty()
                    && !h.starts_with('-')
                    && !h.chars().any(|c| c.is_whitespace() || c.is_control())
            })
            .ok_or_else(|| ApiError::bad_request("invalid host in provider base_url"))?
            .to_string();
        Ok((host, cleaned_base))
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
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::hide_tokio_console_window(&mut cmd);

    let out = tokio::time::timeout(Duration::from_secs(5), cmd.output())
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

async fn run_git_credential_fill(host: &str) -> Option<(Option<String>, String)> {
    let mut cmd = tokio::process::Command::new("git");
    cmd.args(["credential", "fill"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::hide_tokio_console_window(&mut cmd);

    let mut child = cmd.spawn().ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let payload = format!("protocol=https\nhost={host}\n\n");
        let _ = stdin.write_all(payload.as_bytes()).await;
        drop(stdin);
    }

    let out = match tokio::time::timeout(Duration::from_secs(5), child.wait_with_output()).await {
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

    let auth_result = match req.kind {
        ProviderKind::GitHub => {
            let client = match base_url.as_deref() {
                Some(url) => GitHubClient::with_base_url(url, Some(token.clone()))?,
                None => GitHubClient::new(Some(token.clone()))?,
            };
            client.verify_pat().await
        }
        ProviderKind::GitLab => {
            let client = match base_url.as_deref() {
                Some(url) => GitLabClient::with_base_url(url, Some(token.clone()))?,
                None => GitLabClient::new(Some(token.clone()))?,
            };
            client.verify_pat().await
        }
        ProviderKind::Bitbucket => {
            let client = if let Some(url) = base_url.as_deref() {
                BitbucketClient::with_custom_base_and_token(
                    url,
                    found_username.as_deref(),
                    &token,
                    false,
                )?
            } else if let Some(ref user) = found_username {
                BitbucketClient::with_app_password(user, token.clone())?
            } else if let Some((user, app_pw)) = token.split_once(':') {
                BitbucketClient::with_app_password(user, app_pw)?
            } else {
                BitbucketClient::with_bearer_token(token.clone())?
            };
            client.verify_account().await
        }
    };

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
}
