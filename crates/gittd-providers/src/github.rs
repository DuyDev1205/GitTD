use crate::detect::validate_api_base_url;
use crate::http::{
    build_http_client, map_status_error, percent_encode_path_segment, read_json_response,
    secret_slice, validate_ref_or_path, validate_segment,
};
use crate::models::{
    redact_error_text, sanitize_reqwest_error, CiCheck, CreatePullRequest, DeviceCodePollResult,
    DeviceCodeStart, IssueItem, MergeMethod, MergePullRequestResult, ProviderAccount,
    ProviderError, ProviderKind, PullRequest, RemoteRepo, SecretToken, SshKeyRecord,
};
use reqwest::{header, Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use std::fmt;

pub const DEFAULT_GITHUB_API_URL: &str = "https://api.github.com";
pub const DEFAULT_GITHUB_WEB_URL: &str = "https://github.com";

/// Async client for GitHub.com and GitHub Enterprise Server (GHES).
#[derive(Clone)]
pub struct GitHubClient {
    http: Client,
    api_base_url: String,
    web_base_url: String,
    token: Option<SecretToken>,
    auth_method: String,
}

impl fmt::Debug for GitHubClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GitHubClient")
            .field("api_base_url", &self.api_base_url)
            .field("web_base_url", &self.web_base_url)
            .field("token", &self.token.as_ref().map(|_| "[REDACTED]"))
            .field("auth_method", &self.auth_method)
            .finish()
    }
}

impl GitHubClient {
    /// Creates a client targeting GitHub.com (`https://api.github.com`).
    pub fn new(token: Option<String>) -> Result<Self, ProviderError> {
        Self::with_base_urls_and_policy(
            DEFAULT_GITHUB_API_URL,
            DEFAULT_GITHUB_WEB_URL,
            token,
            "pat",
            false,
        )
    }

    /// Creates a client targeting GitHub.com or a custom GitHub Enterprise Server URL
    /// (e.g. `https://github.example.com` or `https://github.example.com/api/v3`).
    pub fn with_base_url(base_url: &str, token: Option<String>) -> Result<Self, ProviderError> {
        let parsed = validate_api_base_url(base_url, false)?;
        let normalized = parsed.as_str().trim_end_matches('/');

        let (api_base, web_base) = if matches!(
            parsed.host_str(),
            Some("api.github.com" | "github.com")
        ) {
            (
                DEFAULT_GITHUB_API_URL.to_string(),
                DEFAULT_GITHUB_WEB_URL.to_string(),
            )
        } else if let Some(prefix) = normalized.strip_suffix("/api/v3") {
            (normalized.to_string(), prefix.to_string())
        } else {
            (format!("{normalized}/api/v3"), normalized.to_string())
        };

        Self::with_base_urls_and_policy(&api_base, &web_base, token, "pat", false)
    }

    /// Creates a client with explicit API/Web URLs and SSRF localhost policy (for tests).
    pub fn with_base_urls_and_policy(
        api_base_url: &str,
        web_base_url: &str,
        token: Option<String>,
        auth_method: impl Into<String>,
        allow_localhost_http: bool,
    ) -> Result<Self, ProviderError> {
        let api = validate_api_base_url(api_base_url, allow_localhost_http)?;
        let web = validate_api_base_url(web_base_url, allow_localhost_http)?;
        let http = build_http_client(allow_localhost_http)?;

        Ok(Self {
            http,
            api_base_url: api.as_str().trim_end_matches('/').to_string(),
            web_base_url: web.as_str().trim_end_matches('/').to_string(),
            token: token.map(SecretToken::new),
            auth_method: auth_method.into(),
        })
    }

    pub fn api_base_url(&self) -> &str {
        &self.api_base_url
    }

    pub fn web_base_url(&self) -> &str {
        &self.web_base_url
    }

