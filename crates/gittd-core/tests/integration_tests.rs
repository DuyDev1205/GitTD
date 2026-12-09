use gittd_core::{
    add_remote, browse_directory, checkout_branch, cherry_pick, clean_display_path, clone_repo,
    commit_changes, compare_revisions, compute_layout, create_branch, create_tag, delete_branch,
    delete_tag, discard, ensure_within_repo, fetch, get_blame, get_commit_detail,
    get_commit_diffs, get_diff, get_file_conflicts, get_file_history, get_git_config, get_graph,
    get_reflog, get_refs, get_repo_snapshot, get_status, git_version, init_repo, merge, open_repo,
    parse_conflicts, parse_diff_output, parse_porcelain_v2_z, pull, pull_then_push, pull_with_mode,
    push, read_remotes_fast, rebase, redo, remove_remote, rename_branch, reset, resolve_conflict,
    restore_file_from_commit, revert, run_git_raw, set_git_config, stage, stash_apply,
    stash_drop, stash_save, undo, unstage, validate_arg_safe, validate_ref_name,
    validate_remote_url, EdgeType, GitConfigScope, GitError, GpgStatus, LayoutInput, PullMode,
    RepoState, ResetMode, UndoManager,
};
use std::collections::HashMap;
use std::path::Path;
use tempfile::TempDir;

async fn setup_repo_with_user(dir: &Path) {
    init_repo(dir, Some("main")).await.expect("init_repo");
    run_git_raw(Some(dir), &["config", "user.name", "Git TD Test"], None, None)
        .await
        .expect("set user.name");
    run_git_raw(Some(dir), &["config", "user.email", "test@gittd.dev"], None, None)
        .await
        .expect("set user.email");
}

#[test]
fn test_clean_display_path() {
    #[cfg(windows)]
    {
        assert_eq!(
            clean_display_path(Path::new(r"\\?\D:\GitLab\GitTD")),
            r"D:\GitLab\GitTD"
        );
        assert_eq!(
            clean_display_path(Path::new(r"\\?\UNC\server\share\repo")),
            r"\\server\share\repo"
        );
        assert_eq!(
            clean_display_path(Path::new(r"C:\Users\dev")),
            r"C:\Users\dev"
        );
    }
    #[cfg(not(windows))]
    {
        assert_eq!(clean_display_path(Path::new("/tmp/repo")), "/tmp/repo");
    }
}

