use crate::detect::validate_api_base_url;
use crate::http::{
    build_http_client, percent_encode_path_segment, read_json_response, validate_segment,
};
use crate::models::{
    redact_error_text, sanitize_reqwest_error, CreatePullRequest, ProviderAccount, ProviderError,
    ProviderKind, PullRequest, RemoteRepo, SecretToken, SshKeyRecord,
};
use reqwest::{Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use std::fmt;

pub const DEFAULT_BITBUCKET_API_URL: &str = "https://api.bitbucket.org/2.0";

#[derive(Clone)]
enum BitbucketAuth {
    AppPassword {
        username: String,
        password: SecretToken,
    },
    Bearer {
        token: SecretToken,
    },
}

impl fmt::Debug for BitbucketAuth {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BitbucketAuth::AppPassword {
                username,
                password: _,
            } => f
                .debug_struct("AppPassword")
                .field("username", username)
                .field("password", &"[REDACTED]")
                .finish(),
            BitbucketAuth::Bearer { token: _ } => f
                .debug_struct("Bearer")
                .field("token", &"[REDACTED]")
                .finish(),
        }
    }
}

/// Async client for Bitbucket Cloud (`https://api.bitbucket.org/2.0`).
#[derive(Clone)]
pub struct BitbucketClient {
    http: Client,
    api_base_url: String,
    auth: Option<BitbucketAuth>,
    auth_method: String,
}

impl fmt::Debug for BitbucketClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BitbucketClient")
            .field("api_base_url", &self.api_base_url)
            .field("auth", &self.auth)
            .field("auth_method", &self.auth_method)
            .finish()
    }
}

