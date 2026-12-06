use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use base64::engine::general_purpose::{STANDARD as B64, STANDARD_NO_PAD as B64_NO_PAD};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::SecurityError;
use crate::sanitize::validate_no_flag_injection;

/// Metadata describing an SSH key discovered or generated in `~/.ssh`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshKeyInfo {
    pub name: String,
    pub path: String,
    pub public_key_path: String,
    pub public_key: String,
    pub key_type: String,
    pub fingerprint: String,
    pub comment: String,
}

/// Result of testing SSH host connectivity with `ssh -T`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshTestResult {
    pub success: bool,
    pub host: String,
    pub exit_code: Option<i32>,
    pub message: String,
    pub authenticated_user: Option<String>,
}

/// Resolve the default `~/.ssh` directory for the current user.
pub fn default_ssh_dir() -> Result<PathBuf, SecurityError> {
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        return Ok(PathBuf::from(home).join(".ssh"));
    }
    Err(SecurityError::InvalidInput(
        "could not determine user home directory for ~/.ssh".to_string(),
    ))
}

/// Validate an SSH key filename (`id_ed25519_gittd`, etc.) against traversal and flag injection.
pub fn validate_ssh_key_name(name: &str) -> Result<(), SecurityError> {
    validate_no_flag_injection(name)?;
    if name == "." || name == ".." || name.contains("..") {
        return Err(SecurityError::PathTraversal(
            "SSH key name cannot contain '..'".to_string(),
        ));
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(SecurityError::InvalidInput(
            "SSH key name may only contain ASCII letters, digits, '-', '_', and '.'".to_string(),
        ));
    }
    Ok(())
}

/// Validate an SSH host target (`git@github.com`, `github.com`, etc.) against flag and shell injection.
pub fn validate_ssh_host(host: &str) -> Result<(), SecurityError> {
    validate_no_flag_injection(host)?;
    if host.chars().any(char::is_whitespace) {
        return Err(SecurityError::InvalidInput(
            "SSH host cannot contain whitespace".to_string(),
        ));
    }
    if !host
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@' | '[' | ']' | ':'))
    {
        return Err(SecurityError::InvalidInput(
            "SSH host contains unsupported characters".to_string(),
        ));
    }
    if host.starts_with('@') || host.ends_with('@') {
        return Err(SecurityError::InvalidInput(
            "invalid SSH user@host specification".to_string(),
        ));
    }
    Ok(())
}

/// Generate a new Ed25519 SSH key pair using `ssh-keygen` and return its metadata + SHA-256 fingerprint.
pub fn generate_ed25519_key(
    ssh_dir: Option<&Path>,
    name: &str,
    comment: &str,
    passphrase: Option<&str>,
) -> Result<SshKeyInfo, SecurityError> {
    validate_ssh_key_name(name)?;
    if comment.chars().any(|c| c == '\0' || c.is_control()) {
        return Err(SecurityError::InvalidInput(
            "SSH key comment contains NUL or control characters".to_string(),
        ));
    }
    if let Some(pp) = passphrase {
        if pp.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
            return Err(SecurityError::InvalidInput(
                "SSH passphrase contains invalid control characters".to_string(),
            ));
        }
    }

    let dir = match ssh_dir {
        Some(d) => d.to_path_buf(),
        None => default_ssh_dir()?,
    };

    if !dir.exists() {
        fs::create_dir_all(&dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
        }
    }

    let priv_path = dir.join(name);
    let pub_path = dir.join(format!("{name}.pub"));
    if priv_path.exists() || pub_path.exists() {
        return Err(SecurityError::InvalidInput(format!(
            "SSH key '{name}' already exists in {}",
            dir.display()
        )));
    }

    let mut cmd = Command::new("ssh-keygen");
    crate::hide_console_window(&mut cmd);
    let output = cmd
        .arg("-t")
        .arg("ed25519")
        .arg("-C")
        .arg(comment)
        .arg("-f")
        .arg(&priv_path)
        .arg("-N")
        .arg(passphrase.unwrap_or(""))
        .arg("-q")
        .output()?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SecurityError::ProcessFailed(format!(
            "ssh-keygen failed: {}",
            stderr.trim()
        )));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&priv_path, fs::Permissions::from_mode(0o600));
        let _ = fs::set_permissions(&pub_path, fs::Permissions::from_mode(0o644));
    }

    let fingerprint = fingerprint_via_ssh_keygen(&pub_path)
        .or_else(|_| {
            let pub_str = fs::read_to_string(&pub_path)?;
            compute_public_key_fingerprint(&pub_str)
        })?;

    read_pub_key_info(&priv_path, &pub_path, Some(fingerprint))
}

