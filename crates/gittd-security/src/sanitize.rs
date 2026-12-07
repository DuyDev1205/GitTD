use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hmac::{Hmac, Mac};
use rand::rngs::OsRng;
use rand::RngCore;
use sha2::Sha256;
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

use crate::error::SecurityError;
use crate::vault::SecretString;

/// Validate that a CLI argument does not start with `-` and contains no NUL or control characters.
pub fn validate_no_flag_injection(arg: &str) -> Result<(), SecurityError> {
    if arg.is_empty() {
        return Err(SecurityError::InvalidInput(
            "argument cannot be empty".to_string(),
        ));
    }
    if arg.starts_with('-') {
        return Err(SecurityError::InvalidInput(
            "argument cannot start with '-' (flag injection rejected)".to_string(),
        ));
    }
    if arg.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(SecurityError::InvalidInput(
            "argument contains NUL or control characters".to_string(),
        ));
    }
    Ok(())
}

/// Validate a Git ref name (branch, tag, or refspec component) against flag injection and invalid syntax.
pub fn validate_git_ref(git_ref: &str) -> Result<(), SecurityError> {
    validate_no_flag_injection(git_ref)?;

    if git_ref.chars().any(char::is_whitespace) {
        return Err(SecurityError::InvalidInput(
            "git ref cannot contain whitespace".to_string(),
        ));
    }
    if git_ref == "@" {
        return Err(SecurityError::InvalidInput(
            "git ref cannot be '@' alone".to_string(),
        ));
    }
    if git_ref.starts_with('/')
        || git_ref.ends_with('/')
        || git_ref.ends_with('.')
        || git_ref.contains("//")
        || git_ref.contains("..")
        || git_ref.contains("@{")
    {
        return Err(SecurityError::InvalidInput(format!(
            "invalid git ref syntax: {git_ref}"
        )));
    }
    for bad in ['~', '^', ':', '?', '*', '[', '\\'] {
        if git_ref.contains(bad) {
            return Err(SecurityError::InvalidInput(format!(
                "git ref contains forbidden character '{bad}'"
            )));
        }
    }
    for segment in git_ref.split('/') {
        if segment.is_empty() || segment.starts_with('.') || segment.ends_with(".lock") {
            return Err(SecurityError::InvalidInput(format!(
                "invalid git ref segment '{segment}'"
            )));
        }
    }
    Ok(())
}

/// Validate a Git remote URL, rejecting flag injection, `ext::`, `file://`, NUL/control chars, and remote helpers.
pub fn validate_remote_url(url: &str) -> Result<(), SecurityError> {
    validate_no_flag_injection(url)?;

    if url.chars().any(char::is_whitespace) {
        return Err(SecurityError::InvalidInput(
            "remote URL cannot contain whitespace".to_string(),
        ));
    }

    let lower = url.to_ascii_lowercase();
    if lower.starts_with("file://") || lower.starts_with("file:") {
        return Err(SecurityError::InvalidInput(
            "file:// remote URLs are forbidden".to_string(),
        ));
    }
    if lower.contains("ext::") || lower.starts_with("fd::") {
        return Err(SecurityError::InvalidInput(
            "git ext:: / fd:: remote helpers are forbidden".to_string(),
        ));
    }

    // Reject arbitrary Git remote-helper `helper::...` syntax.
    if let Some((prefix, _)) = url.split_once("::") {
        if !prefix.contains("://") {
            return Err(SecurityError::InvalidInput(format!(
                "git remote helper '{prefix}::' is forbidden"
            )));
        }
    }

    if let Some((scheme, rest)) = url.split_once("://") {
        let scheme_lower = scheme.to_ascii_lowercase();
        match scheme_lower.as_str() {
            "https" | "http" | "ssh" | "git" => {
                if rest.is_empty() || rest.starts_with('/') {
                    return Err(SecurityError::InvalidInput(
                        "remote URL is missing a host".to_string(),
                    ));
                }
                let authority = rest.split('/').next().unwrap_or("");
                if authority.starts_with('-') || authority.is_empty() {
                    return Err(SecurityError::InvalidInput(
                        "remote URL has invalid host authority".to_string(),
                    ));
                }
                return Ok(());
            }
            _ => {
                return Err(SecurityError::InvalidInput(format!(
                    "unsupported remote URL scheme '{scheme}'"
                )));
            }
        }
    }

    // Support SCP-like SSH syntax: `[user@]host:path/to/repo.git`
    if let Some((left, right)) = url.split_once(':') {
        if left.is_empty() || left.starts_with('-') || left.contains('/') || left.contains('\\') {
            return Err(SecurityError::InvalidInput(
                "invalid SSH remote host specification".to_string(),
            ));
        }
        if right.is_empty() || right.starts_with('-') || right.contains("..") {
            return Err(SecurityError::InvalidInput(
                "invalid SSH remote repository path".to_string(),
            ));
        }
        // Reject Windows drive-letter local paths such as `C:\repo` or `D:/repo`.
        if left.len() == 1 && left.chars().all(|c| c.is_ascii_alphabetic()) {
            return Err(SecurityError::InvalidInput(
                "local drive paths are not valid remote URLs".to_string(),
            ));
        }
        return Ok(());
    }

    Err(SecurityError::InvalidInput(
        "remote URL must use https://, ssh://, git://, or user@host:path".to_string(),
    ))
}

