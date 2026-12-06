use crate::detect::{reject_control_chars, validate_api_base_url};
use crate::http::{
    build_http_client, percent_encode_path_segment, read_json_response, secret_slice,
    validate_ref_or_path, validate_segment,
};
use crate::models::{
    redact_error_text, sanitize_reqwest_error, CiCheck, CreatePullRequest, IssueItem, MergeMethod,
    MergePullRequestResult, PkceStart, PkceTokenResult, ProviderAccount, ProviderError,
    ProviderKind, PullRequest, RemoteRepo, SecretToken, SshKeyRecord,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::rngs::OsRng;
use rand::RngCore;
use reqwest::{Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;
use url::Url;

pub const DEFAULT_GITLAB_URL: &str = "https://gitlab.com";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitLabAuthMode {
    Pat,
    Bearer,
}

/// Async client for GitLab.com and Self-Hosted GitLab instances.
#[derive(Clone)]
pub struct GitLabClient {
    http: Client,
    base_url: String,
    token: Option<SecretToken>,
    auth_mode: GitLabAuthMode,
    auth_method: String,
}

impl fmt::Debug for GitLabClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GitLabClient")
            .field("base_url", &self.base_url)
            .field("token", &self.token.as_ref().map(|_| "[REDACTED]"))
            .field("auth_mode", &self.auth_mode)
            .field("auth_method", &self.auth_method)
            .finish()
    }
}

/// Generates a cryptographically random PKCE S256 `(code_verifier, code_challenge)` pair.
pub fn generate_pkce_pair() -> (String, String) {
    let mut verifier_bytes = [0u8; 32];
    OsRng.fill_bytes(&mut verifier_bytes);
    let code_verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
    let code_challenge = compute_pkce_s256_challenge(&code_verifier);
    (code_verifier, code_challenge)
}

