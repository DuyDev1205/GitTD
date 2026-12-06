use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::error::SecurityError;
use crate::sanitize::validate_no_flag_injection;

/// Metadata for a GPG secret key parsed from `gpg --list-secret-keys --with-colons`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GpgKeyInfo {
    pub key_id: String,
    pub fingerprint: String,
    pub algorithm: String,
    pub key_length: Option<u32>,
    pub user_ids: Vec<String>,
    pub created_at: Option<String>,
    pub expires_at: Option<String>,
    pub validity: String,
}

/// Active Git GPG signing configuration for a repository or global scope.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GpgConfigStatus {
    pub scope: String,
    pub commit_gpgsign: bool,
    pub user_signingkey: Option<String>,
}

/// Discover GPG secret keys via `gpg --list-secret-keys --with-colons`.
pub fn list_gpg_secret_keys() -> Result<Vec<GpgKeyInfo>, SecurityError> {
    let mut cmd = Command::new("gpg");
    crate::hide_console_window(&mut cmd);
    let output = cmd
        .args(["--list-secret-keys", "--with-colons"])
        .output()?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SecurityError::ProcessFailed(format!(
            "gpg --list-secret-keys failed: {}",
            stderr.trim()
        )));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_gpg_colons(&stdout))
}

/// Parse `gpg --list-secret-keys --with-colons` stdout into structured `GpgKeyInfo` records.
pub fn parse_gpg_colons(output: &str) -> Vec<GpgKeyInfo> {
    let mut keys: Vec<GpgKeyInfo> = Vec::new();
    let mut current: Option<GpgKeyInfo> = None;
    let mut expect_primary_fpr = false;

    for line in output.lines() {
        let fields: Vec<&str> = line.split(':').collect();
        if fields.is_empty() {
            continue;
        }
        match fields[0] {
            "sec" => {
                if let Some(prev) = current.take() {
                    keys.push(prev);
                }
                let validity = fields.get(1).copied().unwrap_or("").to_string();
                let key_length = fields.get(2).and_then(|s| s.parse::<u32>().ok());
                let algo_code = fields.get(3).copied().unwrap_or("");
                let key_id = fields.get(4).copied().unwrap_or("").to_string();
                let created_at = fields
                    .get(5)
                    .copied()
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let expires_at = fields
                    .get(6)
                    .copied()
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);

                current = Some(GpgKeyInfo {
                    key_id,
                    fingerprint: String::new(),
                    algorithm: gpg_algo_name(algo_code),
                    key_length,
                    user_ids: Vec::new(),
                    created_at,
                    expires_at,
                    validity,
                });
                expect_primary_fpr = true;
            }
            "ssb" => {
                expect_primary_fpr = false;
            }
            "fpr" => {
                if expect_primary_fpr {
                    if let Some(cur) = current.as_mut() {
                        if let Some(fpr) = fields.get(9) {
                            cur.fingerprint = (*fpr).to_string();
                        }
                    }
                    expect_primary_fpr = false;
                }
            }
            "uid" => {
                if let Some(cur) = current.as_mut() {
                    if let Some(uid) = fields.get(9).filter(|s| !s.is_empty()) {
                        cur.user_ids.push((*uid).to_string());
                    }
                }
            }
            _ => {}
        }
    }

    if let Some(last) = current {
        keys.push(last);
    }

    keys
}

fn gpg_algo_name(code: &str) -> String {
    match code {
        "1" => "RSA".to_string(),
        "16" => "ElGamal".to_string(),
        "17" => "DSA".to_string(),
        "18" => "ECDH".to_string(),
        "19" => "ECDSA".to_string(),
        "22" => "EdDSA".to_string(),
        other if !other.is_empty() => format!("algo-{other}"),
        _ => "unknown".to_string(),
    }
}

/// Validate a GPG signing key identifier or fingerprint against flag injection.
pub fn validate_gpg_key_id(key_id: &str) -> Result<(), SecurityError> {
    validate_no_flag_injection(key_id)?;
    if key_id.chars().any(char::is_whitespace) {
        return Err(SecurityError::InvalidInput(
            "GPG key ID cannot contain whitespace".to_string(),
        ));
    }
    if !key_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '@' | '.' | '_' | '-' | '+'))
    {
        return Err(SecurityError::InvalidInput(
            "GPG key ID contains unsupported characters".to_string(),
        ));
    }
    Ok(())
}

/// Configure `commit.gpgsign` and `user.signingkey` either for a specific repo or `--global`.
pub fn configure_gpg_signing(
    repo_path: Option<&Path>,
    key_id: &str,
    enable_sign: bool,
    global: bool,
) -> Result<GpgConfigStatus, SecurityError> {
    validate_gpg_key_id(key_id)?;

    let sign_val = if enable_sign { "true" } else { "false" };

    run_git_config(repo_path, global, &["commit.gpgsign", sign_val])?;
    run_git_config(repo_path, global, &["user.signingkey", key_id])?;

    Ok(GpgConfigStatus {
        scope: if global {
            "global".to_string()
        } else {
            "local".to_string()
        },
        commit_gpgsign: enable_sign,
        user_signingkey: Some(key_id.to_string()),
    })
}

