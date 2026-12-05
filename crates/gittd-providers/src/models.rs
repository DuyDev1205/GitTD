use serde::{Deserialize, Serialize};
use std::fmt;
use thiserror::Error;

/// Supported Git hosting providers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    GitHub,
    GitLab,
    Bitbucket,
}

impl ProviderKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ProviderKind::GitHub => "github",
            ProviderKind::GitLab => "gitlab",
            ProviderKind::Bitbucket => "bitbucket",
        }
    }
}

impl fmt::Display for ProviderKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Non-secret metadata describing a connected provider account.
///
/// Raw credentials/tokens are intentionally excluded from this struct so it can
/// be serialized across the REST/IPC boundary safely.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderAccount {
    pub id: String,
    pub provider: ProviderKind,
    pub base_url: String,
    pub username: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub email: Option<String>,
    pub scopes: Vec<String>,
    pub auth_method: String,
}

impl fmt::Debug for ProviderAccount {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProviderAccount")
            .field("id", &self.id)
            .field("provider", &self.provider)
            .field("base_url", &self.base_url)
            .field("username", &self.username)
            .field("display_name", &self.display_name)
            .field("avatar_url", &self.avatar_url)
            .field("email", &self.email)
            .field("scopes", &self.scopes)
            .field("auth_method", &self.auth_method)
            .field("credentials", &"[REDACTED]")
            .finish()
    }
}

/// Wrapper for secret tokens that never reveals its contents in Debug or Display.
#[derive(Clone, PartialEq, Eq)]
pub struct SecretToken(String);

impl SecretToken {
    pub fn new(token: impl Into<String>) -> Self {
        Self(token.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl From<String> for SecretToken {
    fn from(value: String) -> Self {
        Self(value)
    }
}

impl From<&str> for SecretToken {
    fn from(value: &str) -> Self {
        Self(value.to_string())
    }
}

impl fmt::Debug for SecretToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

impl fmt::Display for SecretToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

/// Remote repository metadata normalized across GitHub, GitLab, and Bitbucket.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteRepo {
    pub id: String,
    pub provider: ProviderKind,
    pub name: String,
    pub full_name: String,
    pub owner: String,
    pub description: Option<String>,
    pub default_branch: String,
    pub clone_url: String,
    pub ssh_url: String,
    pub html_url: String,
    pub private: bool,
    pub stars: u64,
    pub forks: u64,
    pub updated_at: Option<String>,
}

/// Pull Request / Merge Request metadata normalized across providers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullRequest {
    pub id: String,
    pub number: u64,
    pub title: String,
    pub body: Option<String>,
    pub state: String,
    pub author: String,
    pub author_avatar_url: Option<String>,
    pub source_branch: String,
    pub target_branch: String,
    pub html_url: String,
    pub draft: bool,
    pub mergeable: Option<bool>,
    pub created_at: String,
    pub updated_at: String,
    pub head_sha: Option<String>,
    pub labels: Vec<String>,
}

/// Payload for creating a Pull Request or Merge Request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreatePullRequest {
    pub title: String,
    pub body: Option<String>,
    pub source_branch: String,
    pub target_branch: String,
    #[serde(default)]
    pub draft: bool,
}

/// Merge strategy for Pull Requests / Merge Requests.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

impl MergeMethod {
    pub fn as_str(&self) -> &'static str {
        match self {
            MergeMethod::Merge => "merge",
            MergeMethod::Squash => "squash",
            MergeMethod::Rebase => "rebase",
        }
    }
}

/// Result returned after attempting to merge a Pull Request / Merge Request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergePullRequestResult {
    pub merged: bool,
    pub sha: Option<String>,
    pub message: String,
}

/// Issue metadata normalized across providers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IssueItem {
    pub id: String,
    pub number: u64,
    pub title: String,
    pub body: Option<String>,
    pub state: String,
    pub author: String,
    pub labels: Vec<String>,
    pub html_url: String,
    pub created_at: String,
    pub updated_at: String,
    pub comments_count: u64,
}

/// CI check-run, commit status, or pipeline normalized across providers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CiCheck {
    pub id: String,
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub html_url: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub sha: Option<String>,
}

/// Initial response from GitHub OAuth2 Device Authorization Flow.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceCodeStart {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: Option<String>,
    pub expires_in: u64,
    pub interval: u64,
}

impl fmt::Debug for DeviceCodeStart {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DeviceCodeStart")
            .field("device_code", &"[REDACTED]")
            .field("user_code", &self.user_code)
            .field("verification_uri", &self.verification_uri)
            .field("verification_uri_complete", &self.verification_uri_complete)
            .field("expires_in", &self.expires_in)
            .field("interval", &self.interval)
            .finish()
    }
}