/// List all SSH public keys found in `ssh_dir` (defaults to `~/.ssh`).
pub fn list_ssh_keys(ssh_dir: Option<&Path>) -> Result<Vec<SshKeyInfo>, SecurityError> {
    let dir = match ssh_dir {
        Some(d) => d.to_path_buf(),
        None => default_ssh_dir()?,
    };
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut keys = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("pub") {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown");
        let priv_path = dir.join(stem);
        if let Ok(info) = read_pub_key_info(&priv_path, &path, None) {
            keys.push(info);
        }
    }

    keys.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(keys)
}

fn read_pub_key_info(
    priv_path: &Path,
    pub_path: &Path,
    known_fingerprint: Option<String>,
) -> Result<SshKeyInfo, SecurityError> {
    let public_key = fs::read_to_string(pub_path)?.trim().to_string();
    let (key_type, _, comment) = parse_public_key_parts(&public_key)?;
    let fingerprint = match known_fingerprint {
        Some(fp) => fp,
        None => compute_public_key_fingerprint(&public_key)?,
    };

    let name = pub_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("key")
        .to_string();

    Ok(SshKeyInfo {
        name,
        path: priv_path.to_string_lossy().into_owned(),
        public_key_path: pub_path.to_string_lossy().into_owned(),
        public_key,
        key_type,
        fingerprint,
        comment,
    })
}

fn parse_public_key_parts(line: &str) -> Result<(String, String, String), SecurityError> {
    let trimmed = line.trim();
    let mut parts = trimmed.splitn(3, char::is_whitespace);
    let key_type = parts
        .next()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| SecurityError::InvalidInput("empty SSH public key".to_string()))?;
    let key_b64 = parts
        .next()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| SecurityError::InvalidInput("missing SSH public key data".to_string()))?;
    let comment = parts.next().unwrap_or("").trim().to_string();
    Ok((key_type.to_string(), key_b64.to_string(), comment))
}

/// Compute the OpenSSH `SHA256:<base64>` fingerprint directly from a public key line.
pub fn compute_public_key_fingerprint(public_key_line: &str) -> Result<String, SecurityError> {
    let (_, key_b64, _) = parse_public_key_parts(public_key_line)?;
    let blob = B64
        .decode(key_b64.as_bytes())
        .map_err(|e| SecurityError::InvalidInput(format!("invalid SSH public key base64: {e}")))?;
    let digest = Sha256::digest(&blob);
    Ok(format!("SHA256:{}", B64_NO_PAD.encode(digest)))
}

/// Run `ssh-keygen -l -E sha256 -f <pub_path>` and parse the `SHA256:...` fingerprint.
pub fn fingerprint_via_ssh_keygen(pub_path: &Path) -> Result<String, SecurityError> {
    let mut cmd = Command::new("ssh-keygen");
    crate::hide_console_window(&mut cmd);
    let output = cmd
        .arg("-l")
        .arg("-E")
        .arg("sha256")
        .arg("-f")
        .arg(pub_path)
        .output()?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SecurityError::ProcessFailed(format!(
            "ssh-keygen -l failed: {}",
            stderr.trim()
        )));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_ssh_keygen_fingerprint(&stdout)
}

/// Parse `SHA256:...` from `ssh-keygen -l -E sha256` output.
pub fn parse_ssh_keygen_fingerprint(output: &str) -> Result<String, SecurityError> {
    for token in output.split_whitespace() {
        if token.starts_with("SHA256:") && token.len() > 7 {
            return Ok(token.to_string());
        }
    }
    Err(SecurityError::ProcessFailed(format!(
        "could not find SHA256 fingerprint in ssh-keygen output: {}",
        output.trim()
    )))
}

