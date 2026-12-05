use crate::models::{ProviderError, ProviderKind};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::net::IpAddr;
use url::Url;

/// Detected hosting provider for a Git remote URL.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DetectedProvider {
    GitHub,
    GitLab,
    Bitbucket,
    Generic,
}

impl DetectedProvider {
    pub fn as_str(&self) -> &'static str {
        match self {
            DetectedProvider::GitHub => "github",
            DetectedProvider::GitLab => "gitlab",
            DetectedProvider::Bitbucket => "bitbucket",
            DetectedProvider::Generic => "generic",
        }
    }

    pub fn into_provider_kind(self) -> Option<ProviderKind> {
        match self {
            DetectedProvider::GitHub => Some(ProviderKind::GitHub),
            DetectedProvider::GitLab => Some(ProviderKind::GitLab),
            DetectedProvider::Bitbucket => Some(ProviderKind::Bitbucket),
            DetectedProvider::Generic => None,
        }
    }
}

impl fmt::Display for DetectedProvider {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Transport scheme of a parsed Git remote URL.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RemoteScheme {
    Https,
    Http,
    Ssh,
}

/// Parsed components of a Git remote URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedRemote {
    pub provider: DetectedProvider,
    pub scheme: RemoteScheme,
    pub host: String,
    pub port: Option<u16>,
    pub owner: String,
    pub repo: String,
    pub full_path: String,
}

/// Checks for ASCII control characters, whitespace injection, or NUL bytes.
pub(crate) fn reject_control_chars(raw: &str) -> Result<(), ProviderError> {
    if raw.is_empty() {
        return Err(ProviderError::InvalidUrl("URL must not be empty".into()));
    }
    if raw.chars().any(|c| c.is_control() || c == '\0') {
        return Err(ProviderError::InvalidUrl(
            "URL contains forbidden control characters".into(),
        ));
    }
    if raw.chars().any(|c| c.is_whitespace()) {
        return Err(ProviderError::InvalidUrl(
            "URL contains forbidden whitespace".into(),
        ));
    }
    Ok(())
}

fn is_localhost_name(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    lower == "localhost" || lower.ends_with(".localhost")
}

fn is_blocked_ssrf_host(host: &str, allow_localhost: bool) -> bool {
    let normalized = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if normalized.is_empty() {
        return true;
    }

    if normalized == "metadata.google.internal" || normalized == "metadata" {
        return true;
    }

    if is_localhost_name(&normalized) {
        return !allow_localhost;
    }

    if let Ok(ip) = normalized.parse::<IpAddr>() {
        match ip {
            IpAddr::V4(v4) => {
                if v4.is_unspecified()
                    || v4.is_link_local()
                    || v4.is_multicast()
                    || v4.is_broadcast()
                {
                    return true;
                }
                if v4.is_loopback() {
                    return !allow_localhost;
                }
                // Carrier-grade NAT / cloud metadata range 100.64.0.0/10? No, just link-local 169.254.0.0/16 is covered by is_link_local.
                false
            }
            IpAddr::V6(v6) => {
                if v6.is_unspecified() || v6.is_multicast() {
                    return true;
                }
                // Link-local fe80::/10
                if (v6.segments()[0] & 0xffc0) == 0xfe80 {
                    return true;
                }
                if v6.is_loopback() {
                    return !allow_localhost;
                }
                if let Some(mapped_v4) = v6.to_ipv4_mapped() {
                    if mapped_v4.is_unspecified()
                        || mapped_v4.is_link_local()
                        || mapped_v4.is_multicast()
                        || mapped_v4.is_broadcast()
                    {
                        return true;
                    }
                    if mapped_v4.is_loopback() {
                        return !allow_localhost;
                    }
                }
                false
            }
        }
    } else {
        false
    }
}

fn is_loopback_host(host: &str) -> bool {
    let normalized = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if is_localhost_name(&normalized) {
        return true;
    }
    match normalized.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => v4.is_loopback(),
        Ok(IpAddr::V6(v6)) => {
            v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|m| m.is_loopback())
        }
        Err(_) => false,
    }
}