/// Validate that `candidate` stays strictly inside `repo_root` without escaping via `..` or symlinks.
pub fn validate_repo_path(repo_root: &Path, candidate: &Path) -> Result<PathBuf, SecurityError> {
    let raw = candidate.to_string_lossy();
    if raw.is_empty() {
        return Err(SecurityError::InvalidInput(
            "path cannot be empty".to_string(),
        ));
    }
    if raw.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(SecurityError::InvalidInput(
            "path contains NUL or control characters".to_string(),
        ));
    }
    if raw.starts_with('-') {
        return Err(SecurityError::InvalidInput(
            "path cannot start with '-' (flag injection rejected)".to_string(),
        ));
    }

    let canonical_root = fs::canonicalize(repo_root).map_err(|e| {
        SecurityError::InvalidInput(format!(
            "repository root '{}' is inaccessible: {e}",
            repo_root.display()
        ))
    })?;

    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        canonical_root.join(candidate)
    };

    let normalized = normalize_lexical(&joined)?;
    if !normalized.starts_with(&canonical_root) {
        return Err(SecurityError::PathTraversal(format!(
            "path '{}' escapes repository root",
            candidate.display()
        )));
    }

    // If the target or any existing ancestor exists on disk, canonicalize it to block symlink escapes.
    let mut probe = normalized.as_path();
    while !probe.exists() {
        match probe.parent() {
            Some(parent) => probe = parent,
            None => break,
        }
    }
    if probe.exists() {
        let canonical_ancestor = fs::canonicalize(probe)?;
        if !canonical_ancestor.starts_with(&canonical_root) {
            return Err(SecurityError::PathTraversal(format!(
                "path '{}' resolves outside repository root via symlink",
                candidate.display()
            )));
        }
    }

    Ok(normalized)
}

fn normalize_lexical(path: &Path) -> Result<PathBuf, SecurityError> {
    let mut stack: Vec<Component<'_>> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => match stack.last() {
                Some(Component::Normal(_)) => {
                    stack.pop();
                }
                Some(Component::RootDir) | Some(Component::Prefix(_)) | None => {
                    return Err(SecurityError::PathTraversal(
                        "path traversal above root rejected".to_string(),
                    ));
                }
                Some(_) => {
                    stack.pop();
                }
            },
            c => stack.push(c),
        }
    }
    let mut out = PathBuf::new();
    for comp in stack {
        out.push(comp.as_os_str());
    }
    Ok(out)
}

fn bearer_hmac_key() -> &'static [u8; 32] {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    KEY.get_or_init(|| {
        let mut k = [0u8; 32];
        OsRng.fill_bytes(&mut k);
        k
    })
}

