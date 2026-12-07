use crate::error::{GitError, Result};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[derive(Debug, Clone)]
pub struct GitOutput {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub status_code: Option<i32>,
}

impl GitOutput {
    pub fn stdout_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
}

/// Validates free-form text (such as commit messages or patches) only contains no NUL bytes.
pub fn validate_text_no_nul(value: &str, field: &str) -> Result<()> {
    if value.contains('\0') {
        return Err(GitError::ArgumentInjection {
            field: field.to_string(),
            reason: "contains NUL byte".to_string(),
        });
    }
    Ok(())
}

/// Validates a CLI token (ref, path, remote name, URL) has no NUL/control bytes and does not start with `-`.
pub fn validate_arg_safe(value: &str, field: &str) -> Result<()> {
    if value.is_empty() {
        return Err(GitError::InvalidInput {
            field: field.to_string(),
            reason: "must not be empty".to_string(),
        });
    }
    if value.starts_with('-') {
        return Err(GitError::ArgumentInjection {
            field: field.to_string(),
            reason: "must not start with '-'".to_string(),
        });
    }
    for ch in value.chars() {
        if ch == '\0' || ch.is_control() {
            return Err(GitError::ArgumentInjection {
                field: field.to_string(),
                reason: "contains NUL or control character".to_string(),
            });
        }
    }
    Ok(())
}

/// Validates a revision / ref / SHA expression (e.g. `main`, `origin/main`, `HEAD~1`, `stash@{0}`).
pub fn validate_ref_or_rev(rev: &str, field: &str) -> Result<()> {
    validate_arg_safe(rev, field)?;
    if rev.chars().any(char::is_whitespace) {
        return Err(GitError::ArgumentInjection {
            field: field.to_string(),
            reason: "must not contain whitespace".to_string(),
        });
    }
    Ok(())
}

/// Validates a new or existing branch/tag name against `git check-ref-format` safety rules.
pub fn validate_ref_name(name: &str, field: &str) -> Result<()> {
    validate_ref_or_rev(name, field)?;
    if name.starts_with('/')
        || name.ends_with('/')
        || name.ends_with('.')
        || name.ends_with(".lock")
        || name.contains("..")
        || name.contains("//")
        || name.contains("@{")
        || name == "@"
    {
        return Err(GitError::InvalidInput {
            field: field.to_string(),
            reason: format!("invalid git ref name: {name}"),
        });
    }
    for forbidden in ['~', '^', ':', '?', '*', '[', '\\'] {
        if name.contains(forbidden) {
            return Err(GitError::InvalidInput {
                field: field.to_string(),
                reason: format!("ref name contains forbidden character `{forbidden}`"),
            });
        }
    }
    Ok(())
}

/// Validates a repository-relative path argument (no NUL/control, no leading `-`).
pub fn validate_path_arg(path: &str, field: &str) -> Result<()> {
    validate_arg_safe(path, field)?;
    Ok(())
}

/// Validates a remote URL against flag injection and dangerous git transport helpers (`ext::`, `fd::`).
pub fn validate_remote_url(url: &str) -> Result<()> {
    validate_arg_safe(url, "remote_url")?;
    if url.chars().any(char::is_whitespace) {
        return Err(GitError::ArgumentInjection {
            field: "remote_url".to_string(),
            reason: "must not contain whitespace".to_string(),
        });
    }
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("ext::") || lower.contains("::ext::") || lower.starts_with("fd::") {
        return Err(GitError::ArgumentInjection {
            field: "remote_url".to_string(),
            reason: "disallowed git remote helper protocol".to_string(),
        });
    }
    Ok(())
}

/// Strips Windows verbatim (`\\?\` and `\\?\UNC\`) prefixes for clean user-facing paths.
pub fn clean_display_path(path: &Path) -> String {
    #[cfg(windows)]
    {
        let s = path.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{rest}");
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
        s.into_owned()
    }
    #[cfg(not(windows))]
    {
        path.to_string_lossy().into_owned()
    }
}

/// Validates that `repo` exists, is a directory, and is a valid Git repository.
pub async fn validate_repo_dir(repo: &Path) -> Result<PathBuf> {
    let repo_str = repo.to_string_lossy();
    validate_text_no_nul(&repo_str, "repo")?;

    let meta = tokio::fs::metadata(repo)
        .await
        .map_err(|_| GitError::RepoNotFound(repo.to_path_buf()))?;
    if !meta.is_dir() {
        return Err(GitError::RepoNotFound(repo.to_path_buf()));
    }

    let canon = std::fs::canonicalize(repo).unwrap_or_else(|_| repo.to_path_buf());
    let cleaned = PathBuf::from(clean_display_path(&canon));
    let resolved = if cleaned.is_dir() { cleaned } else { canon };

    // Fast path: avoid spawning `git.exe` when `.git` (dir or worktree file) exists directly.
    if resolved.join(".git").exists() {
        return Ok(resolved);
    }

    // Fallback for bare repositories or nested subdirectories.
    let out = run_git_raw(Some(&resolved), &["rev-parse", "--git-dir"], None, None).await;
    match out {
        Ok(_) => Ok(resolved),
        Err(_) => Err(GitError::NotARepo(repo.to_path_buf())),
    }
}