    fn apply_api_headers(&self, mut req: RequestBuilder) -> RequestBuilder {
        req = req
            .header(header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
        if let Some(ref token) = self.token {
            req = req.bearer_auth(token.expose());
        }
        req
    }

    fn require_token(&self) -> Result<&SecretToken, ProviderError> {
        self.token.as_ref().ok_or_else(|| {
            ProviderError::Unauthorized("GitHub credentials are required for this operation".into())
        })
    }

    /// Verifies the configured PAT / OAuth token via `GET /user` and extracts granted scopes.
    pub async fn verify_pat(&self) -> Result<ProviderAccount, ProviderError> {
        let token = self.require_token()?;
        let secrets = [token.expose()];
        let url = format!("{}/user", self.api_base_url);

        let resp = self
            .apply_api_headers(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let scopes: Vec<String> = resp
            .headers()
            .get("x-oauth-scopes")
            .and_then(|v| v.to_str().ok())
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        let user: GhUser = read_json_response(resp, &secrets).await?;

        Ok(ProviderAccount {
            id: format!("github:{}", user.id),
            provider: ProviderKind::GitHub,
            base_url: self.api_base_url.clone(),
            username: user.login,
            display_name: user.name,
            avatar_url: user.avatar_url,
            email: user.email,
            scopes,
            auth_method: self.auth_method.clone(),
        })
    }

    /// Starts GitHub OAuth2 Device Authorization Flow (`POST /login/device/code`).
    pub async fn start_device_flow(
        &self,
        client_id: &str,
        scopes: &[&str],
    ) -> Result<DeviceCodeStart, ProviderError> {
        if client_id.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "client_id must not be empty".into(),
            ));
        }

        let url = format!("{}/login/device/code", self.web_base_url);
        let scope_str = scopes.join(" ");
        let form = [("client_id", client_id), ("scope", scope_str.as_str())];