/// Result of polling GitHub OAuth2 Device Flow token endpoint.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum DeviceCodePollResult {
    Pending,
    SlowDown {
        interval: Option<u64>,
    },
    Authorized {
        access_token: String,
        token_type: String,
        scope: String,
    },
    Expired,
    AccessDenied,
}

impl fmt::Debug for DeviceCodePollResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DeviceCodePollResult::Pending => f.write_str("Pending"),
            DeviceCodePollResult::SlowDown { interval } => {
                f.debug_struct("SlowDown").field("interval", interval).finish()
            }
            DeviceCodePollResult::Authorized {
                access_token: _,
                token_type,
                scope,
            } => f
                .debug_struct("Authorized")
                .field("access_token", &"[REDACTED]")
                .field("token_type", token_type)
                .field("scope", scope)
                .finish(),
            DeviceCodePollResult::Expired => f.write_str("Expired"),
            DeviceCodePollResult::AccessDenied => f.write_str("AccessDenied"),
        }
    }
}

/// Initial state for GitLab OAuth2 PKCE S256 authorization flow.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PkceStart {
    pub authorize_url: String,
    pub code_verifier: String,
    pub code_challenge: String,
    pub code_challenge_method: String,
    pub state: String,
}

impl fmt::Debug for PkceStart {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PkceStart")
            .field("authorize_url", &self.authorize_url)
            .field("code_verifier", &"[REDACTED]")
            .field("code_challenge", &self.code_challenge)
            .field("code_challenge_method", &self.code_challenge_method)
            .field("state", &self.state)
            .finish()
    }
}

/// Token response from OAuth2 PKCE code exchange.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PkceTokenResult {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub token_type: String,
    pub scope: Option<String>,
    pub expires_in: Option<u64>,
}

impl fmt::Debug for PkceTokenResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PkceTokenResult")
            .field("access_token", &"[REDACTED]")
            .field(
                "refresh_token",
                &self.refresh_token.as_ref().map(|_| "[REDACTED]"),
            )
            .field("token_type", &self.token_type)
            .field("scope", &self.scope)
            .field("expires_in", &self.expires_in)
            .finish()
    }
}

/// SSH public key entry uploaded to a provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshKeyRecord {
    pub id: String,
    pub title: String,
    pub key: String,
    pub created_at: Option<String>,
}

/// Errors produced by provider clients and URL/SSRF validation.
#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("invalid URL: {0}")]
    InvalidUrl(String),

    #[error("URL rejected by SSRF policy: {0}")]
    SsrfRejected(String),

    #[error("invalid input: {0}")]
    InvalidInput(String),

    #[error("authentication failed (401): {0}")]
    Unauthorized(String),

    #[error("access forbidden (403): {0}")]
    Forbidden(String),

    #[error("resource not found (404): {0}")]
    NotFound(String),

    #[error("rate limited by provider: {message}")]
    RateLimited {
        retry_after: Option<u64>,
        message: String,
    },

    #[error("provider API error ({status}): {message}")]
    ApiError { status: u16, message: String },

    #[error("HTTP request error: {0}")]
    HttpError(String),

    #[error("response parse error: {0}")]
    ParseError(String),

    #[error("OAuth error: {0}")]
    OAuthError(String),
}

/// Redacts any known secret values and common token prefixes from error strings
/// so credentials are never leaked in logs or error messages.
pub fn redact_error_text(raw: &str, known_secrets: &[&str]) -> String {
    let mut cleaned = raw.to_string();
    for secret in known_secrets {
        if !secret.is_empty() {
            cleaned = cleaned.replace(secret, "[REDACTED]");
        }
    }

    for prefix in [
        "ghp_",
        "github_pat_",
        "gho_",
        "ghu_",
        "ghs_",
        "glpat-",
        "ATBB",
    ] {
        while let Some(idx) = cleaned.find(prefix) {
            let tail = &cleaned[idx..];
            let len = tail
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
                .unwrap_or(tail.len());
            cleaned.replace_range(idx..idx + len, "[REDACTED]");
        }
    }

    cleaned
}

pub(crate) fn sanitize_reqwest_error(err: reqwest::Error, known_secrets: &[&str]) -> ProviderError {
    let kind = if err.is_timeout() {
        "request timed out"
    } else if err.is_connect() {
        "connection failed"
    } else if err.is_decode() {
        "response decode failed"
    } else if err.is_redirect() {
        "redirect blocked"
    } else {
        "transport error"
    };

    let status_part = err
        .status()
        .map(|s| format!(" (status {})", s.as_u16()))
        .unwrap_or_default();

    let safe_detail = redact_error_text(&err.without_url().to_string(), known_secrets);
    ProviderError::HttpError(format!("{kind}{status_part}: {safe_detail}"))
}