/// Validates an HTTP(S) provider base URL or remote URL under strict SSRF rules.
///
/// - Rejects control characters, whitespace, `file://`, `ext::`, and non-HTTP(S) schemes.
/// - Rejects embedded credentials (`user:pass@host` or `token@host`).
/// - Requires `https://` for all remote hosts.
/// - Rejects loopback and metadata hosts (`169.254.169.254`, `127.0.0.1`, `::1`, `localhost`)
///   unless `allow_localhost_http` is `true`, in which case explicit localhost `http://` or
///   `https://` is permitted (for local test mocks).
pub fn validate_api_base_url(
    raw: &str,
    allow_localhost_http: bool,
) -> Result<Url, ProviderError> {
    let trimmed = raw.trim();
    reject_control_chars(trimmed)?;

    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("ext::") {
        return Err(ProviderError::SsrfRejected(
            "ext:: git transport is forbidden".into(),
        ));
    }

    let url = Url::parse(trimmed)
        .map_err(|e| ProviderError::InvalidUrl(format!("failed to parse URL: {e}")))?;

    if trimmed
        .split(['/', '\\', '?', '#'])
        .any(|seg| seg == "..")
    {
        return Err(ProviderError::InvalidUrl(
            "URL contains forbidden '..' path traversal segment".into(),
        ));
    }

    match url.scheme() {
        "https" => {}
        "http" => {
            let host = url.host_str().ok_or_else(|| {
                ProviderError::InvalidUrl("URL is missing host".into())
            })?;
            if !(allow_localhost_http && is_loopback_host(host)) {
                return Err(ProviderError::SsrfRejected(
                    "HTTPS is required for remote hosts".into(),
                ));
            }
        }
        other => {
            return Err(ProviderError::SsrfRejected(format!(
                "scheme '{other}://' is not allowed"
            )));
        }
    }

    if !url.username().is_empty() || url.password().is_some() {
        return Err(ProviderError::SsrfRejected(
            "embedded credentials in URL are forbidden".into(),
        ));
    }

    let host = url
        .host_str()
        .ok_or_else(|| ProviderError::InvalidUrl("URL is missing host".into()))?;

    if is_blocked_ssrf_host(host, allow_localhost_http) {
        return Err(ProviderError::SsrfRejected(format!(
            "host '{host}' is blocked by SSRF policy"
        )));
    }

    Ok(url)
}

/// Validates a remote HTTPS URL with strict default SSRF protections (no localhost HTTP).
pub fn validate_remote_url(raw: &str) -> Result<Url, ProviderError> {
    validate_api_base_url(raw, false)
}

/// Detects the hosting provider from a hostname.
pub fn detect_provider_from_host(host: &str) -> DetectedProvider {
    let lower = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();

    let labels: Vec<&str> = lower.split('.').collect();
    if lower == "github.com"
        || lower.ends_with(".github.com")
        || labels.contains(&"github")
    {
        DetectedProvider::GitHub
    } else if lower == "gitlab.com"
        || lower.ends_with(".gitlab.com")
        || labels.contains(&"gitlab")
    {
        DetectedProvider::GitLab
    } else if lower == "bitbucket.org"
        || lower.ends_with(".bitbucket.org")
        || labels.contains(&"bitbucket")
    {
        DetectedProvider::Bitbucket
    } else {
        DetectedProvider::Generic
    }
}

/// Parses a Git remote URL (HTTPS or SSH) and identifies provider, host, owner (including
/// nested GitLab groups), and repository name.
pub fn parse_remote_url(raw: &str) -> Result<ParsedRemote, ProviderError> {
    parse_remote_url_with_policy(raw, false)
}