        let resp = self
            .http
            .post(&url)
            .header(header::ACCEPT, "application/json")
            .form(&form)
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &[]))?;

        let parsed: GhDeviceCodeResponse = read_json_response(resp, &[]).await?;
        Ok(DeviceCodeStart {
            device_code: parsed.device_code,
            user_code: parsed.user_code,
            verification_uri: parsed.verification_uri,
            verification_uri_complete: parsed.verification_uri_complete,
            expires_in: parsed.expires_in,
            interval: parsed.interval.unwrap_or(5),
        })
    }

    /// Polls GitHub OAuth2 token endpoint (`POST /login/oauth/access_token`) for device flow completion.
    pub async fn poll_device_flow(
        &self,
        client_id: &str,
        device_code: &str,
    ) -> Result<DeviceCodePollResult, ProviderError> {
        if client_id.trim().is_empty() || device_code.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "client_id and device_code must not be empty".into(),
            ));
        }

        let secrets = [device_code];
        let url = format!("{}/login/oauth/access_token", self.web_base_url);
        let form = [
            ("client_id", client_id),
            ("device_code", device_code),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ];

        let resp = self
            .http
            .post(&url)
            .header(header::ACCEPT, "application/json")
            .form(&form)
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        if !status.is_success() {
            return Err(map_status_error(status, None, &text, &secrets));
        }

        let payload: GhDeviceTokenResponse = serde_json::from_str(&text).map_err(|e| {
            ProviderError::ParseError(redact_error_text(
                &format!("failed to parse GitHub OAuth response: {e}"),
                &secrets,
            ))
        })?;

        if let Some(access_token) = payload.access_token {
            return Ok(DeviceCodePollResult::Authorized {
                access_token,
                token_type: payload.token_type.unwrap_or_else(|| "bearer".to_string()),
                scope: payload.scope.unwrap_or_default(),
            });
        }

        match payload.error.as_deref() {
            Some("authorization_pending") => Ok(DeviceCodePollResult::Pending),
            Some("slow_down") => Ok(DeviceCodePollResult::SlowDown {
                interval: payload.interval,
            }),
            Some("expired_token") => Ok(DeviceCodePollResult::Expired),
            Some("access_denied") => Ok(DeviceCodePollResult::AccessDenied),
            Some(other) => {
                let desc = payload
                    .error_description
                    .unwrap_or_else(|| other.to_string());
                Err(ProviderError::OAuthError(redact_error_text(&desc, &secrets)))
            }
            None => Err(ProviderError::ParseError(
                "GitHub OAuth response contained neither access_token nor error".into(),
            )),
        }
    }

    /// Lists authenticated user's repositories (`GET /user/repos`).
    pub async fn list_repos(
        &self,
        page: u32,
        per_page: u32,
    ) -> Result<Vec<RemoteRepo>, ProviderError> {
        let token = self.require_token()?;
        let secrets = [token.expose()];
        let page = page.max(1);
        let per_page = per_page.clamp(1, 100);

        let url = format!(
            "{}/user/repos?sort=updated&per_page={per_page}&page={page}",
            self.api_base_url
        );

        let resp = self
            .apply_api_headers(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let raw: Vec<GhRepo> = read_json_response(resp, &secrets).await?;
        Ok(raw.into_iter().map(GhRepo::into_remote_repo).collect())
    }

    /// Searches repositories (`GET /search/repositories`).
    pub async fn search_repos(
        &self,
        query: &str,
        page: u32,
        per_page: u32,
    ) -> Result<Vec<RemoteRepo>, ProviderError> {
        if query.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "search query must not be empty".into(),
            ));
        }
        let secrets = secret_slice(self.token.as_ref());
        let page = page.max(1);
        let per_page = per_page.clamp(1, 100);
        let encoded_q = percent_encode_path_segment(query.trim());

        let url = format!(
            "{}/search/repositories?q={encoded_q}&per_page={per_page}&page={page}",
            self.api_base_url
        );

        let resp = self
            .apply_api_headers(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let raw: GhSearchReposResponse = read_json_response(resp, &secrets).await?;
        Ok(raw
            .items
            .into_iter()
            .map(GhRepo::into_remote_repo)
            .collect())
    }

    /// Lists pull requests (`GET /repos/{owner}/{repo}/pulls`).
    pub async fn list_pull_requests(
        &self,
        owner: &str,
        repo: &str,
        state: Option<&str>,
    ) -> Result<Vec<PullRequest>, ProviderError> {
        validate_segment(owner, "owner")?;
        validate_segment(repo, "repo")?;
        let state = state.unwrap_or("open");
        validate_segment(state, "state")?;

        let secrets = secret_slice(self.token.as_ref());
        let url = format!(
            "{}/repos/{}/{}/pulls?state={}&per_page=50",
            self.api_base_url,
            percent_encode_path_segment(owner),
            percent_encode_path_segment(repo),
            percent_encode_path_segment(state),
        );

        let resp = self
            .apply_api_headers(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let raw: Vec<GhPullRequest> = read_json_response(resp, &secrets).await?;
        Ok(raw
            .into_iter()
            .map(GhPullRequest::into_pull_request)
            .collect())
    }

    /// Creates a pull request (`POST /repos/{owner}/{repo}/pulls`).
    pub async fn create_pull_request(
        &self,
        owner: &str,
        repo: &str,
        req_body: &CreatePullRequest,
    ) -> Result<PullRequest, ProviderError> {
        let token = self.require_token()?;
        validate_segment(owner, "owner")?;
        validate_segment(repo, "repo")?;

        let secrets = [token.expose()];
        let url = format!(
            "{}/repos/{}/{}/pulls",
            self.api_base_url,
            percent_encode_path_segment(owner),
            percent_encode_path_segment(repo),
        );

        #[derive(Serialize)]
        struct Body<'a> {
            title: &'a str,
            body: Option<&'a str>,
            head: &'a str,
            base: &'a str,
            draft: bool,
        }

        let payload = Body {
            title: &req_body.title,
            body: req_body.body.as_deref(),
            head: &req_body.source_branch,
            base: &req_body.target_branch,
            draft: req_body.draft,
        };

        let resp = self
            .apply_api_headers(self.http.post(&url))
            .json(&payload)
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let pr: GhPullRequest = read_json_response(resp, &secrets).await?;
        Ok(pr.into_pull_request())
    }

    /// Merges a pull request (`PUT /repos/{owner}/{repo}/pulls/{number}/merge`).
    pub async fn merge_pull_request(
        &self,
        owner: &str,
        repo: &str,
        number: u64,
        method: MergeMethod,
        commit_title: Option<&str>,
        commit_message: Option<&str>,
    ) -> Result<MergePullRequestResult, ProviderError> {
        let token = self.require_token()?;
        validate_segment(owner, "owner")?;
        validate_segment(repo, "repo")?;

        let secrets = [token.expose()];
        let url = format!(
            "{}/repos/{}/{}/pulls/{number}/merge",
            self.api_base_url,
            percent_encode_path_segment(owner),
            percent_encode_path_segment(repo),
        );

        #[derive(Serialize)]
        struct Body<'a> {
            merge_method: &'static str,
            #[serde(skip_serializing_if = "Option::is_none")]
            commit_title: Option<&'a str>,
            #[serde(skip_serializing_if = "Option::is_none")]
            commit_message: Option<&'a str>,
        }

        let payload = Body {
            merge_method: method.as_str(),
            commit_title,
            commit_message,
        };

        let resp = self
            .apply_api_headers(self.http.put(&url))
            .json(&payload)
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        read_json_response(resp, &secrets).await
    }

    /// Lists issues (`GET /repos/{owner}/{repo}/issues`), filtering out Pull Requests.
    pub async fn list_issues(
        &self,
        owner: &str,
        repo: &str,
        state: Option<&str>,
    ) -> Result<Vec<IssueItem>, ProviderError> {
        validate_segment(owner, "owner")?;
        validate_segment(repo, "repo")?;
        let state = state.unwrap_or("open");
        validate_segment(state, "state")?;

        let secrets = secret_slice(self.token.as_ref());
        let url = format!(
            "{}/repos/{}/{}/issues?state={}&per_page=50",
            self.api_base_url,
            percent_encode_path_segment(owner),
            percent_encode_path_segment(repo),
            percent_encode_path_segment(state),
        );

        let resp = self
            .apply_api_headers(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let raw: Vec<GhIssue> = read_json_response(resp, &secrets).await?;
        Ok(raw
            .into_iter()
            .filter(|i| i.pull_request.is_none())
            .map(GhIssue::into_issue_item)
            .collect())
    }

    /// Fetches CI check runs and legacy commit statuses for a ref/commit SHA.
    pub async fn get_ci_checks(
        &self,
        owner: &str,
        repo: &str,
        git_ref: &str,
    ) -> Result<Vec<CiCheck>, ProviderError> {
        validate_segment(owner, "owner")?;
        validate_segment(repo, "repo")?;
        validate_ref_or_path(git_ref, "git_ref")?;

        let secrets = secret_slice(self.token.as_ref());
        let enc_owner = percent_encode_path_segment(owner);
        let enc_repo = percent_encode_path_segment(repo);
        let enc_ref = percent_encode_path_segment(git_ref);

        let check_runs_url = format!(
            "{}/repos/{enc_owner}/{enc_repo}/commits/{enc_ref}/check-runs",
            self.api_base_url
        );
        let status_url = format!(
            "{}/repos/{enc_owner}/{enc_repo}/commits/{enc_ref}/status",
            self.api_base_url
        );

        let runs_fut = self.apply_api_headers(self.http.get(&check_runs_url)).send();
        let status_fut = self.apply_api_headers(self.http.get(&status_url)).send();

        let (runs_res, status_res) = tokio::join!(runs_fut, status_fut);

        let runs_resp = runs_res.map_err(|e| sanitize_reqwest_error(e, &secrets))?;
        let runs: GhCheckRunsResponse = read_json_response(runs_resp, &secrets).await?;

        let status_resp = status_res.map_err(|e| sanitize_reqwest_error(e, &secrets))?;
        let combined: GhCombinedStatusResponse = read_json_response(status_resp, &secrets).await?;

        Ok(merge_github_ci_checks(runs, combined))
    }

    /// Uploads an SSH public key to the authenticated GitHub account (`POST /user/keys`).
    pub async fn upload_ssh_key(
        &self,
        title: &str,
        public_key: &str,
    ) -> Result<SshKeyRecord, ProviderError> {
        let token = self.require_token()?;
        if title.trim().is_empty() || public_key.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "title and public_key must not be empty".into(),
            ));
        }

        let secrets = [token.expose()];
        let url = format!("{}/user/keys", self.api_base_url);

        #[derive(Serialize)]
        struct Body<'a> {
            title: &'a str,
            key: &'a str,
        }

        let resp = self
            .apply_api_headers(self.http.post(&url))
            .json(&Body {
                title: title.trim(),
                key: public_key.trim(),
            })
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let key: GhSshKey = read_json_response(resp, &secrets).await?;
        Ok(SshKeyRecord {
            id: key.id.to_string(),
            title: key.title,
            key: key.key,
            created_at: key.created_at,
        })
    }
}