/// Constant-time bearer token verification using keyed HMAC-SHA-256 + `subtle::ConstantTimeEq`
/// so neither token content nor token length leaks via timing side-channels.
pub fn verify_bearer_token(expected: &str, provided: &str) -> bool {
    if expected.is_empty() || provided.is_empty() {
        return false;
    }
    let key = bearer_hmac_key();
    let mut mac_expected = Hmac::<Sha256>::new_from_slice(key).expect("HMAC key size is valid");
    mac_expected.update(expected.as_bytes());
    let expected_tag = mac_expected.finalize().into_bytes();

    let mut mac_provided = Hmac::<Sha256>::new_from_slice(key).expect("HMAC key size is valid");
    mac_provided.update(provided.as_bytes());
    let provided_tag = mac_provided.finalize().into_bytes();

    bool::from(expected_tag.ct_eq(&provided_tag))
        && bool::from(expected.as_bytes().ct_eq(provided.as_bytes()))
}

/// Parse an HTTP `Authorization: Bearer <token>` header and verify it in constant time.
pub fn verify_authorization_header(expected_token: &str, header_value: Option<&str>) -> bool {
    let Some(header) = header_value else {
        return false;
    };
    let Some((scheme, token)) = header.trim().split_once(' ') else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("bearer") {
        return false;
    }
    verify_bearer_token(expected_token, token.trim())
}

/// Ephemeral `GIT_ASKPASS` helper that creates a temporary script reading
/// `GITTD_ASKPASS_SECRET` from the process environment and removes the script on `Drop`.
///
/// Credentials never touch `.git/config` or command-line arguments.
pub struct EphemeralAskpass {
    script_path: PathBuf,
    username: Option<String>,
    secret: SecretString,
}

impl std::fmt::Debug for EphemeralAskpass {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EphemeralAskpass")
            .field("script_path", &self.script_path)
            .field("username", &self.username)
            .field("secret", &"[REDACTED]")
            .finish()
    }
}

impl Drop for EphemeralAskpass {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.script_path);
    }
}

impl EphemeralAskpass {
    /// Create a new temporary `GIT_ASKPASS` script for `secret` with default `"oauth2"` username.
    pub fn new(secret: &str) -> Result<Self, SecurityError> {
        Self::with_username("oauth2", secret)
    }