/// Computes the RFC 7636 `S256` code challenge from a `code_verifier`.
pub fn compute_pkce_s256_challenge(code_verifier: &str) -> String {
    let digest = Sha256::digest(code_verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn generate_oauth_state() -> String {
    let mut state_bytes = [0u8; 24];
    OsRng.fill_bytes(&mut state_bytes);
    URL_SAFE_NO_PAD.encode(state_bytes)
}

fn encode_gitlab_project_id(project: &str) -> Result<String, ProviderError> {
    let trimmed = project.trim().trim_matches('/');
    validate_ref_or_path(trimmed, "project")?;
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        Ok(trimmed.to_string())
    } else {
        Ok(percent_encode_path_segment(trimmed))
    }
}

impl GitLabClient {
    /// Creates a client targeting `https://gitlab.com` using a PAT (`PRIVATE-TOKEN`).
    pub fn new(token: Option<String>) -> Result<Self, ProviderError> {
        Self::with_base_url(DEFAULT_GITLAB_URL, token)
    }

    /// Creates a client targeting a custom GitLab instance (e.g. `https://gitlab.example.com`).
    pub fn with_base_url(base_url: &str, token: Option<String>) -> Result<Self, ProviderError> {
        Self::with_base_url_and_policy(
            base_url,
            token,
            GitLabAuthMode::Pat,
            "pat",
            false,
        )
    }

    /// Creates a client authenticated with an OAuth2 Bearer token (`Authorization: Bearer ...`).
    pub fn with_oauth_token(
        base_url: &str,
        token: impl Into<String>,
    ) -> Result<Self, ProviderError> {
        Self::with_base_url_and_policy(
            base_url,
            Some(token.into()),
            GitLabAuthMode::Bearer,
            "oauth_pkce",
            false,
        )
    }

    /// Creates a client with explicit auth mode and SSRF localhost policy (for tests).
    pub fn with_base_url_and_policy(
        base_url: &str,
        token: Option<String>,
        auth_mode: GitLabAuthMode,
        auth_method: impl Into<String>,
        allow_localhost_http: bool,
    ) -> Result<Self, ProviderError> {
        let parsed = validate_api_base_url(base_url, allow_localhost_http)?;
        let normalized = parsed
            .as_str()
            .trim_end_matches('/')
            .strip_suffix("/api/v4")
            .unwrap_or_else(|| parsed.as_str().trim_end_matches('/'))
            .to_string();
        let http = build_http_client(allow_localhost_http)?;

        Ok(Self {
            http,
            base_url: normalized,
            token: token.map(SecretToken::new),
            auth_mode,
            auth_method: auth_method.into(),
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    fn api_url(&self, path: &str) -> String {
        format!("{}/api/v4{path}", self.base_url)
    }

    fn apply_auth(&self, req: RequestBuilder) -> RequestBuilder {
        match (&self.token, self.auth_mode) {
            (Some(tok), GitLabAuthMode::Pat) => req.header("PRIVATE-TOKEN", tok.expose()),
            (Some(tok), GitLabAuthMode::Bearer) => req.bearer_auth(tok.expose()),
            (None, _) => req,
        }
    }

    fn require_token(&self) -> Result<&SecretToken, ProviderError> {
        self.token.as_ref().ok_or_else(|| {
            ProviderError::Unauthorized("GitLab credentials are required for this operation".into())
        })
    }

    /// Verifies the PAT or OAuth token via `GET /api/v4/user`.
    pub async fn verify_pat(&self) -> Result<ProviderAccount, ProviderError> {
        let token = self.require_token()?;
        let secrets = [token.expose()];
        let url = self.api_url("/user");

        let resp = self
            .apply_auth(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let user: GlUser = read_json_response(resp, &secrets).await?;
        Ok(ProviderAccount {
            id: format!("gitlab:{}", user.id),
            provider: ProviderKind::GitLab,
            base_url: self.base_url.clone(),
            username: user.username,
            display_name: user.name,
            avatar_url: user.avatar_url,
            email: user.email,
            scopes: Vec::new(),
            auth_method: self.auth_method.clone(),
        })
    }

    /// Generates PKCE S256 parameters and builds the GitLab OAuth2 `/oauth/authorize` URL.
    pub fn start_pkce(
        &self,
        client_id: &str,
        redirect_uri: &str,
        scopes: &[&str],
    ) -> Result<PkceStart, ProviderError> {
        if client_id.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "client_id must not be empty".into(),
            ));
        }
        let trimmed_redirect = redirect_uri.trim();
        reject_control_chars(trimmed_redirect)?;
        validate_api_base_url(trimmed_redirect, true)?;

        let (code_verifier, code_challenge) = generate_pkce_pair();
        let state = generate_oauth_state();
        let scope_str = if scopes.is_empty() {
            "read_user api".to_string()
        } else {
            scopes.join(" ")
        };

        let mut url = Url::parse(&format!("{}/oauth/authorize", self.base_url))
            .map_err(|e| ProviderError::InvalidUrl(format!("invalid GitLab authorize URL: {e}")))?;
        url.query_pairs_mut()
            .append_pair("client_id", client_id.trim())
            .append_pair("redirect_uri", trimmed_redirect)
            .append_pair("response_type", "code")
            .append_pair("state", &state)
            .append_pair("scope", &scope_str)
            .append_pair("code_challenge", &code_challenge)
            .append_pair("code_challenge_method", "S256");

        Ok(PkceStart {
            authorize_url: url.to_string(),
            code_verifier,
            code_challenge,
            code_challenge_method: "S256".to_string(),
            state,
        })
    }

    /// Exchanges an authorization code + `code_verifier` at `POST /oauth/token`.
    pub async fn exchange_pkce_code(
        &self,
        client_id: &str,
        redirect_uri: &str,
        code: &str,
        code_verifier: &str,
    ) -> Result<PkceTokenResult, ProviderError> {
        if client_id.trim().is_empty()
            || redirect_uri.trim().is_empty()
            || code.trim().is_empty()
            || code_verifier.trim().is_empty()
        {
            return Err(ProviderError::InvalidInput(
                "client_id, redirect_uri, code, and code_verifier must not be empty".into(),
            ));
        }

        let secrets = [code, code_verifier];
        let form = [
            ("client_id", client_id.trim()),
            ("code", code.trim()),
            ("grant_type", "authorization_code"),
            ("redirect_uri", redirect_uri.trim()),
            ("code_verifier", code_verifier.trim()),
        ];

        self.post_oauth_token_form(&form, &secrets).await
    }

    /// Refreshes an expired PKCE OAuth2 access token at `POST /oauth/token`.
    pub async fn refresh_pkce_token(
        &self,
        client_id: &str,
        redirect_uri: &str,
        refresh_token: &str,
    ) -> Result<PkceTokenResult, ProviderError> {
        if client_id.trim().is_empty()
            || redirect_uri.trim().is_empty()
            || refresh_token.trim().is_empty()
        {
            return Err(ProviderError::InvalidInput(
                "client_id, redirect_uri, and refresh_token must not be empty".into(),
            ));
        }

        let trimmed_refresh = refresh_token.trim();
        let secrets = [refresh_token, trimmed_refresh];
        let form = [
            ("client_id", client_id.trim()),
            ("grant_type", "refresh_token"),
            ("refresh_token", trimmed_refresh),
            ("redirect_uri", redirect_uri.trim()),
        ];

        self.post_oauth_token_form(&form, &secrets).await
    }

    async fn post_oauth_token_form(
        &self,
        form: &[(&str, &str)],
        secrets: &[&str],
    ) -> Result<PkceTokenResult, ProviderError> {
        let url = format!("{}/oauth/token", self.base_url);
        let resp = self
            .http
            .post(&url)
            .form(form)
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, secrets))?;

        let token_res: GlOAuthTokenResponse = read_json_response(resp, secrets).await?;
        Ok(PkceTokenResult {
            access_token: token_res.access_token,
            refresh_token: token_res.refresh_token,
            token_type: token_res.token_type.unwrap_or_else(|| "Bearer".to_string()),
            scope: token_res.scope,
            expires_in: token_res.expires_in,
        })
    }

    /// Lists or searches projects (`GET /api/v4/projects?membership=true&search=...`).
    pub async fn list_projects(
        &self,
        search: Option<&str>,
        page: u32,
        per_page: u32,
    ) -> Result<Vec<RemoteRepo>, ProviderError> {
        let token = self.require_token()?;
        let secrets = [token.expose()];
        let page = page.max(1);
        let per_page = per_page.clamp(1, 100);

        let mut url = Url::parse(&self.api_url("/projects"))
            .map_err(|e| ProviderError::InvalidUrl(e.to_string()))?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs
                .append_pair("membership", "true")
                .append_pair("order_by", "last_activity_at")
                .append_pair("per_page", &per_page.to_string())
                .append_pair("page", &page.to_string());
            if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
                pairs.append_pair("search", q);
            }
        }

        let resp = self
            .apply_auth(self.http.get(url.as_str()))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let raw: Vec<GlProject> = read_json_response(resp, &secrets).await?;
        Ok(raw.into_iter().map(GlProject::into_remote_repo).collect())
    }

    /// Lists merge requests (`GET /api/v4/projects/{id}/merge_requests`).
    pub async fn list_merge_requests(
        &self,
        project: &str,
        state: Option<&str>,
    ) -> Result<Vec<PullRequest>, ProviderError> {
        let proj_id = encode_gitlab_project_id(project)?;
        let state = match state.unwrap_or("opened") {
            "open" => "opened",
            other => other,
        };
        validate_segment(state, "state")?;

        let secrets = secret_slice(self.token.as_ref());
        let url = format!(
            "{}?state={}&per_page=50",
            self.api_url(&format!("/projects/{proj_id}/merge_requests")),
            percent_encode_path_segment(state)
        );

        let resp = self
            .apply_auth(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let raw: Vec<GlMergeRequest> = read_json_response(resp, &secrets).await?;
        Ok(raw
            .into_iter()
            .map(GlMergeRequest::into_pull_request)
            .collect())
    }

    /// Creates a merge request (`POST /api/v4/projects/{id}/merge_requests`).
    pub async fn create_merge_request(
        &self,
        project: &str,
        req_body: &CreatePullRequest,
    ) -> Result<PullRequest, ProviderError> {
        let token = self.require_token()?;
        let proj_id = encode_gitlab_project_id(project)?;
        let secrets = [token.expose()];

        let title = if req_body.draft && !req_body.title.starts_with("Draft: ") {
            format!("Draft: {}", req_body.title)
        } else {
            req_body.title.clone()
        };

        #[derive(Serialize)]
        struct Body<'a> {
            source_branch: &'a str,
            target_branch: &'a str,
            title: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            description: Option<&'a str>,
        }

        let url = self.api_url(&format!("/projects/{proj_id}/merge_requests"));
        let resp = self
            .apply_auth(self.http.post(&url))
            .json(&Body {
                source_branch: &req_body.source_branch,
                target_branch: &req_body.target_branch,
                title: &title,
                description: req_body.body.as_deref(),
            })
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let mr: GlMergeRequest = read_json_response(resp, &secrets).await?;
        Ok(mr.into_pull_request())
    }

    /// Merges a merge request (`PUT /api/v4/projects/{id}/merge_requests/{mr_iid}/merge`).
    pub async fn merge_merge_request(
        &self,
        project: &str,
        mr_iid: u64,
        method: MergeMethod,
    ) -> Result<MergePullRequestResult, ProviderError> {
        let token = self.require_token()?;
        let proj_id = encode_gitlab_project_id(project)?;
        let secrets = [token.expose()];

        #[derive(Serialize)]
        struct Body {
            squash: bool,
        }

        let url = self.api_url(&format!("/projects/{proj_id}/merge_requests/{mr_iid}/merge"));
        let resp = self
            .apply_auth(self.http.put(&url))
            .json(&Body {
                squash: matches!(method, MergeMethod::Squash),
            })
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let mr: GlMergeRequest = read_json_response(resp, &secrets).await?;
        let merged = mr.state == "merged";
        Ok(MergePullRequestResult {
            merged,
            sha: mr.merge_commit_sha.or(mr.sha),
            message: if merged {
                format!("Merge request !{} merged", mr.iid)
            } else {
                format!("Merge request !{} state: {}", mr.iid, mr.state)
            },
        })
    }

    /// Lists issues (`GET /api/v4/projects/{id}/issues`).
    pub async fn list_issues(
        &self,
        project: &str,
        state: Option<&str>,
    ) -> Result<Vec<IssueItem>, ProviderError> {
        let proj_id = encode_gitlab_project_id(project)?;
        let state = match state.unwrap_or("opened") {
            "open" => "opened",
            other => other,
        };
        validate_segment(state, "state")?;

        let secrets = secret_slice(self.token.as_ref());
        let url = format!(
            "{}?state={}&per_page=50",
            self.api_url(&format!("/projects/{proj_id}/issues")),
            percent_encode_path_segment(state)
        );

        let resp = self
            .apply_auth(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let raw: Vec<GlIssue> = read_json_response(resp, &secrets).await?;
        Ok(raw.into_iter().map(GlIssue::into_issue_item).collect())
    }

    /// Lists CI/CD pipelines (`GET /api/v4/projects/{id}/pipelines?ref=...`).
    pub async fn get_pipelines(
        &self,
        project: &str,
        git_ref: Option<&str>,
    ) -> Result<Vec<CiCheck>, ProviderError> {
        let proj_id = encode_gitlab_project_id(project)?;
        let secrets = secret_slice(self.token.as_ref());

        let mut url = Url::parse(&self.api_url(&format!("/projects/{proj_id}/pipelines")))
            .map_err(|e| ProviderError::InvalidUrl(e.to_string()))?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("per_page", "30");
            if let Some(r) = git_ref.map(str::trim).filter(|s| !s.is_empty()) {
                validate_ref_or_path(r, "git_ref")?;
                pairs.append_pair("ref", r);
            }
        }

        let resp = self
            .apply_auth(self.http.get(url.as_str()))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let raw: Vec<GlPipeline> = read_json_response(resp, &secrets).await?;
        Ok(raw.into_iter().map(GlPipeline::into_ci_check).collect())
    }

    /// Uploads an SSH public key (`POST /api/v4/user/keys`).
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
        let url = self.api_url("/user/keys");

        #[derive(Serialize)]
        struct Body<'a> {
            title: &'a str,
            key: &'a str,
        }

        let resp = self
            .apply_auth(self.http.post(&url))
            .json(&Body {
                title: title.trim(),
                key: public_key.trim(),
            })
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let key: GlSshKey = read_json_response(resp, &secrets).await?;
        Ok(SshKeyRecord {
            id: key.id.to_string(),
            title: key.title,
            key: key.key,
            created_at: key.created_at,
        })
    }
}