/// Test SSH host connectivity with `ssh -T` using strict host-key checking (`BatchMode=yes`, `ConnectTimeout=10`).
///
/// NEVER sets `StrictHostKeyChecking=no`.
pub fn test_ssh_connection(
    host: &str,
    port: Option<u16>,
    identity_file: Option<&Path>,
) -> Result<SshTestResult, SecurityError> {
    validate_ssh_host(host)?;

    let mut cmd = Command::new("ssh");
    crate::hide_console_window(&mut cmd);
    cmd.arg("-T")
        .arg("-o")
        .arg("BatchMode=yes")
        .arg("-o")
        .arg("ConnectTimeout=10")
        .arg("-o")
        .arg("StrictHostKeyChecking=yes");

    if let Some(p) = port {
        cmd.arg("-p").arg(p.to_string());
    }

    if let Some(id_path) = identity_file {
        let path_str = id_path.to_string_lossy();
        if path_str.starts_with('-') || path_str.chars().any(|c| c == '\0' || c.is_control()) {
            return Err(SecurityError::InvalidInput(
                "invalid identity file path".to_string(),
            ));
        }
        cmd.arg("-i")
            .arg(id_path)
            .arg("-o")
            .arg("IdentitiesOnly=yes");
    }

    cmd.arg("--").arg(host);

    let output = cmd.output()?;
    let exit_code = output.status.code();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let combined = match (stdout.is_empty(), stderr.is_empty()) {
        (true, true) => String::new(),
        (false, true) => stdout,
        (true, false) => stderr,
        (false, false) => format!("{stdout}\n{stderr}"),
    };

    let lower = combined.to_ascii_lowercase();
    // GitHub/Bitbucket return exit code 1 even on successful auth because shell access is disabled.
    let auth_banner_ok = lower.contains("successfully authenticated")
        || lower.contains("welcome to gitlab")
        || lower.contains("authenticated via ssh key");

    let success = output.status.success() || auth_banner_ok;
    let authenticated_user = extract_authenticated_user(&combined);

    Ok(SshTestResult {
        success,
        host: host.to_string(),
        exit_code,
        message: combined,
        authenticated_user,
    })
}

fn extract_authenticated_user(banner: &str) -> Option<String> {
    // GitHub: "Hi <username>! You've successfully authenticated..."
    if let Some(rest) = banner.strip_prefix("Hi ") {
        if let Some((user, _)) = rest.split_once('!') {
            return Some(user.trim().to_string());
        }
    }
    // GitLab: "Welcome to GitLab, @<username>!"
    if let Some(idx) = banner.find("Welcome to GitLab, @") {
        let rest = &banner[idx + "Welcome to GitLab, @".len()..];
        if let Some((user, _)) = rest.split_once('!') {
            return Some(user.trim().to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_util::TestDir;

    #[test]
    fn ssh_validation_blocks_flag_and_shell_injection() {
        assert!(validate_ssh_host("git@github.com").is_ok());
        assert!(validate_ssh_host("gitlab.example.com").is_ok());
        assert!(validate_ssh_host("-oProxyCommand=calc").is_err());
        assert!(validate_ssh_host("git@github.com;rm -rf /").is_err());
        assert!(validate_ssh_host("git@github.com\n-oPermitLocalCommand=yes").is_err());

        assert!(validate_ssh_key_name("id_ed25519_gittd").is_ok());
        assert!(validate_ssh_key_name("../id_rsa").is_err());
        assert!(validate_ssh_key_name("-evil").is_err());
    }

    #[test]
    fn parse_and_compute_ssh_fingerprint() {
        let parsed = parse_ssh_keygen_fingerprint(
            "256 SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU user@host (ED25519)\n",
        )
        .unwrap();
        assert_eq!(parsed, "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU");

        // Known empty-blob test vector check for deterministic SHA-256 base64 encoding.
        let sample_pub = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl test@gittd";
        let fp = compute_public_key_fingerprint(sample_pub).unwrap();
        assert!(fp.starts_with("SHA256:"));
        assert!(!fp.ends_with('='));
    }

    #[test]
    fn generate_and_list_ed25519_ssh_key_in_temp_dir() {
        let tmp = TestDir::new();
        let info = generate_ed25519_key(
            Some(tmp.path()),
            "id_ed25519_test",
            "test@gittd.dev",
            None,
        )
        .unwrap();

        assert_eq!(info.name, "id_ed25519_test");
        assert_eq!(info.key_type, "ssh-ed25519");
        assert_eq!(info.comment, "test@gittd.dev");
        assert!(info.fingerprint.starts_with("SHA256:"));
        assert!(info.public_key.starts_with("ssh-ed25519 "));
        assert!(Path::new(&info.path).exists());
        assert!(Path::new(&info.public_key_path).exists());

        let listed = list_ssh_keys(Some(tmp.path())).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].fingerprint, info.fingerprint);
        assert_eq!(listed[0].public_key, info.public_key);
    }
}