    /// Create a new temporary `GIT_ASKPASS` script returning `username` for username prompts
    /// and `secret` for password/token prompts.
    pub fn with_username(username: &str, secret: &str) -> Result<Self, SecurityError> {
        if username.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
            return Err(SecurityError::InvalidInput(
                "askpass username cannot contain NUL or newline characters".to_string(),
            ));
        }
        if secret.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
            return Err(SecurityError::InvalidInput(
                "askpass secret cannot contain NUL or newline characters".to_string(),
            ));
        }

        let mut rand_bytes = [0u8; 12];
        OsRng.fill_bytes(&mut rand_bytes);
        let rand_hex = hex::encode(rand_bytes);

        let dir = std::env::temp_dir();
        #[cfg(windows)]
        let script_path = dir.join(format!("gittd-askpass-{}-{rand_hex}.cmd", std::process::id()));
        #[cfg(not(windows))]
        let script_path = dir.join(format!("gittd-askpass-{}-{rand_hex}.sh", std::process::id()));

        #[cfg(windows)]
        let script_body = b"@echo off\r\nsetlocal EnableDelayedExpansion\r\nset \"GITTD_PROMPT=%~1\"\r\nif defined GITTD_PROMPT (\r\n  if /I \"!GITTD_PROMPT:~0,8!\"==\"Username\" (\r\n    if defined GITTD_ASKPASS_USERNAME (echo(!GITTD_ASKPASS_USERNAME!) else (echo(oauth2)\r\n    exit /b 0\r\n  )\r\n)\r\nif defined GITTD_ASKPASS_SECRET (echo(!GITTD_ASKPASS_SECRET!)\r\n".to_vec();
        #[cfg(not(windows))]
        let script_body = b"#!/bin/sh\ncase \"$1\" in\n  [Uu]sername*) printf '%s\\n' \"${GITTD_ASKPASS_USERNAME:-oauth2}\" ;;\n  *) printf '%s\\n' \"$GITTD_ASKPASS_SECRET\" ;;\nesac\n".to_vec();

        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o700);
        }

        let mut file = opts.open(&script_path)?;
        file.write_all(&script_body)?;
        file.sync_all()?;
        drop(file);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&script_path, fs::Permissions::from_mode(0o700))?;
        }

        let stored_username = if username.is_empty() {
            None
        } else {
            Some(username.to_string())
        };

        Ok(Self {
            script_path,
            username: stored_username,
            secret: SecretString::new(secret),
        })
    }

    /// Path to the temporary askpass script.
    pub fn script_path(&self) -> &Path {
        &self.script_path
    }

    /// Environment variables to attach to a child `git` process.
    pub fn env_map(&self) -> BTreeMap<String, String> {
        let mut env = BTreeMap::new();
        env.insert(
            "GIT_ASKPASS".to_string(),
            self.script_path.to_string_lossy().into_owned(),
        );
        if let Some(username) = &self.username {
            env.insert("GITTD_ASKPASS_USERNAME".to_string(), username.clone());
        }
        env.insert(
            "GITTD_ASKPASS_SECRET".to_string(),
            self.secret.expose_secret().to_string(),
        );
        env.insert("GIT_TERMINAL_PROMPT".to_string(), "0".to_string());
        env.insert("GCM_INTERACTIVE".to_string(), "never".to_string());
        env
    }

    /// Convenience list of `(key, value)` environment pairs for `Command::envs`.
    pub fn env_vars(&self) -> Vec<(String, String)> {
        self.env_map().into_iter().collect()
    }
}

/// Extract a normalized HTTP(S) origin (`https://<host>[:port]/` or `http://<host>[:port]/`)
/// from a Git remote URL or origin string.
///
/// Strips any embedded `user[:pass]@` userinfo, lowercases scheme and host, preserves any
/// explicit port, and always ends with `/`. Returns `None` for SSH (`git@...`, `ssh://...`),
/// `git://`, `file://`, local paths, or invalid/control-character URLs.
pub fn extract_http_origin(remote_url: &str) -> Option<String> {
    if remote_url.is_empty()
        || remote_url.starts_with('-')
        || remote_url
            .chars()
            .any(|c| c == '\0' || c.is_control() || c.is_whitespace())
    {
        return None;
    }

    let (scheme, rest) = remote_url.split_once("://")?;
    let scheme_lower = scheme.to_ascii_lowercase();
    if scheme_lower != "https" && scheme_lower != "http" {
        return None;
    }

    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() {
        return None;
    }

    // Strip embedded `user[:pass]@` userinfo if present.
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);

    if host_port.is_empty()
        || host_port.starts_with('-')
        || host_port.contains('\\')
        || host_port.contains('@')
    {
        return None;
    }

    if host_port.starts_with('[') {
        let close = host_port.find(']')?;
        let host_part = &host_port[..=close];
        if host_part.len() <= 2 {
            return None;
        }
        let after = &host_port[close + 1..];
        if !after.is_empty() {
            let port_str = after.strip_prefix(':')?;
            if port_str.is_empty() || port_str.parse::<u16>().is_err() {
                return None;
            }
        }
    } else if let Some((host_part, port_str)) = host_port.split_once(':') {
        if host_part.is_empty()
            || port_str.is_empty()
            || port_str.contains(':')
            || port_str.parse::<u16>().is_err()
        {
            return None;
        }
    }

    Some(format!("{scheme_lower}://{}/", host_port.to_ascii_lowercase()))
}

#[derive(Clone)]
struct HttpAuthEntry {
    origin: String,
    header_value: SecretString,
}