/// Parses a GitLab `/api/v4/projects` JSON payload into normalized `RemoteRepo` items.
pub fn parse_gitlab_projects_json(json: &str) -> Result<Vec<RemoteRepo>, ProviderError> {
    let raw: Vec<GlProject> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(redact_error_text(&e.to_string(), &[])))?;
    Ok(raw.into_iter().map(GlProject::into_remote_repo).collect())
}

/// Parses a GitLab `/merge_requests` JSON payload into normalized `PullRequest` items.
pub fn parse_gitlab_merge_requests_json(json: &str) -> Result<Vec<PullRequest>, ProviderError> {
    let raw: Vec<GlMergeRequest> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(redact_error_text(&e.to_string(), &[])))?;
    Ok(raw
        .into_iter()
        .map(GlMergeRequest::into_pull_request)
        .collect())
}

/// Parses a GitLab `/issues` JSON payload into normalized `IssueItem` items.
pub fn parse_gitlab_issues_json(json: &str) -> Result<Vec<IssueItem>, ProviderError> {
    let raw: Vec<GlIssue> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(redact_error_text(&e.to_string(), &[])))?;
    Ok(raw.into_iter().map(GlIssue::into_issue_item).collect())
}

/// Parses a GitLab `/pipelines` JSON payload into normalized `CiCheck` items.
pub fn parse_gitlab_pipelines_json(json: &str) -> Result<Vec<CiCheck>, ProviderError> {
    let raw: Vec<GlPipeline> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(redact_error_text(&e.to_string(), &[])))?;
    Ok(raw.into_iter().map(GlPipeline::into_ci_check).collect())
}