impl BitbucketClient {
    /// Creates a Bitbucket Cloud client authenticated with an App Password (`Basic` auth).
    pub fn with_app_password(
        username: impl Into<String>,
        app_password: impl Into<String>,
    ) -> Result<Self, ProviderError> {
        let username = username.into();
        let password = app_password.into();
        if username.trim().is_empty() || password.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "username and app_password must not be empty".into(),
            ));
        }
        Self::with_base_url_and_auth(
            DEFAULT_BITBUCKET_API_URL,
            Some(BitbucketAuth::AppPassword {
                username: username.trim().to_string(),
                password: SecretToken::new(password),
            }),
            "app_password",
            false,
        )
    }

    /// Creates a Bitbucket Cloud client authenticated with a PAT / Bearer token.
    pub fn with_bearer_token(token: impl Into<String>) -> Result<Self, ProviderError> {
        let token = token.into();
        if token.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "Bitbucket token must not be empty".into(),
            ));
        }
        Self::with_base_url_and_auth(
            DEFAULT_BITBUCKET_API_URL,
            Some(BitbucketAuth::Bearer {
                token: SecretToken::new(token),
            }),
            "pat",
            false,
        )
    }

    /// Creates a Bitbucket client with a custom base URL (for self-hosted/proxies or tests).
    pub fn with_custom_base_and_token(
        api_base_url: &str,
        username: Option<&str>,
        token: &str,
        allow_localhost_http: bool,
    ) -> Result<Self, ProviderError> {
        if token.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "Bitbucket token must not be empty".into(),
            ));
        }
        let (auth, method) = match username.map(str::trim).filter(|u| !u.is_empty()) {
            Some(user) => (
                BitbucketAuth::AppPassword {
                    username: user.to_string(),
                    password: SecretToken::new(token),
                },
                "app_password",
            ),
            None => (
                BitbucketAuth::Bearer {
                    token: SecretToken::new(token),
                },
                "pat",
            ),
        };
        Self::with_base_url_and_auth(api_base_url, Some(auth), method, allow_localhost_http)
    }

    fn with_base_url_and_auth(
        api_base_url: &str,
        auth: Option<BitbucketAuth>,
        auth_method: &str,
        allow_localhost_http: bool,
    ) -> Result<Self, ProviderError> {
        let parsed = validate_api_base_url(api_base_url, allow_localhost_http)?;
        let http = build_http_client(allow_localhost_http)?;
        Ok(Self {
            http,
            api_base_url: parsed.as_str().trim_end_matches('/').to_string(),
            auth,
            auth_method: auth_method.to_string(),
        })
    }

    pub fn api_base_url(&self) -> &str {
        &self.api_base_url
    }

    fn apply_auth(&self, req: RequestBuilder) -> RequestBuilder {
        match &self.auth {
            Some(BitbucketAuth::AppPassword { username, password }) => {
                req.basic_auth(username, Some(password.expose()))
            }
            Some(BitbucketAuth::Bearer { token }) => req.bearer_auth(token.expose()),
            None => req,
        }
    }

    fn secrets(&self) -> Vec<&str> {
        match &self.auth {
            Some(BitbucketAuth::AppPassword { password, .. }) => vec![password.expose()],
            Some(BitbucketAuth::Bearer { token }) => vec![token.expose()],
            None => Vec::new(),
        }
    }

    /// Verifies the Bitbucket App Password or PAT via `GET /user`.
    pub async fn verify_account(&self) -> Result<ProviderAccount, ProviderError> {
        if self.auth.is_none() {
            return Err(ProviderError::Unauthorized(
                "Bitbucket credentials are required".into(),
            ));
        }
        let secrets = self.secrets();
        let url = format!("{}/user", self.api_base_url);

        let resp = self
            .apply_auth(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let user: BbUser = read_json_response(resp, &secrets).await?;
        let username = user
            .username
            .or(user.nickname)
            .or(user.account_id)
            .unwrap_or_else(|| user.uuid.clone());

        Ok(ProviderAccount {
            id: format!("bitbucket:{}", user.uuid),
            provider: ProviderKind::Bitbucket,
            base_url: self.api_base_url.clone(),
            username,
            display_name: user.display_name,
            avatar_url: user.links.and_then(|l| l.avatar).map(|a| a.href),
            email: None,
            scopes: Vec::new(),
            auth_method: self.auth_method.clone(),
        })
    }

    /// Lists repositories (`GET /repositories/{workspace}` or `GET /repositories?role=member`).
    pub async fn list_repos(
        &self,
        workspace: Option<&str>,
        page: u32,
        pagelen: u32,
    ) -> Result<Vec<RemoteRepo>, ProviderError> {
        if self.auth.is_none() {
            return Err(ProviderError::Unauthorized(
                "Bitbucket credentials are required".into(),
            ));
        }
        let secrets = self.secrets();
        let page = page.max(1);
        let pagelen = pagelen.clamp(1, 100);

        let url = match workspace.map(str::trim).filter(|w| !w.is_empty()) {
            Some(ws) => {
                validate_segment(ws, "workspace")?;
                format!(
                    "{}/repositories/{}?page={page}&pagelen={pagelen}",
                    self.api_base_url,
                    percent_encode_path_segment(ws)
                )
            }
            None => format!(
                "{}/repositories?role=member&page={page}&pagelen={pagelen}",
                self.api_base_url
            ),
        };

        let resp = self
            .apply_auth(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let paged: BbPagedResponse<BbRepo> = read_json_response(resp, &secrets).await?;
        Ok(paged
            .values
            .into_iter()
            .map(BbRepo::into_remote_repo)
            .collect())
    }

    /// Lists pull requests (`GET /repositories/{workspace}/{repo_slug}/pullrequests`).
    pub async fn list_pull_requests(
        &self,
        workspace: &str,
        repo_slug: &str,
        state: Option<&str>,
    ) -> Result<Vec<PullRequest>, ProviderError> {
        validate_segment(workspace, "workspace")?;
        validate_segment(repo_slug, "repo_slug")?;
        let state = match state.unwrap_or("OPEN").to_ascii_lowercase().as_str() {
            "open" => "OPEN",
            "closed" | "declined" => "DECLINED",
            "merged" => "MERGED",
            "superseded" => "SUPERSEDED",
            other => {
                validate_segment(other, "state")?;
                "OPEN"
            }
        };

        let secrets = self.secrets();
        let url = format!(
            "{}/repositories/{}/{}/pullrequests?state={state}&pagelen=50",
            self.api_base_url,
            percent_encode_path_segment(workspace),
            percent_encode_path_segment(repo_slug),
        );

        let resp = self
            .apply_auth(self.http.get(&url))
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let paged: BbPagedResponse<BbPullRequest> = read_json_response(resp, &secrets).await?;
        Ok(paged
            .values
            .into_iter()
            .map(BbPullRequest::into_pull_request)
            .collect())
    }

    /// Creates a pull request (`POST /repositories/{workspace}/{repo_slug}/pullrequests`).
    pub async fn create_pull_request(
        &self,
        workspace: &str,
        repo_slug: &str,
        req_body: &CreatePullRequest,
    ) -> Result<PullRequest, ProviderError> {
        if self.auth.is_none() {
            return Err(ProviderError::Unauthorized(
                "Bitbucket credentials are required".into(),
            ));
        }
        validate_segment(workspace, "workspace")?;
        validate_segment(repo_slug, "repo_slug")?;

        let secrets = self.secrets();
        let url = format!(
            "{}/repositories/{}/{}/pullrequests",
            self.api_base_url,
            percent_encode_path_segment(workspace),
            percent_encode_path_segment(repo_slug),
        );

        #[derive(Serialize)]
        struct BranchName<'a> {
            name: &'a str,
        }
        #[derive(Serialize)]
        struct BranchWrapper<'a> {
            branch: BranchName<'a>,
        }
        #[derive(Serialize)]
        struct Body<'a> {
            title: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            description: Option<&'a str>,
            source: BranchWrapper<'a>,
            destination: BranchWrapper<'a>,
        }

        let payload = Body {
            title: &req_body.title,
            description: req_body.body.as_deref(),
            source: BranchWrapper {
                branch: BranchName {
                    name: &req_body.source_branch,
                },
            },
            destination: BranchWrapper {
                branch: BranchName {
                    name: &req_body.target_branch,
                },
            },
        };

        let resp = self
            .apply_auth(self.http.post(&url))
            .json(&payload)
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let pr: BbPullRequest = read_json_response(resp, &secrets).await?;
        Ok(pr.into_pull_request())
    }

    /// Uploads an SSH public key to a Bitbucket user (`POST /users/{selected_user}/ssh-keys`).
    pub async fn upload_ssh_key(
        &self,
        selected_user: &str,
        label: &str,
        public_key: &str,
    ) -> Result<SshKeyRecord, ProviderError> {
        if self.auth.is_none() {
            return Err(ProviderError::Unauthorized(
                "Bitbucket credentials are required".into(),
            ));
        }
        validate_segment(selected_user, "selected_user")?;
        if label.trim().is_empty() || public_key.trim().is_empty() {
            return Err(ProviderError::InvalidInput(
                "label and public_key must not be empty".into(),
            ));
        }

        let secrets = self.secrets();
        let url = format!(
            "{}/users/{}/ssh-keys",
            self.api_base_url,
            percent_encode_path_segment(selected_user)
        );

        #[derive(Serialize)]
        struct Body<'a> {
            label: &'a str,
            key: &'a str,
        }

        let resp = self
            .apply_auth(self.http.post(&url))
            .json(&Body {
                label: label.trim(),
                key: public_key.trim(),
            })
            .send()
            .await
            .map_err(|e| sanitize_reqwest_error(e, &secrets))?;

        let key: BbSshKey = read_json_response(resp, &secrets).await?;
        Ok(SshKeyRecord {
            id: key.uuid,
            title: key.label.unwrap_or_else(|| label.trim().to_string()),
            key: key.key,
            created_at: key.created_on,
        })
    }
}