/// Parses a GitHub `/user/repos` JSON string into normalized `RemoteRepo` items.
pub fn parse_github_repos_json(json: &str) -> Result<Vec<RemoteRepo>, ProviderError> {
    let raw: Vec<GhRepo> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(format!("invalid GitHub repos JSON: {e}")))?;
    Ok(raw.into_iter().map(GhRepo::into_remote_repo).collect())
}

/// Parses a GitHub `/pulls` JSON string into normalized `PullRequest` items.
pub fn parse_github_pull_requests_json(json: &str) -> Result<Vec<PullRequest>, ProviderError> {
    let raw: Vec<GhPullRequest> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(format!("invalid GitHub PR JSON: {e}")))?;
    Ok(raw
        .into_iter()
        .map(GhPullRequest::into_pull_request)
        .collect())
}

/// Parses a GitHub `/issues` JSON string into normalized `IssueItem` items (excluding PRs).
pub fn parse_github_issues_json(json: &str) -> Result<Vec<IssueItem>, ProviderError> {
    let raw: Vec<GhIssue> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(format!("invalid GitHub issues JSON: {e}")))?;
    Ok(raw
        .into_iter()
        .filter(|i| i.pull_request.is_none())
        .map(GhIssue::into_issue_item)
        .collect())
}

/// Parses GitHub `/check-runs` and `/status` JSON payloads into normalized `CiCheck` items.
pub fn parse_github_ci_json(
    check_runs_json: &str,
    combined_status_json: Option<&str>,
) -> Result<Vec<CiCheck>, ProviderError> {
    let runs: GhCheckRunsResponse = serde_json::from_str(check_runs_json)
        .map_err(|e| ProviderError::ParseError(format!("invalid GitHub check-runs JSON: {e}")))?;
    let combined = match combined_status_json {
        Some(raw) => serde_json::from_str::<GhCombinedStatusResponse>(raw).map_err(|e| {
            ProviderError::ParseError(format!("invalid GitHub combined status JSON: {e}"))
        })?,
        None => GhCombinedStatusResponse {
            sha: None,
            statuses: Vec::new(),
        },
    };
    Ok(merge_github_ci_checks(runs, combined))
}