#[tokio::test]
async fn test_git_version_and_browse() {
    let ver = git_version().await.expect("git_version");
    assert!(!ver.is_empty());

    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("z-my-repo");
    let info = init_repo(&repo_dir, Some("main")).await.expect("init_repo");
    assert!(!info.path.starts_with(r"\\?\"));

    let plain_dir = tmp.path().join("a-plain-folder");
    std::fs::create_dir_all(&plain_dir).unwrap();

    // Noisy Windows system folders must be filtered out
    std::fs::create_dir_all(tmp.path().join("$Recycle.Bin")).unwrap();

    let browse = browse_directory(Some(tmp.path())).await.expect("browse");
    assert!(!browse.current.starts_with(r"\\?\"));
    assert!(!browse.is_current_git_repo);
    assert!(!browse.drives.is_empty());
    assert!(!browse.quick_paths.is_empty());
    if let Some(ref parent) = browse.parent {
        assert!(!parent.starts_with(r"\\?\"));
    }
    for qp in &browse.quick_paths {
        assert!(!qp.path.starts_with(r"\\?\"));
    }

    // Git repos must sort before plain folders even when alphabetically later (`z-my-repo` before `a-plain-folder`)
    assert_eq!(browse.entries.len(), 2);
    assert_eq!(browse.entries[0].name, "z-my-repo");
    assert!(browse.entries[0].is_git_repo);
    assert!(!browse.entries[0].path.starts_with(r"\\?\"));
    assert_eq!(browse.entries[1].name, "a-plain-folder");
    assert!(!browse.entries[1].is_git_repo);

    // Browsing inside a git repo sets `is_current_git_repo = true`
    let inside_repo = browse_directory(Some(&repo_dir)).await.expect("browse inside repo");
    assert!(inside_repo.is_current_git_repo);

    // Browsing a drive root returns `parent == None` and strips `\\?\`
    let first_drive = &browse.drives[0];
    let drive_browse = browse_directory(Some(Path::new(first_drive)))
        .await
        .expect("browse drive root");
    assert_eq!(drive_browse.parent, None);
    assert!(!drive_browse.current.starts_with(r"\\?\"));

    #[cfg(windows)]
    {
        // Bare drive input `"C:"` normalizes cleanly to `"C:\"`
        let bare = first_drive.trim_end_matches('\\');
        let normalized = browse_directory(Some(Path::new(bare)))
            .await
            .expect("browse bare drive");
        assert_eq!(normalized.parent, None);
        assert_eq!(normalized.current, *first_drive);
    }
}

#[tokio::test]
async fn test_branching_merging_tags_stashes_blame_reflog_and_graph() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("repo");
    setup_repo_with_user(&repo).await;

    // Initial empty repo graph should succeed cleanly
    let empty_graph = get_graph(&repo, 50, 0, None, None).await.expect("empty graph");
    assert!(empty_graph.nodes.is_empty());
    assert_eq!(empty_graph.head_branch.as_deref(), Some("main"));

    // Commit 1 on main
    std::fs::write(repo.join("README.md"), "# Git TD\nLine 2\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    let c1 = commit_changes(&repo, "feat: initial commit", Some("Body text"), false, Some(false), None)
        .await
        .unwrap();

    // Branch feature/auth
    create_branch(&repo, "feature/auth", None, true, None).await.unwrap();
    std::fs::write(repo.join("auth.rs"), "pub fn verify() -> bool {\n    true\n}\n").unwrap();
    stage(&repo, Some(&["auth.rs".to_string()]), false, None).await.unwrap();
    let c2 = commit_changes(&repo, "feat: add auth module", None, false, Some(false), None)
        .await
        .unwrap();

    // Back to main, make a parallel commit, then merge --no-ff
    checkout_branch(&repo, "main", None, None).await.unwrap();
    std::fs::write(repo.join("README.md"), "# Git TD\nLine 2\nMain update\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    let _c3 = commit_changes(&repo, "docs: update readme", None, false, Some(false), None)
        .await
        .unwrap();

    merge(&repo, Some("feature/auth"), true, false, false).await.unwrap();
    create_tag(&repo, "v0.1.0", None, Some("First release")).await.unwrap();

    // Test stash save / apply / drop
    std::fs::write(repo.join("README.md"), "# Git TD\nStashed change\n").unwrap();
    stash_save(&repo, Some("wip stash"), false, None).await.unwrap();
    let refs = get_refs(&repo).await.unwrap();
    assert_eq!(refs.stashes.len(), 1);
    assert!(refs.tags.iter().any(|t| t.name == "v0.1.0" && t.is_annotated));
    assert!(refs.local_branches.iter().any(|b| b.name == "main" && b.is_head));
    assert!(refs.local_branches.iter().any(|b| b.name == "feature/auth"));
    stash_apply(&repo, 0, false).await.unwrap();
    stash_drop(&repo, 0).await.unwrap();
    discard(&repo, &["README.md".to_string()], false).await.unwrap();

    // Verify graph + swimlane edges + search
    let graph = get_graph(&repo, 100, 0, None, None).await.unwrap();
    assert_eq!(graph.nodes.len(), 4);
    assert!(graph.max_lanes >= 2);
    assert_eq!(graph.head_branch.as_deref(), Some("main"));
    assert_eq!(graph.repo_state, RepoState::Clean);

    // Every edge whose `to_sha` is in the graph must match the target node's `lane`.
    let lane_by_sha: HashMap<&str, usize> = graph
        .nodes
        .iter()
        .map(|n| (n.sha.as_str(), n.lane))
        .collect();
    for node in &graph.nodes {
        for edge in &node.edges {
            if let Some(&target_lane) = lane_by_sha.get(edge.to_sha.as_str()) {
                assert_eq!(edge.to_lane, target_lane, "edge to_lane mismatch for {}", edge.to_sha);
            }
        }
    }

    // Search graph
    let filtered = get_graph(&repo, 100, 0, Some("auth"), None).await.unwrap();
    assert!(filtered.nodes.iter().any(|n| n.sha == c2.sha));

    // Commit detail (normal, root, AND merge commit), blame, reflog
    let detail = get_commit_detail(&repo, &c2.sha).await.unwrap();
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "auth.rs");
    assert_eq!(detail.files[0].additions, 3);
    assert_eq!(detail.commit.summary, "feat: add auth module");

    let root_detail = get_commit_detail(&repo, &c1.sha).await.unwrap();
    assert_eq!(root_detail.files.len(), 1);
    assert_eq!(root_detail.files[0].path, "README.md");
    assert_eq!(root_detail.files[0].status, "A");

    let merge_sha = &graph.nodes[0].sha;
    let merge_detail = get_commit_detail(&repo, merge_sha).await.unwrap();
    assert_eq!(merge_detail.commit.parents.len(), 2);
    assert_eq!(merge_detail.files.len(), 1);
    assert_eq!(merge_detail.files[0].path, "auth.rs");
    assert_eq!(merge_detail.files[0].additions, 3);

    let blame = get_blame(&repo, "auth.rs", Some("HEAD")).await.unwrap();
    assert_eq!(blame.lines.len(), 3);
    assert_eq!(blame.lines[0].author, "Git TD Test");

    let reflog = get_reflog(&repo, 20).await.unwrap();
    assert!(!reflog.is_empty());

    // Delete tag and branch
    delete_tag(&repo, "v0.1.0").await.unwrap();
    delete_branch(&repo, "feature/auth", false, None, None).await.unwrap();

    // Revert and reset
    let head_before = open_repo(&repo).await.unwrap().head_sha.unwrap();
    revert(&repo, Some(&c2.sha), false, false).await.unwrap();
    reset(&repo, &head_before, ResetMode::Hard, None).await.unwrap();
    assert_eq!(open_repo(&repo).await.unwrap().head_sha.as_deref(), Some(head_before.as_str()));
    let _ = c1;
}

#[test]
fn test_swimlane_layout_complex_dag_octopus_and_orphans() {
    // Construct a complex DAG:
    // M (merge octopus of A, B, C)
    // A -> R1
    // B -> R1
    // C -> R2 (orphan branch merged in!)
    // R1 (root 1)
    // R2 (root 2)
    let commits = vec![
        LayoutInput {
            sha: "M".into(),
            parents: vec!["A".into(), "B".into(), "C".into()],
        },
        LayoutInput {
            sha: "A".into(),
            parents: vec!["R1".into()],
        },
        LayoutInput {
            sha: "B".into(),
            parents: vec!["R1".into()],
        },
        LayoutInput {
            sha: "C".into(),
            parents: vec!["R2".into()],
        },
        LayoutInput {
            sha: "R1".into(),
            parents: vec![],
        },
        LayoutInput {
            sha: "R2".into(),
            parents: vec![],
        },
    ];

    let result = compute_layout(&commits);
    assert_eq!(result.nodes.len(), 6);
    assert_eq!(result.max_lanes, 3);

    // M should have 1 straight edge + 2 merge edges
    assert_eq!(result.nodes[0].lane, 0);
    assert_eq!(result.nodes[0].edges.len(), 3);
    assert_eq!(result.nodes[0].edges[0].edge_type, EdgeType::Straight);
    assert_eq!(result.nodes[0].edges[1].edge_type, EdgeType::Merge);
    assert_eq!(result.nodes[0].edges[2].edge_type, EdgeType::Merge);

    // B converges into R1 (already expected on lane 0 by A) via a Branch edge!
    assert_eq!(result.nodes[2].edges[0].edge_type, EdgeType::Branch);
    assert_eq!(result.nodes[2].edges[0].to_lane, result.nodes[4].lane);

    // Verify all edges point to exact target node lane
    let mut map = HashMap::new();
    for (c, n) in commits.iter().zip(result.nodes.iter()) {
        map.insert(c.sha.as_str(), n.lane);
    }
    for node in &result.nodes {
        for edge in &node.edges {
            assert_eq!(edge.to_lane, map[edge.to_sha.as_str()]);
        }
    }
}

#[tokio::test]
async fn test_diff_hunk_parsing_and_patch_staging() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("diff-repo");
    setup_repo_with_user(&repo).await;

    // Create a 20-line file so edits at top and bottom produce 2 separate hunks
    let mut lines: Vec<String> = (1..=20).map(|i| format!("line {i}")).collect();
    std::fs::write(repo.join("app.txt"), lines.join("\n") + "\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    commit_changes(&repo, "init app.txt", None, false, Some(false), None).await.unwrap();

    // Modify line 1 and line 20
    lines[0] = "line 1 modified".to_string();
    lines[19] = "line 20 modified".to_string();
    std::fs::write(repo.join("app.txt"), lines.join("\n") + "\n").unwrap();

    let diff = get_diff(&repo, Some("app.txt"), false, None).await.unwrap();
    assert_eq!(diff.path, "app.txt");
    assert!(!diff.is_binary);
    assert_eq!(diff.additions, 2);
    assert_eq!(diff.deletions, 2);
    assert_eq!(diff.hunks.len(), 2);

    // Stage ONLY the first hunk via `hunk.patch`!
    stage(&repo, None, false, Some(&diff.hunks[0].patch))
        .await
        .expect("stage single hunk");

    let staged_diff = get_diff(&repo, Some("app.txt"), true, None).await.unwrap();
    assert_eq!(staged_diff.hunks.len(), 1);
    assert_eq!(staged_diff.additions, 1);

    let unstaged_diff = get_diff(&repo, Some("app.txt"), false, None).await.unwrap();
    assert_eq!(unstaged_diff.hunks.len(), 1);
    assert_eq!(unstaged_diff.additions, 1);

    // Unstage that hunk via `patch`
    unstage(&repo, None, false, Some(&staged_diff.hunks[0].patch))
        .await
        .expect("unstage single hunk");
    let staged_after = get_diff(&repo, Some("app.txt"), true, None).await.unwrap();
    assert!(staged_after.hunks.is_empty());

    // Untracked file diff synthesis
    std::fs::write(repo.join("new_file.txt"), "hello\nworld\n").unwrap();
    let untracked_diff = get_diff(&repo, Some("new_file.txt"), false, None).await.unwrap();
    assert_eq!(untracked_diff.additions, 2);
    assert_eq!(untracked_diff.hunks.len(), 1);

    // Multi-file raw diff parsing unit check (binary + rename)
    let raw = "\
diff --git a/old.txt b/new.txt
similarity index 90%
rename from old.txt
rename to new.txt
--- a/old.txt
+++ b/new.txt
@@ -1,2 +1,2 @@
 keep
-old
+new
diff --git a/img.png b/img.png
Binary files a/img.png and b/img.png differ
";
    let parsed = parse_diff_output(raw);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].old_path.as_deref(), Some("old.txt"));
    assert_eq!(parsed[0].path, "new.txt");
    assert_eq!(parsed[0].additions, 1);
    assert_eq!(parsed[0].deletions, 1);
    assert!(parsed[1].is_binary);
}

#[tokio::test]
async fn test_three_way_conflict_parser_and_real_merge_resolution() {
    // Unit test diff3 3-way marker parsing
    let sample = "top\n<<<<<<< HEAD\nours line\n||||||| merged common ancestors\nbase line\n=======\ntheirs line\n>>>>>>> feature\nbottom\n";
    let parsed = parse_conflicts("conflict.txt", sample);
    assert_eq!(parsed.conflicts.len(), 1);
    let blk = &parsed.conflicts[0];
    assert_eq!(blk.id, 0);
    assert_eq!(blk.start_line, 2);
    assert_eq!(blk.end_line, 8);
    assert_eq!(blk.ours_label, "HEAD");
    assert_eq!(blk.theirs_label, "feature");
    assert_eq!(blk.ours, "ours line");
    assert_eq!(blk.base.as_deref(), Some("base line"));
    assert_eq!(blk.theirs, "theirs line");

    // Integration test with real git merge conflict
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("conflict-repo");
    setup_repo_with_user(&repo).await;

    std::fs::write(repo.join("shared.txt"), "base\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    commit_changes(&repo, "base", None, false, Some(false), None).await.unwrap();

    create_branch(&repo, "side", None, true, None).await.unwrap();
    std::fs::write(repo.join("shared.txt"), "theirs\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    commit_changes(&repo, "side change", None, false, Some(false), None).await.unwrap();

    checkout_branch(&repo, "main", None, None).await.unwrap();
    std::fs::write(repo.join("shared.txt"), "ours\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    commit_changes(&repo, "main change", None, false, Some(false), None).await.unwrap();

    // Merge must fail with conflict
    let merge_res = merge(&repo, Some("side"), false, false, false).await;
    assert!(merge_res.is_err());

    let status = get_status(&repo).await.unwrap();
    assert_eq!(status.repo_state, RepoState::Merging);
    assert_eq!(status.conflicted.len(), 1);
    assert_eq!(status.conflicted[0].path, "shared.txt");

    let conflicts = get_file_conflicts(&repo, "shared.txt").await.unwrap();
    assert_eq!(conflicts.conflicts.len(), 1);
    assert_eq!(conflicts.conflicts[0].ours, "ours");
    assert_eq!(conflicts.conflicts[0].theirs, "theirs");

    // Path traversal during resolution MUST fail
    let traversal = resolve_conflict(&repo, "../escape.txt", "bad", false).await;
    assert!(matches!(traversal, Err(GitError::PathTraversal(_))));

    // Safe resolution + stage
    resolve_conflict(&repo, "shared.txt", "ours + theirs\n", true)
        .await
        .unwrap();

    let status_after = get_status(&repo).await.unwrap();
    assert!(status_after.conflicted.is_empty());
    assert_eq!(status_after.staged.len(), 1);

    commit_changes(&repo, "resolve merge conflict", None, false, Some(false), None)
        .await
        .unwrap();
    assert_eq!(get_status(&repo).await.unwrap().repo_state, RepoState::Clean);
}

#[test]
fn test_gpg_and_porcelain_v2_status_parsing() {
    assert_eq!(GpgStatus::from_git_code("G"), GpgStatus::Good);
    assert_eq!(GpgStatus::from_git_code("B"), GpgStatus::Bad);
    assert_eq!(GpgStatus::from_git_code("U"), GpgStatus::Untrusted);
    assert_eq!(GpgStatus::from_git_code("X"), GpgStatus::Expired);
    assert_eq!(GpgStatus::from_git_code("Y"), GpgStatus::ExpiredKey);
    assert_eq!(GpgStatus::from_git_code("R"), GpgStatus::Revoked);
    assert_eq!(GpgStatus::from_git_code("E"), GpgStatus::Error);
    assert_eq!(GpgStatus::from_git_code("N"), GpgStatus::NoKey);
    assert_eq!(GpgStatus::from_git_code(""), GpgStatus::None);

    let porcelain = b"# branch.oid abcdef1234567890\0\
# branch.head main\0\
# branch.upstream origin/main\0\
# branch.ab +3 -1\0\
1 MM N... 100644 100644 100644 aaa bbb src/lib.rs\0\
2 R. N... 100644 100644 100644 aaa bbb R100 new name.rs\0old name.rs\0\
u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.rs\0\
? untracked file.txt\0";

    let status = parse_porcelain_v2_z(porcelain, RepoState::Merging);
    assert_eq!(status.branch.as_deref(), Some("main"));
    assert_eq!(status.head_oid.as_deref(), Some("abcdef1234567890"));
    assert_eq!(status.upstream.as_deref(), Some("origin/main"));
    assert_eq!(status.ahead, 3);
    assert_eq!(status.behind, 1);
    assert_eq!(status.repo_state, RepoState::Merging);
    assert_eq!(status.staged.len(), 2);
    assert_eq!(status.staged[1].old_path.as_deref(), Some("old name.rs"));
    assert_eq!(status.staged[1].path, "new name.rs");
    assert_eq!(status.unstaged.len(), 1);
    assert_eq!(status.conflicted.len(), 1);
    assert_eq!(status.untracked.len(), 1);

    let initial_porcelain = b"# branch.oid (initial)\0# branch.head main\0";
    let initial_status = parse_porcelain_v2_z(initial_porcelain, RepoState::Clean);
    assert_eq!(initial_status.branch.as_deref(), Some("main"));
    assert_eq!(initial_status.head_oid, None);
}

#[tokio::test]
async fn test_argument_injection_and_path_traversal_rejection() {
    // Flag injection checks
    assert!(matches!(
        validate_arg_safe("--upload-pack=evil", "ref"),
        Err(GitError::ArgumentInjection { .. })
    ));
    assert!(matches!(
        validate_arg_safe("-c", "path"),
        Err(GitError::ArgumentInjection { .. })
    ));
    assert!(matches!(
        validate_arg_safe("bad\0arg", "path"),
        Err(GitError::ArgumentInjection { .. })
    ));
    assert!(validate_ref_name("feature/ok-1", "branch").is_ok());
    assert!(validate_ref_name("-bad", "branch").is_err());
    assert!(validate_ref_name("bad..ref", "branch").is_err());

    assert!(validate_remote_url("ext::sh -c evil").is_err());
    assert!(validate_remote_url("fd::3").is_err());
    assert!(validate_remote_url("--upload-pack=evil").is_err());
    assert!(validate_remote_url("https://github.com/org/repo.git").is_ok());

    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("sec-repo");
    setup_repo_with_user(&repo).await;

    // Non-repo rejection
    let non_repo = tmp.path().join("not-git");
    std::fs::create_dir_all(&non_repo).unwrap();
    assert!(matches!(open_repo(&non_repo).await, Err(GitError::NotARepo(_))));

    // Path traversal & .git protection
    assert!(matches!(
        ensure_within_repo(&repo, "../outside.txt"),
        Err(GitError::PathTraversal(_))
    ));
    assert!(matches!(
        ensure_within_repo(&repo, ".git/config"),
        Err(GitError::PathTraversal(_))
    ));

    // Operation-level injection rejections
    assert!(checkout_branch(&repo, "--orphan", None, None).await.is_err());
    assert!(stage(&repo, Some(&["-A".to_string()]), false, None).await.is_err());
    assert!(add_remote(&repo, "origin", "ext::touch pwned").await.is_err());
    assert!(clone_repo("--upload-pack=evil", &tmp.path().join("dst"), None, None)
        .await
        .is_err());

    // Valid remote add/remove
    add_remote(&repo, "origin", "https://github.com/example/repo.git")
        .await
        .unwrap();
    remove_remote(&repo, "origin").await.unwrap();
}

#[tokio::test]
async fn test_undo_redo_and_clone_with_askpass_env() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("undo-repo");
    setup_repo_with_user(&repo).await;

    let mgr = UndoManager::new();

    // Commit 1
    std::fs::write(repo.join("f.txt"), "v1\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    let c1 = commit_changes(&repo, "c1", None, false, Some(false), Some(&mgr))
        .await
        .unwrap();

    // Commit 2
    std::fs::write(repo.join("f.txt"), "v2\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    let c2 = commit_changes(&repo, "c2", None, false, Some(false), Some(&mgr))
        .await
        .unwrap();

    // Undo Commit 2 -> HEAD returns to c1
    let u1 = undo(&repo, &mgr).await.unwrap();
    assert_eq!(u1.head_sha.as_deref(), Some(c1.sha.as_str()));
    assert!(u1.can_redo);

    // Redo Commit 2 -> HEAD returns to c2
    let r1 = redo(&repo, &mgr).await.unwrap();
    assert_eq!(r1.head_sha.as_deref(), Some(c2.sha.as_str()));

    // Branch create + undo + redo
    create_branch(&repo, "topic", None, true, Some(&mgr)).await.unwrap();
    assert_eq!(open_repo(&repo).await.unwrap().head_branch.as_deref(), Some("topic"));

    undo(&repo, &mgr).await.unwrap();
    assert_eq!(open_repo(&repo).await.unwrap().head_branch.as_deref(), Some("main"));

    redo(&repo, &mgr).await.unwrap();
    assert_eq!(open_repo(&repo).await.unwrap().head_branch.as_deref(), Some("topic"));

    // Clone local repo with ephemeral env map
    let cloned = tmp.path().join("cloned");
    let mut env_map = HashMap::new();
    env_map.insert("GITTD_ASKPASS_SECRET".to_string(), "ephemeral-secret".to_string());
    let cloned_info = clone_repo(
        &repo.to_string_lossy(),
        &cloned,
        Some(1),
        Some(&env_map),
    )
    .await
    .unwrap();
    assert_eq!(cloned_info.head_branch.as_deref(), Some("topic"));
}

#[tokio::test]
async fn test_rebase_cherry_pick_rename_and_remote_fetch_pull_push() {
    let tmp = TempDir::new().unwrap();
    let bare = tmp.path().join("remote.git");
    std::fs::create_dir_all(&bare).unwrap();
    run_git_raw(Some(&bare), &["init", "--bare", "-b", "main"], None, None)
        .await
        .unwrap();

    let repo_a = tmp.path().join("repo-a");
    setup_repo_with_user(&repo_a).await;
    add_remote(&repo_a, "origin", &bare.to_string_lossy()).await.unwrap();

    std::fs::write(repo_a.join("base.txt"), "v1\n").unwrap();
    stage(&repo_a, None, true, None).await.unwrap();
    let c1 = commit_changes(&repo_a, "base", None, false, Some(false), None)
        .await
        .unwrap();

    push(&repo_a, Some("origin"), Some("main"), false, true, false, None)
        .await
        .unwrap();

    // Create branch, commit, cherry-pick, rename, rebase
    create_branch(&repo_a, "feat-old", None, true, None).await.unwrap();
    std::fs::write(repo_a.join("feat.txt"), "feature\n").unwrap();
    stage(&repo_a, None, true, None).await.unwrap();
    let feat_commit = commit_changes(&repo_a, "feat: work", None, false, Some(false), None)
        .await
        .unwrap();
    rename_branch(&repo_a, Some("feat-old"), "feat-new").await.unwrap();

    checkout_branch(&repo_a, "main", None, None).await.unwrap();
    std::fs::write(repo_a.join("main.txt"), "main\n").unwrap();
    stage(&repo_a, None, true, None).await.unwrap();
    commit_changes(&repo_a, "main: update", None, false, Some(false), None)
        .await
        .unwrap();

    // Rebase feat-new onto main
    checkout_branch(&repo_a, "feat-new", None, None).await.unwrap();
    rebase(&repo_a, Some("main"), false, false).await.unwrap();

    // Cherry-pick feat_commit onto a separate branch from c1
    create_branch(&repo_a, "cp-branch", Some(&c1.sha), true, None)
        .await
        .unwrap();
    cherry_pick(&repo_a, Some(&feat_commit.sha), false, false)
        .await
        .unwrap();
    assert!(repo_a.join("feat.txt").exists());

    // Push main and fetch/pull from cloned repo_b
    checkout_branch(&repo_a, "main", None, None).await.unwrap();
    push(&repo_a, Some("origin"), Some("main"), false, false, false, None)
        .await
        .unwrap();

    let repo_b = tmp.path().join("repo-b");
    clone_repo(&bare.to_string_lossy(), &repo_b, None, None).await.unwrap();
    fetch(&repo_b, Some("origin"), true, false, None).await.unwrap();
    pull(&repo_b, Some("origin"), Some("main"), false, None).await.unwrap();
    assert!(repo_b.join("main.txt").exists());

    // Verify JSON serialization matches REST API contract
    let graph = get_graph(&repo_a, 50, 0, None, None).await.unwrap();
    let json = serde_json::to_value(&graph).unwrap();
    assert!(json.get("nodes").is_some());
    assert!(json.get("max_lanes").is_some());
    assert_eq!(json["repo_state"], "clean");
}

#[tokio::test]
async fn test_fast_forward_pull_push_rejected_behind_and_pull_then_push() {
    let tmp = TempDir::new().unwrap();
    let bare = tmp.path().join("bare.git");
    std::fs::create_dir_all(&bare).unwrap();
    run_git_raw(Some(&bare), &["init", "--bare", "-b", "main"], None, None)
        .await
        .unwrap();

    // Clone A creates initial commit and pushes
    let clone_a = tmp.path().join("clone-a");
    clone_repo(&bare.to_string_lossy(), &clone_a, None, None).await.unwrap();
    run_git_raw(Some(&clone_a), &["config", "user.name", "Alice"], None, None)
        .await
        .unwrap();
    run_git_raw(Some(&clone_a), &["config", "user.email", "alice@gittd.dev"], None, None)
        .await
        .unwrap();
    run_git_raw(Some(&clone_a), &["checkout", "-b", "main"], None, None)
        .await
        .unwrap();
    std::fs::write(clone_a.join("shared.txt"), "initial\n").unwrap();
    stage(&clone_a, None, true, None).await.unwrap();
    commit_changes(&clone_a, "initial", None, false, Some(false), None)
        .await
        .unwrap();
    push(&clone_a, Some("origin"), Some("main"), false, true, false, None)
        .await
        .unwrap();

    // Clone B clones from bare
    let clone_b = tmp.path().join("clone-b");
    clone_repo(&bare.to_string_lossy(), &clone_b, None, None).await.unwrap();
    run_git_raw(Some(&clone_b), &["config", "user.name", "Bob"], None, None)
        .await
        .unwrap();
    run_git_raw(Some(&clone_b), &["config", "user.email", "bob@gittd.dev"], None, None)
        .await
        .unwrap();

    // (a) Clone A pushes a commit; Clone B does pull_with_mode(FastForwardIfPossible) -> fast_forwarded == true
    std::fs::write(clone_a.join("a1.txt"), "from alice 1\n").unwrap();
    stage(&clone_a, None, true, None).await.unwrap();
    commit_changes(&clone_a, "alice 1", None, false, Some(false), None)
        .await
        .unwrap();
    push(&clone_a, Some("origin"), Some("main"), false, false, false, None)
        .await
        .unwrap();

    let ff_res = pull_with_mode(&clone_b, None, None, PullMode::FastForwardIfPossible, None)
        .await
        .unwrap();
    assert!(ff_res.updated);
    assert!(ff_res.fast_forwarded);
    assert!(clone_b.join("a1.txt").exists());

    // Already up-to-date pull reports updated == false
    let noop_res = pull_with_mode(&clone_b, Some("origin"), Some("main"), PullMode::FastForwardOnly, None)
        .await
        .unwrap();
    assert!(!noop_res.updated);
    assert!(!noop_res.fast_forwarded);

    // (b) Clone A pushes again; Clone B commits locally on a separate file and attempts push -> PushRejectedBehind
    std::fs::write(clone_a.join("a2.txt"), "from alice 2\n").unwrap();
    stage(&clone_a, None, true, None).await.unwrap();
    commit_changes(&clone_a, "alice 2", None, false, Some(false), None)
        .await
        .unwrap();
    push(&clone_a, Some("origin"), Some("main"), false, false, false, None)
        .await
        .unwrap();

    std::fs::write(clone_b.join("b1.txt"), "from bob 1\n").unwrap();
    stage(&clone_b, None, true, None).await.unwrap();
    commit_changes(&clone_b, "bob 1", None, false, Some(false), None)
        .await
        .unwrap();

    let push_err = push(&clone_b, Some("origin"), Some("main"), false, false, false, None)
        .await
        .expect_err("push while behind must return PushRejectedBehind");
    match push_err {
        GitError::PushRejectedBehind {
            local_ref,
            remote_ref,
            remote,
            branch,
            ahead,
            behind,
            can_fast_forward,
            ..
        } => {
            assert_eq!(local_ref, "refs/heads/main");
            assert_eq!(remote_ref, "refs/remotes/origin/main");
            assert_eq!(remote, "origin");
            assert_eq!(branch, "main");
            assert_eq!(ahead, 1);
            assert_eq!(behind, 1);
            assert!(!can_fast_forward);
        }
        other => panic!("expected PushRejectedBehind, got: {other:?}"),
    }

    // (c1) pull_then_push with FastForwardIfPossible (merges diverged commits & pushes cleanly)
    let ptp_merge = pull_then_push(
        &clone_b,
        Some("origin"),
        Some("main"),
        PullMode::FastForwardIfPossible,
        false,
        false,
        None,
    )
    .await
    .unwrap();
    assert!(ptp_merge.pull.updated);
    assert!(!ptp_merge.pull.fast_forwarded);
    assert!(ptp_merge.pushed);

    // Sync Clone A, push another commit from A, commit in B, and test (c2) pull_then_push with PullMode::Rebase
    pull_with_mode(&clone_a, Some("origin"), Some("main"), PullMode::FastForwardOnly, None)
        .await
        .unwrap();
    assert!(clone_a.join("b1.txt").exists());

    std::fs::write(clone_a.join("a3.txt"), "from alice 3\n").unwrap();
    stage(&clone_a, None, true, None).await.unwrap();
    commit_changes(&clone_a, "alice 3", None, false, Some(false), None)
        .await
        .unwrap();
    push(&clone_a, Some("origin"), Some("main"), false, false, false, None)
        .await
        .unwrap();

    std::fs::write(clone_b.join("b2.txt"), "from bob 2\n").unwrap();
    stage(&clone_b, None, true, None).await.unwrap();
    commit_changes(&clone_b, "bob 2", None, false, Some(false), None)
        .await
        .unwrap();

    let push_err2 = push(&clone_b, None, None, false, false, false, None)
        .await
        .expect_err("push while behind must fail again");
    assert!(matches!(push_err2, GitError::PushRejectedBehind { behind: 1, ahead: 1, .. }));

    let ptp_rebase = pull_then_push(
        &clone_b,
        None,
        None,
        PullMode::Rebase,
        false,
        false,
        None,
    )
    .await
    .unwrap();
    assert!(ptp_rebase.pull.updated);
    assert!(!ptp_rebase.pull.fast_forwarded);
    assert!(ptp_rebase.pushed);

    // Clone A fast-forwards to verify Bob's rebased commit landed on bare remote
    let final_ff = pull_with_mode(&clone_a, Some("origin"), Some("main"), PullMode::FastForwardOnly, None)
        .await
        .unwrap();
    assert!(final_ff.updated);
    assert!(final_ff.fast_forwarded);
    assert!(clone_a.join("b2.txt").exists());
}

#[tokio::test]
async fn test_restore_file_from_commit_compare_revisions_and_file_history() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("pro-repo");
    setup_repo_with_user(&repo).await;

    // Commit 1: original file + keep.txt (enough shared lines so rename detection triggers across c1..c3)
    std::fs::write(
        repo.join("notes.txt"),
        "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n",
    )
    .unwrap();
    std::fs::write(repo.join("keep.txt"), "keep v1\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    let c1 = commit_changes(&repo, "init notes", None, false, Some(false), None)
        .await
        .unwrap();

    // Commit 2: modify notes.txt
    std::fs::write(
        repo.join("notes.txt"),
        "line 1\nline 2 updated\nline 3\nline 4\nline 5\nline 6\n",
    )
    .unwrap();
    stage(&repo, None, true, None).await.unwrap();
    let c2 = commit_changes(&repo, "update notes", None, false, Some(false), None)
        .await
        .unwrap();

    // Commit 3: rename notes.txt -> docs/notes_v2.md and add extra.txt
    std::fs::create_dir_all(repo.join("docs")).unwrap();
    run_git_raw(Some(&repo), &["mv", "notes.txt", "docs/notes_v2.md"], None, None)
        .await
        .unwrap();
    std::fs::write(
        repo.join("docs/notes_v2.md"),
        "line 1\nline 2 updated\nline 3\nline 4\nline 5\nline 6\nline 7\n",
    )
    .unwrap();
    std::fs::write(repo.join("extra.txt"), "extra 1\nextra 2\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    let c3 = commit_changes(&repo, "rename notes and add extra", None, false, Some(false), None)
        .await
        .unwrap();

    // 1. restore_file_from_commit: restore old notes.txt from c1
    restore_file_from_commit(&repo, &c1.sha, "notes.txt")
        .await
        .expect("restore notes.txt from c1");
    assert_eq!(
        std::fs::read_to_string(repo.join("notes.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n"
    );

    // Security rejections on restore_file_from_commit
    assert!(matches!(
        restore_file_from_commit(&repo, &c1.sha, "../outside.txt").await,
        Err(GitError::PathTraversal(_))
    ));
    assert!(matches!(
        restore_file_from_commit(&repo, &c1.sha, ".git/config").await,
        Err(GitError::PathTraversal(_))
    ));
    assert!(matches!(
        restore_file_from_commit(&repo, "--orphan", "notes.txt").await,
        Err(GitError::ArgumentInjection { .. })
    ));
    assert!(matches!(
        restore_file_from_commit(&repo, &c1.sha, "-bad").await,
        Err(GitError::ArgumentInjection { .. })
    ));

    // Clean up restored file before checking compare/history
    let _ = unstage(&repo, Some(&["notes.txt".to_string()]), false, None).await;
    let _ = std::fs::remove_file(repo.join("notes.txt"));

    // 2. compare_revisions (c1 vs c3): includes rename + new file + exact totals
    let cmp = compare_revisions(&repo, &c1.sha, &c3.sha).await.unwrap();
    assert_eq!(cmp.base, c1.sha);
    assert_eq!(cmp.head, c3.sha);
    assert!(cmp.files.iter().any(|f| f.path == "extra.txt" && f.status == "A" && f.additions == 2));
    assert!(cmp
        .files
        .iter()
        .any(|f| f.path == "docs/notes_v2.md" && f.old_path.as_deref() == Some("notes.txt")));
    assert_eq!(
        cmp.total_additions,
        cmp.files.iter().map(|f| f.additions).sum::<usize>()
    );
    assert_eq!(
        cmp.total_deletions,
        cmp.files.iter().map(|f| f.deletions).sum::<usize>()
    );
    assert!(matches!(
        compare_revisions(&repo, "-bad", &c3.sha).await,
        Err(GitError::ArgumentInjection { .. })
    ));

    // 3. get_file_history with --follow across rename!
    let history = get_file_history(&repo, "docs/notes_v2.md", 50).await.unwrap();
    assert_eq!(history.path, "docs/notes_v2.md");
    assert_eq!(history.commits.len(), 3);
    assert_eq!(history.commits[0].sha, c3.sha);
    assert_eq!(history.commits[1].sha, c2.sha);
    assert_eq!(history.commits[2].sha, c1.sha);
    assert!(matches!(
        get_file_history(&repo, "-bad", 10).await,
        Err(GitError::ArgumentInjection { .. })
    ));
}

#[tokio::test]
async fn test_git_config_read_write_unset_and_security_blocking() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("cfg-repo");
    init_repo(&repo, Some("main")).await.unwrap();

    // Local scope requires repo
    assert!(matches!(
        get_git_config(None, GitConfigScope::Local).await,
        Err(GitError::InvalidInput { .. })
    ));

    // Set safe keys in local repo
    set_git_config(Some(&repo), GitConfigScope::Local, "user.name", Some("Alice Dev"))
        .await
        .unwrap();
    set_git_config(
        Some(&repo),
        GitConfigScope::Local,
        "user.email",
        Some("alice@example.org"),
    )
    .await
    .unwrap();
    set_git_config(Some(&repo), GitConfigScope::Local, "pull.ff", Some("only"))
        .await
        .unwrap();
    set_git_config(Some(&repo), GitConfigScope::Local, "pull.rebase", Some("false"))
        .await
        .unwrap();
    set_git_config(Some(&repo), GitConfigScope::Local, "fetch.prune", Some("true"))
        .await
        .unwrap();
    set_git_config(
        Some(&repo),
        GitConfigScope::Local,
        "push.autoSetupRemote",
        Some("true"),
    )
    .await
    .unwrap();
    set_git_config(
        Some(&repo),
        GitConfigScope::Local,
        "merge.conflictStyle",
        Some("zdiff3"),
    )
    .await
    .unwrap();

    let cfg = get_git_config(Some(&repo), GitConfigScope::Local).await.unwrap();
    assert_eq!(cfg.scope, GitConfigScope::Local);
    assert_eq!(cfg.user_name.as_deref(), Some("Alice Dev"));
    assert_eq!(cfg.user_email.as_deref(), Some("alice@example.org"));
    assert_eq!(cfg.pull_ff.as_deref(), Some("only"));
    assert_eq!(cfg.pull_rebase.as_deref(), Some("false"));
    assert_eq!(cfg.fetch_prune.as_deref(), Some("true"));
    assert_eq!(cfg.push_auto_setup_remote.as_deref(), Some("true"));
    assert_eq!(cfg.merge_conflict_style.as_deref(), Some("zdiff3"));
    assert!(cfg.entries.iter().any(|e| e.key == "user.name" && e.value == "Alice Dev"));

    // Unset a key (None and empty string) and verify non-existent unset succeeds cleanly
    set_git_config(Some(&repo), GitConfigScope::Local, "pull.ff", None)
        .await
        .unwrap();
    set_git_config(Some(&repo), GitConfigScope::Local, "pull.ff", Some(""))
        .await
        .unwrap();
    let cfg2 = get_git_config(Some(&repo), GitConfigScope::Local).await.unwrap();
    assert_eq!(cfg2.pull_ff, None);

    // Global scope read succeeds (never modifies user's global gitconfig in tests)
    let global_cfg = get_git_config(None, GitConfigScope::Global).await.unwrap();
    assert_eq!(global_cfg.scope, GitConfigScope::Global);

    // Strictly block command-execution / dangerous config keys
    for dangerous in [
        "core.sshCommand",
        "core.fsmonitor",
        "core.hooksPath",
        "core.pager",
        "core.editor",
        "core.askpass",
        "alias.evil",
        "credential.helper",
        "filter.lfs.clean",
        "diff.external",
        "difftool.evil.cmd",
        "mergetool.evil.cmd",
        "protocol.ext.allow",
        "uploadpack.packObjectsHook",
        "receivepack.hook",
        "remote.origin.uploadpack",
        "-c",
        "invalid_no_dot",
        "bad key.name",
    ] {
        let res = set_git_config(Some(&repo), GitConfigScope::Local, dangerous, Some("sh -c id")).await;
        assert!(
            matches!(res, Err(GitError::InvalidInput { .. })),
            "expected InvalidInput for dangerous/invalid key `{dangerous}`, got: {res:?}"
        );
    }
}

#[tokio::test]
async fn test_merge_commit_diff_and_commit_diffs() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("merge-diff-repo");
    setup_repo_with_user(&repo).await;

    // Initial commit with nested file flask_apiapp/sub/mod.py and sibling file
    std::fs::create_dir_all(repo.join("flask_apiapp/sub")).unwrap();
    std::fs::write(
        repo.join("flask_apiapp/sub/mod.py"),
        "def run():\n    return 'v1'\n",
    )
    .unwrap();
    std::fs::write(repo.join("README.md"), "# Base\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    commit_changes(&repo, "init base", None, false, Some(false), None)
        .await
        .unwrap();

    // Side branch modifies flask_apiapp/sub/mod.py cleanly without conflict
    create_branch(&repo, "feature/nested", None, true, None)
        .await
        .unwrap();
    std::fs::write(
        repo.join("flask_apiapp/sub/mod.py"),
        "def run():\n    return 'v2'\n\ndef extra():\n    return 42\n",
    )
    .unwrap();
    stage(&repo, None, true, None).await.unwrap();
    commit_changes(&repo, "update nested mod.py", None, false, Some(false), None)
        .await
        .unwrap();

    // Main branch modifies README.md only, then merges feature/nested --no-ff
    checkout_branch(&repo, "main", None, None).await.unwrap();
    std::fs::write(repo.join("README.md"), "# Base\nUpdated on main\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    commit_changes(&repo, "update readme on main", None, false, Some(false), None)
        .await
        .unwrap();

    merge(&repo, Some("feature/nested"), true, false, false)
        .await
        .unwrap();
    let merge_sha = open_repo(&repo).await.unwrap().head_sha.unwrap();

    // 1. get_commit_detail must list flask_apiapp/sub/mod.py with exact +4 / -1
    let detail = get_commit_detail(&repo, &merge_sha).await.unwrap();
    assert_eq!(detail.commit.parents.len(), 2);
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "flask_apiapp/sub/mod.py");
    assert_eq!(detail.files[0].additions, 4);
    assert_eq!(detail.files[0].deletions, 1);

    // 2. get_diff on the merge commit + nested path must return non-empty hunks
    let file_diff = get_diff(&repo, Some("flask_apiapp/sub/mod.py"), false, Some(&merge_sha))
        .await
        .unwrap();
    assert_eq!(file_diff.path, "flask_apiapp/sub/mod.py");
    assert!(!file_diff.hunks.is_empty());
    assert_eq!(file_diff.additions, 4);
    assert_eq!(file_diff.deletions, 1);
    assert_eq!(file_diff.summary_note, None);

    // 3. get_commit_diffs on the merge commit must also return non-empty hunks
    let all_diffs = get_commit_diffs(&repo, &merge_sha).await.unwrap();
    assert_eq!(all_diffs.len(), 1);
    assert_eq!(all_diffs[0].path, "flask_apiapp/sub/mod.py");
    assert!(!all_diffs[0].hunks.is_empty());
    assert_eq!(all_diffs[0].additions, 4);
    assert_eq!(all_diffs[0].deletions, 1);
}

#[test]
fn test_diff_summary_notes_for_rename_mode_and_empty_files() {
    let raw = "\
diff --git a/old_name.txt b/new_name.txt
similarity index 100%
rename from old_name.txt
rename to new_name.txt
diff --git a/script.sh b/script.sh
old mode 100644
new mode 100755
diff --git a/empty_added.txt b/empty_added.txt
new file mode 100644
index 0000000..e69de29
diff --git a/empty_deleted.txt b/empty_deleted.txt
deleted file mode 100644
index e69de29..0000000
";
    let parsed = parse_diff_output(raw);
    assert_eq!(parsed.len(), 4);

    assert_eq!(parsed[0].path, "new_name.txt");
    assert_eq!(
        parsed[0].summary_note.as_deref(),
        Some("Renamed from old_name.txt with no content changes")
    );

    assert_eq!(parsed[1].path, "script.sh");
    assert_eq!(
        parsed[1].summary_note.as_deref(),
        Some("File mode changed (100644 -> 100755)")
    );

    assert_eq!(parsed[2].path, "empty_added.txt");
    assert_eq!(
        parsed[2].summary_note.as_deref(),
        Some("Empty file added")
    );

    assert_eq!(parsed[3].path, "empty_deleted.txt");
    assert_eq!(
        parsed[3].summary_note.as_deref(),
        Some("Empty file deleted")
    );
}

#[tokio::test]
async fn test_repo_snapshot_fast_readers_multi_remote_fetch_and_worktrees() {
    let tmp = TempDir::new().unwrap();

    // Create two bare remotes (`origin` and `upstream`)
    let bare_origin = tmp.path().join("origin.git");
    let bare_upstream = tmp.path().join("upstream.git");
    std::fs::create_dir_all(&bare_origin).unwrap();
    std::fs::create_dir_all(&bare_upstream).unwrap();
    run_git_raw(Some(&bare_origin), &["init", "--bare", "-b", "main"], None, None)
        .await
        .unwrap();
    run_git_raw(Some(&bare_upstream), &["init", "--bare", "-b", "main"], None, None)
        .await
        .unwrap();

    // Main repo with initial commit + tag + dirty file
    let repo = tmp.path().join("main-repo");
    setup_repo_with_user(&repo).await;
    add_remote(&repo, "origin", &bare_origin.to_string_lossy())
        .await
        .unwrap();
    add_remote(&repo, "upstream", &bare_upstream.to_string_lossy())
        .await
        .unwrap();

    std::fs::write(repo.join("a.txt"), "hello\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    let c1 = commit_changes(&repo, "initial", None, false, Some(false), None)
        .await
        .unwrap();
    create_tag(&repo, "v0.1.0", None, Some("first tag"))
        .await
        .unwrap();
    push(&repo, Some("origin"), Some("main"), false, true, false, None)
        .await
        .unwrap();
    push(&repo, Some("upstream"), Some("main"), false, false, false, None)
        .await
        .unwrap();

    // Pack all refs so pure-Rust `packed-refs` resolution path is exercised too!
    run_git_raw(Some(&repo), &["pack-refs", "--all"], None, None)
        .await
        .unwrap();
    let opened = open_repo(&repo).await.unwrap();
    assert_eq!(opened.head_branch.as_deref(), Some("main"));
    assert_eq!(opened.head_sha.as_deref(), Some(c1.sha.as_str()));

    // Verify fast remote config parser with multiple remotes
    let remotes = read_remotes_fast(&repo).await.unwrap();
    assert_eq!(remotes.len(), 2);
    assert_eq!(remotes[0].name, "origin");
    assert_eq!(remotes[1].name, "upstream");

    // Push a new commit to upstream via a separate clone, then test multi-remote `fetch(all=true)`
    let up_clone = tmp.path().join("up-clone");
    clone_repo(&bare_upstream.to_string_lossy(), &up_clone, None, None)
        .await
        .unwrap();
    run_git_raw(Some(&up_clone), &["config", "user.name", "Up"], None, None)
        .await
        .unwrap();
    run_git_raw(Some(&up_clone), &["config", "user.email", "up@gittd.dev"], None, None)
        .await
        .unwrap();
    std::fs::write(up_clone.join("up.txt"), "from upstream\n").unwrap();
    stage(&up_clone, None, true, None).await.unwrap();
    let up_sha = commit_changes(&up_clone, "upstream commit", None, false, Some(false), None)
        .await
        .unwrap()
        .sha;
    push(&up_clone, Some("origin"), Some("main"), false, false, false, None)
        .await
        .unwrap();

    fetch(&repo, None, true, true, None).await.unwrap();

    // Modify working tree and verify `get_repo_snapshot` with include_status = true & false
    std::fs::write(repo.join("a.txt"), "hello modified\n").unwrap();

    let snap_full = get_repo_snapshot(&repo, 100, 0, None, None, true)
        .await
        .unwrap();
    assert!(snap_full.status.is_some());
    let st = snap_full.status.unwrap();
    assert_eq!(st.unstaged.len(), 1);
    assert_eq!(st.unstaged[0].path, "a.txt");
    assert_eq!(snap_full.refs.tags.len(), 1);
    assert_eq!(snap_full.refs.tags[0].name, "v0.1.0");
    assert_eq!(snap_full.refs.remotes.len(), 2);
    assert!(snap_full.graph.nodes.iter().any(|n| n.sha == up_sha));

    let snap_fast = get_repo_snapshot(&repo, 100, 0, None, None, false)
        .await
        .unwrap();
    assert!(snap_fast.status.is_none());
    assert_eq!(snap_fast.graph.nodes.len(), snap_full.graph.nodes.len());
    assert_eq!(snap_fast.refs.local_branches.len(), 1);

    // Test linked worktree pure-Rust `.git` file + `commondir` handling
    let wt_dir = tmp.path().join("linked-wt");
    run_git_raw(
        Some(&repo),
        &["worktree", "add", "-b", "wt-branch", &wt_dir.to_string_lossy()],
        None,
        None,
    )
    .await
    .unwrap();
    let wt_info = open_repo(&wt_dir).await.unwrap();
    assert_eq!(wt_info.head_branch.as_deref(), Some("wt-branch"));
    assert_eq!(wt_info.head_sha.as_deref(), Some(c1.sha.as_str()));
    let wt_snap = get_repo_snapshot(&wt_dir, 50, 0, None, None, true)
        .await
        .unwrap();
    assert_eq!(wt_snap.refs.worktrees.len(), 2);

    // Test `GITTD_SKIP_CREDENTIAL_HELPER=1` resets credential.helper
    let mut env_map = HashMap::new();
    env_map.insert("GITTD_SKIP_CREDENTIAL_HELPER".to_string(), "1".to_string());
    let cred_out = run_git_raw(
        Some(&repo),
        &["config", "--get-all", "credential.helper"],
        Some(&env_map),
        None,
    )
    .await
    .unwrap();
    assert_eq!(cred_out.stdout_lossy().lines().last().unwrap_or(""), "");
}

#[test]
fn test_layout_lane0_anchor_and_no_zombie_lanes() {
    // Tip1 (lane 0) -> M1 -> Root
    // Tip2 (lane 1) -> [B2, Root] (lane 2 temporarily reserved for Root)
    // M1 (lane 0) -> Root (my_lane 0 < existing_lane 2 -> Root anchors to lane 0, lane 2 cleared!)
    // B2 (lane 1) -> Root (branches 1 -> 0)
    // Root (lane 0) -> []
    // Unrelated (lane 0) -> [] (proves no zombie lanes left behind!)
    let commits = vec![
        LayoutInput {
            sha: "Tip1".into(),
            parents: vec!["M1".into()],
        },
        LayoutInput {
            sha: "Tip2".into(),
            parents: vec!["B2".into(), "Root".into()],
        },
        LayoutInput {
            sha: "M1".into(),
            parents: vec!["Root".into()],
        },
        LayoutInput {
            sha: "B2".into(),
            parents: vec!["Root".into()],
        },
        LayoutInput {
            sha: "Root".into(),
            parents: vec![],
        },
        LayoutInput {
            sha: "Unrelated".into(),
            parents: vec![],
        },
    ];

    let layout = compute_layout(&commits);
    assert_eq!(layout.nodes.len(), 6);
    // M1 anchors Root straight onto Lane 0
    assert_eq!(layout.nodes[2].lane, 0);
    assert_eq!(layout.nodes[2].edges[0].edge_type, EdgeType::Straight);
    assert_eq!(layout.nodes[2].edges[0].to_lane, 0);
    // Root lands on Lane 0
    assert_eq!(layout.nodes[4].lane, 0);
    // Unrelated reuses Lane 0 (no leaked zombie lanes)
    assert_eq!(layout.nodes[5].lane, 0);
    // Every edge's to_lane matches target node's lane
    let mut lane_map = HashMap::new();
    for (c, n) in commits.iter().zip(layout.nodes.iter()) {
        lane_map.insert(c.sha.as_str(), n.lane);
    }
    for node in &layout.nodes {
        for edge in &node.edges {
            assert_eq!(edge.to_lane, lane_map[edge.to_sha.as_str()]);
        }
    }
}

#[tokio::test]
async fn test_graph_and_snapshot_use_date_order() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("date-order-repo");
    setup_repo_with_user(&repo).await;

    let mut env = HashMap::new();

    // R at Jan 1
    std::fs::write(repo.join("f.txt"), "r\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    env.insert("GIT_AUTHOR_DATE".into(), "2025-01-01T10:00:00Z".into());
    env.insert("GIT_COMMITTER_DATE".into(), "2025-01-01T10:00:00Z".into());
    run_git_raw(Some(&repo), &["commit", "-m", "R"], Some(&env), None)
        .await
        .unwrap();

    // merged_branch: B1 at Jan 2
    create_branch(&repo, "merged_branch", None, true, None)
        .await
        .unwrap();
    std::fs::write(repo.join("b1.txt"), "b1\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    env.insert("GIT_AUTHOR_DATE".into(), "2025-01-02T10:00:00Z".into());
    env.insert("GIT_COMMITTER_DATE".into(), "2025-01-02T10:00:00Z".into());
    run_git_raw(Some(&repo), &["commit", "-m", "B1"], Some(&env), None)
        .await
        .unwrap();

    // Back to main: M1 at Jan 3
    checkout_branch(&repo, "main", None, None).await.unwrap();
    std::fs::write(repo.join("m1.txt"), "m1\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    env.insert("GIT_AUTHOR_DATE".into(), "2025-01-03T10:00:00Z".into());
    env.insert("GIT_COMMITTER_DATE".into(), "2025-01-03T10:00:00Z".into());
    run_git_raw(Some(&repo), &["commit", "-m", "M1"], Some(&env), None)
        .await
        .unwrap();

    // Merge merged_branch into main at Jan 4
    env.insert("GIT_AUTHOR_DATE".into(), "2025-01-04T10:00:00Z".into());
    env.insert("GIT_COMMITTER_DATE".into(), "2025-01-04T10:00:00Z".into());
    run_git_raw(
        Some(&repo),
        &["merge", "--no-ff", "--no-edit", "merged_branch"],
        Some(&env),
        None,
    )
    .await
    .unwrap();

    // Branch other from initial R (main~2): O1 at Jan 5 (newer than Merge on main!)
    create_branch(&repo, "other", Some("main~2"), true, None)
        .await
        .unwrap();
    std::fs::write(repo.join("o1.txt"), "o1\n").unwrap();
    stage(&repo, None, true, None).await.unwrap();
    env.insert("GIT_AUTHOR_DATE".into(), "2025-01-05T10:00:00Z".into());
    env.insert("GIT_COMMITTER_DATE".into(), "2025-01-05T10:00:00Z".into());
    run_git_raw(Some(&repo), &["commit", "-m", "O1"], Some(&env), None)
        .await
        .unwrap();

    let graph = get_graph(&repo, 50, 0, None, None).await.unwrap();
    let summaries: Vec<&str> = graph.nodes.iter().map(|n| n.summary.as_str()).collect();
    assert_eq!(summaries[0], "O1");
    assert!(summaries[1].starts_with("Merge branch 'merged_branch'"));
    assert_eq!(summaries[2], "M1");
    assert_eq!(summaries[3], "B1");
    assert_eq!(summaries[4], "R");

    let snap = get_repo_snapshot(&repo, 50, 0, None, None, false)
        .await
        .unwrap();
    let snap_summaries: Vec<&str> = snap.graph.nodes.iter().map(|n| n.summary.as_str()).collect();
    assert_eq!(snap_summaries, summaries);
}