/// Parses a Bitbucket `/repositories` paged JSON payload into normalized `RemoteRepo` items.
pub fn parse_bitbucket_repos_json(json: &str) -> Result<Vec<RemoteRepo>, ProviderError> {
    let paged: BbPagedResponse<BbRepo> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(redact_error_text(&e.to_string(), &[])))?;
    Ok(paged
        .values
        .into_iter()
        .map(BbRepo::into_remote_repo)
        .collect())
}

/// Parses a Bitbucket `/pullrequests` paged JSON payload into normalized `PullRequest` items.
pub fn parse_bitbucket_pull_requests_json(json: &str) -> Result<Vec<PullRequest>, ProviderError> {
    let paged: BbPagedResponse<BbPullRequest> = serde_json::from_str(json)
        .map_err(|e| ProviderError::ParseError(redact_error_text(&e.to_string(), &[])))?;
    Ok(paged
        .values
        .into_iter()
        .map(BbPullRequest::into_pull_request)
        .collect())
}

#[derive(Deserialize)]
struct BbLink {
    href: String,
}

#[derive(Deserialize)]
struct BbUserLinks {
    avatar: Option<BbLink>,
}

#[derive(Deserialize)]
struct BbUser {
    uuid: String,
    username: Option<String>,
    nickname: Option<String>,
    account_id: Option<String>,
    display_name: Option<String>,
    links: Option<BbUserLinks>,
}

#[derive(Deserialize)]
struct BbPagedResponse<T> {
    #[serde(default = "Vec::new")]
    values: Vec<T>,
}

#[derive(Deserialize)]
struct BbCloneLink {
    name: String,
    href: String,
}