impl std::fmt::Debug for HttpAuthEntry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpAuthEntry")
            .field("origin", &self.origin)
            .field("header_value", &"[REDACTED]")
            .finish()
    }
}

/// Pre-emptive HTTP Basic `extraHeader` credential injector via `GIT_CONFIG_COUNT` /
/// `GIT_CONFIG_KEY_{n}` / `GIT_CONFIG_VALUE_{n}` so `git` sends auth on the first request
/// without an extra 401 roundtrip or spawning `git-credential-manager`.
///
/// Header values are stored inside [`SecretString`] (zeroized on drop) and redacted in `Debug`.
#[derive(Clone)]
pub struct EphemeralHttpAuth {
    entries: Vec<HttpAuthEntry>,
}

impl std::fmt::Debug for EphemeralHttpAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EphemeralHttpAuth")
            .field("entries", &self.entries)
            .finish()
    }
}

impl EphemeralHttpAuth {
    /// Build scoped HTTP Basic `extraHeader` entries from `(origin_or_remote_url, username, secret)`.
    ///
    /// Normalizes each origin with [`extract_http_origin`] and deduplicates by normalized origin
    /// (first entry wins).
    pub fn from_entries(entries: &[(String, String, String)]) -> Result<Self, SecurityError> {
        let mut seen = HashSet::new();
        let mut parsed = Vec::with_capacity(entries.len());

        for (raw_url, username, secret) in entries {
            let origin = extract_http_origin(raw_url).ok_or_else(|| {
                SecurityError::InvalidInput(format!(
                    "invalid HTTP(S) origin or remote URL: {raw_url}"
                ))
            })?;

            if username
                .chars()
                .any(|c| c == '\0' || c == '\r' || c == '\n' || c.is_control())
            {
                return Err(SecurityError::InvalidInput(
                    "HTTP auth username cannot contain NUL or control characters".to_string(),
                ));
            }
            if username.contains(':') {
                return Err(SecurityError::InvalidInput(
                    "HTTP auth username cannot contain ':'".to_string(),
                ));
            }
            if secret.is_empty() {
                return Err(SecurityError::InvalidInput(
                    "HTTP auth secret cannot be empty".to_string(),
                ));
            }
            if secret
                .chars()
                .any(|c| c == '\0' || c == '\r' || c == '\n' || c.is_control())
            {
                return Err(SecurityError::InvalidInput(
                    "HTTP auth secret cannot contain NUL or control characters".to_string(),
                ));
            }

            if !seen.insert(origin.clone()) {
                continue;
            }

            let raw_creds = Zeroizing::new(format!("{username}:{secret}"));
            let encoded = Zeroizing::new(B64.encode(raw_creds.as_bytes()));
            let header_val = SecretString::new(format!("Authorization: Basic {}", *encoded));

            parsed.push(HttpAuthEntry {
                origin,
                header_value: header_val,
            });
        }

        Ok(Self { entries: parsed })
    }

    /// Number of deduplicated origin auth entries.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` if no origin entries are present.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Environment variables to attach to a child `git` process, preserving any existing
    /// `GIT_CONFIG_COUNT` entries in the current process environment.
    pub fn env_map(&self) -> BTreeMap<String, String> {
        let base_count = std::env::var("GIT_CONFIG_COUNT")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(0);
        self.env_map_with_base(base_count)
    }

    /// Environment variables starting at an explicit `base_count` index.
    pub fn env_map_with_base(&self, base_count: usize) -> BTreeMap<String, String> {
        let mut env = BTreeMap::new();
        for (offset, entry) in self.entries.iter().enumerate() {
            let idx = base_count + offset;
            env.insert(
                format!("GIT_CONFIG_KEY_{idx}"),
                format!("http.{}.extraHeader", entry.origin),
            );
            env.insert(
                format!("GIT_CONFIG_VALUE_{idx}"),
                entry.header_value.expose_secret().to_string(),
            );
        }
        env.insert(
            "GIT_CONFIG_COUNT".to_string(),
            (base_count + self.entries.len()).to_string(),
        );
        env.insert("GIT_TERMINAL_PROMPT".to_string(), "0".to_string());
        env.insert("GITTD_SKIP_CREDENTIAL_HELPER".to_string(), "1".to_string());
        env
    }