fn merge_github_ci_checks(
    runs: GhCheckRunsResponse,
    combined: GhCombinedStatusResponse,
) -> Vec<CiCheck> {
    let mut checks: Vec<CiCheck> = runs
        .check_runs
        .into_iter()
        .map(|run| CiCheck {
            id: run.id.to_string(),
            name: run.name,
            status: run.status,
            conclusion: run.conclusion,
            html_url: run.html_url,
            started_at: run.started_at,
            completed_at: run.completed_at,
            sha: run.head_sha,
        })
        .collect();

    let sha = combined.sha;
    for st in combined.statuses {
        let conclusion = match st.state.as_str() {
            "success" => Some("success".to_string()),
            "failure" | "error" => Some("failure".to_string()),
            _ => None,
        };
        let status = match st.state.as_str() {
            "pending" => "in_progress".to_string(),
            _ => "completed".to_string(),
        };
        checks.push(CiCheck {
            id: st.id.to_string(),
            name: st.context,
            status,
            conclusion,
            html_url: st.target_url,
            started_at: st.created_at,
            completed_at: st.updated_at,
            sha: sha.clone(),
        });
    }

    checks
}

#[derive(Deserialize)]
struct GhUser {
    id: u64,
    login: String,
    name: Option<String>,
    avatar_url: Option<String>,
    email: Option<String>,
}

#[derive(Deserialize)]
struct GhDeviceCodeResponse {
    device_code: String,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: Option<String>,
    expires_in: u64,
    interval: Option<u64>,
}

#[derive(Deserialize)]
struct GhDeviceTokenResponse {
    access_token: Option<String>,
    token_type: Option<String>,
    scope: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
    interval: Option<u64>,
}

