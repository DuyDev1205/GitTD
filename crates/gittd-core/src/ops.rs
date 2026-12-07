use crate::error::{GitError, Result};
use crate::git::{
    clean_display_path, ensure_within_repo, run_git_in_repo, run_git_raw, run_git_raw_readonly,
    validate_path_arg, validate_ref_name, validate_ref_or_rev, validate_remote_url,
    validate_repo_dir, validate_text_no_nul,
};
use crate::repo::{
    detect_repo_state, read_branch_remote_fast, read_fetch_head_sha_fast, read_head_info,
    read_remotes_fast, RepoState,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResetMode {
    Soft,
    Mixed,
    Hard,
}

impl ResetMode {
    fn flag(self) -> &'static str {
        match self {
            Self::Soft => "--soft",
            Self::Mixed => "--mixed",
            Self::Hard => "--hard",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PullMode {
    #[default]
    FastForwardIfPossible,
    FastForwardOnly,
    Rebase,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullResult {
    pub fast_forwarded: bool,
    pub updated: bool,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullAndPushResult {
    pub pull: PullResult,
    pub pushed: bool,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommitResult {
    pub sha: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UndoRedoResult {
    pub action: String,
    pub head_sha: Option<String>,
    pub branch: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Debug, Clone)]
enum UndoEntry {
    Commit {
        prev_head: Option<String>,
        new_head: String,
        branch: Option<String>,
        summary: String,
    },
    Checkout {
        prev_target: String,
        new_target: String,
    },
    CreateBranch {
        name: String,
        sha: String,
        checked_out: bool,
        prev_target: Option<String>,
    },
    Reset {
        prev_head: String,
        new_head: String,
        mode: ResetMode,
    },
    StashSave {
        stash_sha: String,
        message: Option<String>,
        include_untracked: bool,
    },
}

#[derive(Debug, Default)]
struct RepoUndoStack {
    undo_stack: Vec<UndoEntry>,
    redo_stack: Vec<UndoEntry>,
}

/// Thread-safe per-repository in-memory undo/redo action manager.
#[derive(Debug, Clone, Default)]
pub struct UndoManager {
    repos: Arc<Mutex<HashMap<PathBuf, RepoUndoStack>>>,
}

impl UndoManager {
    pub fn new() -> Self {
        Self::default()
    }

    async fn push(&self, repo: PathBuf, entry: UndoEntry) {
        let mut guard = self.repos.lock().await;
        let stack = guard.entry(repo).or_default();
        stack.undo_stack.push(entry);
        stack.redo_stack.clear();
    }

    pub async fn status(&self, repo: &Path) -> (bool, bool) {
        let canon = std::fs::canonicalize(repo).unwrap_or_else(|_| repo.to_path_buf());
        let key = PathBuf::from(clean_display_path(&canon));
        let guard = self.repos.lock().await;
        guard
            .get(&key)
            .or_else(|| guard.get(&canon))
            .map(|s| (!s.undo_stack.is_empty(), !s.redo_stack.is_empty()))
            .unwrap_or((false, false))
    }
}

async fn has_head_commit(repo: &Path) -> bool {
    run_git_raw(Some(repo), &["rev-parse", "--verify", "HEAD"], None, None)
        .await
        .is_ok()
}

/// Stages files, all changes, or an individual unified diff hunk patch.
pub async fn stage(
    repo: &Path,
    paths: Option<&[String]>,
    all: bool,
    patch: Option<&str>,
) -> Result<()> {
    let canonical = validate_repo_dir(repo).await?;

    if let Some(patch_text) = patch {
        validate_text_no_nul(patch_text, "patch")?;
        if patch_text.trim().is_empty() {
            return Err(GitError::InvalidInput {
                field: "patch".to_string(),
                reason: "must not be empty".to_string(),
            });
        }
        run_git_raw(
            Some(&canonical),
            &["apply", "--cached", "-"],
            None,
            Some(patch_text.as_bytes()),
        )
        .await?;
        return Ok(());
    }

    if all {
        run_git_raw(Some(&canonical), &["add", "-A"], None, None).await?;
        return Ok(());
    }

    let path_list = paths.unwrap_or(&[]);
    if path_list.is_empty() {
        return Err(GitError::InvalidInput {
            field: "paths".to_string(),
            reason: "must provide paths, all=true, or patch".to_string(),
        });
    }

    for p in path_list {
        ensure_within_repo(&canonical, p)?;
    }

    let mut args = vec!["add", "--"];
    for p in path_list {
        args.push(p.as_str());
    }
    run_git_raw(Some(&canonical), &args, None, None).await?;
    Ok(())
}

/// Unstages files, all changes, or an individual unified diff hunk patch.
pub async fn unstage(
    repo: &Path,
    paths: Option<&[String]>,
    all: bool,
    patch: Option<&str>,
) -> Result<()> {
    let canonical = validate_repo_dir(repo).await?;

    if let Some(patch_text) = patch {
        validate_text_no_nul(patch_text, "patch")?;
        if patch_text.trim().is_empty() {
            return Err(GitError::InvalidInput {
                field: "patch".to_string(),
                reason: "must not be empty".to_string(),
            });
        }
        run_git_raw(
            Some(&canonical),
            &["apply", "--cached", "--reverse", "-"],
            None,
            Some(patch_text.as_bytes()),
        )
        .await?;
        return Ok(());
    }

    let head_exists = has_head_commit(&canonical).await;

    if all {
        if head_exists {
            run_git_raw(Some(&canonical), &["reset", "HEAD", "--"], None, None).await?;
        } else {
            run_git_raw(
                Some(&canonical),
                &["rm", "--cached", "-r", "--ignore-unmatch", "--", "."],
                None,
                None,
            )
            .await?;
        }
        return Ok(());
    }

    let path_list = paths.unwrap_or(&[]);
    if path_list.is_empty() {
        return Err(GitError::InvalidInput {
            field: "paths".to_string(),
            reason: "must provide paths, all=true, or patch".to_string(),
        });
    }

    for p in path_list {
        ensure_within_repo(&canonical, p)?;
    }

    let mut args = if head_exists {
        vec!["reset", "HEAD", "--"]
    } else {
        vec!["rm", "--cached", "--ignore-unmatch", "--"]
    };
    for p in path_list {
        args.push(p.as_str());
    }
    run_git_raw(Some(&canonical), &args, None, None).await?;
    Ok(())
}

/// Discards working tree changes for the specified paths (optionally cleaning untracked files).
pub async fn discard(repo: &Path, paths: &[String], include_untracked: bool) -> Result<()> {
    let canonical = validate_repo_dir(repo).await?;
    if paths.is_empty() {
        return Err(GitError::InvalidInput {
            field: "paths".to_string(),
            reason: "must not be empty".to_string(),
        });
    }

    for p in paths {
        ensure_within_repo(&canonical, p)?;
    }

    // Separate untracked vs tracked paths so `git checkout --` doesn't fail on untracked files.
    let mut ls_args = vec!["ls-files", "--others", "--exclude-standard", "-z", "--"];
    for p in paths {
        ls_args.push(p.as_str());
    }
    let ls_out = run_git_raw(Some(&canonical), &ls_args, None, None).await?;
    let untracked_set: std::collections::HashSet<String> = String::from_utf8_lossy(&ls_out.stdout)
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();

    let mut tracked_paths: Vec<&str> = Vec::new();
    let mut untracked_paths: Vec<&str> = Vec::new();
    for p in paths {
        if untracked_set.contains(p.as_str()) {
            untracked_paths.push(p.as_str());
        } else {
            tracked_paths.push(p.as_str());
        }
    }

    if !tracked_paths.is_empty() {
        let mut args = vec!["checkout", "--"];
        args.extend(tracked_paths);
        run_git_raw(Some(&canonical), &args, None, None).await?;
    }

    if include_untracked && !untracked_paths.is_empty() {
        let mut args = vec!["clean", "-fd", "--"];
        args.extend(untracked_paths);
        run_git_raw(Some(&canonical), &args, None, None).await?;
    }

    Ok(())
}

/// Creates a commit with `summary` and optional `description`, `amend`, and `sign`.
pub async fn commit_changes(
    repo: &Path,
    summary: &str,
    description: Option<&str>,
    amend: bool,
    sign: Option<bool>,
    undo_mgr: Option<&UndoManager>,
) -> Result<CommitResult> {
    let canonical = validate_repo_dir(repo).await?;
    validate_text_no_nul(summary, "summary")?;
    let trimmed_summary = summary.trim();
    if trimmed_summary.is_empty() {
        return Err(GitError::InvalidInput {
            field: "summary".to_string(),
            reason: "commit summary must not be empty".to_string(),
        });
    }

    let message = match description.map(str::trim).filter(|d| !d.is_empty()) {
        Some(desc) => {
            validate_text_no_nul(desc, "description")?;
            format!("{trimmed_summary}\n\n{desc}")
        }
        None => trimmed_summary.to_string(),
    };

    let (prev_branch, prev_head, _) = read_head_info(&canonical).await;

    let mut args = vec!["commit", "-F", "-"];
    if amend {
        args.push("--amend");
    }
    match sign {
        Some(true) => args.push("-S"),
        Some(false) => args.push("--no-gpg-sign"),
        None => {}
    }

    run_git_raw(Some(&canonical), &args, None, Some(message.as_bytes())).await?;

    let sha_out = run_git_raw(Some(&canonical), &["rev-parse", "HEAD"], None, None).await?;
    let sha = sha_out.stdout_lossy().trim().to_string();

    if let Some(mgr) = undo_mgr {
        mgr.push(
            canonical,
            UndoEntry::Commit {
                prev_head,
                new_head: sha.clone(),
                branch: prev_branch,
                summary: trimmed_summary.to_string(),
            },
        )
        .await;
    }

    Ok(CommitResult { sha })
}

/// Undoes the most recent tracked action in `UndoManager` for `repo`.
pub async fn undo(repo: &Path, undo_mgr: &UndoManager) -> Result<UndoRedoResult> {
    let canonical = validate_repo_dir(repo).await?;

    let entry = {
        let mut guard = undo_mgr.repos.lock().await;
        let stack = guard.get_mut(&canonical).ok_or(GitError::NothingToUndo)?;
        stack.undo_stack.pop().ok_or(GitError::NothingToUndo)?
    };

    let res = apply_undo(&canonical, &entry).await;
    if res.is_err() {
        // Restore entry back to undo stack on failure
        let mut guard = undo_mgr.repos.lock().await;
        guard.entry(canonical).or_default().undo_stack.push(entry);
        return res.map(|_| unreachable!());
    }
    let action = res?;

    let (can_undo, can_redo) = {
        let mut guard = undo_mgr.repos.lock().await;
        let stack = guard.entry(canonical.clone()).or_default();
        stack.redo_stack.push(entry);
        (!stack.undo_stack.is_empty(), !stack.redo_stack.is_empty())
    };

    let (branch, head_sha, _) = read_head_info(&canonical).await;
    Ok(UndoRedoResult {
        action,
        head_sha,
        branch,
        can_undo,
        can_redo,
    })
}

/// Redoes the most recently undone action in `UndoManager` for `repo`.
pub async fn redo(repo: &Path, undo_mgr: &UndoManager) -> Result<UndoRedoResult> {
    let canonical = validate_repo_dir(repo).await?;

    let entry = {
        let mut guard = undo_mgr.repos.lock().await;
        let stack = guard.get_mut(&canonical).ok_or(GitError::NothingToRedo)?;
        stack.redo_stack.pop().ok_or(GitError::NothingToRedo)?
    };

    let res = apply_redo(&canonical, &entry).await;
    if res.is_err() {
        let mut guard = undo_mgr.repos.lock().await;
        guard.entry(canonical).or_default().redo_stack.push(entry);
        return res.map(|_| unreachable!());
    }
    let action = res?;

    let (can_undo, can_redo) = {
        let mut guard = undo_mgr.repos.lock().await;
        let stack = guard.entry(canonical.clone()).or_default();
        stack.undo_stack.push(entry);
        (!stack.undo_stack.is_empty(), !stack.redo_stack.is_empty())
    };

    let (branch, head_sha, _) = read_head_info(&canonical).await;
    Ok(UndoRedoResult {
        action,
        head_sha,
        branch,
        can_undo,
        can_redo,
    })
}

async fn apply_undo(repo: &Path, entry: &UndoEntry) -> Result<String> {
    match entry {
        UndoEntry::Commit {
            prev_head,
            branch,
            summary,
            ..
        } => {
            if let Some(prev) = prev_head {
                run_git_raw(Some(repo), &["reset", "--soft", prev], None, None).await?;
            } else if let Some(b) = branch {
                let ref_name = format!("refs/heads/{b}");
                run_git_raw(Some(repo), &["update-ref", "-d", &ref_name], None, None).await?;
            } else {
                run_git_raw(Some(repo), &["update-ref", "-d", "HEAD"], None, None).await?;
            }
            Ok(format!("undo commit: {summary}"))
        }
        UndoEntry::Checkout { prev_target, .. } => {
            run_git_raw(Some(repo), &["checkout", prev_target], None, None).await?;
            Ok(format!("undo checkout -> {prev_target}"))
        }
        UndoEntry::CreateBranch {
            name,
            checked_out,
            prev_target,
            ..
        } => {
            if *checked_out {
                if let Some(prev) = prev_target {
                    run_git_raw(Some(repo), &["checkout", prev], None, None).await?;
                }
            }
            run_git_raw(Some(repo), &["branch", "-D", name], None, None).await?;
            Ok(format!("undo create branch {name}"))
        }
        UndoEntry::Reset { prev_head, mode, .. } => {
            run_git_raw(Some(repo), &["reset", mode.flag(), prev_head], None, None).await?;
            Ok(format!("undo reset -> {prev_head}"))
        }
        UndoEntry::StashSave { stash_sha, .. } => {
            run_git_raw(Some(repo), &["stash", "apply", stash_sha], None, None).await?;
            Ok("undo stash save (applied)".to_string())
        }
    }
}

async fn apply_redo(repo: &Path, entry: &UndoEntry) -> Result<String> {
    match entry {
        UndoEntry::Commit {
            prev_head,
            new_head,
            branch,
            summary,
        } => {
            if prev_head.is_some() {
                run_git_raw(Some(repo), &["reset", "--soft", new_head], None, None).await?;
            } else if let Some(b) = branch {
                let ref_name = format!("refs/heads/{b}");
                run_git_raw(Some(repo), &["update-ref", &ref_name, new_head], None, None).await?;
                run_git_raw(Some(repo), &["read-tree", new_head], None, None).await?;
            } else {
                run_git_raw(Some(repo), &["update-ref", "HEAD", new_head], None, None).await?;
            }
            Ok(format!("redo commit: {summary}"))
        }
        UndoEntry::Checkout { new_target, .. } => {
            run_git_raw(Some(repo), &["checkout", new_target], None, None).await?;
            Ok(format!("redo checkout -> {new_target}"))
        }
        UndoEntry::CreateBranch {
            name,
            sha,
            checked_out,
            ..
        } => {
            if *checked_out {
                run_git_raw(Some(repo), &["checkout", "-b", name, sha], None, None).await?;
            } else {
                run_git_raw(Some(repo), &["branch", name, sha], None, None).await?;
            }
            Ok(format!("redo create branch {name}"))
        }
        UndoEntry::Reset { new_head, mode, .. } => {
            run_git_raw(Some(repo), &["reset", mode.flag(), new_head], None, None).await?;
            Ok(format!("redo reset -> {new_head}"))
        }
        UndoEntry::StashSave {
            message,
            include_untracked,
            ..
        } => {
            let mut args = vec!["stash", "push"];
            if *include_untracked {
                args.push("-u");
            }
            if let Some(m) = message {
                args.push("-m");
                args.push(m);
            }
            run_git_raw(Some(repo), &args, None, None).await?;
            Ok("redo stash save".to_string())
        }
    }
}

/// Creates a new branch at `start_point` (defaults to HEAD), optionally checking it out.
pub async fn create_branch(
    repo: &Path,
    name: &str,
    start_point: Option<&str>,
    checkout: bool,
    undo_mgr: Option<&UndoManager>,
) -> Result<()> {
    validate_ref_name(name, "branch_name")?;
    if let Some(sp) = start_point {
        validate_ref_or_rev(sp, "start_point")?;
    }
    let canonical = validate_repo_dir(repo).await?;
    let (prev_branch, prev_head, _) = read_head_info(&canonical).await;
    let prev_target = prev_branch.or(prev_head);

    if checkout {
        let mut args = vec!["checkout", "-b", name];
        if let Some(sp) = start_point {
            args.push(sp);
        }
        run_git_raw(Some(&canonical), &args, None, None).await?;
    } else {
        let mut args = vec!["branch", name];
        if let Some(sp) = start_point {
            args.push(sp);
        }
        run_git_raw(Some(&canonical), &args, None, None).await?;
    }

    if let Some(mgr) = undo_mgr {
        if let Ok(sha_out) = run_git_raw(Some(&canonical), &["rev-parse", name], None, None).await {
            mgr.push(
                canonical,
                UndoEntry::CreateBranch {
                    name: name.to_string(),
                    sha: sha_out.stdout_lossy().trim().to_string(),
                    checked_out: checkout,
                    prev_target,
                },
            )
            .await;
        }
    }

    Ok(())
}

/// Checks out `target` (branch, tag, or commit SHA), or creates a tracking branch from `target`.
pub async fn checkout_branch(
    repo: &Path,
    target: &str,
    create_tracking: Option<&str>,
    undo_mgr: Option<&UndoManager>,
) -> Result<()> {
    validate_ref_or_rev(target, "target")?;
    if let Some(local_name) = create_tracking {
        validate_ref_name(local_name, "create_tracking")?;
    }
    let canonical = validate_repo_dir(repo).await?;
    let (prev_branch, prev_head, _) = read_head_info(&canonical).await;
    let prev_target = prev_branch.or(prev_head);

    if let Some(local_name) = create_tracking {
        run_git_raw(
            Some(&canonical),
            &["checkout", "-b", local_name, "--track", target],
            None,
            None,
        )
        .await?;
        if let Some(mgr) = undo_mgr {
            if let Ok(sha_out) =
                run_git_raw(Some(&canonical), &["rev-parse", local_name], None, None).await
            {
                mgr.push(
                    canonical,
                    UndoEntry::CreateBranch {
                        name: local_name.to_string(),
                        sha: sha_out.stdout_lossy().trim().to_string(),
                        checked_out: true,
                        prev_target,
                    },
                )
                .await;
            }
        }
    } else {
        run_git_raw(Some(&canonical), &["checkout", target], None, None).await?;
        if let (Some(mgr), Some(prev)) = (undo_mgr, prev_target) {
            mgr.push(
                canonical,
                UndoEntry::Checkout {
                    prev_target: prev,
                    new_target: target.to_string(),
                },
            )
            .await;
        }
    }

    Ok(())
}

/// Deletes a local or remote branch.
pub async fn delete_branch(
    repo: &Path,
    name: &str,
    force: bool,
    remote: Option<&str>,
    askpass_env: Option<&HashMap<String, String>>,
) -> Result<()> {
    validate_ref_name(name, "branch_name")?;
    if let Some(r) = remote {
        validate_ref_name(r, "remote")?;
    }
    let canonical = validate_repo_dir(repo).await?;

    if let Some(r) = remote {
        run_git_raw(
            Some(&canonical),
            &["push", r, "--delete", name],
            askpass_env,
            None,
        )
        .await?;
    } else {
        let flag = if force { "-D" } else { "-d" };
        run_git_raw(Some(&canonical), &["branch", flag, name], None, None).await?;
    }
    Ok(())
}

/// Renames a local branch.
pub async fn rename_branch(repo: &Path, old_name: Option<&str>, new_name: &str) -> Result<()> {
    if let Some(old) = old_name {
        validate_ref_name(old, "old_name")?;
    }
    validate_ref_name(new_name, "new_name")?;

    let mut args = vec!["branch", "-m"];
    if let Some(old) = old_name {
        args.push(old);
    }
    args.push(new_name);
    run_git_in_repo(repo, &args, None, None).await?;
    Ok(())
}

/// Merges `branch` into the current HEAD, or aborts an in-progress merge.
pub async fn merge(
    repo: &Path,
    branch: Option<&str>,
    no_ff: bool,
    squash: bool,
    abort: bool,
) -> Result<()> {
    if abort {
        run_git_in_repo(repo, &["merge", "--abort"], None, None).await?;
        return Ok(());
    }
    let target = branch.ok_or_else(|| GitError::InvalidInput {
        field: "branch".to_string(),
        reason: "required unless abort=true".to_string(),
    })?;
    validate_ref_or_rev(target, "branch")?;

    let mut args = vec!["merge", "--no-edit"];
    if no_ff {
        args.push("--no-ff");
    }
    if squash {
        args.push("--squash");
    }
    args.push(target);
    run_git_in_repo(repo, &args, None, None).await?;
    Ok(())
}

/// Rebases current branch onto `onto`, or aborts / continues an in-progress rebase.
pub async fn rebase(
    repo: &Path,
    onto: Option<&str>,
    abort: bool,
    continue_rebase: bool,
) -> Result<()> {
    if abort {
        run_git_in_repo(repo, &["rebase", "--abort"], None, None).await?;
        return Ok(());
    }
    if continue_rebase {
        let mut env = HashMap::new();
        env.insert("GIT_EDITOR".to_string(), "true".to_string());
        run_git_in_repo(repo, &["rebase", "--continue"], Some(&env), None).await?;
        return Ok(());
    }
    let target = onto.ok_or_else(|| GitError::InvalidInput {
        field: "onto".to_string(),
        reason: "required unless abort or continue_rebase is true".to_string(),
    })?;
    validate_ref_or_rev(target, "onto")?;
    run_git_in_repo(repo, &["rebase", target], None, None).await?;
    Ok(())
}

/// Cherry-picks a commit SHA, or aborts / continues an in-progress cherry-pick.
pub async fn cherry_pick(
    repo: &Path,
    sha: Option<&str>,
    abort: bool,
    continue_cp: bool,
) -> Result<()> {
    if abort {
        run_git_in_repo(repo, &["cherry-pick", "--abort"], None, None).await?;
        return Ok(());
    }
    if continue_cp {
        let mut env = HashMap::new();
        env.insert("GIT_EDITOR".to_string(), "true".to_string());
        run_git_in_repo(repo, &["cherry-pick", "--continue"], Some(&env), None).await?;
        return Ok(());
    }
    let target = sha.ok_or_else(|| GitError::InvalidInput {
        field: "sha".to_string(),
        reason: "required unless abort or continue_cp is true".to_string(),
    })?;
    validate_ref_or_rev(target, "sha")?;
    run_git_in_repo(repo, &["cherry-pick", target], None, None).await?;
    Ok(())
}

/// Reverts a commit SHA, or aborts / continues an in-progress revert.
pub async fn revert(
    repo: &Path,
    sha: Option<&str>,
    abort: bool,
    continue_rev: bool,
) -> Result<()> {
    if abort {
        run_git_in_repo(repo, &["revert", "--abort"], None, None).await?;
        return Ok(());
    }
    if continue_rev {
        let mut env = HashMap::new();
        env.insert("GIT_EDITOR".to_string(), "true".to_string());
        run_git_in_repo(repo, &["revert", "--continue"], Some(&env), None).await?;
        return Ok(());
    }
    let target = sha.ok_or_else(|| GitError::InvalidInput {
        field: "sha".to_string(),
        reason: "required unless abort or continue_rev is true".to_string(),
    })?;
    validate_ref_or_rev(target, "sha")?;
    run_git_in_repo(repo, &["revert", "--no-edit", target], None, None).await?;
    Ok(())
}

/// Resets HEAD to `target` with `soft`, `mixed`, or `hard` mode.
pub async fn reset(
    repo: &Path,
    target: &str,
    mode: ResetMode,
    undo_mgr: Option<&UndoManager>,
) -> Result<()> {
    validate_ref_or_rev(target, "target")?;
    let canonical = validate_repo_dir(repo).await?;
    let (_, prev_head, _) = read_head_info(&canonical).await;

    run_git_raw(Some(&canonical), &["reset", mode.flag(), target], None, None).await?;

    let (_, new_head, _) = read_head_info(&canonical).await;
    if let (Some(mgr), Some(prev), Some(next)) = (undo_mgr, prev_head, new_head) {
        mgr.push(
            canonical,
            UndoEntry::Reset {
                prev_head: prev,
                new_head: next,
                mode,
            },
        )
        .await;
    }

    Ok(())
}

/// Creates a lightweight or annotated tag.
pub async fn create_tag(
    repo: &Path,
    name: &str,
    target: Option<&str>,
    message: Option<&str>,
) -> Result<()> {
    validate_ref_name(name, "tag_name")?;
    if let Some(t) = target {
        validate_ref_or_rev(t, "target")?;
    }
    let canonical = validate_repo_dir(repo).await?;

    if let Some(msg) = message.filter(|m| !m.trim().is_empty()) {
        validate_text_no_nul(msg, "message")?;
        let mut args = vec!["tag", "-a", "-F", "-", name];
        if let Some(t) = target {
            args.push(t);
        }
        run_git_raw(Some(&canonical), &args, None, Some(msg.as_bytes())).await?;
    } else {
        let mut args = vec!["tag", name];
        if let Some(t) = target {
            args.push(t);
        }
        run_git_raw(Some(&canonical), &args, None, None).await?;
    }
    Ok(())
}

/// Deletes a local tag.
pub async fn delete_tag(repo: &Path, name: &str) -> Result<()> {
    validate_ref_name(name, "tag_name")?;
    run_git_in_repo(repo, &["tag", "-d", name], None, None).await?;
    Ok(())
}

/// Saves working tree and index changes into a stash.
pub async fn stash_save(
    repo: &Path,
    message: Option<&str>,
    include_untracked: bool,
    undo_mgr: Option<&UndoManager>,
) -> Result<()> {
    let canonical = validate_repo_dir(repo).await?;
    if let Some(m) = message {
        validate_text_no_nul(m, "message")?;
    }

    let mut args = vec!["stash", "push"];
    if include_untracked {
        args.push("-u");
    }
    if let Some(m) = message.filter(|s| !s.trim().is_empty()) {
        args.push("-m");
        args.push(m);
    }

    run_git_raw(Some(&canonical), &args, None, None).await?;

    if let Some(mgr) = undo_mgr {
        if let Ok(sha_out) =
            run_git_raw(Some(&canonical), &["rev-parse", "stash@{0}"], None, None).await
        {
            mgr.push(
                canonical,
                UndoEntry::StashSave {
                    stash_sha: sha_out.stdout_lossy().trim().to_string(),
                    message: message.map(ToString::to_string),
                    include_untracked,
                },
            )
            .await;
        }
    }

    Ok(())
}

/// Applies or pops a stash entry by index.
pub async fn stash_apply(repo: &Path, index: usize, pop: bool) -> Result<()> {
    let stash_ref = format!("stash@{{{index}}}");
    let subcmd = if pop { "pop" } else { "apply" };
    run_git_in_repo(repo, &["stash", subcmd, &stash_ref], None, None).await?;
    Ok(())
}

/// Drops a stash entry by index.
pub async fn stash_drop(repo: &Path, index: usize) -> Result<()> {
    let stash_ref = format!("stash@{{{index}}}");
    run_git_in_repo(repo, &["stash", "drop", &stash_ref], None, None).await?;
    Ok(())
}

fn push_remote_network_flags(args: &mut Vec<&str>, is_fetch_or_pull: bool) {
    args.extend_from_slice(&[
        "-c",
        "protocol.version=2",
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
    ]);
    if is_fetch_or_pull {
        args.extend_from_slice(&[
            "-c",
            "fetch.parallel=0",
            "-c",
            "fetch.negotiationAlgorithm=skipping",
        ]);
    }
}

/// Fetches updates from one or all remotes, using optional ephemeral `askpass_env`.
pub async fn fetch(
    repo: &Path,
    remote: Option<&str>,
    prune: bool,
    all: bool,
    askpass_env: Option<&HashMap<String, String>>,
) -> Result<()> {
    if let Some(r) = remote {
        validate_ref_name(r, "remote")?;
    }
    let canonical = validate_repo_dir(repo).await?;
    let has_submodules = canonical.join(".gitmodules").exists();

    let mut args = Vec::new();
    push_remote_network_flags(&mut args, true);
    args.push("fetch");
    if prune {
        args.push("--prune");
    }
    if !has_submodules {
        args.push("--no-recurse-submodules");
    }

    let mut single_remote_name: Option<String> = None;
    if all {
        let remotes = read_remotes_fast(&canonical).await.unwrap_or_default();
        if remotes.len() == 1 {
            single_remote_name = Some(remotes[0].name.clone());
        } else {
            args.push("--all");
            if remotes.len() > 1 {
                args.push("--jobs=0");
            }
        }
    }

    if let Some(ref sr) = single_remote_name {
        args.push(sr.as_str());
    } else if !all {
        if let Some(r) = remote {
            args.push(r);
        }
    }

    run_git_raw(Some(&canonical), &args, askpass_env, None).await?;
    Ok(())
}

fn is_non_fast_forward_rejection(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("fetch first")
        || lower.contains("tip of your current branch is behind")
        || lower.contains("updates were rejected")
        || lower.contains("non-fast-forward")
}

/// Pulls updates from remote/branch using the specified `PullMode`, returning fast-forward metadata.
pub async fn pull_with_mode(
    repo: &Path,
    remote: Option<&str>,
    branch: Option<&str>,
    mode: PullMode,
    askpass_env: Option<&HashMap<String, String>>,
) -> Result<PullResult> {
    if let Some(r) = remote {
        validate_ref_name(r, "remote")?;
    }
    if let Some(b) = branch {
        validate_ref_name(b, "branch")?;
    }
    let canonical = validate_repo_dir(repo).await?;
    let has_submodules = canonical.join(".gitmodules").exists();

    let before_head = read_head_info(&canonical).await.1;

    let resolved_remote = match (remote, branch) {
        (Some(r), _) => Some(r.to_string()),
        (None, Some(b)) => Some(read_branch_remote_fast(&canonical, b).await),
        (None, None) => None,
    };

    let mut args = Vec::new();
    push_remote_network_flags(&mut args, true);
    args.push("pull");
    match mode {
        PullMode::FastForwardIfPossible => {
            args.push("--ff");
            args.push("--no-edit");
        }
        PullMode::FastForwardOnly => {
            args.push("--ff-only");
        }
        PullMode::Rebase => {
            args.push("--rebase");
        }
    }
    if !has_submodules {
        args.push("--no-recurse-submodules");
    }

    if let Some(ref r) = resolved_remote {
        args.push(r.as_str());
        if let Some(b) = branch {
            args.push(b);
        }
    }

    let out = run_git_raw(Some(&canonical), &args, askpass_env, None).await?;
    let out_text = out.stdout_lossy();

    let after_head = read_head_info(&canonical).await.1;
    let fetch_head = match read_fetch_head_sha_fast(&canonical) {
        Some(sha) => Some(sha),
        None => run_git_raw_readonly(Some(&canonical), &["rev-parse", "--verify", "FETCH_HEAD"])
            .await
            .ok()
            .map(|o| o.stdout_lossy().trim().to_string()),
    };

    let updated = before_head != after_head;
    let fast_forwarded = updated
        && (mode == PullMode::FastForwardOnly
            || out_text.contains("Fast-forward")
            || (fetch_head.is_some() && fetch_head == after_head));

    let short_sha = after_head
        .as_deref()
        .map(|s| s.chars().take(7).collect::<String>())
        .unwrap_or_default();

    let summary = if !updated {
        "Already up to date.".to_string()
    } else if fast_forwarded {
        format!("Fast-forwarded to {short_sha}.")
    } else if mode == PullMode::Rebase {
        format!("Rebased onto {short_sha}.")
    } else {
        format!("Merged remote changes into {short_sha}.")
    };

    Ok(PullResult {
        fast_forwarded,
        updated,
        summary,
    })
}

/// Pulls updates from remote/branch, optionally rebasing and using `askpass_env`.
pub async fn pull(
    repo: &Path,
    remote: Option<&str>,
    branch: Option<&str>,
    rebase: bool,
    askpass_env: Option<&HashMap<String, String>>,
) -> Result<()> {
    let mode = if rebase {
        PullMode::Rebase
    } else {
        PullMode::FastForwardIfPossible
    };
    pull_with_mode(repo, remote, branch, mode, askpass_env).await?;
    Ok(())
}

/// Pushes to remote/branch, returning `GitError::PushRejectedBehind` when rejected as non-fast-forward.
pub async fn push(
    repo: &Path,
    remote: Option<&str>,
    branch: Option<&str>,
    force_with_lease: bool,
    set_upstream: bool,
    tags: bool,
    askpass_env: Option<&HashMap<String, String>>,
) -> Result<()> {
    if let Some(r) = remote {
        validate_ref_name(r, "remote")?;
    }
    if let Some(b) = branch {
        validate_ref_name(b, "branch")?;
    }
    let canonical = validate_repo_dir(repo).await?;
    let has_submodules = canonical.join(".gitmodules").exists();

    let resolved_remote_for_branch = match (remote, branch) {
        (Some(r), _) => Some(r.to_string()),
        (None, Some(b)) => Some(read_branch_remote_fast(&canonical, b).await),
        (None, None) => None,
    };

    let mut args = Vec::new();
    push_remote_network_flags(&mut args, false);
    args.push("push");
    if !has_submodules {
        args.push("--no-recurse-submodules");
    }
    if force_with_lease {
        args.push("--force-with-lease");
    }
    if set_upstream {
        args.push("-u");
    }
    if tags {
        args.push("--tags");
    }
    if let Some(ref r) = resolved_remote_for_branch {
        args.push(r.as_str());
        if let Some(b) = branch {
            args.push(b);
        }
    }

    match run_git_raw(Some(&canonical), &args, askpass_env, None).await {
        Ok(_) => Ok(()),
        Err(GitError::CommandFailed { ref stderr, .. })
            if !force_with_lease && is_non_fast_forward_rejection(stderr) =>
        {
            let resolved_branch = match branch {
                Some(b) => b.to_string(),
                None => read_head_info(&canonical)
                    .await
                    .0
                    .unwrap_or_else(|| "HEAD".to_string()),
            };
            let resolved_remote = match remote {
                Some(r) => r.to_string(),
                None => read_branch_remote_fast(&canonical, &resolved_branch).await,
            };

            // Refresh only the rejected branch tracking ref so ahead/behind counts are accurate.
            let mut fetch_args = Vec::new();
            push_remote_network_flags(&mut fetch_args, true);
            fetch_args.push("fetch");
            fetch_args.push("--no-tags");
            if !has_submodules {
                fetch_args.push("--no-recurse-submodules");
            }
            fetch_args.push(resolved_remote.as_str());
            if resolved_branch != "HEAD" {
                fetch_args.push(resolved_branch.as_str());
            }
            let _ = run_git_raw(Some(&canonical), &fetch_args, askpass_env, None).await;

            let local_ref = format!("refs/heads/{resolved_branch}");
            let remote_ref = format!("refs/remotes/{resolved_remote}/{resolved_branch}");
            let range = format!("{local_ref}...{remote_ref}");

            let (ahead, behind) = match run_git_raw_readonly(
                Some(&canonical),
                &["rev-list", "--left-right", "--count", &range],
            )
            .await
            {
                Ok(cnt_out) => {
                    let s = cnt_out.stdout_lossy();
                    let mut parts = s.split_whitespace();
                    let a = parts.next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
                    let b = parts.next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(1);
                    (a, b)
                }
                Err(_) => (0, 1),
            };

            let can_fast_forward = ahead == 0 && behind > 0;
            let message = format!(
                "'{local_ref}' is behind '{remote_ref}'. Update your branch by doing a Pull."
            );
            Err(GitError::PushRejectedBehind {
                local_ref,
                remote_ref,
                remote: resolved_remote,
                branch: resolved_branch,
                ahead,
                behind,
                can_fast_forward,
                message,
            })
        }
        Err(err) => Err(err),
    }
}

/// Pulls using `mode`, verifies no merge conflicts exist, and then pushes to remote.
pub async fn pull_then_push(
    repo: &Path,
    remote: Option<&str>,
    branch: Option<&str>,
    mode: PullMode,
    set_upstream: bool,
    tags: bool,
    askpass_env: Option<&HashMap<String, String>>,
) -> Result<PullAndPushResult> {
    let pull_res = pull_with_mode(repo, remote, branch, mode, askpass_env).await?;
    let canonical = validate_repo_dir(repo).await?;

    let skip_conflict_check = (!pull_res.updated || pull_res.fast_forwarded)
        && detect_repo_state(&canonical).await == RepoState::Clean;

    if !skip_conflict_check {
        let unmerged = run_git_raw_readonly(
            Some(&canonical),
            &["diff", "--name-only", "--diff-filter=U"],
        )
        .await?;
        let conflict_files = unmerged.stdout_lossy();
        if !conflict_files.trim().is_empty() {
            return Err(GitError::CommandFailed {
                command: "pull_then_push".to_string(),
                code: None,
                stderr: format!(
                    "Pull left unmerged conflicts: {}",
                    conflict_files.trim().replace('\n', ", ")
                ),
            });
        }
    }

    push(repo, remote, branch, false, set_upstream, tags, askpass_env).await?;

    Ok(PullAndPushResult {
        summary: format!("{} Pushed to remote.", pull_res.summary),
        pull: pull_res,
        pushed: true,
    })
}

/// Adds a named remote with URL validation.
pub async fn add_remote(repo: &Path, name: &str, url: &str) -> Result<()> {
    validate_ref_name(name, "remote_name")?;
    validate_remote_url(url)?;
    run_git_in_repo(repo, &["remote", "add", "--", name, url], None, None).await?;
    Ok(())
}

/// Removes a named remote.
pub async fn remove_remote(repo: &Path, name: &str) -> Result<()> {
    validate_ref_name(name, "remote_name")?;
    run_git_in_repo(repo, &["remote", "remove", name], None, None).await?;
    Ok(())
}

/// Restores a file in the working tree (and index) from a specific commit SHA/ref.
pub async fn restore_file_from_commit(repo: &Path, sha: &str, path: &str) -> Result<()> {
    let canonical = validate_repo_dir(repo).await?;
    validate_ref_or_rev(sha, "sha")?;
    validate_path_arg(path, "path")?;
    ensure_within_repo(&canonical, path)?;

    run_git_raw(
        Some(&canonical),
        &["checkout", sha, "--", path],
        None,
        None,
    )
    .await?;
    Ok(())
}