    /// Convenience list of `(key, value)` environment pairs for `Command::envs`.
    pub fn env_vars(&self) -> Vec<(String, String)> {
        self.env_map().into_iter().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use crate::test_util::TestDir;

    #[test]
    fn git_ref_validation_blocks_injections_and_allows_valid_refs() {
        assert!(validate_git_ref("main").is_ok());
        assert!(validate_git_ref("feature/security-vault").is_ok());
        assert!(validate_git_ref("v0.1.0-rc.1").is_ok());

        for bad in [
            "",
            "-uexec=evil",
            "--upload-pack=evil",
            "refs/heads/a..b",
            "branch\0name",
            "branch\n--flag",
            "foo@{0}",
            "foo~1",
            "foo^2",
            "foo:bar",
            "/leading",
            "trailing/",
            "bad.lock",
            "a//b",
        ] {
            assert!(
                validate_git_ref(bad).is_err(),
                "expected ref '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn remote_url_validation_blocks_dangerous_schemes() {
        assert!(validate_remote_url("https://github.com/DuyDev1205/GitTD.git").is_ok());
        assert!(validate_remote_url("ssh://git@gitlab.com/group/sub/repo.git").is_ok());
        assert!(validate_remote_url("git@github.com:DuyDev1205/GitTD.git").is_ok());

        for bad in [
            "",
            "-oProxyCommand=calc",
            "--upload-pack=evil",
            "ext::sh -c evil% %",
            "EXT::calc.exe",
            "fd::17,18",
            "hg::https://example.com/repo",
            "file:///etc/passwd",
            "FILE://C:/Windows/System32",
            "https://github.com/repo\0.git",
            "https://github.com/repo\n",
            "git@github.com:../../etc/passwd",
            "C:\\local\\repo",
        ] {
            assert!(
                validate_remote_url(bad).is_err(),
                "expected URL '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn repo_path_validation_blocks_traversal() {
        let tmp = TestDir::new();
        let root = tmp.path();
        fs::create_dir_all(root.join("src")).unwrap();

        let ok = validate_repo_path(root, Path::new("src/main.rs")).unwrap();
        assert!(ok.ends_with(Path::new("src").join("main.rs")));

        assert!(matches!(
            validate_repo_path(root, Path::new("../outside.txt")),
            Err(SecurityError::PathTraversal(_))
        ));
        assert!(matches!(
            validate_repo_path(root, Path::new("src/../../outside.txt")),
            Err(SecurityError::PathTraversal(_))
        ));
        assert!(validate_repo_path(root, Path::new("-rf")).is_err());
        assert!(validate_repo_path(root, Path::new("bad\0path")).is_err());
    }

    #[test]
    fn constant_time_token_verification() {
        let token = "gittd_session_8f9a1b2c3d4e5f6a7b8c9d0e";
        assert!(verify_bearer_token(token, token));
        assert!(!verify_bearer_token(token, "gittd_session_8f9a1b2c3d4e5f6a7b8c9d0f"));
        assert!(!verify_bearer_token(token, "short"));
        assert!(!verify_bearer_token("", ""));
        assert!(verify_authorization_header(
            token,
            Some(&format!("Bearer {token}"))
        ));
        assert!(!verify_authorization_header(
            token,
            Some(&format!("Basic {token}"))
        ));
        assert!(!verify_authorization_header(token, None));
    }

    fn run_askpass_test_cmd(askpass: &EphemeralAskpass, prompt: Option<&str>) -> String {
        for attempt in 0..20 {
            let mut cmd = if cfg!(windows) {
                let mut c = Command::new("cmd.exe");
                c.arg("/C").arg(askpass.script_path());
                if let Some(p) = prompt {
                    c.arg(p);
                }
                c
            } else {
                let mut c = Command::new(askpass.script_path());
                if let Some(p) = prompt {
                    c.arg(p);
                }
                c
            };
            crate::hide_console_window(&mut cmd);
            cmd.envs(askpass.env_vars());
            match cmd.output() {
                Ok(out) => {
                    assert!(out.status.success());
                    return String::from_utf8_lossy(&out.stdout)
                        .trim_end_matches(&['\r', '\n'][..])
                        .to_string();
                }
                Err(err)
                    if (err.kind() == std::io::ErrorKind::ExecutableFileBusy
                        || err.raw_os_error() == Some(26))
                        && attempt < 19 =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Err(err) => panic!("failed to execute askpass script: {err}"),
            }
        }
        unreachable!()
    }

    #[test]
    fn ephemeral_askpass_executes_and_cleans_up_on_drop() {
        let secret = "ghp_askpass&Test!Token%123";
        let path_copy;
        {
            let askpass = EphemeralAskpass::new(secret).unwrap();
            path_copy = askpass.script_path().to_path_buf();
            assert!(path_copy.exists());
            assert!(format!("{askpass:?}").contains("[REDACTED]"));
            assert!(!format!("{askpass:?}").contains(secret));

            let stdout = run_askpass_test_cmd(&askpass, None);
            assert_eq!(stdout, secret);
        }
        assert!(
            !path_copy.exists(),
            "EphemeralAskpass script should be deleted on Drop"
        );
    }

    #[test]
    fn ephemeral_askpass_handles_username_and_password_prompts() {
        let secret = concat!("glpat-", "Askpass&Test!", "Token%99");
        let default_askpass = EphemeralAskpass::new(secret).unwrap();
        assert_eq!(
            run_askpass_test_cmd(&default_askpass, Some("Username for 'https://gitlab.com':")),
            "oauth2"
        );
        assert_eq!(
            run_askpass_test_cmd(
                &default_askpass,
                Some("Password for 'https://oauth2@gitlab.com':")
            ),
            secret
        );

        let custom_askpass = EphemeralAskpass::with_username("DuyDev1205", secret).unwrap();
        assert_eq!(
            run_askpass_test_cmd(&custom_askpass, Some("username for 'https://github.com':")),
            "DuyDev1205"
        );
        assert_eq!(
            run_askpass_test_cmd(
                &custom_askpass,
                Some("Password for 'https://DuyDev1205@github.com':")
            ),
            secret
        );

        // Rejects control characters in username
        assert!(EphemeralAskpass::with_username("bad\nuser", secret).is_err());
        assert!(EphemeralAskpass::with_username("bad\0user", secret).is_err());
    }

    #[test]
    fn extract_http_origin_normalizes_and_rejects_non_http() {
        assert_eq!(
            extract_http_origin("https://GitHub.com/DuyDev1205/GitTD.git").as_deref(),
            Some("https://github.com/")
        );
        assert_eq!(
            extract_http_origin("HTTPS://oauth2:secret@GitLab.Example.COM:8443/group/sub/repo.git")
                .as_deref(),
            Some("https://gitlab.example.com:8443/")
        );
        assert_eq!(
            extract_http_origin("http://User@127.0.0.1:8080/repo").as_deref(),
            Some("http://127.0.0.1:8080/")
        );
        assert_eq!(
            extract_http_origin("https://[::1]:9443/org/repo.git").as_deref(),
            Some("https://[::1]:9443/")
        );

        for non_http in [
            "",
            "git@github.com:DuyDev1205/GitTD.git",
            "ssh://git@gitlab.com/group/repo.git",
            "git://example.com/repo.git",
            "file:///tmp/repo",
            "/local/path/repo",
            "C:\\Users\\dev\\repo",
            "https://github.com/repo\n",
            "https://github.com/repo\0",
            "-https://github.com/repo",
            "https://github.com:notaport/repo",
            "https://",
        ] {
            assert_eq!(
                extract_http_origin(non_http),
                None,
                "expected None for {non_http:?}"
            );
        }
    }

    #[test]
    fn ephemeral_http_auth_builds_deduped_headers_redacts_debug_and_rejects_bad_inputs() {
        let token1 = concat!("glpat-", "FirstToken123456");
        let token2 = concat!("ghp_", "SecondToken654321");

        let auth = EphemeralHttpAuth::from_entries(&[
            (
                "https://oauth2@GitLab.com/org/repo-a.git".to_string(),
                "oauth2".to_string(),
                token1.to_string(),
            ),
            (
                // Duplicate normalized origin -> first wins
                "https://gitlab.com/other/repo-b.git".to_string(),
                "other".to_string(),
                "ignored-second".to_string(),
            ),
            (
                "https://github.com:8443/DuyDev1205/GitTD.git".to_string(),
                "x-access-token".to_string(),
                token2.to_string(),
            ),
        ])
        .unwrap();

        assert_eq!(auth.len(), 2);
        assert!(!auth.is_empty());

        // Debug must redact header values and never expose raw tokens or base64 creds
        let dbg = format!("{auth:?}");
        assert!(dbg.contains("[REDACTED]"));
        assert!(!dbg.contains(token1));
        assert!(!dbg.contains(token2));
        assert!(!dbg.contains("Basic "));

        let env_default = auth.env_map();
        assert_eq!(
            env_default.get("GIT_CONFIG_COUNT").map(String::as_str),
            Some("2")
        );
        assert_eq!(
            env_default.get("GIT_CONFIG_KEY_0").map(String::as_str),
            Some("http.https://gitlab.com/.extraHeader")
        );

        let env = auth.env_map_with_base(2);
        assert_eq!(env.get("GIT_CONFIG_COUNT").map(String::as_str), Some("4"));
        assert_eq!(env.get("GIT_TERMINAL_PROMPT").map(String::as_str), Some("0"));
        assert_eq!(
            env.get("GITTD_SKIP_CREDENTIAL_HELPER").map(String::as_str),
            Some("1")
        );
        assert_eq!(
            env.get("GIT_CONFIG_KEY_2").map(String::as_str),
            Some("http.https://gitlab.com/.extraHeader")
        );
        assert_eq!(
            env.get("GIT_CONFIG_VALUE_2").map(String::as_str),
            Some(format!("Authorization: Basic {}", B64.encode(format!("oauth2:{token1}"))).as_str())
        );
        assert_eq!(
            env.get("GIT_CONFIG_KEY_3").map(String::as_str),
            Some("http.https://github.com:8443/.extraHeader")
        );
        assert_eq!(
            env.get("GIT_CONFIG_VALUE_3").map(String::as_str),
            Some(
                format!(
                    "Authorization: Basic {}",
                    B64.encode(format!("x-access-token:{token2}"))
                )
                .as_str()
            )
        );

        // Rejects invalid origin, ':' in username, control chars, and empty secret
        assert!(EphemeralHttpAuth::from_entries(&[(
            "git@github.com:org/repo.git".to_string(),
            "oauth2".to_string(),
            "secret".to_string(),
        )])
        .is_err());
        assert!(EphemeralHttpAuth::from_entries(&[(
            "https://github.com/org/repo.git".to_string(),
            "user:colon".to_string(),
            "secret".to_string(),
        )])
        .is_err());
        assert!(EphemeralHttpAuth::from_entries(&[(
            "https://github.com/org/repo.git".to_string(),
            "user\n".to_string(),
            "secret".to_string(),
        )])
        .is_err());
        assert!(EphemeralHttpAuth::from_entries(&[(
            "https://github.com/org/repo.git".to_string(),
            "oauth2".to_string(),
            "".to_string(),
        )])
        .is_err());
        assert!(EphemeralHttpAuth::from_entries(&[(
            "https://github.com/org/repo.git".to_string(),
            "oauth2".to_string(),
            "sec\r\nret".to_string(),
        )])
        .is_err());
    }
}