#[derive(Deserialize)]
struct GlUser {
    id: u64,
    username: String,
    name: Option<String>,
    avatar_url: Option<String>,
    email: Option<String>,
}

#[derive(Deserialize)]
struct GlOAuthTokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    token_type: Option<String>,
    scope: Option<String>,
    expires_in: Option<u64>,
}

#[derive(Deserialize)]
struct GlNamespace {
    full_path: String,
}

#[derive(Deserialize)]
struct GlProject {
    id: u64,
    path: String,
    path_with_namespace: String,
    namespace: Option<GlNamespace>,
    description: Option<String>,
    default_branch: Option<String>,
    http_url_to_repo: String,
    ssh_url_to_repo: String,
    web_url: String,
    visibility: Option<String>,
    #[serde(default)]
    star_count: u64,
    #[serde(default)]
    forks_count: u64,
    last_activity_at: Option<String>,
}

impl GlProject {
    fn into_remote_repo(self) -> RemoteRepo {
        let owner = self
            .namespace
            .map(|ns| ns.full_path)
            .unwrap_or_else(|| {
                self.path_with_namespace
                    .rsplit_once('/')
                    .map(|(o, _)| o.to_string())
                    .unwrap_or_default()
            });
        let private = self.visibility.as_deref() != Some("public");

        RemoteRepo {
            id: self.id.to_string(),
            provider: ProviderKind::GitLab,
            name: self.path,
            full_name: self.path_with_namespace,
            owner,
            description: self.description,
            default_branch: self.default_branch.unwrap_or_else(|| "main".to_string()),
            clone_url: self.http_url_to_repo,
            ssh_url: self.ssh_url_to_repo,
            html_url: self.web_url,
            private,
            stars: self.star_count,
            forks: self.forks_count,
            updated_at: self.last_activity_at,
        }
    }
}

