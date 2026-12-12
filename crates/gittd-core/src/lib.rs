#![allow(clippy::result_large_err)]

pub mod changelog;
pub mod conflict;
pub mod diff;
pub mod error;
pub mod git;
pub mod layout;
pub mod ops;
pub mod repo;

pub use changelog::{
    extract_changelog_digest, extract_commit_message_digest, infer_module_name,
    is_dev_infra_file, is_noisy_changelog_file, merge_into_changelog_markdown,
    suggest_commit_message_offline, summarize_digests_offline, ChangelogDigest,
    ChangelogFileDigest, ChangelogScope,
};
pub use conflict::{get_file_conflicts, parse_conflicts, resolve_conflict, ConflictBlock, ConflictFile};
pub use diff::{
    parse_diff_output, parse_hunk_header, parse_single_file_diff, synthesize_untracked_diff,
    DiffHunk, DiffLine, DiffLineKind, FileDiff,
};
pub use error::{GitError, Result};
pub use git::{
    clean_display_path, ensure_within_repo, run_git_in_repo, run_git_in_repo_readonly,
    run_git_raw, run_git_raw_readonly, validate_arg_safe, validate_path_arg, validate_ref_name,
    validate_ref_or_rev, validate_remote_url, validate_repo_dir, validate_text_no_nul, GitOutput,
};
pub use layout::{compute_layout, EdgeType, GraphEdge, GraphLayoutResult, LayoutInput, NodeLayout};
pub use ops::{
    add_remote, checkout_branch, cherry_pick, commit_changes, create_branch, create_tag,
    delete_branch, delete_tag, discard, fetch, merge, pull, pull_then_push, pull_with_mode, push,
    rebase, redo, remove_remote, rename_branch, reset, restore_file_from_commit, revert, stage,
    stash_apply, stash_drop, stash_save, undo, unstage, CommitResult, PullAndPushResult, PullMode,
    PullResult, ResetMode, UndoManager, UndoRedoResult,
};
pub use repo::{
    browse_directory, clone_repo, compare_revisions, detect_repo_state, get_blame,
    get_commit_detail, get_commit_diffs, get_diff, get_file_history, get_git_config, get_graph,
    get_reflog, get_refs, get_repo_snapshot, get_status, git_version, init_repo, open_repo,
    parse_blame_porcelain, parse_porcelain_v2_z, read_remotes_fast, set_git_config, BlameLine,
    BlameResponse, BranchInfo, BrowseResponse, CommitDetail, CommitFileChange, CommitNode,
    CompareResponse, DirEntry, FileHistoryResponse, GitConfigEntry, GitConfigResponse,
    GitConfigScope, GpgStatus, GraphRef, GraphResponse, QuickPath, RefType, ReflogEntry,
    RefsResponse, RemoteBranchInfo, RemoteInfo, RepoInfo, RepoSnapshotResponse, RepoState,
    StashInfo, StatusEntry, StatusResponse, SubmoduleInfo, TagInfo, WorktreeInfo,
};