/// Resolves `rel_path` strictly inside `repo` root and forbids `.git` internal writes.
pub fn ensure_within_repo(repo: &Path, rel_path: &str) -> Result<PathBuf> {
    validate_path_arg(rel_path, "path")?;

    let canonical_repo = std::fs::canonicalize(repo)
        .map_err(|_| GitError::RepoNotFound(repo.to_path_buf()))?;

    let rel = Path::new(rel_path);
    if rel.is_absolute() {
        return Err(GitError::PathTraversal(rel_path.to_string()));
    }

    let mut normalized = PathBuf::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => {
                if normalized.as_os_str().is_empty() && part == ".git" {
                    return Err(GitError::PathTraversal(rel_path.to_string()));
                }
                normalized.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(GitError::PathTraversal(rel_path.to_string()));
            }
        }
    }

    if normalized.as_os_str().is_empty() {
        return Err(GitError::PathTraversal(rel_path.to_string()));
    }

    let candidate = canonical_repo.join(&normalized);
    if candidate.exists() {
        let canon = std::fs::canonicalize(&candidate)?;
        if !canon.starts_with(&canonical_repo) {
            return Err(GitError::PathTraversal(rel_path.to_string()));
        }
        Ok(canon)
    } else if let Some(parent) = candidate.parent() {
        if parent.exists() {
            let canon_parent = std::fs::canonicalize(parent)?;
            if !canon_parent.starts_with(&canonical_repo) {
                return Err(GitError::PathTraversal(rel_path.to_string()));
            }
        }
        Ok(candidate)
    } else {
        Err(GitError::PathTraversal(rel_path.to_string()))
    }
}

/// Executes `git` asynchronously with `GIT_TERMINAL_PROMPT=0` and optional ephemeral env vars.
pub async fn run_git_raw(
    repo: Option<&Path>,
    args: &[&str],
    env_overrides: Option<&HashMap<String, String>>,
    stdin_bytes: Option<&[u8]>,
) -> Result<GitOutput> {
    run_git_raw_inner(repo, args, env_overrides, stdin_bytes, false).await
}

/// Executes a read-only `git` command with `GIT_OPTIONAL_LOCKS=0` to avoid `index.lock` contention.
pub async fn run_git_raw_readonly(repo: Option<&Path>, args: &[&str]) -> Result<GitOutput> {
    run_git_raw_inner(repo, args, None, None, true).await
}

async fn run_git_raw_inner(
    repo: Option<&Path>,
    args: &[&str],
    env_overrides: Option<&HashMap<String, String>>,
    stdin_bytes: Option<&[u8]>,
    optional_locks_zero: bool,
) -> Result<GitOutput> {
    for arg in args {
        if arg.contains('\0') {
            return Err(GitError::ArgumentInjection {
                field: "git_arg".to_string(),
                reason: "contains NUL byte".to_string(),
            });
        }
    }

    let mut cmd = Command::new("git");
    if let Some(dir) = repo {
        cmd.current_dir(dir);
    }

    // Ensure consistent, non-interactive output across locales and unquoted UTF-8 paths.
    cmd.args(["-c", "core.quotePath=false"]);
    if env_overrides
        .and_then(|envs| envs.get("GITTD_SKIP_CREDENTIAL_HELPER"))
        .is_some_and(|v| v == "1")
    {
        cmd.args(["-c", "credential.helper="]);
    }
    cmd.args(args);

    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("LC_ALL", "C");
    if optional_locks_zero {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }

    if let Some(envs) = env_overrides {
        for (k, v) in envs {
            if k == "GITTD_SKIP_CREDENTIAL_HELPER" {
                continue;
            }
            validate_text_no_nul(k, "env_key")?;
            validate_text_no_nul(v, "env_val")?;
            cmd.env(k, v);
        }
    }

    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    if stdin_bytes.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn()?;

    if let Some(bytes) = stdin_bytes {
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(bytes).await?;
            stdin.shutdown().await?;
        }
    }

    let output = child.wait_with_output().await?;
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let code = output.status.code();

    if !output.status.success() {
        let cmd_desc = format!("git {}", args.join(" "));
        return Err(GitError::CommandFailed {
            command: cmd_desc,
            code,
            stderr,
        });
    }

    Ok(GitOutput {
        stdout: output.stdout,
        stderr,
        status_code: code,
    })
}

/// Validates `repo` is an existing git repository before running `git`.
pub async fn run_git_in_repo(
    repo: &Path,
    args: &[&str],
    env_overrides: Option<&HashMap<String, String>>,
    stdin_bytes: Option<&[u8]>,
) -> Result<GitOutput> {
    let canonical = validate_repo_dir(repo).await?;
    run_git_raw(Some(&canonical), args, env_overrides, stdin_bytes).await
}

/// Validates `repo` is an existing git repository before running a read-only `git` command.
pub async fn run_git_in_repo_readonly(repo: &Path, args: &[&str]) -> Result<GitOutput> {
    let canonical = validate_repo_dir(repo).await?;
    run_git_raw_readonly(Some(&canonical), args).await
}