#[derive(Deserialize)]
struct GlAuthor {
    username: String,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct GlMergeRequest {
    id: u64,
    iid: u64,
    title: String,
    description: Option<String>,
    state: String,
    author: GlAuthor,
    source_branch: String,
    target_branch: String,
    web_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    work_in_progress: bool,
    merge_status: Option<String>,
    created_at: String,
    updated_at: String,
    sha: Option<String>,
    merge_commit_sha: Option<String>,
    #[serde(default)]
    labels: Vec<String>,
}

impl GlMergeRequest {
    fn into_pull_request(self) -> PullRequest {
        let state = match self.state.as_str() {
            "opened" => "open".to_string(),
            other => other.to_string(),
        };
        let mergeable = self
            .merge_status
            .as_deref()
            .map(|s| s == "can_be_merged");

        PullRequest {
            id: self.id.to_string(),
            number: self.iid,
            title: self.title,
            body: self.description,
            state,
            author: self.author.username,
            author_avatar_url: self.author.avatar_url,
            source_branch: self.source_branch,
            target_branch: self.target_branch,
            html_url: self.web_url,
            draft: self.draft || self.work_in_progress,
            mergeable,
            created_at: self.created_at,
            updated_at: self.updated_at,
            head_sha: self.sha,
            labels: self.labels,
        }
    }
}

#[derive(Deserialize)]
struct GlIssue {
    id: u64,
    iid: u64,
    title: String,
    description: Option<String>,
    state: String,
    author: GlAuthor,
    #[serde(default)]
    labels: Vec<String>,
    web_url: String,
    created_at: String,
    updated_at: String,
    #[serde(default)]
    user_notes_count: u64,
}

impl GlIssue {
    fn into_issue_item(self) -> IssueItem {
        let state = match self.state.as_str() {
            "opened" => "open".to_string(),
            other => other.to_string(),
        };
        IssueItem {
            id: self.id.to_string(),
            number: self.iid,
            title: self.title,
            body: self.description,
            state,
            author: self.author.username,
            labels: self.labels,
            html_url: self.web_url,
            created_at: self.created_at,
            updated_at: self.updated_at,
            comments_count: self.user_notes_count,
        }
    }
}

#[derive(Deserialize)]
struct GlPipeline {
    id: u64,
    #[serde(rename = "ref")]
    git_ref: Option<String>,
    sha: Option<String>,
    status: String,
    web_url: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
}

impl GlPipeline {
    fn into_ci_check(self) -> CiCheck {
        let (status, conclusion) = match self.status.as_str() {
            "success" => ("completed".to_string(), Some("success".to_string())),
            "failed" => ("completed".to_string(), Some("failure".to_string())),
            "canceled" => ("completed".to_string(), Some("cancelled".to_string())),
            "skipped" => ("completed".to_string(), Some("skipped".to_string())),
            "running" | "pending" | "preparing" | "waiting_for_resource" | "created" => {
                ("in_progress".to_string(), None)
            }
            other => (other.to_string(), None),
        };

        let name = match self.git_ref {
            Some(r) => format!("Pipeline #{} ({r})", self.id),
            None => format!("Pipeline #{}", self.id),
        };

        CiCheck {
            id: self.id.to_string(),
            name,
            status,
            conclusion,
            html_url: self.web_url,
            started_at: self.created_at,
            completed_at: self.updated_at,
            sha: self.sha,
        }
    }
}

#[derive(Deserialize)]
struct GlSshKey {
    id: u64,
    title: String,
    key: String,
    created_at: Option<String>,
}