#[derive(Deserialize)]
struct BbRepoLinks {
    html: Option<BbLink>,
    #[serde(default)]
    clone: Vec<BbCloneLink>,
}

#[derive(Deserialize)]
struct BbMainBranch {
    name: String,
}

#[derive(Deserialize)]
struct BbWorkspace {
    slug: Option<String>,
    username: Option<String>,
}

#[derive(Deserialize)]
struct BbRepo {
    uuid: String,
    slug: String,
    #[allow(dead_code)]
    name: String,
    full_name: String,
    description: Option<String>,
    is_private: bool,
    mainbranch: Option<BbMainBranch>,
    workspace: Option<BbWorkspace>,
    owner: Option<BbWorkspace>,
    links: Option<BbRepoLinks>,
    updated_on: Option<String>,
}

impl BbRepo {
    fn into_remote_repo(self) -> RemoteRepo {
        let owner = self
            .workspace
            .and_then(|w| w.slug.or(w.username))
            .or_else(|| self.owner.and_then(|o| o.username.or(o.slug)))
            .unwrap_or_else(|| {
                self.full_name
                    .split('/')
                    .next()
                    .unwrap_or_default()
                    .to_string()
            });

        let mut clone_url = format!("https://bitbucket.org/{}.git", self.full_name);
        let mut ssh_url = format!("git@bitbucket.org:{}.git", self.full_name);
        let mut html_url = format!("https://bitbucket.org/{}", self.full_name);

        if let Some(links) = self.links {
            if let Some(html) = links.html {
                html_url = html.href;
            }
            for c in links.clone {
                if c.name == "https" {
                    clone_url = c.href;
                } else if c.name == "ssh" {
                    ssh_url = c.href;
                }
            }
        }

        RemoteRepo {
            id: self.uuid,
            provider: ProviderKind::Bitbucket,
            name: self.slug,
            full_name: self.full_name,
            owner,
            description: self.description,
            default_branch: self
                .mainbranch
                .map(|m| m.name)
                .unwrap_or_else(|| "main".to_string()),
            clone_url,
            ssh_url,
            html_url,
            private: self.is_private,
            stars: 0,
            forks: 0,
            updated_at: self.updated_on,
        }
    }
}

#[derive(Deserialize)]
struct BbBranchRef {
    name: String,
}

#[derive(Deserialize)]
struct BbCommitRef {
    hash: String,
}

#[derive(Deserialize)]
struct BbPrEndpoint {
    branch: BbBranchRef,
    commit: Option<BbCommitRef>,
}

#[derive(Deserialize)]
struct BbPrAuthor {
    nickname: Option<String>,
    display_name: Option<String>,
    links: Option<BbUserLinks>,
}

#[derive(Deserialize)]
struct BbPrLinks {
    html: Option<BbLink>,
}

#[derive(Deserialize)]
struct BbPullRequest {
    id: u64,
    title: String,
    description: Option<String>,
    state: String,
    author: Option<BbPrAuthor>,
    source: BbPrEndpoint,
    destination: BbPrEndpoint,
    links: Option<BbPrLinks>,
    created_on: String,
    updated_on: String,
}

impl BbPullRequest {
    fn into_pull_request(self) -> PullRequest {
        let state = match self.state.to_ascii_uppercase().as_str() {
            "OPEN" => "open".to_string(),
            "MERGED" => "merged".to_string(),
            "DECLINED" | "SUPERSEDED" => "closed".to_string(),
            other => other.to_ascii_lowercase(),
        };

        let (author, avatar) = match self.author {
            Some(a) => (
                a.nickname
                    .or(a.display_name)
                    .unwrap_or_else(|| "unknown".to_string()),
                a.links.and_then(|l| l.avatar).map(|av| av.href),
            ),
            None => ("unknown".to_string(), None),
        };

        PullRequest {
            id: self.id.to_string(),
            number: self.id,
            title: self.title,
            body: self.description,
            state,
            author,
            author_avatar_url: avatar,
            source_branch: self.source.branch.name,
            target_branch: self.destination.branch.name,
            html_url: self
                .links
                .and_then(|l| l.html)
                .map(|h| h.href)
                .unwrap_or_default(),
            draft: false,
            mergeable: None,
            created_at: self.created_on,
            updated_at: self.updated_on,
            head_sha: self.source.commit.map(|c| c.hash),
            labels: Vec::new(),
        }
    }
}

#[derive(Deserialize)]
struct BbSshKey {
    uuid: String,
    label: Option<String>,
    key: String,
    created_on: Option<String>,
}