/// Same as [`parse_remote_url`], optionally permitting `http://localhost` for local test mocks.
pub fn parse_remote_url_with_policy(
    raw: &str,
    allow_localhost_http: bool,
) -> Result<ParsedRemote, ProviderError> {
    let trimmed = raw.trim();
    reject_control_chars(trimmed)?;

    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("ext::") {
        return Err(ProviderError::SsrfRejected(
            "ext:: git transport is forbidden".into(),
        ));
    }
    if lower.starts_with("file://") {
        return Err(ProviderError::SsrfRejected(
            "file:// URLs are forbidden".into(),
        ));
    }

    if trimmed.contains("://") {
        if trimmed
            .split(['/', '\\', '?', '#'])
            .any(|seg| seg == "..")
        {
            return Err(ProviderError::InvalidUrl(
                "remote URL contains forbidden '..' path traversal segment".into(),
            ));
        }
        let parsed = Url::parse(trimmed)
            .map_err(|e| ProviderError::InvalidUrl(format!("failed to parse URL: {e}")))?;

        let scheme = match parsed.scheme() {
            "https" => {
                validate_api_base_url(trimmed, allow_localhost_http)?;
                RemoteScheme::Https
            }
            "http" => {
                validate_api_base_url(trimmed, allow_localhost_http)?;
                RemoteScheme::Http
            }
            "ssh" => {
                if parsed.password().is_some() {
                    return Err(ProviderError::SsrfRejected(
                        "embedded password in SSH URL is forbidden".into(),
                    ));
                }
                let host = parsed.host_str().ok_or_else(|| {
                    ProviderError::InvalidUrl("SSH URL is missing host".into())
                })?;
                if is_blocked_ssrf_host(host, allow_localhost_http) {
                    return Err(ProviderError::SsrfRejected(format!(
                        "host '{host}' is blocked by SSRF policy"
                    )));
                }
                RemoteScheme::Ssh
            }
            other => {
                return Err(ProviderError::SsrfRejected(format!(
                    "scheme '{other}://' is not allowed"
                )));
            }
        };

        let host = parsed
            .host_str()
            .ok_or_else(|| ProviderError::InvalidUrl("URL is missing host".into()))?
            .to_ascii_lowercase();
        let port = parsed.port();
        let (owner, repo, full_path) = split_owner_and_repo(parsed.path())?;
        let provider = detect_provider_from_host(&host);

        return Ok(ParsedRemote {
            provider,
            scheme,
            host,
            port,
            owner,
            repo,
            full_path,
        });
    }

    // SCP-style SSH URL: [user@]host:owner/repo.git
    parse_scp_ssh_url(trimmed, allow_localhost_http)
}

fn parse_scp_ssh_url(
    raw: &str,
    allow_localhost_http: bool,
) -> Result<ParsedRemote, ProviderError> {
    if raw.starts_with('-') {
        return Err(ProviderError::InvalidUrl(
            "remote URL must not start with '-'".into(),
        ));
    }

    let (host_part, path_part) = raw.split_once(':').ok_or_else(|| {
        ProviderError::InvalidUrl("unrecognized remote URL format".into())
    })?;

    // Reject Windows drive paths like C:\path or C:/path.
    if host_part.len() == 1 && host_part.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err(ProviderError::SsrfRejected(
            "local filesystem paths are not valid remote URLs".into(),
        ));
    }
    if path_part.starts_with('\\') || host_part.contains('\\') || host_part.contains('/') {
        return Err(ProviderError::InvalidUrl(
            "invalid SCP-style SSH remote URL".into(),
        ));
    }

    let host = if let Some((user, host)) = host_part.split_once('@') {
        if user.is_empty() || user.contains(':') {
            return Err(ProviderError::InvalidUrl("invalid SSH user in remote URL".into()));
        }
        host
    } else {
        host_part
    };

    if host.is_empty() {
        return Err(ProviderError::InvalidUrl("missing host in SSH remote URL".into()));
    }

    let host_lower = host.to_ascii_lowercase();
    if is_blocked_ssrf_host(&host_lower, allow_localhost_http) {
        return Err(ProviderError::SsrfRejected(format!(
            "host '{host_lower}' is blocked by SSRF policy"
        )));
    }

    let (owner, repo, full_path) = split_owner_and_repo(path_part)?;
    let provider = detect_provider_from_host(&host_lower);

    Ok(ParsedRemote {
        provider,
        scheme: RemoteScheme::Ssh,
        host: host_lower,
        port: None,
        owner,
        repo,
        full_path,
    })
}

fn split_owner_and_repo(path: &str) -> Result<(String, String, String), ProviderError> {
    let trimmed = path.trim_matches('/');
    let segments: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
    if segments.len() < 2 {
        return Err(ProviderError::InvalidUrl(
            "remote URL path must include owner/namespace and repository name".into(),
        ));
    }

    for seg in &segments {
        if *seg == "." || *seg == ".." || seg.contains('\\') {
            return Err(ProviderError::InvalidUrl(
                "remote URL path contains invalid traversal segment".into(),
            ));
        }
    }

    let last = segments[segments.len() - 1];
    let repo = last.strip_suffix(".git").unwrap_or(last);
    if repo.is_empty() {
        return Err(ProviderError::InvalidUrl(
            "repository name in remote URL must not be empty".into(),
        ));
    }

    let owner = segments[..segments.len() - 1].join("/");
    let full_path = format!("{owner}/{repo}");
    Ok((owner, repo.to_string(), full_path))
}