#[derive(Deserialize)]
struct GhOwner {
    login: String,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct GhRepo {
    id: u64,
    name: String,
    full_name: String,
    owner: GhOwner,
    description: Option<String>,
    default_branch: Option<String>,
    clone_url: String,
    ssh_url: String,
    html_url: String,
    private: bool,
    #[serde(default)]
    stargazers_count: u64,
    #[serde(default)]
    forks_count: u64,
    updated_at: Option<String>,
}

impl GhRepo {
    fn into_remote_repo(self) -> RemoteRepo {
        RemoteRepo {
            id: self.id.to_string(),
            provider: ProviderKind::GitHub,
            name: self.name,
            full_name: self.full_name,
            owner: self.owner.login,
            description: self.description,
            default_branch: self.default_branch.unwrap_or_else(|| "main".to_string()),
            clone_url: self.clone_url,
            ssh_url: self.ssh_url,
            html_url: self.html_url,
            private: self.private,
            stars: self.stargazers_count,
            forks: self.forks_count,
            updated_at: self.updated_at,
        }
    }
}

#[derive(Deserialize)]
struct GhSearchReposResponse {
    items: Vec<GhRepo>,
}

#[derive(Deserialize)]
struct GhBranchRef {
    #[serde(rename = "ref")]
    ref_name: String,
    sha: String,
}

#[derive(Deserialize)]
struct GhLabel {
    name: String,
}

#[derive(Deserialize)]
struct GhPullRequest {
    id: u64,
    number: u64,
    title: String,
    body: Option<String>,
    state: String,
    user: GhOwner,
    head: GhBranchRef,
    base: GhBranchRef,
    html_url: String,
    #[serde(default)]
    draft: bool,
    mergeable: Option<bool>,
    merged_at: Option<String>,
    created_at: String,
    updated_at: String,
    #[serde(default)]
    labels: Vec<GhLabel>,
}

impl GhPullRequest {
    fn into_pull_request(self) -> PullRequest {
        let state = if self.merged_at.is_some() {
            "merged".to_string()
        } else {
            self.state
        };
        PullRequest {
            id: self.id.to_string(),
            number: self.number,
            title: self.title,
            body: self.body,
            state,
            author: self.user.login,
            author_avatar_url: self.user.avatar_url,
            source_branch: self.head.ref_name,
            target_branch: self.base.ref_name,
            html_url: self.html_url,
            draft: self.draft,
            mergeable: self.mergeable,
            created_at: self.created_at,
            updated_at: self.updated_at,
            head_sha: Some(self.head.sha),
            labels: self.labels.into_iter().map(|l| l.name).collect(),
        }
    }
}

#[derive(Deserialize)]
struct GhIssue {
    id: u64,
    number: u64,
    title: String,
    body: Option<String>,
    state: String,
    user: GhOwner,
    #[serde(default)]
    labels: Vec<GhLabel>,
    html_url: String,
    created_at: String,
    updated_at: String,
    #[serde(default)]
    comments: u64,
    pull_request: Option<serde_json::Value>,
}

impl GhIssue {
    fn into_issue_item(self) -> IssueItem {
        IssueItem {
            id: self.id.to_string(),
            number: self.number,
            title: self.title,
            body: self.body,
            state: self.state,
            author: self.user.login,
            labels: self.labels.into_iter().map(|l| l.name).collect(),
            html_url: self.html_url,
            created_at: self.created_at,
            updated_at: self.updated_at,
            comments_count: self.comments,
        }
    }
}

#[derive(Deserialize)]
struct GhCheckRunsResponse {
    #[serde(default)]
    check_runs: Vec<GhCheckRun>,
}

#[derive(Deserialize)]
struct GhCheckRun {
    id: u64,
    name: String,
    status: String,
    conclusion: Option<String>,
    html_url: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
    head_sha: Option<String>,
}

#[derive(Deserialize)]
struct GhCombinedStatusResponse {
    sha: Option<String>,
    #[serde(default)]
    statuses: Vec<GhCommitStatus>,
}

#[derive(Deserialize)]
struct GhCommitStatus {
    id: u64,
    context: String,
    state: String,
    target_url: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

#[derive(Deserialize)]
struct GhSshKey {
    id: u64,
    title: String,
    key: String,
    created_at: Option<String>,
}
