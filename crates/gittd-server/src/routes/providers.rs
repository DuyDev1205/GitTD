use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::Json;
use chrono::Utc;
use gittd_providers::{
    BitbucketClient, CiCheck, CreatePullRequest, DeviceCodePollResult, DeviceCodeStart,
    GitHubClient, GitLabClient, IssueItem, MergeMethod, MergePullRequestResult, PkceStart,
    ProviderKind, PullRequest, RemoteRepo, SecretToken, SshKeyRecord,
};
use serde::{Deserialize, Serialize};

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