/// Read current `commit.gpgsign` and `user.signingkey` settings for a repo or `--global`.
pub fn get_gpg_signing_config(
    repo_path: Option<&Path>,
    global: bool,
) -> Result<GpgConfigStatus, SecurityError> {
    let gpgsign_raw = read_git_config_opt(repo_path, global, "commit.gpgsign")?;
    let signingkey = read_git_config_opt(repo_path, global, "user.signingkey")?;

    let commit_gpgsign = gpgsign_raw
        .as_deref()
        .map(|s| s.eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    Ok(GpgConfigStatus {
        scope: if global {
            "global".to_string()
        } else {
            "local".to_string()
        },
        commit_gpgsign,
        user_signingkey: signingkey,
    })
}

fn run_git_config(
    repo_path: Option<&Path>,
    global: bool,
    kv_args: &[&str],
) -> Result<(), SecurityError> {
    let mut cmd = Command::new("git");
    crate::hide_console_window(&mut cmd);
    cmd.env("GIT_TERMINAL_PROMPT", "0");

    if global {
        cmd.arg("config").arg("--global");
    } else {
        let repo = repo_path.ok_or_else(|| {
            SecurityError::InvalidInput(
                "repo_path is required when configuring local GPG signing".to_string(),
            )
        })?;
        if !repo.is_dir() {
            return Err(SecurityError::InvalidInput(format!(
                "repository path is not a directory: {}",
                repo.display()
            )));
        }
        cmd.arg("-C").arg(repo).arg("config").arg("--local");
    }

    cmd.args(kv_args);
    let output = cmd.output()?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(SecurityError::ProcessFailed(format!(
            "git config failed: {}",
            stderr.trim()
        )));
    }
    Ok(())
}

fn read_git_config_opt(
    repo_path: Option<&Path>,
    global: bool,
    key: &str,
) -> Result<Option<String>, SecurityError> {
    let mut cmd = Command::new("git");
    crate::hide_console_window(&mut cmd);
    cmd.env("GIT_TERMINAL_PROMPT", "0");

    if global {
        cmd.args(["config", "--global", "--get", key]);
    } else {
        let repo = repo_path.ok_or_else(|| {
            SecurityError::InvalidInput(
                "repo_path is required when reading local GPG signing config".to_string(),
            )
        })?;
        if !repo.is_dir() {
            return Err(SecurityError::InvalidInput(format!(
                "repository path is not a directory: {}",
                repo.display()
            )));
        }
        cmd.arg("-C")
            .arg(repo)
            .args(["config", "--local", "--get", key]);
    }

    let output = cmd.output()?;
    if output.status.success() {
        let val = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(if val.is_empty() { None } else { Some(val) })
    } else if output.status.code() == Some(1) {
        // git config --get exits with code 1 when the key is unset.
        Ok(None)
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(SecurityError::ProcessFailed(format!(
            "git config --get failed: {}",
            stderr.trim()
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_util::TestDir;

    #[test]
    fn parses_gpg_with_colons_output() {
        let sample = "\
sec:u:255:22:AABBCCDDEEFF0011:1700000000:1800000000:::u:::scESC::::::23::0:
fpr:::::::::11223344556677889900AABBCCDDEEFF00112233:
grp:::::::::99887766554433221100:
uid:u::::1700000000::ABCDEF::Alice Developer <alice@gittd.dev>::::::::::0:
ssb:u:255:18:1111222233334444:1700000000::::::e::::::23:
fpr:::::::::AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:
";
        let keys = parse_gpg_colons(sample);
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].key_id, "AABBCCDDEEFF0011");
        assert_eq!(
            keys[0].fingerprint,
            "11223344556677889900AABBCCDDEEFF00112233"
        );
        assert_eq!(keys[0].algorithm, "EdDSA");
        assert_eq!(keys[0].key_length, Some(255));
        assert_eq!(
            keys[0].user_ids,
            vec!["Alice Developer <alice@gittd.dev>".to_string()]
        );
    }

    #[test]
    fn configures_local_repo_gpg_signing_and_blocks_flag_injection() {
        assert!(validate_gpg_key_id("--exec=evil").is_err());
        assert!(validate_gpg_key_id("AABB CCDD").is_err());
        assert!(validate_gpg_key_id("AABBCCDDEEFF0011").is_ok());

        let tmp = TestDir::new();
        let mut init_cmd = Command::new("git");
        crate::hide_console_window(&mut init_cmd);
        let init = init_cmd
            .arg("init")
            .arg(tmp.path())
            .output()
            .unwrap();
        assert!(init.status.success());

        let status = configure_gpg_signing(
            Some(tmp.path()),
            "AABBCCDDEEFF0011",
            true,
            false,
        )
        .unwrap();
        assert_eq!(status.scope, "local");
        assert!(status.commit_gpgsign);
        assert_eq!(status.user_signingkey.as_deref(), Some("AABBCCDDEEFF0011"));

        let read_back = get_gpg_signing_config(Some(tmp.path()), false).unwrap();
        assert_eq!(read_back, status);
    }
}
