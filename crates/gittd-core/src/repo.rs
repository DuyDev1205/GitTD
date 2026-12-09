use crate::diff::{parse_diff_output, parse_single_file_diff, synthesize_untracked_diff, FileDiff};
use crate::error::{GitError, Result};
use crate::git::{
    clean_display_path, ensure_within_repo, run_git_in_repo_readonly, run_git_raw,
    run_git_raw_readonly, validate_path_arg, validate_ref_name, validate_ref_or_rev,
    validate_remote_url, validate_repo_dir, validate_text_no_nul,
};
use crate::layout::{compute_layout, GraphEdge, LayoutInput};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RepoState {
    Clean,
    Merging,
    Rebasing,
    CherryPicking,
    Reverting,
    Bisecting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GpgStatus {
    Good,
    Bad,
    Untrusted,
    Expired,
    ExpiredKey,
    Revoked,
    Error,
    NoKey,
    None,
}

impl GpgStatus {
    pub fn from_git_code(code: &str) -> Self {
        match code.trim() {
            "G" => Self::Good,
            "B" => Self::Bad,
            "U" => Self::Untrusted,
            "X" => Self::Expired,
            "Y" => Self::ExpiredKey,
            "R" => Self::Revoked,
            "E" => Self::Error,
            "N" => Self::NoKey,
            _ => Self::None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoInfo {
    pub path: String,
    pub name: String,
    pub head_branch: Option<String>,
    pub head_sha: Option<String>,
    pub is_detached: bool,
    pub repo_state: RepoState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_git_repo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickPath {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrowseResponse {
    pub current: String,
    pub parent: Option<String>,
    pub is_current_git_repo: bool,
    pub drives: Vec<String>,
    pub quick_paths: Vec<QuickPath>,
    pub entries: Vec<DirEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RefType {
    Head,
    Local,
    Remote,
    Tag,
    Stash,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphRef {
    pub name: String,
    pub ref_type: RefType,
    pub is_head: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommitNode {
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub summary: String,
    pub body: String,
    pub author_name: String,
    pub author_email: String,
    pub author_date: String,
    pub committer_date: String,
    pub gpg_status: GpgStatus,
    pub gpg_signer: Option<String>,
    pub refs: Vec<GraphRef>,
    pub lane: usize,
    pub color_index: usize,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphResponse {
    pub nodes: Vec<CommitNode>,
    pub max_lanes: usize,
    pub has_more: bool,
    pub head_branch: Option<String>,
    pub head_sha: Option<String>,
    pub is_detached: bool,
    pub repo_state: RepoState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatusEntry {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub xy: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatusResponse {
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub staged: Vec<StatusEntry>,
    pub unstaged: Vec<StatusEntry>,
    pub untracked: Vec<StatusEntry>,
    pub conflicted: Vec<StatusEntry>,
    pub repo_state: RepoState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchInfo {
    pub name: String,
    pub sha: String,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub is_head: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteBranchInfo {
    pub name: String,
    pub remote: String,
    pub short_name: String,
    pub sha: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteInfo {
    pub name: String,
    pub fetch_url: String,
    pub push_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagInfo {
    pub name: String,
    pub sha: String,
    pub is_annotated: bool,
    pub message: Option<String>,
    pub tagger: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StashInfo {
    pub index: usize,
    pub sha: String,
    pub message: String,
    pub branch: Option<String>,
    pub date: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeInfo {
    pub path: String,
    pub head_sha: Option<String>,
    pub branch: Option<String>,
    pub is_bare: bool,
    pub is_main: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SubmoduleInfo {
    pub name: String,
    pub path: String,
    pub sha: String,
    pub url: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefsResponse {
    pub local_branches: Vec<BranchInfo>,
    pub remote_branches: Vec<RemoteBranchInfo>,
    pub remotes: Vec<RemoteInfo>,
    pub tags: Vec<TagInfo>,
    pub stashes: Vec<StashInfo>,
    pub worktrees: Vec<WorktreeInfo>,
    pub submodules: Vec<SubmoduleInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoSnapshotResponse {
    pub graph: GraphResponse,
    pub refs: RefsResponse,
    pub status: Option<StatusResponse>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommitFileChange {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
    pub is_binary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommitDetail {
    pub commit: CommitNode,
    pub files: Vec<CommitFileChange>,
    pub raw_gpg_output: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlameLine {
    pub line_number: usize,
    pub sha: String,
    pub orig_line: usize,
    pub author: String,
    pub author_mail: String,
    pub author_time: i64,
    pub summary: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlameResponse {
    pub path: String,
    pub rev: String,
    pub lines: Vec<BlameLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReflogEntry {
    pub sha: String,
    pub short_sha: String,
    pub selector: String,
    pub action: String,
    pub date: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompareResponse {
    pub base: String,
    pub head: String,
    pub files: Vec<CommitFileChange>,
    pub total_additions: usize,
    pub total_deletions: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileHistoryResponse {
    pub path: String,
    pub commits: Vec<CommitNode>,
}

/// Returns the installed Git CLI version string.
pub async fn git_version() -> Result<String> {
    let out = run_git_raw(None, &["--version"], None, None).await?;
    let raw = out.stdout_lossy();
    let trimmed = raw.trim();
    Ok(trimmed
        .strip_prefix("git version ")
        .unwrap_or(trimmed)
        .to_string())
}

/// Opens and validates an existing Git repository.
pub async fn open_repo(path: &Path) -> Result<RepoInfo> {
    let canonical = validate_repo_dir(path).await?;
    let (head_branch, head_sha, is_detached) = read_head_info(&canonical).await;
    let repo_state = detect_repo_state(&canonical).await;
    let clean_path = clean_display_path(&canonical);
    let name = canonical
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| clean_path.clone());

    Ok(RepoInfo {
        path: clean_path,
        name,
        head_branch,
        head_sha,
        is_detached,
        repo_state,
    })
}

/// Initializes a new Git repository at `path` with optional `default_branch`.
pub async fn init_repo(path: &Path, default_branch: Option<&str>) -> Result<RepoInfo> {
    let path_str = path.to_string_lossy();
    validate_text_no_nul(&path_str, "path")?;
    if path_str.starts_with('-') {
        return Err(GitError::ArgumentInjection {
            field: "path".to_string(),
            reason: "must not start with '-'".to_string(),
        });
    }

    if let Some(branch) = default_branch {
        validate_ref_name(branch, "default_branch")?;
    }

    tokio::fs::create_dir_all(path).await?;

    let mut args: Vec<&str> = vec!["init"];
    if let Some(branch) = default_branch {
        args.push("-b");
        args.push(branch);
    }
    args.push("--");
    args.push(path_str.as_ref());

    run_git_raw(None, &args, None, None).await?;
    open_repo(path).await
}

/// Clones a remote Git repository with optional shallow `depth` and ephemeral `askpass_env`.
pub async fn clone_repo(
    url: &str,
    destination: &Path,
    depth: Option<u32>,
    askpass_env: Option<&HashMap<String, String>>,
) -> Result<RepoInfo> {
    validate_remote_url(url)?;
    let dest_str = destination.to_string_lossy();
    validate_text_no_nul(&dest_str, "destination")?;
    if dest_str.is_empty() || dest_str.starts_with('-') {
        return Err(GitError::ArgumentInjection {
            field: "destination".to_string(),
            reason: "invalid destination path".to_string(),
        });
    }

    if let Some(parent) = destination.parent() {
        if !parent.as_os_str().is_empty() {
            tokio::fs::create_dir_all(parent).await?;
        }
    }

    let depth_str = depth.map(|d| d.to_string());
    let mut args: Vec<&str> = vec![
        "-c",
        "protocol.version=2",
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        "-c",
        "fetch.parallel=0",
        "clone",
    ];
    if let Some(ref d) = depth_str {
        args.push("--depth");
        args.push(d);
    }
    args.push("--");
    args.push(url);
    args.push(dest_str.as_ref());

    run_git_raw(None, &args, askpass_env, None).await?;
    open_repo(destination).await
}

/// Safely browses directories on the local filesystem without spawning a shell.
pub async fn browse_directory(path: Option<&Path>) -> Result<BrowseResponse> {
    let target = match path {
        Some(p) => {
            let s = p.to_string_lossy();
            validate_text_no_nul(&s, "path")?;
            normalize_browse_input(p)
        }
        None => default_browse_root(),
    };

    let canonical = tokio::fs::canonicalize(&target)
        .await
        .map_err(|_| GitError::RepoNotFound(target.clone()))?;
    let meta = tokio::fs::metadata(&canonical).await?;
    if !meta.is_dir() {
        return Err(GitError::RepoNotFound(canonical));
    }

    let current = clean_display_path(&canonical);
    let clean_current_path = PathBuf::from(&current);
    let parent = if is_drive_or_fs_root(&clean_current_path) {
        None
    } else {
        clean_current_path.parent().map(clean_display_path)
    };
    let is_current_git_repo = canonical.join(".git").exists();
    let drives = enumerate_drives();
    let quick_paths = collect_quick_paths();

    let mut entries = Vec::new();
    let mut read_dir = tokio::fs::read_dir(&canonical).await?;
    while let Ok(Some(entry)) = read_dir.next_entry().await {
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_noisy_system_folder(&name) {
            continue;
        }
        let entry_path = entry.path();
        let is_dir = match entry.file_type().await {
            Ok(ft) if ft.is_dir() => true,
            Ok(ft) if ft.is_symlink() => tokio::fs::metadata(&entry_path)
                .await
                .map(|m| m.is_dir())
                .unwrap_or(false),
            Ok(_) => false,
            Err(_) => tokio::fs::metadata(&entry_path)
                .await
                .map(|m| m.is_dir())
                .unwrap_or(false),
        };
        if !is_dir {
            continue;
        }
        let is_git_repo = entry_path.join(".git").exists();
        entries.push(DirEntry {
            name,
            path: clean_display_path(&entry_path),
            is_dir,
            is_git_repo,
        });
    }

    entries.sort_by_key(|a| (!a.is_git_repo, a.name.to_lowercase()));

    Ok(BrowseResponse {
        current,
        parent,
        is_current_git_repo,
        drives,
        quick_paths,
        entries,
    })
}

fn normalize_browse_input(p: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let s = p.to_string_lossy();
        let trimmed = s.trim();
        let bytes = trimmed.as_bytes();
        if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return PathBuf::from(format!("{trimmed}\\"));
        }
        PathBuf::from(trimmed)
    }
    #[cfg(not(windows))]
    {
        p.to_path_buf()
    }
}

fn is_drive_or_fs_root(p: &Path) -> bool {
    if p.parent().is_none() {
        return true;
    }
    #[cfg(windows)]
    {
        let s = p.to_string_lossy();
        let b = s.as_bytes();
        if b.len() == 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/') {
            return true;
        }
    }
    false
}

fn is_noisy_system_folder(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "$recycle.bin" | "system volume information" | "config.msi"
    )
}

fn enumerate_drives() -> Vec<String> {
    #[cfg(windows)]
    {
        let mut drives = Vec::new();
        for ch in b'A'..=b'Z' {
            let root = format!("{}:\\", ch as char);
            if Path::new(&root).exists() {
                drives.push(root);
            }
        }
        drives
    }
    #[cfg(not(windows))]
    {
        vec!["/".to_string()]
    }
}

fn collect_quick_paths() -> Vec<QuickPath> {
    let mut candidates: Vec<(&str, PathBuf)> = Vec::new();
    let home = default_browse_root();
    candidates.push(("Home", home.clone()));
    candidates.push(("Desktop", home.join("Desktop")));
    candidates.push(("Documents", home.join("Documents")));

    #[cfg(windows)]
    {
        candidates.push(("GitLab", PathBuf::from(r"D:\GitLab")));
        candidates.push(("Projects (D:)", PathBuf::from(r"D:\Projects")));
        candidates.push(("Projects (C:)", PathBuf::from(r"C:\Projects")));
        candidates.push(("Dev (C:)", PathBuf::from(r"C:\Dev")));
    }

    candidates.push(("Projects", home.join("Projects")));
    candidates.push(("GitHub", home.join("Documents").join("GitHub")));

    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for (label, p) in candidates {
        if !p.is_dir() {
            continue;
        }
        let resolved = std::fs::canonicalize(&p).unwrap_or(p);
        let cleaned = clean_display_path(&resolved);
        let dedup_key = if cfg!(windows) {
            cleaned.to_ascii_lowercase()
        } else {
            cleaned.clone()
        };
        if seen.insert(dedup_key) {
            out.push(QuickPath {
                name: label.to_string(),
                path: cleaned,
            });
        }
    }
    out
}

fn default_browse_root() -> PathBuf {
    #[cfg(windows)]
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile);
    }
    #[cfg(not(windows))]
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home);
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Resolves `.git` directory in pure Rust for standard repos, linked worktrees, and bare repos.
pub(crate) fn resolve_git_dir_fast(repo: &Path) -> Option<PathBuf> {
    let dot_git = repo.join(".git");
    if dot_git.is_dir() {
        return Some(dot_git);
    }
    if dot_git.is_file() {
        let content = std::fs::read_to_string(&dot_git).ok()?;
        let trimmed = content.trim();
        let target = trimmed.strip_prefix("gitdir:")?.trim();
        if target.is_empty() {
            return None;
        }
        let resolved = if Path::new(target).is_relative() {
            repo.join(target)
        } else {
            PathBuf::from(target)
        };
        if resolved.is_dir() {
            return Some(resolved);
        }
    }
    if repo.join("HEAD").is_file() && repo.join("objects").is_dir() && repo.join("refs").is_dir() {
        return Some(repo.to_path_buf());
    }
    None
}

/// Resolves the shared `commondir` for a linked worktree (or returns `git_dir` itself).
pub(crate) fn resolve_common_git_dir(git_dir: &Path) -> PathBuf {
    let commondir_file = git_dir.join("commondir");
    if commondir_file.is_file() {
        if let Ok(content) = std::fs::read_to_string(&commondir_file) {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                let candidate = if Path::new(trimmed).is_relative() {
                    git_dir.join(trimmed)
                } else {
                    PathBuf::from(trimmed)
                };
                if candidate.is_dir() {
                    return std::fs::canonicalize(&candidate).unwrap_or(candidate);
                }
            }
        }
    }
    git_dir.to_path_buf()
}

fn has_reftable(common_dir: &Path) -> bool {
    common_dir.join("refs").join("reftable").is_dir() || common_dir.join("reftable").is_dir()
}

fn is_hex_sha(s: &str) -> bool {
    (s.len() == 40 || s.len() == 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn resolve_ref_sha_fast(common_dir: &Path, ref_name: &str) -> Option<String> {
    let mut current_ref = ref_name.to_string();
    for _ in 0..3 {
        let loose_path = common_dir.join(&current_ref);
        if loose_path.is_file() {
            if let Ok(content) = std::fs::read_to_string(&loose_path) {
                let trimmed = content.trim();
                if let Some(target) = trimmed.strip_prefix("ref:") {
                    current_ref = target.trim().to_string();
                    continue;
                }
                if is_hex_sha(trimmed) {
                    return Some(trimmed.to_string());
                }
            }
        }
        break;
    }

    let packed_path = common_dir.join("packed-refs");
    if packed_path.is_file() {
        if let Ok(content) = std::fs::read_to_string(&packed_path) {
            for line in content.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') || line.starts_with('^') {
                    continue;
                }
                let mut parts = line.split_whitespace();
                if let (Some(sha), Some(rname)) = (parts.next(), parts.next()) {
                    if rname == current_ref && is_hex_sha(sha) {
                        return Some(sha.to_string());
                    }
                }
            }
        }
    }

    None
}

/// Reads the first SHA token from `<git_dir>/FETCH_HEAD` in pure Rust.
pub(crate) fn read_fetch_head_sha_fast(repo: &Path) -> Option<String> {
    let git_dir = resolve_git_dir_fast(repo)?;
    let content = std::fs::read_to_string(git_dir.join("FETCH_HEAD")).ok()?;
    let first_line = content.lines().next()?;
    let sha = first_line.split_whitespace().next()?;
    if is_hex_sha(sha) {
        Some(sha.to_string())
    } else {
        None
    }
}

fn has_complex_git_config(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("[include") || lower.contains("[url ") || lower.contains("insteadof")
}

fn parse_ini_section_header(line: &str) -> Option<(String, Option<String>)> {
    let trimmed = line.trim();
    if !trimmed.starts_with('[') || !trimmed.ends_with(']') || trimmed.len() < 3 {
        return None;
    }
    let inner = trimmed[1..trimmed.len() - 1].trim();
    if let Some((sec, rest)) = inner.split_once(char::is_whitespace) {
        let sec_lower = sec.trim().to_ascii_lowercase();
        let rest_trimmed = rest.trim();
        let sub = if rest_trimmed.starts_with('"')
            && rest_trimmed.ends_with('"')
            && rest_trimmed.len() >= 2
        {
            Some(unescape_git_config_str(
                &rest_trimmed[1..rest_trimmed.len() - 1],
            ))
        } else if !rest_trimmed.is_empty() {
            Some(rest_trimmed.to_string())
        } else {
            None
        };
        Some((sec_lower, sub))
    } else {
        Some((inner.to_ascii_lowercase(), None))
    }
}

fn unescape_git_config_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('b') => out.push('\x08'),
                Some(other) => out.push(other),
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_git_config_kv(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') || trimmed.starts_with('[') {
        return None;
    }
    let (k, raw_v) = trimmed.split_once('=')?;
    let key = k.trim().to_ascii_lowercase();
    let v_trimmed = strip_unquoted_comment(raw_v).trim();
    let value = if v_trimmed.starts_with('"') && v_trimmed.ends_with('"') && v_trimmed.len() >= 2 {
        unescape_git_config_str(&v_trimmed[1..v_trimmed.len() - 1])
    } else {
        v_trimmed.to_string()
    };
    Some((key, value))
}

fn strip_unquoted_comment(s: &str) -> &str {
    let mut in_quotes = false;
    let mut escaped = false;
    for (idx, ch) in s.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_quotes {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            continue;
        }
        if !in_quotes && (ch == '#' || ch == ';') {
            return &s[..idx];
        }
    }
    s
}

/// Reads `branch.<name>.remote` directly from `.git/config` in pure Rust, with fallback to `git`.
pub(crate) async fn read_branch_remote_fast(repo: &Path, branch: &str) -> String {
    if let Some(git_dir) = resolve_git_dir_fast(repo) {
        let common_dir = resolve_common_git_dir(&git_dir);
        if let Ok(cfg) = std::fs::read_to_string(common_dir.join("config")) {
            if !has_complex_git_config(&cfg) {
                let mut in_target_branch = false;
                for line in cfg.lines() {
                    if let Some((sec, sub)) = parse_ini_section_header(line) {
                        in_target_branch = sec == "branch" && sub.as_deref() == Some(branch);
                        continue;
                    }
                    if in_target_branch {
                        if let Some((k, v)) = parse_git_config_kv(line) {
                            if k == "remote" && !v.trim().is_empty() {
                                return v.trim().to_string();
                            }
                        }
                    }
                }
                return "origin".to_string();
            }
        }
    }

    let key = format!("branch.{branch}.remote");
    if let Ok(out) = run_git_raw_readonly(Some(repo), &["config", "--get", &key]).await {
        let val = out.stdout_lossy().trim().to_string();
        if !val.is_empty() {
            return val;
        }
    }
    "origin".to_string()
}

/// Detects the current repository operation state (clean, merging, rebasing, etc.).
pub async fn detect_repo_state(repo: &Path) -> RepoState {
    let git_dir = match resolve_git_dir_fast(repo) {
        Some(d) => d,
        None => match run_git_raw_readonly(Some(repo), &["rev-parse", "--git-dir"]).await {
            Ok(out) => {
                let p = PathBuf::from(out.stdout_lossy().trim());
                if p.is_absolute() {
                    p
                } else {
                    repo.join(p)
                }
            }
            Err(_) => repo.join(".git"),
        },
    };

    if git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists() {
        RepoState::Rebasing
    } else if git_dir.join("MERGE_HEAD").exists() {
        RepoState::Merging
    } else if git_dir.join("CHERRY_PICK_HEAD").exists() {
        RepoState::CherryPicking
    } else if git_dir.join("REVERT_HEAD").exists() {
        RepoState::Reverting
    } else if git_dir.join("BISECT_LOG").exists() {
        RepoState::Bisecting
    } else {
        RepoState::Clean
    }
}

pub(crate) async fn read_head_info(repo: &Path) -> (Option<String>, Option<String>, bool) {
    if let Some(git_dir) = resolve_git_dir_fast(repo) {
        let common_dir = resolve_common_git_dir(&git_dir);
        if !has_reftable(&common_dir) {
            if let Ok(head_raw) = std::fs::read_to_string(git_dir.join("HEAD")) {
                let trimmed = head_raw.trim();
                if let Some(target) = trimmed.strip_prefix("ref:") {
                    let full_ref = target.trim();
                    let branch = full_ref
                        .strip_prefix("refs/heads/")
                        .unwrap_or(full_ref)
                        .to_string();
                    let sha = resolve_ref_sha_fast(&common_dir, full_ref);
                    if sha.is_some() || common_dir.join("refs").exists() {
                        return (Some(branch), sha, false);
                    }
                } else if is_hex_sha(trimmed) {
                    return (None, Some(trimmed.to_string()), true);
                }
            }
        }
    }

    let (head_sha_res, sym_res) = tokio::join!(
        run_git_raw_readonly(Some(repo), &["rev-parse", "--verify", "HEAD"]),
        run_git_raw_readonly(Some(repo), &["symbolic-ref", "--short", "HEAD"]),
    );

    let head_sha = head_sha_res
        .ok()
        .map(|o| o.stdout_lossy().trim().to_string())
        .filter(|s| !s.is_empty());
    let sym = sym_res
        .ok()
        .map(|o| o.stdout_lossy().trim().to_string())
        .filter(|s| !s.is_empty());

    let is_detached = sym.is_none() && head_sha.is_some();
    (sym, head_sha, is_detached)
}

/// Computes the commit graph with swimlane layout (`limit`, `skip`, optional `search` and `branch`).
pub async fn get_graph(
    repo: &Path,
    limit: usize,
    skip: usize,
    search: Option<&str>,
    branch: Option<&str>,
) -> Result<GraphResponse> {
    let canonical = validate_repo_dir(repo).await?;
    let limit = limit.clamp(1, 2000);

    if let Some(b) = branch.filter(|s| !s.trim().is_empty()) {
        validate_ref_or_rev(b, "branch")?;
    }
    if let Some(q) = search {
        validate_text_no_nul(q, "search")?;
    }

    let (head_branch, head_sha, is_detached) = read_head_info(&canonical).await;
    let repo_state = detect_repo_state(&canonical).await;

    let (refs_res, log_res) = tokio::join!(
        read_all_refs_combined(&canonical, head_branch.as_deref()),
        fetch_graph_log(&canonical, limit, skip, search, branch, head_sha.as_deref()),
    );

    let (_, _, _, ref_map) = refs_res?;
    let parsed_raw = log_res?;
    Ok(finalize_graph_response(
        parsed_raw,
        &ref_map,
        limit,
        skip,
        search,
        head_branch,
        head_sha,
        is_detached,
        repo_state,
    ))
}

async fn fetch_graph_log(
    canonical: &Path,
    limit: usize,
    skip: usize,
    search: Option<&str>,
    branch: Option<&str>,
    head_sha: Option<&str>,
) -> Result<String> {
    let search_query = search.map(str::trim).filter(|s| !s.is_empty());
    let fetch_limit = if search_query.is_some() {
        2000usize
    } else {
        limit + 1
    };

    let format_arg =
        "--format=%x1e%H%x00%P%x00%s%x00%b%x00%an%x00%ae%x00%aI%x00%cI%x00%G?%x00%GS%x00%D";
    let limit_str = fetch_limit.to_string();
    let skip_str = if search_query.is_some() {
        "0".to_string()
    } else {
        skip.to_string()
    };

    let mut args: Vec<&str> = vec![
        "log",
        "--date-order",
        "-n",
        &limit_str,
        "--skip",
        &skip_str,
        format_arg,
    ];

    if let Some(b) = branch.map(str::trim).filter(|s| !s.is_empty()) {
        args.push(b);
    } else {
        args.push("--branches");
        args.push("--tags");
        args.push("--remotes");
        if head_sha.is_some() {
            args.push("HEAD");
        }
    }
    args.push("--");

    match run_git_raw_readonly(Some(canonical), &args).await {
        Ok(o) => Ok(o.stdout_lossy()),
        Err(GitError::CommandFailed { ref stderr, .. })
            if stderr.contains("does not have any commits yet")
                || stderr.contains("bad default revision 'HEAD'") =>
        {
            Ok(String::new())
        }
        Err(e) => Err(e),
    }
}

#[allow(clippy::too_many_arguments)]
fn finalize_graph_response(
    raw_text: String,
    ref_map: &HashMap<String, Vec<GraphRef>>,
    limit: usize,
    skip: usize,
    search: Option<&str>,
    head_branch: Option<String>,
    head_sha: Option<String>,
    is_detached: bool,
    repo_state: RepoState,
) -> GraphResponse {
    if raw_text.trim().is_empty() {
        return GraphResponse {
            nodes: Vec::new(),
            max_lanes: 0,
            has_more: false,
            head_branch,
            head_sha,
            is_detached,
            repo_state,
        };
    }

    let mut parsed_nodes = parse_log_records(&raw_text, ref_map, head_sha.as_deref(), is_detached);

    if let Some(q) = search.map(str::trim).filter(|s| !s.is_empty()) {
        let q_lower = q.to_lowercase();
        parsed_nodes.retain(|n| {
            n.sha.to_lowercase().contains(&q_lower)
                || n.summary.to_lowercase().contains(&q_lower)
                || n.body.to_lowercase().contains(&q_lower)
                || n.author_name.to_lowercase().contains(&q_lower)
                || n.author_email.to_lowercase().contains(&q_lower)
                || n.refs
                    .iter()
                    .any(|r| r.name.to_lowercase().contains(&q_lower))
        });
        if skip > 0 {
            if skip >= parsed_nodes.len() {
                parsed_nodes.clear();
            } else {
                parsed_nodes = parsed_nodes.split_off(skip);
            }
        }
    }

    let has_more = parsed_nodes.len() > limit;
    if has_more {
        parsed_nodes.truncate(limit);
    }

    let layout_inputs: Vec<LayoutInput> = parsed_nodes
        .iter()
        .map(|n| LayoutInput {
            sha: n.sha.clone(),
            parents: n.parents.clone(),
        })
        .collect();

    let layout = compute_layout(&layout_inputs);
    for (node, nl) in parsed_nodes.iter_mut().zip(layout.nodes) {
        node.lane = nl.lane;
        node.color_index = nl.color_index;
        node.edges = nl.edges;
    }

    GraphResponse {
        nodes: parsed_nodes,
        max_lanes: layout.max_lanes,
        has_more,
        head_branch,
        head_sha,
        is_detached,
        repo_state,
    }
}

fn parse_log_records(
    raw: &str,
    ref_map: &HashMap<String, Vec<GraphRef>>,
    head_sha: Option<&str>,
    is_detached: bool,
) -> Vec<CommitNode> {
    let mut nodes = Vec::new();

    for record in raw.split('\x1e') {
        let record = record.trim_start_matches(['\n', '\r']);
        if record.is_empty() {
            continue;
        }
        let fields: Vec<&str> = record.split('\0').collect();
        if fields.len() < 10 {
            continue;
        }

        let sha = fields[0].trim().to_string();
        if sha.is_empty() {
            continue;
        }
        let short_sha = sha.chars().take(7).collect();
        let parents: Vec<String> = fields[1]
            .split_whitespace()
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        let summary = fields[2].to_string();
        let body = fields[3].trim_end().to_string();
        let author_name = fields[4].to_string();
        let author_email = fields[5].to_string();
        let author_date = fields[6].to_string();
        let committer_date = fields[7].to_string();
        let gpg_status = GpgStatus::from_git_code(fields[8]);
        let gpg_signer = {
            let s = fields[9].trim();
            if s.is_empty() {
                None
            } else {
                Some(s.to_string())
            }
        };
        let dec = fields.get(10).copied().unwrap_or("");

        let mut refs = ref_map.get(&sha).cloned().unwrap_or_default();
        if refs.is_empty() && !dec.trim().is_empty() {
            refs = parse_decoration_fallback(dec);
        }
        if is_detached && head_sha == Some(sha.as_str()) && !refs.iter().any(|r| r.ref_type == RefType::Head) {
            refs.insert(
                0,
                GraphRef {
                    name: "HEAD".to_string(),
                    ref_type: RefType::Head,
                    is_head: true,
                },
            );
        }

        nodes.push(CommitNode {
            sha,
            short_sha,
            parents,
            summary,
            body,
            author_name,
            author_email,
            author_date,
            committer_date,
            gpg_status,
            gpg_signer,
            refs,
            lane: 0,
            color_index: 0,
            edges: Vec::new(),
        });
    }

    nodes
}

type CombinedRefs = (
    Vec<BranchInfo>,
    Vec<RemoteBranchInfo>,
    Vec<TagInfo>,
    HashMap<String, Vec<GraphRef>>,
);

/// Reads local branches, remote branches, tags, and commit ref decorations in a single `for-each-ref` call.
async fn read_all_refs_combined(repo: &Path, head_branch: Option<&str>) -> Result<CombinedRefs> {
    let out = run_git_raw_readonly(
        Some(repo),
        &[
            "for-each-ref",
            "--format=%(refname)%00%(refname:short)%00%(objectname)%00%(*objectname)%00%(objecttype)%00%(upstream:short)%00%(upstream:track)%00%(HEAD)%00%(subject)%00%(taggername)%00%(creatordate:iso-strict)%00%(creatordate:unix)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
    )
    .await?;

    let mut local_branches = Vec::new();
    let mut remote_branches = Vec::new();
    let mut tags_with_ts: Vec<(i64, TagInfo)> = Vec::new();
    let mut ref_map: HashMap<String, Vec<GraphRef>> = HashMap::new();

    for line in out.stdout_lossy().lines() {
        let p: Vec<&str> = line.split('\0').collect();
        if p.len() < 12 {
            continue;
        }
        let refname = p[0].trim();
        let short = p[1].trim();
        let obj = p[2].trim();
        let peeled = p[3].trim();
        let obj_type = p[4].trim();
        let upstream_short = p[5].trim();
        let upstream_track = p[6].trim();
        let head_mark = p[7].trim();
        let subject = p[8];
        let tagger = p[9].trim();
        let date_iso = p[10].trim();
        let date_unix: i64 = p[11].trim().parse().unwrap_or(0);

        let target_sha = if !peeled.is_empty() { peeled } else { obj };

        if let Some(name) = refname.strip_prefix("refs/heads/") {
            let (ahead, behind) = parse_track_counts(upstream_track);
            let is_head = head_mark == "*" || head_branch == Some(name);
            local_branches.push(BranchInfo {
                name: short.to_string(),
                sha: obj.to_string(),
                upstream: if upstream_short.is_empty() {
                    None
                } else {
                    Some(upstream_short.to_string())
                },
                ahead,
                behind,
                is_head,
            });
            if !target_sha.is_empty() {
                ref_map
                    .entry(target_sha.to_string())
                    .or_default()
                    .push(GraphRef {
                        name: name.to_string(),
                        ref_type: RefType::Local,
                        is_head,
                    });
            }
        } else if let Some(name) = refname.strip_prefix("refs/remotes/") {
            if name.ends_with("/HEAD") || short.ends_with("/HEAD") {
                continue;
            }
            let (remote, short_name) = match short.split_once('/') {
                Some((r, s)) => (r.to_string(), s.to_string()),
                None => (String::new(), short.to_string()),
            };
            remote_branches.push(RemoteBranchInfo {
                name: short.to_string(),
                remote,
                short_name,
                sha: obj.to_string(),
            });
            if !target_sha.is_empty() {
                ref_map
                    .entry(target_sha.to_string())
                    .or_default()
                    .push(GraphRef {
                        name: name.to_string(),
                        ref_type: RefType::Remote,
                        is_head: false,
                    });
            }
        } else if let Some(name) = refname.strip_prefix("refs/tags/") {
            let is_annotated = obj_type == "tag";
            tags_with_ts.push((
                date_unix,
                TagInfo {
                    name: short.to_string(),
                    sha: target_sha.to_string(),
                    is_annotated,
                    message: if subject.is_empty() {
                        None
                    } else {
                        Some(subject.to_string())
                    },
                    tagger: if tagger.is_empty() {
                        None
                    } else {
                        Some(tagger.to_string())
                    },
                    date: if date_iso.is_empty() {
                        None
                    } else {
                        Some(date_iso.to_string())
                    },
                },
            ));
            if !target_sha.is_empty() {
                ref_map
                    .entry(target_sha.to_string())
                    .or_default()
                    .push(GraphRef {
                        name: name.to_string(),
                        ref_type: RefType::Tag,
                        is_head: false,
                    });
            }
        }
    }

    tags_with_ts.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.cmp(&b.1.name)));
    let tags: Vec<TagInfo> = tags_with_ts.into_iter().map(|(_, t)| t).collect();

    for list in ref_map.values_mut() {
        list.sort_by_key(|r| (!r.is_head, r.ref_type as u8));
    }

    Ok((local_branches, remote_branches, tags, ref_map))
}

fn parse_decoration_fallback(dec: &str) -> Vec<GraphRef> {
    let mut refs = Vec::new();
    for item in dec.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(local) = item.strip_prefix("HEAD -> ") {
            refs.push(GraphRef {
                name: local.trim().to_string(),
                ref_type: RefType::Local,
                is_head: true,
            });
        } else if item == "HEAD" {
            refs.push(GraphRef {
                name: "HEAD".to_string(),
                ref_type: RefType::Head,
                is_head: true,
            });
        } else if let Some(tag) = item.strip_prefix("tag: ") {
            refs.push(GraphRef {
                name: tag.trim().to_string(),
                ref_type: RefType::Tag,
                is_head: false,
            });
        } else if item.contains('/') {
            refs.push(GraphRef {
                name: item.to_string(),
                ref_type: RefType::Remote,
                is_head: false,
            });
        } else {
            refs.push(GraphRef {
                name: item.to_string(),
                ref_type: RefType::Local,
                is_head: false,
            });
        }
    }
    refs
}

/// Parses `git status --porcelain=v2 --branch -z` into staged, unstaged, untracked, conflicted, and branch metadata.
pub async fn get_status(repo: &Path) -> Result<StatusResponse> {
    let canonical = validate_repo_dir(repo).await?;
    let repo_state = detect_repo_state(&canonical).await;
    get_status_with_canonical(&canonical, repo_state).await
}

async fn get_status_with_canonical(canonical: &Path, repo_state: RepoState) -> Result<StatusResponse> {
    let out = run_git_raw_readonly(
        Some(canonical),
        &["status", "--porcelain=v2", "--branch", "-z"],
    )
    .await?;

    Ok(parse_porcelain_v2_z(&out.stdout, repo_state))
}

pub fn parse_porcelain_v2_z(bytes: &[u8], repo_state: RepoState) -> StatusResponse {
    let text = String::from_utf8_lossy(bytes);
    let tokens: Vec<&str> = text.split('\0').collect();

    let mut branch: Option<String> = None;
    let mut head_oid: Option<String> = None;
    let mut upstream: Option<String> = None;
    let mut ahead: usize = 0;
    let mut behind: usize = 0;
    let mut staged = Vec::new();
    let mut unstaged = Vec::new();
    let mut untracked = Vec::new();
    let mut conflicted = Vec::new();

    let mut i = 0;
    while i < tokens.len() {
        let tok = tokens[i];
        i += 1;
        if tok.is_empty() {
            continue;
        }

        if let Some(hdr) = tok.strip_prefix("# ") {
            if let Some(val) = hdr.strip_prefix("branch.oid ") {
                let v = val.trim();
                if v != "(initial)" && !v.is_empty() {
                    head_oid = Some(v.to_string());
                }
            } else if let Some(val) = hdr.strip_prefix("branch.head ") {
                let v = val.trim();
                if v != "(detached)" {
                    branch = Some(v.to_string());
                }
            } else if let Some(val) = hdr.strip_prefix("branch.upstream ") {
                upstream = Some(val.trim().to_string());
            } else if let Some(val) = hdr.strip_prefix("branch.ab ") {
                for part in val.split_whitespace() {
                    if let Some(a) = part.strip_prefix('+') {
                        ahead = a.parse().unwrap_or(0);
                    } else if let Some(b) = part.strip_prefix('-') {
                        behind = b.parse().unwrap_or(0);
                    }
                }
            }
        } else if let Some(rest) = tok.strip_prefix("1 ") {
            let parts: Vec<&str> = rest.splitn(8, ' ').collect();
            if parts.len() == 8 {
                let xy = parts[0];
                let path = parts[7];
                push_xy_entries(xy, path, None, &mut staged, &mut unstaged);
            }
        } else if let Some(rest) = tok.strip_prefix("2 ") {
            let parts: Vec<&str> = rest.splitn(9, ' ').collect();
            let orig_path = if i < tokens.len() {
                let p = tokens[i];
                i += 1;
                Some(p.to_string())
            } else {
                None
            };
            if parts.len() == 9 {
                let xy = parts[0];
                let path = parts[8];
                push_xy_entries(xy, path, orig_path, &mut staged, &mut unstaged);
            }
        } else if let Some(rest) = tok.strip_prefix("u ") {
            let parts: Vec<&str> = rest.splitn(10, ' ').collect();
            if parts.len() == 10 {
                let xy = parts[0];
                let path = parts[9];
                conflicted.push(StatusEntry {
                    path: path.to_string(),
                    old_path: None,
                    status: "U".to_string(),
                    xy: xy.to_string(),
                });
            }
        } else if let Some(path) = tok.strip_prefix("? ") {
            untracked.push(StatusEntry {
                path: path.to_string(),
                old_path: None,
                status: "?".to_string(),
                xy: "??".to_string(),
            });
        }
    }

    StatusResponse {
        branch,
        head_oid,
        upstream,
        ahead,
        behind,
        staged,
        unstaged,
        untracked,
        conflicted,
        repo_state,
    }
}

fn push_xy_entries(
    xy: &str,
    path: &str,
    orig_path: Option<String>,
    staged: &mut Vec<StatusEntry>,
    unstaged: &mut Vec<StatusEntry>,
) {
    let mut chars = xy.chars();
    let x = chars.next().unwrap_or('.');
    let y = chars.next().unwrap_or('.');

    if x != '.' && x != '?' {
        staged.push(StatusEntry {
            path: path.to_string(),
            old_path: if x == 'R' || x == 'C' { orig_path.clone() } else { None },
            status: x.to_string(),
            xy: xy.to_string(),
        });
    }
    if y != '.' && y != '?' {
        unstaged.push(StatusEntry {
            path: path.to_string(),
            old_path: if y == 'R' || y == 'C' { orig_path } else { None },
            status: y.to_string(),
            xy: xy.to_string(),
        });
    }
}

/// Lists all local branches, remote branches, remotes, tags, stashes, worktrees, and submodules.
pub async fn get_refs(repo: &Path) -> Result<RefsResponse> {
    let canonical = validate_repo_dir(repo).await?;
    let (head_branch, _, _) = read_head_info(&canonical).await;

    let (all_refs, remotes, stashes, worktrees, submodules) = tokio::join!(
        read_all_refs_combined(&canonical, head_branch.as_deref()),
        read_remotes_fast(&canonical),
        read_stashes(&canonical),
        read_worktrees(&canonical),
        read_submodules(&canonical),
    );

    let (local_branches, remote_branches, tags, _) = all_refs?;

    Ok(RefsResponse {
        local_branches,
        remote_branches,
        remotes: remotes?,
        tags,
        stashes: stashes?,
        worktrees: worktrees?,
        submodules: submodules?,
    })
}

/// Fetches commit graph, refs, and optional status in parallel while sharing a single `for-each-ref` call.
pub async fn get_repo_snapshot(
    repo: &Path,
    limit: usize,
    skip: usize,
    search: Option<&str>,
    branch: Option<&str>,
    include_status: bool,
) -> Result<RepoSnapshotResponse> {
    let canonical = validate_repo_dir(repo).await?;
    let limit = limit.clamp(1, 2000);

    if let Some(b) = branch.filter(|s| !s.trim().is_empty()) {
        validate_ref_or_rev(b, "branch")?;
    }
    if let Some(q) = search {
        validate_text_no_nul(q, "search")?;
    }

    let (head_branch, head_sha, is_detached) = read_head_info(&canonical).await;
    let repo_state = detect_repo_state(&canonical).await;

    let (all_refs_res, log_res, remotes_res, stashes_res, worktrees_res, submodules_res, status_res) = tokio::join!(
        read_all_refs_combined(&canonical, head_branch.as_deref()),
        fetch_graph_log(&canonical, limit, skip, search, branch, head_sha.as_deref()),
        read_remotes_fast(&canonical),
        read_stashes(&canonical),
        read_worktrees(&canonical),
        read_submodules(&canonical),
        async {
            if include_status {
                Some(get_status_with_canonical(&canonical, repo_state).await)
            } else {
                None
            }
        }
    );

    let (local_branches, remote_branches, tags, ref_map) = all_refs_res?;
    let raw_log = log_res?;
    let graph = finalize_graph_response(
        raw_log,
        &ref_map,
        limit,
        skip,
        search,
        head_branch,
        head_sha,
        is_detached,
        repo_state,
    );

    let refs = RefsResponse {
        local_branches,
        remote_branches,
        remotes: remotes_res?,
        tags,
        stashes: stashes_res?,
        worktrees: worktrees_res?,
        submodules: submodules_res?,
    };

    let status = match status_res {
        Some(res) => Some(res?),
        None => None,
    };

    Ok(RepoSnapshotResponse {
        graph,
        refs,
        status,
    })
}

fn parse_track_counts(track: &str) -> (usize, usize) {
    let mut ahead = 0;
    let mut behind = 0;
    let inner = track.trim().trim_start_matches('[').trim_end_matches(']');
    for part in inner.split(',') {
        let part = part.trim();
        if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.trim().parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

/// Parses configured remotes directly from `.git/config`, falling back to `git remote -v` for complex configs.
pub async fn read_remotes_fast(repo: &Path) -> Result<Vec<RemoteInfo>> {
    if let Some(git_dir) = resolve_git_dir_fast(repo) {
        let common_dir = resolve_common_git_dir(&git_dir);
        if let Ok(cfg) = std::fs::read_to_string(common_dir.join("config")) {
            if !has_complex_git_config(&cfg) {
                let mut map: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
                let mut order: Vec<String> = Vec::new();
                let mut current_remote: Option<String> = None;

                for line in cfg.lines() {
                    if let Some((sec, sub)) = parse_ini_section_header(line) {
                        current_remote = if sec == "remote" { sub } else { None };
                        if let Some(ref name) = current_remote {
                            if !map.contains_key(name) {
                                order.push(name.clone());
                                map.insert(name.clone(), (None, None));
                            }
                        }
                        continue;
                    }
                    if let Some(ref name) = current_remote {
                        if let Some((k, v)) = parse_git_config_kv(line) {
                            if let Some(entry) = map.get_mut(name) {
                                if k == "url" && entry.0.is_none() {
                                    entry.0 = Some(v);
                                } else if k == "pushurl" && entry.1.is_none() {
                                    entry.1 = Some(v);
                                }
                            }
                        }
                    }
                }

                let remotes: Vec<RemoteInfo> = order
                    .into_iter()
                    .filter_map(|name| {
                        map.remove(&name).and_then(|(url, pushurl)| {
                            let fetch_url = url.or_else(|| pushurl.clone())?;
                            let push_url = pushurl.unwrap_or_else(|| fetch_url.clone());
                            Some(RemoteInfo {
                                name,
                                fetch_url,
                                push_url,
                            })
                        })
                    })
                    .collect();
                return Ok(remotes);
            }
        }
    }

    read_remotes_git(repo).await
}

async fn read_remotes_git(repo: &Path) -> Result<Vec<RemoteInfo>> {
    let out = run_git_raw_readonly(Some(repo), &["remote", "-v"]).await?;
    let mut map: HashMap<String, (String, String)> = HashMap::new();
    let mut order: Vec<String> = Vec::new();

    for line in out.stdout_lossy().lines() {
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else { continue };
        let Some(url) = parts.next() else { continue };
        let kind = parts.next().unwrap_or("");
        if !map.contains_key(name) {
            order.push(name.to_string());
            map.insert(name.to_string(), (String::new(), String::new()));
        }
        if let Some(entry) = map.get_mut(name) {
            if kind == "(fetch)" {
                entry.0 = url.to_string();
            } else if kind == "(push)" {
                entry.1 = url.to_string();
            }
        }
    }

    Ok(order
        .into_iter()
        .filter_map(|name| {
            map.remove(&name).map(|(fetch_url, push_url)| RemoteInfo {
                name,
                fetch_url,
                push_url,
            })
        })
        .collect())
}

async fn read_stashes(repo: &Path) -> Result<Vec<StashInfo>> {
    if let Some(git_dir) = resolve_git_dir_fast(repo) {
        let common_dir = resolve_common_git_dir(&git_dir);
        if !has_reftable(&common_dir) {
            let has_loose_stash = common_dir.join("refs").join("stash").is_file();
            let has_packed_stash = resolve_ref_sha_fast(&common_dir, "refs/stash").is_some();
            if !has_loose_stash && !has_packed_stash {
                return Ok(Vec::new());
            }
        }
    }

    let out = run_git_raw_readonly(
        Some(repo),
        &["stash", "list", "--format=%H%x00%gd%x00%gs%x00%aI"],
    )
    .await?;

    let mut stashes = Vec::new();
    for (idx, line) in out.stdout_lossy().lines().enumerate() {
        let p: Vec<&str> = line.split('\0').collect();
        if p.len() < 4 {
            continue;
        }
        let msg = p[2].to_string();
        let branch = extract_stash_branch(&msg);
        stashes.push(StashInfo {
            index: idx,
            sha: p[0].to_string(),
            message: msg,
            branch,
            date: p[3].to_string(),
        });
    }
    Ok(stashes)
}

fn extract_stash_branch(msg: &str) -> Option<String> {
    if let Some(rest) = msg.strip_prefix("WIP on ") {
        return rest.split(':').next().map(|s| s.trim().to_string());
    }
    if let Some(rest) = msg.strip_prefix("On ") {
        return rest.split(':').next().map(|s| s.trim().to_string());
    }
    None
}

async fn read_worktrees(repo: &Path) -> Result<Vec<WorktreeInfo>> {
    if let Some(git_dir) = resolve_git_dir_fast(repo) {
        let common_dir = resolve_common_git_dir(&git_dir);
        if git_dir == common_dir && !common_dir.join("worktrees").exists() && repo.join(".git").is_dir() {
            let (branch, head_sha, _) = read_head_info(repo).await;
            return Ok(vec![WorktreeInfo {
                path: clean_display_path(repo),
                head_sha,
                branch,
                is_bare: false,
                is_main: true,
            }]);
        }
    }

    let out = run_git_raw_readonly(Some(repo), &["worktree", "list", "--porcelain"]).await?;
    let mut worktrees = Vec::new();
    let mut cur_path: Option<String> = None;
    let mut cur_head: Option<String> = None;
    let mut cur_branch: Option<String> = None;
    let mut cur_bare = false;

    for line in out.stdout_lossy().lines().chain(std::iter::once("")) {
        if line.is_empty() {
            if let Some(path) = cur_path.take() {
                let is_main = worktrees.is_empty();
                worktrees.push(WorktreeInfo {
                    path: clean_display_path(Path::new(&path)),
                    head_sha: cur_head.take(),
                    branch: cur_branch.take(),
                    is_bare: cur_bare,
                    is_main,
                });
                cur_bare = false;
            }
            continue;
        }
        if let Some(p) = line.strip_prefix("worktree ") {
            cur_path = Some(p.to_string());
        } else if let Some(h) = line.strip_prefix("HEAD ") {
            cur_head = Some(h.to_string());
        } else if let Some(b) = line.strip_prefix("branch ") {
            cur_branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).to_string());
        } else if line == "bare" {
            cur_bare = true;
        }
    }
    Ok(worktrees)
}

async fn read_submodules(repo: &Path) -> Result<Vec<SubmoduleInfo>> {
    let gitmodules_path = repo.join(".gitmodules");
    if !gitmodules_path.exists() {
        return Ok(Vec::new());
    }
    let out = match run_git_raw_readonly(Some(repo), &["submodule", "status"]).await {
        Ok(o) => o,
        Err(_) => return Ok(Vec::new()),
    };

    let mut urls: HashMap<String, String> = HashMap::new();
    if let Ok(cfg_out) = run_git_raw_readonly(
        Some(repo),
        &["config", "-f", ".gitmodules", "--get-regexp", r"^submodule\..*\.url$"],
    )
    .await
    {
        for line in cfg_out.stdout_lossy().lines() {
            if let Some((key, val)) = line.split_once(' ') {
                let name = key
                    .strip_prefix("submodule.")
                    .and_then(|s| s.strip_suffix(".url"))
                    .unwrap_or(key);
                urls.insert(name.to_string(), val.trim().to_string());
            }
        }
    }

    let mut subs = Vec::new();
    for line in out.stdout_lossy().lines() {
        if line.len() < 2 {
            continue;
        }
        let prefix = line.chars().next().unwrap_or(' ');
        let status = match prefix {
            '-' => "uninitialized",
            '+' => "modified",
            'U' => "conflict",
            _ => "clean",
        }
        .to_string();
        let rest = line[1..].trim();
        let mut parts = rest.split_whitespace();
        let Some(sha) = parts.next() else { continue };
        let Some(path) = parts.next() else { continue };
        subs.push(SubmoduleInfo {
            name: path.to_string(),
            path: path.to_string(),
            sha: sha.to_string(),
            url: urls.get(path).cloned(),
            status,
        });
    }
    Ok(subs)
}

/// Fetches detailed metadata, changed file stats, and raw GPG verification output via a single `git show` call.
pub async fn get_commit_detail(repo: &Path, sha: &str) -> Result<CommitDetail> {
    validate_ref_or_rev(sha, "sha")?;
    let canonical = validate_repo_dir(repo).await?;

    let show_out = run_git_raw_readonly(
        Some(&canonical),
        &[
            "show",
            "-m",
            "--first-parent",
            "--root",
            "-M",
            "--raw",
            "--numstat",
            "--no-abbrev",
            "--format=%x1e%H%x00%P%x00%s%x00%b%x00%an%x00%ae%x00%aI%x00%cI%x00%G?%x00%GS%x00%GG%x00%D%x1f",
            sha,
            "--",
        ],
    )
    .await?;

    let raw_text = show_out.stdout_lossy();
    let after_rs = raw_text
        .split_once('\x1e')
        .map(|(_, rest)| rest)
        .unwrap_or(raw_text.as_str());
    let (header_part, diff_body) = after_rs
        .split_once('\x1f')
        .ok_or_else(|| GitError::Parse(format!("commit not found or malformed output: {sha}")))?;

    let fields: Vec<&str> = header_part.split('\0').collect();
    if fields.len() < 12 {
        return Err(GitError::Parse(format!(
            "incomplete commit metadata for {sha}"
        )));
    }

    let full_sha = fields[0].trim().to_string();
    if full_sha.is_empty() {
        return Err(GitError::Parse(format!("commit not found: {sha}")));
    }
    let short_sha = full_sha.chars().take(7).collect();
    let parents: Vec<String> = fields[1]
        .split_whitespace()
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();
    let summary = fields[2].to_string();
    let body = fields[3].trim_end().to_string();
    let author_name = fields[4].to_string();
    let author_email = fields[5].to_string();
    let author_date = fields[6].to_string();
    let committer_date = fields[7].to_string();
    let gpg_status = GpgStatus::from_git_code(fields[8]);
    let gpg_signer = {
        let s = fields[9].trim();
        if s.is_empty() {
            None
        } else {
            Some(s.to_string())
        }
    };
    let raw_gpg_output = {
        let g = fields[10].trim();
        if g.is_empty() {
            None
        } else {
            Some(g.to_string())
        }
    };
    let dec = fields[11];
    let refs = if dec.trim().is_empty() {
        Vec::new()
    } else {
        parse_decoration_fallback(dec)
    };

    let commit = CommitNode {
        sha: full_sha,
        short_sha,
        parents,
        summary,
        body,
        author_name,
        author_email,
        author_date,
        committer_date,
        gpg_status,
        gpg_signer,
        refs,
        lane: 0,
        color_index: 0,
        edges: Vec::new(),
    };

    let mut status_map: HashMap<String, (String, Option<String>)> = HashMap::new();
    let mut numstat_lines: Vec<&str> = Vec::new();

    for line in diff_body.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        if line.starts_with(':') {
            let cols: Vec<&str> = line.split('\t').collect();
            if cols.len() >= 2 {
                let raw_status = cols[0].split_whitespace().last().unwrap_or("M");
                let st = raw_status.chars().next().unwrap_or('M').to_string();
                if (raw_status.starts_with('R') || raw_status.starts_with('C')) && cols.len() >= 3 {
                    status_map.insert(cols[2].to_string(), (st, Some(cols[1].to_string())));
                } else {
                    status_map.insert(cols[1].to_string(), (st, None));
                }
            }
        } else if line.contains('\t') {
            numstat_lines.push(line);
        }
    }

    let mut files = Vec::new();
    for line in numstat_lines {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 3 {
            continue;
        }
        let is_binary = cols[0] == "-" || cols[1] == "-";
        let additions = cols[0].parse().unwrap_or(0);
        let deletions = cols[1].parse().unwrap_or(0);
        let path_col = cols[2];

        let (status, old_path, clean_path) = if let Some((st, old)) = status_map.get(path_col) {
            (st.clone(), old.clone(), path_col.to_string())
        } else if let Some((old, new_p)) = parse_numstat_rename(path_col) {
            let st = status_map
                .get(&new_p)
                .map(|(s, _)| s.clone())
                .unwrap_or_else(|| "R".to_string());
            (st, Some(old), new_p)
        } else {
            ("M".to_string(), None, path_col.to_string())
        };

        files.push(CommitFileChange {
            path: clean_path,
            old_path,
            status,
            additions,
            deletions,
            is_binary,
        });
    }

    Ok(CommitDetail {
        commit,
        files,
        raw_gpg_output,
    })
}

fn parse_numstat_rename(s: &str) -> Option<(String, String)> {
    if !s.contains(" => ") {
        return None;
    }
    if let (Some(lbrace), Some(rbrace)) = (s.find('{'), s.find('}')) {
        if lbrace < rbrace {
            let prefix = &s[..lbrace];
            let suffix = &s[rbrace + 1..];
            let inside = &s[lbrace + 1..rbrace];
            if let Some((old_mid, new_mid)) = inside.split_once(" => ") {
                let old_path = format!("{prefix}{old_mid}{suffix}").replace("//", "/");
                let new_path = format!("{prefix}{new_mid}{suffix}").replace("//", "/");
                return Some((old_path, new_path));
            }
        }
    }
    let (old, new_p) = s.split_once(" => ")?;
    Some((old.to_string(), new_p.to_string()))
}

/// Computes unified diff and hunks for a staged, unstaged, untracked, or commit file.
pub async fn get_diff(
    repo: &Path,
    path: Option<&str>,
    staged: bool,
    commit: Option<&str>,
) -> Result<FileDiff> {
    let canonical = validate_repo_dir(repo).await?;
    if let Some(p) = path {
        validate_path_arg(p, "path")?;
    }
    if let Some(c) = commit {
        validate_ref_or_rev(c, "commit")?;
    }

    let raw = if let Some(sha) = commit {
        let mut args = vec![
            "show",
            "-m",
            "--first-parent",
            "--root",
            "-M",
            "--format=",
            "--unified=3",
            sha,
            "--",
        ];
        if let Some(p) = path {
            args.push(p);
        }
        run_git_raw_readonly(Some(&canonical), &args)
            .await?
            .stdout_lossy()
    } else if staged {
        let mut args = vec!["diff", "--cached", "-M", "--unified=3"];
        if let Some(p) = path {
            args.push("--");
            args.push(p);
        }
        run_git_raw_readonly(Some(&canonical), &args)
            .await?
            .stdout_lossy()
    } else {
        let mut args = vec!["diff", "-M", "--unified=3"];
        if let Some(p) = path {
            args.push("--");
            args.push(p);
        }
        let diff_out = run_git_raw_readonly(Some(&canonical), &args)
            .await?
            .stdout_lossy();
        if diff_out.trim().is_empty() {
            if let Some(p) = path {
                // Check if file is untracked; if so, synthesize its diff from disk
                let ls_out = run_git_raw_readonly(
                    Some(&canonical),
                    &["ls-files", "--others", "--exclude-standard", "--", p],
                )
                .await?;
                if !ls_out.stdout_lossy().trim().is_empty() {
                    let full_path = ensure_within_repo(&canonical, p)?;
                    if let Ok(bytes) = tokio::fs::read(&full_path).await {
                        return Ok(synthesize_untracked_diff(p, &bytes));
                    }
                }
            }
        }
        diff_out
    };

    Ok(parse_single_file_diff(&raw, path.unwrap_or("")))
}

/// Computes all file diffs for a given commit SHA.
pub async fn get_commit_diffs(repo: &Path, sha: &str) -> Result<Vec<FileDiff>> {
    validate_ref_or_rev(sha, "sha")?;
    let out = run_git_in_repo_readonly(
        repo,
        &[
            "show",
            "-m",
            "--first-parent",
            "--root",
            "-M",
            "--format=",
            "--unified=3",
            sha,
            "--",
        ],
    )
    .await?;
    Ok(parse_diff_output(&out.stdout_lossy()))
}

/// Runs `git blame --porcelain` on `path` at `rev` (defaults to `HEAD`).
pub async fn get_blame(repo: &Path, path: &str, rev: Option<&str>) -> Result<BlameResponse> {
    validate_path_arg(path, "path")?;
    let rev_val = rev.unwrap_or("HEAD");
    validate_ref_or_rev(rev_val, "rev")?;

    let out =
        run_git_in_repo_readonly(repo, &["blame", "--porcelain", rev_val, "--", path]).await?;

    let lines = parse_blame_porcelain(&out.stdout_lossy());
    Ok(BlameResponse {
        path: path.to_string(),
        rev: rev_val.to_string(),
        lines,
    })
}

pub fn parse_blame_porcelain(raw: &str) -> Vec<BlameLine> {
    #[derive(Clone, Default)]
    struct CommitMeta {
        author: String,
        author_mail: String,
        author_time: i64,
        summary: String,
    }

    let mut meta_cache: HashMap<String, CommitMeta> = HashMap::new();
    let mut result = Vec::new();
    let raw_lines: Vec<&str> = raw.lines().collect();
    let mut i = 0;

    while i < raw_lines.len() {
        let header = raw_lines[i];
        let mut hparts = header.split_whitespace();
        let Some(sha) = hparts.next() else {
            i += 1;
            continue;
        };
        if sha.len() < 40 {
            i += 1;
            continue;
        }
        let orig_line: usize = hparts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let final_line: usize = hparts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        i += 1;

        let mut meta = meta_cache.get(sha).cloned().unwrap_or_default();
        let mut content = String::new();

        while i < raw_lines.len() {
            let line = raw_lines[i];
            i += 1;
            if let Some(code_line) = line.strip_prefix('\t') {
                content = code_line.to_string();
                break;
            } else if let Some(val) = line.strip_prefix("author ") {
                meta.author = val.to_string();
            } else if let Some(val) = line.strip_prefix("author-mail ") {
                meta.author_mail = val.trim_matches(['<', '>']).to_string();
            } else if let Some(val) = line.strip_prefix("author-time ") {
                meta.author_time = val.trim().parse().unwrap_or(0);
            } else if let Some(val) = line.strip_prefix("summary ") {
                meta.summary = val.to_string();
            }
        }

        meta_cache.insert(sha.to_string(), meta.clone());
        result.push(BlameLine {
            line_number: final_line,
            sha: sha.to_string(),
            orig_line,
            author: meta.author,
            author_mail: meta.author_mail,
            author_time: meta.author_time,
            summary: meta.summary,
            content,
        });
    }

    result
}

/// Reads the repository reflog (`git reflog show`).
pub async fn get_reflog(repo: &Path, limit: usize) -> Result<Vec<ReflogEntry>> {
    let canonical = validate_repo_dir(repo).await?;
    let limit = limit.clamp(1, 500);
    let n_str = limit.to_string();

    let out = match run_git_raw_readonly(
        Some(&canonical),
        &["reflog", "show", "-n", &n_str, "--format=%H%x00%gd%x00%gs%x00%cI"],
    )
    .await
    {
        Ok(o) => o,
        Err(GitError::CommandFailed { ref stderr, .. })
            if stderr.contains("does not have any commits yet") || stderr.contains("bad default revision") =>
        {
            return Ok(Vec::new());
        }
        Err(e) => return Err(e),
    };

    let mut entries = Vec::new();
    for line in out.stdout_lossy().lines() {
        let p: Vec<&str> = line.split('\0').collect();
        if p.len() < 4 {
            continue;
        }
        let sha = p[0].to_string();
        entries.push(ReflogEntry {
            short_sha: sha.chars().take(7).collect(),
            sha,
            selector: p[1].to_string(),
            action: p[2].to_string(),
            date: p[3].to_string(),
        });
    }

    Ok(entries)
}

fn parse_diff_stats_z(numstat_bytes: &[u8], namestatus_bytes: &[u8]) -> Vec<CommitFileChange> {
    let ns_text = String::from_utf8_lossy(namestatus_bytes);
    let ns_tokens: Vec<&str> = ns_text.split('\0').collect();
    let mut status_map: HashMap<String, (String, Option<String>)> = HashMap::new();

    let mut i = 0;
    while i < ns_tokens.len() {
        let st_tok = ns_tokens[i];
        i += 1;
        if st_tok.is_empty() {
            continue;
        }
        let st_char = st_tok.chars().next().unwrap_or('M').to_string();
        if (st_tok.starts_with('R') || st_tok.starts_with('C')) && i + 1 < ns_tokens.len() {
            let old_p = ns_tokens[i].to_string();
            let new_p = ns_tokens[i + 1].to_string();
            i += 2;
            status_map.insert(new_p, (st_char, Some(old_p)));
        } else if i < ns_tokens.len() {
            let p = ns_tokens[i].to_string();
            i += 1;
            status_map.insert(p, (st_char, None));
        }
    }

    let num_text = String::from_utf8_lossy(numstat_bytes);
    let num_tokens: Vec<&str> = num_text.split('\0').collect();
    let mut files = Vec::new();
    let mut j = 0;

    while j < num_tokens.len() {
        let tok = num_tokens[j];
        j += 1;
        if tok.is_empty() {
            continue;
        }
        let cols: Vec<&str> = tok.splitn(3, '\t').collect();
        if cols.len() < 3 {
            continue;
        }
        let is_binary = cols[0] == "-" || cols[1] == "-";
        let additions = cols[0].parse().unwrap_or(0);
        let deletions = cols[1].parse().unwrap_or(0);

        let (path, mut old_path) = if cols[2].is_empty() && j + 1 < num_tokens.len() {
            let old_p = num_tokens[j].to_string();
            let new_p = num_tokens[j + 1].to_string();
            j += 2;
            (new_p, Some(old_p))
        } else {
            (cols[2].to_string(), None)
        };

        let status = if let Some((st, st_old)) = status_map.get(&path) {
            if old_path.is_none() {
                old_path = st_old.clone();
            }
            st.clone()
        } else if old_path.is_some() {
            "R".to_string()
        } else {
            "M".to_string()
        };

        files.push(CommitFileChange {
            path,
            old_path,
            status,
            additions,
            deletions,
            is_binary,
        });
    }

    files
}

/// Compares two revisions (`base` vs `head`), returning changed files and aggregate line stats.
pub async fn compare_revisions(repo: &Path, base: &str, head: &str) -> Result<CompareResponse> {
    let canonical = validate_repo_dir(repo).await?;
    validate_ref_or_rev(base, "base")?;
    validate_ref_or_rev(head, "head")?;

    let numstat_args = ["diff", "--numstat", "-z", "-M", base, head, "--"];
    let namestatus_args = ["diff", "--name-status", "-z", "-M", base, head, "--"];
    let (numstat_res, namestatus_res) = tokio::join!(
        run_git_raw_readonly(Some(&canonical), &numstat_args),
        run_git_raw_readonly(Some(&canonical), &namestatus_args),
    );

    let numstat_out = numstat_res?;
    let namestatus_out = namestatus_res?;
    let files = parse_diff_stats_z(&numstat_out.stdout, &namestatus_out.stdout);
    let total_additions = files.iter().map(|f| f.additions).sum();
    let total_deletions = files.iter().map(|f| f.deletions).sum();

    Ok(CompareResponse {
        base: base.to_string(),
        head: head.to_string(),
        files,
        total_additions,
        total_deletions,
    })
}

/// Fetches commit history for a single file (following renames via `git log --follow`).
pub async fn get_file_history(
    repo: &Path,
    path: &str,
    limit: usize,
) -> Result<FileHistoryResponse> {
    let canonical = validate_repo_dir(repo).await?;
    validate_path_arg(path, "path")?;
    let limit = limit.clamp(1, 500);

    let (head_branch, head_sha, is_detached) = read_head_info(&canonical).await;

    let n_str = limit.to_string();
    let format_arg =
        "--format=%x1e%H%x00%P%x00%s%x00%b%x00%an%x00%ae%x00%aI%x00%cI%x00%G?%x00%GS%x00%D";
    let log_args = ["log", "--follow", "-n", &n_str, format_arg, "--", path];

    let (refs_res, log_res) = tokio::join!(
        read_all_refs_combined(&canonical, head_branch.as_deref()),
        run_git_raw_readonly(Some(&canonical), &log_args),
    );

    let (_, _, _, ref_map) = refs_res.unwrap_or_default();
    let out = match log_res {
        Ok(o) => o,
        Err(GitError::CommandFailed { ref stderr, .. })
            if stderr.contains("does not have any commits yet")
                || stderr.contains("bad default revision 'HEAD'") =>
        {
            return Ok(FileHistoryResponse {
                path: path.to_string(),
                commits: Vec::new(),
            });
        }
        Err(e) => return Err(e),
    };

    let mut commits = parse_log_records(&out.stdout_lossy(), &ref_map, head_sha.as_deref(), is_detached);
    let layout_inputs: Vec<LayoutInput> = commits
        .iter()
        .map(|n| LayoutInput {
            sha: n.sha.clone(),
            parents: n.parents.clone(),
        })
        .collect();
    let layout = compute_layout(&layout_inputs);
    for (node, nl) in commits.iter_mut().zip(layout.nodes) {
        node.lane = nl.lane;
        node.color_index = nl.color_index;
        node.edges = nl.edges;
    }

    Ok(FileHistoryResponse {
        path: path.to_string(),
        commits,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GitConfigScope {
    Global,
    Local,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitConfigEntry {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitConfigResponse {
    pub scope: GitConfigScope,
    pub user_name: Option<String>,
    pub user_email: Option<String>,
    pub default_branch: Option<String>,
    pub pull_rebase: Option<String>,
    pub pull_ff: Option<String>,
    pub fetch_prune: Option<String>,
    pub core_autocrlf: Option<String>,
    pub push_auto_setup_remote: Option<String>,
    pub merge_conflict_style: Option<String>,
    pub commit_gpgsign: Option<String>,
    pub user_signingkey: Option<String>,
    pub entries: Vec<GitConfigEntry>,
}

fn validate_git_config_key(key: &str) -> Result<()> {
    validate_text_no_nul(key, "key")?;
    if key.is_empty() || key.starts_with('-') || key.starts_with('.') || key.ends_with('.') {
        return Err(GitError::InvalidInput {
            field: "key".to_string(),
            reason: "invalid git config key syntax".to_string(),
        });
    }
    if key.chars().any(char::is_whitespace) || !key.contains('.') || key.contains("..") {
        return Err(GitError::InvalidInput {
            field: "key".to_string(),
            reason: "git config key must be valid section.key syntax without whitespace".to_string(),
        });
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    {
        return Err(GitError::InvalidInput {
            field: "key".to_string(),
            reason: "git config key may only contain ASCII alphanumeric characters, '-', or '.'"
                .to_string(),
        });
    }

    let lower = key.to_ascii_lowercase();
    let blocked_exact = [
        "core.sshcommand",
        "core.fsmonitor",
        "core.hookspath",
        "core.pager",
        "core.editor",
        "core.askpass",
        "diff.external",
    ];
    let blocked_prefixes = [
        "credential.",
        "alias.",
        "filter.",
        "diff.external.",
        "difftool.",
        "mergetool.",
        "protocol.",
        "uploadpack.",
        "receivepack.",
    ];
    if blocked_exact.contains(&lower.as_str())
        || blocked_prefixes.iter().any(|p| lower.starts_with(p))
        || lower.ends_with(".uploadpack")
        || lower.ends_with(".receivepack")
    {
        return Err(GitError::InvalidInput {
            field: "key".to_string(),
            reason: "modifying command-execution git config keys is blocked for security"
                .to_string(),
        });
    }
    Ok(())
}

/// Reads `git config` entries for `Global` or `Local` scope.
pub async fn get_git_config(
    repo: Option<&Path>,
    scope: GitConfigScope,
) -> Result<GitConfigResponse> {
    let (repo_dir, scope_flag) = match scope {
        GitConfigScope::Local => {
            let p = repo.ok_or_else(|| GitError::InvalidInput {
                field: "repo".to_string(),
                reason: "repository path is required for local git config".to_string(),
            })?;
            let canonical = validate_repo_dir(p).await?;
            (Some(canonical), "--local")
        }
        GitConfigScope::Global => (None, "--global"),
    };

    let raw_bytes = match run_git_raw_readonly(
        repo_dir.as_deref(),
        &["config", scope_flag, "--list", "-z"],
    )
    .await
    {
        Ok(out) => out.stdout,
        Err(GitError::CommandFailed {
            code: Some(1),
            ref stderr,
            ..
        }) if stderr.trim().is_empty() => Vec::new(),
        Err(GitError::CommandFailed { ref stderr, .. })
            if scope == GitConfigScope::Global
                && stderr.contains("unable to read config file")
                && stderr.contains("No such file or directory") =>
        {
            Vec::new()
        }
        Err(e) => return Err(e),
    };

    let text = String::from_utf8_lossy(&raw_bytes);
    let mut entries = Vec::new();
    for rec in text.split('\0') {
        if rec.is_empty() {
            continue;
        }
        let (k, v) = match rec.split_once('\n') {
            Some((k, v)) => (k.trim().to_string(), v.to_string()),
            None => (rec.trim().to_string(), String::new()),
        };
        if !k.is_empty() {
            entries.push(GitConfigEntry { key: k, value: v });
        }
    }

    entries.sort_by_key(|e| e.key.to_ascii_lowercase());

    let find_last = |target_key: &str| -> Option<String> {
        entries
            .iter()
            .rev()
            .find(|e| e.key.eq_ignore_ascii_case(target_key))
            .map(|e| e.value.clone())
    };

    Ok(GitConfigResponse {
        scope,
        user_name: find_last("user.name"),
        user_email: find_last("user.email"),
        default_branch: find_last("init.defaultbranch"),
        pull_rebase: find_last("pull.rebase"),
        pull_ff: find_last("pull.ff"),
        fetch_prune: find_last("fetch.prune"),
        core_autocrlf: find_last("core.autocrlf"),
        push_auto_setup_remote: find_last("push.autosetupremote"),
        merge_conflict_style: find_last("merge.conflictstyle"),
        commit_gpgsign: find_last("commit.gpgsign"),
        user_signingkey: find_last("user.signingkey"),
        entries,
    })
}

/// Safely sets or unsets a `git config` key for `Global` or `Local` scope.
pub async fn set_git_config(
    repo: Option<&Path>,
    scope: GitConfigScope,
    key: &str,
    value: Option<&str>,
) -> Result<()> {
    validate_git_config_key(key)?;

    let (repo_dir, scope_flag) = match scope {
        GitConfigScope::Local => {
            let p = repo.ok_or_else(|| GitError::InvalidInput {
                field: "repo".to_string(),
                reason: "repository path is required for local git config".to_string(),
            })?;
            let canonical = validate_repo_dir(p).await?;
            (Some(canonical), "--local")
        }
        GitConfigScope::Global => (None, "--global"),
    };

    if let Some(val) = value.filter(|v| !v.trim().is_empty()) {
        validate_text_no_nul(val, "value")?;
        run_git_raw(
            repo_dir.as_deref(),
            &["config", scope_flag, "--", key, val],
            None,
            None,
        )
        .await?;
    } else {
        match run_git_raw(
            repo_dir.as_deref(),
            &["config", scope_flag, "--unset-all", "--", key],
            None,
            None,
        )
        .await
        {
            Ok(_) => {}
            Err(GitError::CommandFailed { code: Some(5), .. }) => {}
            Err(e) => return Err(e),
        }
    }

    Ok(())
}
