use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::Json;
use gittd_core::{
    add_remote, checkout_branch, cherry_pick, commit_changes, compare_revisions, create_branch,
    create_tag, delete_branch, delete_tag, discard, fetch, get_blame, get_commit_detail, get_diff,
    get_file_conflicts, get_file_history, get_git_config, get_graph, get_reflog, get_refs,
    get_status, merge, pull_then_push, pull_with_mode, push, rebase, redo, remove_remote,
    rename_branch, reset, resolve_conflict, restore_file_from_commit, revert, set_git_config,
    stage, stash_apply, stash_drop, stash_save, undo, unstage, CompareResponse, FileDiff,
    GitConfigResponse, GitConfigScope, PullMode, ResetMode, StatusResponse, UndoRedoResult,
};
use gittd_security::{scan_staged_git_diff, EphemeralAskpass, SecretFinding};
use serde::{Deserialize, Serialize};

use crate::dto::{
    BlameResponseDto, CommitDetailDto, ConflictFileResponseDto, FileHistoryResponseDto,
    GraphResponseDto, ReflogResponseDto, RefsResponseDto,
};
use crate::error::ApiError;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct RepoQuery {
    pub repo: String,
}

#[derive(Debug, Deserialize)]
pub struct GraphQuery {
    pub repo: String,
    pub limit: Option<usize>,
    pub skip: Option<usize>,
    pub search: Option<String>,
    pub branch: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DiffQuery {
    pub repo: String,
    pub path: Option<String>,
    pub staged: Option<bool>,
    pub commit: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BlameQuery {
    pub repo: String,
    pub path: String,
    pub rev: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReflogQuery {
    pub repo: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct ConflictQuery {
    pub repo: String,
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct RestoreFileRequest {
    pub repo: String,
    pub sha: String,
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct CompareQuery {
    pub repo: String,
    pub base: String,
    pub head: String,
}

#[derive(Debug, Deserialize)]
pub struct FileHistoryQuery {
    pub repo: String,
    pub path: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct ResolveConflictRequest {
    pub repo: String,
    pub path: String,
    pub resolved_content: String,
    #[serde(default = "default_true")]
    pub mark_staged: bool,
}

#[derive(Debug, Deserialize)]
pub struct StageRequest {
    pub repo: String,
    pub paths: Option<Vec<String>>,
    #[serde(default)]
    pub all: bool,
    pub patch: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DiscardRequest {
    pub repo: String,
    pub paths: Option<Vec<String>>,
    #[serde(default)]
    pub all: bool,
    #[serde(default)]
    pub include_untracked: bool,
}

#[derive(Debug, Deserialize)]
pub struct CommitRequest {
    pub repo: String,
    pub summary: String,
    pub description: Option<String>,
    #[serde(default)]
    pub amend: bool,
    pub sign: Option<bool>,
    #[serde(default)]
    pub allow_secrets: bool,
}

#[derive(Debug, Serialize)]
pub struct SecretFindingDto {
    pub rule_id: String,
    pub severity: String,
    pub path: Option<String>,
    pub line: usize,
    pub preview: String,
    pub description: String,
}

impl From<&SecretFinding> for SecretFindingDto {
    fn from(f: &SecretFinding) -> Self {
        let sev = serde_json::to_value(f.severity)
            .ok()
            .and_then(|v| v.as_str().map(ToString::to_string))
            .unwrap_or_else(|| "high".to_string());
        Self {
            rule_id: f.rule_id.clone(),
            severity: sev,
            path: f.file.clone(),
            line: f.line,
            preview: f.preview.clone(),
            description: f.description.clone(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct CommitActionResponseDto {
    pub sha: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secret_warnings: Option<Vec<SecretFindingDto>>,
}

#[derive(Debug, Deserialize)]
pub struct RepoBody {
    pub repo: String,
}

#[derive(Debug, Deserialize)]
pub struct BranchCreateRequest {
    pub repo: String,
    pub name: String,
    pub start_point: Option<String>,
    #[serde(default = "default_true")]
    pub checkout: bool,
}

#[derive(Debug, Deserialize)]
pub struct BranchCheckoutRequest {
    pub repo: String,
    pub target: Option<String>,
    pub name: Option<String>,
    pub create_tracking: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BranchDeleteRequest {
    pub repo: String,
    pub name: String,
    #[serde(default)]
    pub force: bool,
    pub remote: Option<String>,
    pub account_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BranchRenameRequest {
    pub repo: String,
    pub old_name: Option<String>,
    pub new_name: String,
}

#[derive(Debug, Deserialize)]
pub struct MergeRequest {
    pub repo: String,
    pub branch: Option<String>,
    #[serde(default)]
    pub no_ff: bool,
    #[serde(default)]
    pub squash: bool,
    #[serde(default)]
    pub abort: bool,
}

#[derive(Debug, Deserialize)]
pub struct RebaseRequest {
    pub repo: String,
    pub onto: Option<String>,
    #[serde(default)]
    pub abort: bool,
    #[serde(default)]
    pub continue_rebase: bool,
}

#[derive(Debug, Deserialize)]
pub struct ShaActionRequest {
    pub repo: String,
    pub sha: Option<String>,
    #[serde(default)]
    pub abort: bool,
    #[serde(default)]
    pub cont: bool,
}

#[derive(Debug, Deserialize)]
pub struct ResetRequest {
    pub repo: String,
    pub target: String,
    pub mode: ResetMode,
}

#[derive(Debug, Deserialize)]
pub struct TagCreateRequest {
    pub repo: String,
    pub name: String,
    pub target: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TagDeleteRequest {
    pub repo: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct StashSaveRequest {
    pub repo: String,
    pub message: Option<String>,
    #[serde(default)]
    pub include_untracked: bool,
}

#[derive(Debug, Deserialize)]
pub struct StashApplyRequest {
    pub repo: String,
    pub index: usize,
    #[serde(default)]
    pub pop: bool,
}

#[derive(Debug, Deserialize)]
pub struct StashDropRequest {
    pub repo: String,
    pub index: usize,
}

#[derive(Debug, Deserialize)]
pub struct RemoteFetchRequest {
    pub repo: String,
    pub remote: Option<String>,
    #[serde(default)]
    pub prune: bool,
    #[serde(default)]
    pub all: bool,
    pub account_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RemotePullRequest {
    pub repo: String,
    pub remote: Option<String>,
    pub branch: Option<String>,
    pub mode: Option<PullMode>,
    #[serde(default)]
    pub rebase: bool,
    pub account_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PullActionResponseDto {
    pub ok: bool,
    pub fast_forwarded: bool,
    pub updated: bool,
    pub summary: String,
}

#[derive(Debug, Deserialize)]
pub struct RemotePullAndPushRequest {
    pub repo: String,
    pub remote: Option<String>,
    pub branch: Option<String>,
    pub mode: Option<PullMode>,
    #[serde(default)]
    pub set_upstream: bool,
    #[serde(default)]
    pub tags: bool,
    pub account_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PullAndPushResponseDto {
    pub ok: bool,
    pub fast_forwarded: bool,
    pub updated: bool,
    pub pushed: bool,
    pub summary: String,
}

#[derive(Debug, Deserialize)]
pub struct RemotePushRequest {
    pub repo: String,
    pub remote: Option<String>,
    pub branch: Option<String>,
    #[serde(default)]
    pub force_with_lease: bool,
    #[serde(default)]
    pub set_upstream: bool,
    #[serde(default)]
    pub tags: bool,
    pub account_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RemoteAddRequest {
    pub repo: String,
    pub name: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct RemoteRemoveRequest {
    pub repo: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
pub struct OkResponse {
    pub ok: bool,
}

fn default_true() -> bool {
    true
}

async fn resolve_remote_askpass(
    state: &AppState,
    repo_path: &Path,
    remote_name: Option<&str>,
    account_id: Option<&str>,
) -> Result<Option<EphemeralAskpass>, ApiError> {
    let mut remote_url = None;
    if let Ok(refs) = get_refs(repo_path).await {
        let target_remote = remote_name.unwrap_or("origin");
        if let Some(r) = refs
            .remotes
            .iter()
            .find(|r| r.name == target_remote)
            .or_else(|| refs.remotes.first())
        {
            remote_url = Some(r.fetch_url.clone());
        }
    }
    let creds = state
        .resolve_askpass_credentials(account_id, remote_url.as_deref())
        .await;
    match creds {
        Some((user, sec)) => Ok(Some(EphemeralAskpass::with_username(&user, &sec)?)),
        None => Ok(None),
    }
}

fn askpass_to_hashmap(askpass: Option<&EphemeralAskpass>) -> Option<HashMap<String, String>> {
    askpass.map(|a| a.env_map().into_iter().collect())
}

pub async fn graph_handler(
    Query(q): Query<GraphQuery>,
) -> Result<Json<GraphResponseDto>, ApiError> {
    let repo = PathBuf::from(&q.repo);
    let res = get_graph(
        &repo,
        q.limit.unwrap_or(300),
        q.skip.unwrap_or(0),
        q.search.as_deref(),
        q.branch.as_deref(),
    )
    .await?;
    Ok(Json(GraphResponseDto::from(res)))
}

pub async fn status_handler(Query(q): Query<RepoQuery>) -> Result<Json<StatusResponse>, ApiError> {
    let res = get_status(PathBuf::from(&q.repo).as_path()).await?;
    Ok(Json(res))
}

pub async fn refs_handler(Query(q): Query<RepoQuery>) -> Result<Json<RefsResponseDto>, ApiError> {
    let res = get_refs(PathBuf::from(&q.repo).as_path()).await?;
    Ok(Json(RefsResponseDto::from(res)))
}

pub async fn commit_detail_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(sha): AxumPath<String>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<CommitDetailDto>, ApiError> {
    let trimmed_sha = sha.trim();
    let is_full_hex_sha =
        trimmed_sha.len() == 40 && trimmed_sha.bytes().all(|b| b.is_ascii_hexdigit());
    let repo_path = PathBuf::from(&q.repo);
    let repo_key = if is_full_hex_sha {
        std::fs::canonicalize(&repo_path)
            .map(|p| gittd_core::clean_display_path(&p))
            .unwrap_or_else(|_| gittd_core::clean_display_path(&repo_path))
    } else {
        String::new()
    };
    let sha_key = if is_full_hex_sha {
        trimmed_sha.to_ascii_lowercase()
    } else {
        String::new()
    };

    if is_full_hex_sha {
        if let Some(cached) = state.get_cached_commit_detail(&repo_key, &sha_key).await {
            return Ok(Json(cached));
        }
    }

    let res = get_commit_detail(&repo_path, &sha).await?;
    let dto = CommitDetailDto::from(res);
    if is_full_hex_sha {
        state
            .put_cached_commit_detail(repo_key, sha_key, dto.clone())
            .await;
    }
    Ok(Json(dto))
}

pub async fn diff_handler(Query(q): Query<DiffQuery>) -> Result<Json<FileDiff>, ApiError> {
    let res = get_diff(
        PathBuf::from(&q.repo).as_path(),
        q.path.as_deref(),
        q.staged.unwrap_or(false),
        q.commit.as_deref(),
    )
    .await?;
    Ok(Json(res))
}

pub async fn blame_handler(Query(q): Query<BlameQuery>) -> Result<Json<BlameResponseDto>, ApiError> {
    let res = get_blame(
        PathBuf::from(&q.repo).as_path(),
        &q.path,
        q.rev.as_deref(),
    )
    .await?;
    Ok(Json(BlameResponseDto::from(res)))
}

pub async fn reflog_handler(
    Query(q): Query<ReflogQuery>,
) -> Result<Json<ReflogResponseDto>, ApiError> {
    let res = get_reflog(PathBuf::from(&q.repo).as_path(), q.limit.unwrap_or(100)).await?;
    Ok(Json(ReflogResponseDto::from(res)))
}

pub async fn conflicts_handler(
    Query(q): Query<ConflictQuery>,
) -> Result<Json<ConflictFileResponseDto>, ApiError> {
    let res = get_file_conflicts(PathBuf::from(&q.repo).as_path(), &q.path).await?;
    Ok(Json(ConflictFileResponseDto::from(res)))
}

pub async fn resolve_conflict_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ResolveConflictRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    resolve_conflict(
        PathBuf::from(&req.repo).as_path(),
        &req.path,
        &req.resolved_content,
        req.mark_staged,
    )
    .await?;
    state.record_audit(
        "git.conflict_resolve",
        "user",
        &req.path,
        "success",
        "Resolved merge conflict",
    );
    Ok(Json(OkResponse { ok: true }))
}

pub async fn restore_file_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RestoreFileRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    restore_file_from_commit(PathBuf::from(&req.repo).as_path(), &req.sha, &req.path).await?;
    state.record_audit(
        "git.file_restore",
        "user",
        &req.path,
        "success",
        &format!("Restored '{}' from commit {}", req.path, req.sha),
    );
    Ok(Json(OkResponse { ok: true }))
}

pub async fn compare_handler(
    Query(q): Query<CompareQuery>,
) -> Result<Json<CompareResponse>, ApiError> {
    let res = compare_revisions(PathBuf::from(&q.repo).as_path(), &q.base, &q.head).await?;
    Ok(Json(res))
}

pub async fn file_history_handler(
    Query(q): Query<FileHistoryQuery>,
) -> Result<Json<FileHistoryResponseDto>, ApiError> {
    let res = get_file_history(
        PathBuf::from(&q.repo).as_path(),
        &q.path,
        q.limit.unwrap_or(100),
    )
    .await?;
    Ok(Json(FileHistoryResponseDto::from(res)))
}

pub async fn stage_handler(Json(req): Json<StageRequest>) -> Result<Json<OkResponse>, ApiError> {
    stage(
        PathBuf::from(&req.repo).as_path(),
        req.paths.as_deref(),
        req.all,
        req.patch.as_deref(),
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn unstage_handler(Json(req): Json<StageRequest>) -> Result<Json<OkResponse>, ApiError> {
    unstage(
        PathBuf::from(&req.repo).as_path(),
        req.paths.as_deref(),
        req.all,
        req.patch.as_deref(),
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn discard_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<DiscardRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    let repo_path = PathBuf::from(&req.repo);
    let paths = if req.all {
        let status = get_status(&repo_path).await?;
        let mut all_paths: Vec<String> =
            status.unstaged.into_iter().map(|e| e.path).collect();
        if req.include_untracked {
            all_paths.extend(status.untracked.into_iter().map(|e| e.path));
        }
        all_paths
    } else {
        req.paths.unwrap_or_default()
    };

    if paths.is_empty() {
        return Ok(Json(OkResponse { ok: true }));
    }

    discard(&repo_path, &paths, req.include_untracked).await?;
    state.record_audit(
        "git.discard",
        "user",
        &req.repo,
        "success",
        &format!("Discarded {} file(s)", paths.len()),
    );
    Ok(Json(OkResponse { ok: true }))
}

pub async fn commit_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CommitRequest>,
) -> Result<Json<CommitActionResponseDto>, ApiError> {
    let repo_path = PathBuf::from(&req.repo);

    // Pre-Commit Secret Leak Guard
    let report = scan_staged_git_diff(&repo_path)?;
    let findings_dto: Vec<SecretFindingDto> =
        report.findings.iter().map(SecretFindingDto::from).collect();

    if report.has_secrets && !req.allow_secrets {
        state.record_audit(
            "security.secret_guard_block",
            "system",
            &req.repo,
            "blocked",
            &format!(
                "Blocked commit containing {} potential secret(s)",
                findings_dto.len()
            ),
        );
        return Err(ApiError::conflict_with_secrets(
            format!(
                "Pre-Commit Secret Guard blocked commit: {} potential secret(s) detected in staged diff.",
                report.findings.len()
            ),
            report.findings,
        ));
    }

    let result = commit_changes(
        &repo_path,
        &req.summary,
        req.description.as_deref(),
        req.amend,
        req.sign,
        Some(&state.undo_mgr),
    )
    .await?;

    if report.has_secrets {
        state.record_audit(
            "security.secret_guard_override",
            "user",
            &result.sha,
            "warning",
            &format!(
                "User committed with {} secret guard warning(s) overridden",
                findings_dto.len()
            ),
        );
    } else {
        state.record_audit(
            "git.commit",
            "user",
            &result.sha,
            "success",
            &req.summary,
        );
    }

    Ok(Json(CommitActionResponseDto {
        sha: result.sha,
        secret_warnings: if findings_dto.is_empty() {
            None
        } else {
            Some(findings_dto)
        },
    }))
}

pub async fn undo_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RepoBody>,
) -> Result<Json<UndoRedoResult>, ApiError> {
    let res = undo(PathBuf::from(&req.repo).as_path(), &state.undo_mgr).await?;
    state.record_audit("git.undo", "user", &req.repo, "success", &res.action);
    Ok(Json(res))
}

pub async fn redo_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RepoBody>,
) -> Result<Json<UndoRedoResult>, ApiError> {
    let res = redo(PathBuf::from(&req.repo).as_path(), &state.undo_mgr).await?;
    state.record_audit("git.redo", "user", &req.repo, "success", &res.action);
    Ok(Json(res))
}

pub async fn branch_create_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<BranchCreateRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    create_branch(
        PathBuf::from(&req.repo).as_path(),
        &req.name,
        req.start_point.as_deref(),
        req.checkout,
        Some(&state.undo_mgr),
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn branch_checkout_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<BranchCheckoutRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    let target = req
        .target
        .as_deref()
        .or(req.name.as_deref())
        .ok_or_else(|| ApiError::bad_request("missing branch target"))?;
    checkout_branch(
        PathBuf::from(&req.repo).as_path(),
        target,
        req.create_tracking.as_deref(),
        Some(&state.undo_mgr),
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn branch_delete_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<BranchDeleteRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    let repo_path = PathBuf::from(&req.repo);
    let askpass = if req.remote.is_some() {
        resolve_remote_askpass(&state, &repo_path, req.remote.as_deref(), req.account_id.as_deref()).await?
    } else {
        None
    };
    let env_map = askpass_to_hashmap(askpass.as_ref());

    delete_branch(
        &repo_path,
        &req.name,
        req.force,
        req.remote.as_deref(),
        env_map.as_ref(),
    )
    .await?;
    state.record_audit(
        "git.branch_delete",
        "user",
        &req.name,
        "success",
        "Deleted branch",
    );
    Ok(Json(OkResponse { ok: true }))
}

pub async fn branch_rename_handler(
    Json(req): Json<BranchRenameRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    rename_branch(
        PathBuf::from(&req.repo).as_path(),
        req.old_name.as_deref(),
        &req.new_name,
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn merge_handler(Json(req): Json<MergeRequest>) -> Result<Json<OkResponse>, ApiError> {
    merge(
        PathBuf::from(&req.repo).as_path(),
        req.branch.as_deref(),
        req.no_ff,
        req.squash,
        req.abort,
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn rebase_handler(Json(req): Json<RebaseRequest>) -> Result<Json<OkResponse>, ApiError> {
    rebase(
        PathBuf::from(&req.repo).as_path(),
        req.onto.as_deref(),
        req.abort,
        req.continue_rebase,
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn cherry_pick_handler(
    Json(req): Json<ShaActionRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    cherry_pick(
        PathBuf::from(&req.repo).as_path(),
        req.sha.as_deref(),
        req.abort,
        req.cont,
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn revert_handler(
    Json(req): Json<ShaActionRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    revert(
        PathBuf::from(&req.repo).as_path(),
        req.sha.as_deref(),
        req.abort,
        req.cont,
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn reset_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ResetRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    reset(
        PathBuf::from(&req.repo).as_path(),
        &req.target,
        req.mode,
        Some(&state.undo_mgr),
    )
    .await?;
    state.record_audit(
        "git.reset",
        "user",
        &req.target,
        "success",
        &format!("Reset ({:?}) to {}", req.mode, req.target),
    );
    Ok(Json(OkResponse { ok: true }))
}

pub async fn tag_create_handler(
    Json(req): Json<TagCreateRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    create_tag(
        PathBuf::from(&req.repo).as_path(),
        &req.name,
        req.target.as_deref(),
        req.message.as_deref(),
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn tag_delete_handler(
    Json(req): Json<TagDeleteRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    delete_tag(PathBuf::from(&req.repo).as_path(), &req.name).await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn stash_save_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<StashSaveRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    stash_save(
        PathBuf::from(&req.repo).as_path(),
        req.message.as_deref(),
        req.include_untracked,
        Some(&state.undo_mgr),
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn stash_apply_handler(
    Json(req): Json<StashApplyRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    stash_apply(PathBuf::from(&req.repo).as_path(), req.index, req.pop).await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn stash_drop_handler(
    Json(req): Json<StashDropRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    stash_drop(PathBuf::from(&req.repo).as_path(), req.index).await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn remote_fetch_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RemoteFetchRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    let repo_path = PathBuf::from(&req.repo);
    let askpass =
        resolve_remote_askpass(&state, &repo_path, req.remote.as_deref(), req.account_id.as_deref())
            .await?;
    let env_map = askpass_to_hashmap(askpass.as_ref());
    fetch(
        &repo_path,
        req.remote.as_deref(),
        req.prune,
        req.all,
        env_map.as_ref(),
    )
    .await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn remote_pull_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RemotePullRequest>,
) -> Result<Json<PullActionResponseDto>, ApiError> {
    let repo_path = PathBuf::from(&req.repo);
    let askpass =
        resolve_remote_askpass(&state, &repo_path, req.remote.as_deref(), req.account_id.as_deref())
            .await?;
    let env_map = askpass_to_hashmap(askpass.as_ref());
    let mode = req.mode.unwrap_or(if req.rebase {
        PullMode::Rebase
    } else {
        PullMode::FastForwardIfPossible
    });
    let res = pull_with_mode(
        &repo_path,
        req.remote.as_deref(),
        req.branch.as_deref(),
        mode,
        env_map.as_ref(),
    )
    .await?;
    Ok(Json(PullActionResponseDto {
        ok: true,
        fast_forwarded: res.fast_forwarded,
        updated: res.updated,
        summary: res.summary,
    }))
}

pub async fn remote_pull_and_push_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RemotePullAndPushRequest>,
) -> Result<Json<PullAndPushResponseDto>, ApiError> {
    let repo_path = PathBuf::from(&req.repo);
    let askpass =
        resolve_remote_askpass(&state, &repo_path, req.remote.as_deref(), req.account_id.as_deref())
            .await?;
    let env_map = askpass_to_hashmap(askpass.as_ref());
    let mode = req.mode.unwrap_or(PullMode::FastForwardIfPossible);
    let res = pull_then_push(
        &repo_path,
        req.remote.as_deref(),
        req.branch.as_deref(),
        mode,
        req.set_upstream,
        req.tags,
        env_map.as_ref(),
    )
    .await?;
    state.record_audit(
        "remote.pull_and_push",
        "user",
        req.remote.as_deref().unwrap_or("origin"),
        "success",
        &res.summary,
    );
    Ok(Json(PullAndPushResponseDto {
        ok: true,
        fast_forwarded: res.pull.fast_forwarded,
        updated: res.pull.updated,
        pushed: res.pushed,
        summary: res.summary,
    }))
}

pub async fn remote_push_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RemotePushRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    let repo_path = PathBuf::from(&req.repo);
    let askpass =
        resolve_remote_askpass(&state, &repo_path, req.remote.as_deref(), req.account_id.as_deref())
            .await?;
    let env_map = askpass_to_hashmap(askpass.as_ref());
    push(
        &repo_path,
        req.remote.as_deref(),
        req.branch.as_deref(),
        req.force_with_lease,
        req.set_upstream,
        req.tags,
        env_map.as_ref(),
    )
    .await?;
    state.record_audit(
        "remote.push",
        "user",
        req.remote.as_deref().unwrap_or("origin"),
        "success",
        if req.force_with_lease {
            "Pushed with --force-with-lease"
        } else {
            "Pushed commits to remote"
        },
    );
    Ok(Json(OkResponse { ok: true }))
}

pub async fn remote_add_handler(
    Json(req): Json<RemoteAddRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    add_remote(PathBuf::from(&req.repo).as_path(), &req.name, &req.url).await?;
    Ok(Json(OkResponse { ok: true }))
}

pub async fn remote_remove_handler(
    Json(req): Json<RemoteRemoveRequest>,
) -> Result<Json<OkResponse>, ApiError> {
    remove_remote(PathBuf::from(&req.repo).as_path(), &req.name).await?;
    Ok(Json(OkResponse { ok: true }))
}

#[derive(Debug, Deserialize)]
pub struct GitConfigQuery {
    pub repo: Option<String>,
    #[serde(default = "default_global_scope")]
    pub scope: GitConfigScope,
}

fn default_global_scope() -> GitConfigScope {
    GitConfigScope::Global
}

#[derive(Debug, Deserialize)]
pub struct SetGitConfigRequest {
    pub repo: Option<String>,
    pub scope: GitConfigScope,
    pub key: String,
    pub value: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GitConfigSetResponseDto {
    pub ok: bool,
    #[serde(flatten)]
    pub config: GitConfigResponse,
}

pub async fn git_config_get_handler(
    Query(q): Query<GitConfigQuery>,
) -> Result<Json<GitConfigResponse>, ApiError> {
    let repo_path = q
        .repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let cfg = get_git_config(repo_path.as_deref(), q.scope).await?;
    Ok(Json(cfg))
}

pub async fn git_config_set_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SetGitConfigRequest>,
) -> Result<Json<GitConfigSetResponseDto>, ApiError> {
    let repo_path = req
        .repo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    set_git_config(
        repo_path.as_deref(),
        req.scope,
        &req.key,
        req.value.as_deref(),
    )
    .await?;

    let is_unset = req
        .value
        .as_deref()
        .map(|v| v.trim().is_empty())
        .unwrap_or(true);
    state.record_audit(
        "git.config",
        "user",
        &req.key,
        "success",
        &format!(
            "scope={:?} action={}",
            req.scope,
            if is_unset { "unset" } else { "set" }
        ),
    );

    let cfg = get_git_config(repo_path.as_deref(), req.scope).await?;
    Ok(Json(GitConfigSetResponseDto {
        ok: true,
        config: cfg,
    }))
}
