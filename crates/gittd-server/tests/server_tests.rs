use std::process::Command;

use axum::body::{to_bytes, Body};
use axum::http::{header, Method, Request, StatusCode};
use gittd_server::{build_router, generate_session_token, AppState, ServerMode};
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

async fn setup_test_app() -> (axum::Router, String, TempDir) {
    let tmp = TempDir::new().expect("create temp dir");
    let token = generate_session_token();
    let state = AppState::new(ServerMode::Web, tmp.path().join("data"), token.clone()).await;
    let app = build_router(state);
    (app, token, tmp)
}

async fn read_json(resp: axum::response::Response) -> Value {
    let bytes = to_bytes(resp.into_body(), 1024 * 1024)
        .await
        .expect("read body");
    serde_json::from_slice(&bytes).expect("parse json")
}

#[tokio::test]
async fn security_headers_auth_and_origin_host_guards() {
    let (app, token, _tmp) = setup_test_app().await;

    // 1. Health endpoint works without bearer token and carries security headers
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/health")
                .header(header::HOST, "127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    assert_eq!(resp.headers().get("x-frame-options").unwrap(), "DENY");
    assert_eq!(resp.headers().get("referrer-policy").unwrap(), "no-referrer");
    assert!(resp.headers().get("content-security-policy").is_some());
    let health = read_json(resp).await;
    assert_eq!(health["status"], "ok");
    assert_eq!(health["mode"], "web");

    // 2. Unauthenticated protected route -> 401
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/repos")
                .header(header::HOST, "127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // 3. Non-loopback Host header (DNS-rebinding) -> 403
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/repos")
                .header(header::HOST, "evil.example:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // 4. Cross-origin Origin header -> 403
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/security/vault/lock")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::ORIGIN, "https://evil.example")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // 5. Embedded SPA index.html served cleanly
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/")
                .header(header::HOST, "127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
}

#[tokio::test]
async fn end_to_end_git_secret_guard_vault_and_audit() {
    let (app, token, tmp) = setup_test_app().await;
    let repo_dir = tmp.path().join("sample-repo");
    let repo_str = repo_dir.to_string_lossy().into_owned();

    // Init repo via API
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/init")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": repo_str, "default_branch": "main" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // Configure local git user for commits
    Command::new("git")
        .args(["config", "user.name", "Git TD Test"])
        .current_dir(&repo_dir)
        .output()
        .unwrap();
    Command::new("git")
        .args(["config", "user.email", "test@gittd.local"])
        .current_dir(&repo_dir)
        .output()
        .unwrap();

    // Write clean file, stage, commit
    std::fs::write(repo_dir.join("README.md"), "# Sample\n").unwrap();

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/stage")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "repo": repo_str, "all": true }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/commit")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "repo": repo_str, "summary": "feat: initial commit" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let commit_json = read_json(resp).await;
    assert!(commit_json["sha"].as_str().unwrap().len() >= 7);

    // Stage a secret token and confirm Pre-Commit Secret Guard blocks with 409
    let fake_token = concat!("ghp_", "TestSecret1234567890", "abcdefghijklmnop");
    std::fs::write(
        repo_dir.join("secrets.env"),
        format!("GITHUB_TOKEN={fake_token}\n"),
    )
    .unwrap();

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/stage")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "repo": repo_str, "paths": ["secrets.env"] }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/commit")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "repo": repo_str, "summary": "chore: add env" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let blocked_json = read_json(resp).await;
    let warnings = blocked_json["secret_warnings"].as_array().unwrap();
    assert!(!warnings.is_empty());
    assert!(!warnings[0]["preview"].as_str().unwrap().contains(fake_token));

    // Check graph endpoint returns DTO shape
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/git/graph?repo={}",
                    repo_str.replace('\\', "%5C").replace(':', "%3A")
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let graph = read_json(resp).await;
    assert_eq!(graph["nodes"].as_array().unwrap().len(), 1);
    assert_eq!(graph["nodes"][0]["refs"][0]["kind"], "local");

    // Vault init, lock, unlock & audit chain check
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/security/vault/init")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "master_password": "CorrectHorseBatteryStaple!99", "use_os_keyring": false }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let vault_st = read_json(resp).await;
    assert_eq!(vault_st["vault_initialized"], true);
    assert_eq!(vault_st["vault_unlocked"], true);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/security/audit?limit=50")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let audit = read_json(resp).await;
    assert_eq!(audit["chain_valid"], true);
    assert!(!audit["entries"].as_array().unwrap().is_empty());
}

fn run_git_ok(dir: &std::path::Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("spawn git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

#[tokio::test]
async fn push_rejected_behind_and_pull_then_push_with_bare_remote() {
    let (app, token, tmp) = setup_test_app().await;
    let bare_dir = tmp.path().join("remote.git");
    let clone_a = tmp.path().join("clone-a");
    let clone_b = tmp.path().join("clone-b");
    std::fs::create_dir_all(&bare_dir).unwrap();

    run_git_ok(&bare_dir, &["init", "--bare", "-b", "main"]);
    let bare_str = bare_dir.to_string_lossy().into_owned();

    run_git_ok(tmp.path(), &["clone", &bare_str, "clone-a"]);
    run_git_ok(&clone_a, &["config", "user.name", "Clone A"]);
    run_git_ok(&clone_a, &["config", "user.email", "a@gittd.local"]);
    std::fs::write(clone_a.join("README.md"), "# Git TD\n").unwrap();
    run_git_ok(&clone_a, &["add", "."]);
    run_git_ok(&clone_a, &["commit", "-m", "chore: root commit"]);
    run_git_ok(&clone_a, &["branch", "-M", "main"]);
    run_git_ok(&clone_a, &["push", "-u", "origin", "main"]);

    run_git_ok(tmp.path(), &["clone", &bare_str, "clone-b"]);
    run_git_ok(&clone_b, &["config", "user.name", "Clone B"]);
    run_git_ok(&clone_b, &["config", "user.email", "b@gittd.local"]);

    // Clone A pushes ahead
    std::fs::write(clone_a.join("from-a.txt"), "hello from A\n").unwrap();
    run_git_ok(&clone_a, &["add", "."]);
    run_git_ok(&clone_a, &["commit", "-m", "feat: commit from A"]);
    run_git_ok(&clone_a, &["push", "origin", "main"]);

    // Clone B commits locally without pulling first
    std::fs::write(clone_b.join("from-b.txt"), "hello from B\n").unwrap();
    run_git_ok(&clone_b, &["add", "."]);
    run_git_ok(&clone_b, &["commit", "-m", "feat: commit from B"]);

    let clone_b_str = clone_b.to_string_lossy().into_owned();
    let clone_a_str = clone_a.to_string_lossy().into_owned();

    // 1. Push from Clone B -> 409 push_rejected_behind
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/remote/push")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "repo": clone_b_str, "remote": "origin", "branch": "main" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let rej = read_json(resp).await;
    assert_eq!(rej["code"], "push_rejected_behind");
    assert_eq!(rej["push_rejected"]["local_ref"], "refs/heads/main");
    assert_eq!(rej["push_rejected"]["remote_ref"], "refs/remotes/origin/main");
    assert_eq!(rej["push_rejected"]["behind"], 1);
    assert_eq!(rej["push_rejected"]["ahead"], 1);
    assert_eq!(rej["push_rejected"]["can_fast_forward"], false);

    // 2. Pull (rebase) & Push from Clone B -> 200 OK, pushed == true
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/remote/pull-and-push")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": clone_b_str,
                        "remote": "origin",
                        "branch": "main",
                        "mode": "rebase"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let pap = read_json(resp).await;
    assert_eq!(pap["ok"], true);
    assert_eq!(pap["pushed"], true);
    assert_eq!(pap["updated"], true);

    // 3. Fast-forward pull on Clone A -> 200 OK, fast_forwarded == true
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/remote/pull")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": clone_a_str,
                        "remote": "origin",
                        "branch": "main",
                        "mode": "fast_forward_if_possible"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let pull_res = read_json(resp).await;
    assert_eq!(pull_res["ok"], true);
    assert_eq!(pull_res["fast_forwarded"], true);
    assert_eq!(pull_res["updated"], true);
}

#[tokio::test]
async fn browse_drives_close_repo_and_updater_guards() {
    let (app, token, tmp) = setup_test_app().await;
    let repo_dir = tmp.path().join("browse-repo");
    let repo_str = gittd_core::clean_display_path(&repo_dir);

    // 1. Health version check
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/health")
                .header(header::HOST, "127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let health = read_json(resp).await;
    assert_eq!(health["version"], env!("CARGO_PKG_VERSION"));

    // 2. Init & open repo, then verify browse returns clean non-UNC paths, drives, and is_current_git_repo
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/init")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": repo_str, "default_branch": "main" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let repos_after_init = read_json(resp).await;
    let opened_path = repos_after_init["active_path"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(!opened_path.starts_with(r"\\?\"));

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/browse")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "path": opened_path }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let browse = read_json(resp).await;
    assert!(!browse["current"].as_str().unwrap().starts_with(r"\\?\"));
    assert_eq!(browse["is_current_git_repo"], true);
    assert!(!browse["drives"].as_array().unwrap().is_empty());

    // 3. Close repo tab cleanly
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/close")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "path": opened_path }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let repos_after_close = read_json(resp).await;
    assert!(repos_after_close["recent"].as_array().unwrap().is_empty());
    assert!(repos_after_close["active_path"].is_null());

    // 4. Update apply strictly rejects untrusted URLs
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/update/apply")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "asset_url": "https://evil.example/Git-TD-v0.2.0-windows-x64.exe",
                        "asset_name": "Git-TD-v0.2.0-windows-x64.exe"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn repo_alias_restore_file_compare_and_file_history() {
    let (app, token, tmp) = setup_test_app().await;
    let repo_dir = tmp.path().join("pro-repo");
    let repo_str = gittd_core::clean_display_path(&repo_dir);

    // Init repo
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/init")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": repo_str, "default_branch": "main" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let opened = read_json(resp).await;
    let canonical_repo = opened["active_path"].as_str().unwrap().to_string();

    run_git_ok(&repo_dir, &["config", "user.name", "Git TD Pro"]);
    run_git_ok(&repo_dir, &["config", "user.email", "pro@gittd.local"]);

    std::fs::write(repo_dir.join("notes.txt"), "v1 line\n").unwrap();
    run_git_ok(&repo_dir, &["add", "."]);
    run_git_ok(&repo_dir, &["commit", "-m", "docs: add notes v1"]);
    let sha1 = String::from_utf8(
        Command::new("git")
            .args(["rev-parse", "HEAD"])
            .current_dir(&repo_dir)
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_string();

    std::fs::write(repo_dir.join("notes.txt"), "v2 line\nsecond line\n").unwrap();
    run_git_ok(&repo_dir, &["add", "."]);
    run_git_ok(&repo_dir, &["commit", "-m", "docs: update notes v2"]);
    let sha2 = String::from_utf8(
        Command::new("git")
            .args(["rev-parse", "HEAD"])
            .current_dir(&repo_dir)
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap()
    .trim()
    .to_string();

    // 1. Set, persist, and clear repo alias + color
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/alias")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "path": canonical_repo,
                        "alias": "Git TD Studio",
                        "color": "#38bdf8"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let aliased = read_json(resp).await;
    assert_eq!(aliased["recent"][0]["alias"], "Git TD Studio");
    assert_eq!(aliased["recent"][0]["color"], "#38bdf8");

    // Re-open preserves alias/color
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/open")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "path": canonical_repo }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let reopened = read_json(resp).await;
    assert_eq!(reopened["recent"][0]["alias"], "Git TD Studio");
    assert_eq!(reopened["recent"][0]["color"], "#38bdf8");

    // Clear alias/color
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/alias")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": canonical_repo, "alias": "", "color": null }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let cleared = read_json(resp).await;
    assert!(cleared["recent"][0]["alias"].is_null());

    // 2. Compare revisions sha1..sha2
    let enc_repo: String = url::form_urlencoded::byte_serialize(canonical_repo.as_bytes()).collect();
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/git/compare?repo={enc_repo}&base={sha1}&head={sha2}"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let cmp = read_json(resp).await;
    assert_eq!(cmp["files"].as_array().unwrap().len(), 1);
    assert_eq!(cmp["files"][0]["path"], "notes.txt");
    assert!(cmp["total_additions"].as_u64().unwrap() >= 2);

    // 3. File history for notes.txt
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/git/file-history?repo={enc_repo}&path=notes.txt&limit=50"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let hist = read_json(resp).await;
    assert_eq!(hist["path"], "notes.txt");
    assert_eq!(hist["commits"].as_array().unwrap().len(), 2);

    // 4. Restore file from sha1 & verify traversal rejection
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/file/restore")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "repo": canonical_repo, "sha": sha1, "path": "notes.txt" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        std::fs::read_to_string(repo_dir.join("notes.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "v1 line\n"
    );

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/file/restore")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "repo": canonical_repo, "sha": sha1, "path": "../outside.txt" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn repos_reorder_git_config_and_desktop_only_updater() {
    let (app, token, tmp) = setup_test_app().await;
    let repo_1 = tmp.path().join("tab-one");
    let repo_2 = tmp.path().join("tab-two");
    let repo_1_str = gittd_core::clean_display_path(&repo_1);
    let repo_2_str = gittd_core::clean_display_path(&repo_2);

    for p in [&repo_1_str, &repo_2_str] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/repos/init")
                    .header(header::HOST, "127.0.0.1:3141")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "path": p }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    let canon_1 = gittd_core::clean_display_path(&std::fs::canonicalize(&repo_1).unwrap());
    let canon_2 = gittd_core::clean_display_path(&std::fs::canonicalize(&repo_2).unwrap());

    // Initially recent appends in open order [canon_1, canon_2]; reorder to [canon_2, canon_1]
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/repos")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let initial_repos = read_json(resp).await;
    let initial_paths: Vec<&str> = initial_repos["recent"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["path"].as_str().unwrap())
        .collect();
    assert_eq!(initial_paths, vec![canon_1.as_str(), canon_2.as_str()]);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/reorder")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "paths": [canon_2, canon_1] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let reordered = read_json(resp).await;
    let paths: Vec<&str> = reordered["recent"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, vec![canon_2.as_str(), canon_1.as_str()]);

    // Re-opening canon_1 (switching active tab) MUST keep custom order [canon_2, canon_1]
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/open")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "path": canon_1 }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let after_open = read_json(resp).await;
    let after_open_paths: Vec<&str> = after_open["recent"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["path"].as_str().unwrap())
        .collect();
    assert_eq!(after_open_paths, vec![canon_2.as_str(), canon_1.as_str()]);
    assert_eq!(after_open["active_path"], canon_1);

    // POST /api/v1/git/config (local scope set, read back, unset)
    for (k, v) in [("user.name", "Ada Lovelace"), ("user.email", "ada@example.com")] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/git/config")
                    .header(header::HOST, "127.0.0.1:3141")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "repo": canon_1,
                            "scope": "local",
                            "key": k,
                            "value": v
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    let enc_repo = canon_1
        .replace('%', "%25")
        .replace(' ', "%20")
        .replace(':', "%3A")
        .replace('\\', "%5C")
        .replace('/', "%2F");
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/git/config?repo={enc_repo}&scope=local"))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let cfg = read_json(resp).await;
    assert_eq!(cfg["scope"], "local");
    assert_eq!(cfg["user_name"], "Ada Lovelace");
    assert_eq!(cfg["user_email"], "ada@example.com");

    // Unset user.name with empty value
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/config")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": canon_1,
                        "scope": "local",
                        "key": "user.name",
                        "value": ""
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let unset_cfg = read_json(resp).await;
    assert!(unset_cfg["user_name"].is_null());

    // Dangerous key rejected with 400
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/config")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": canon_1,
                        "scope": "local",
                        "key": "core.sshCommand",
                        "value": "calc.exe"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // Updater must NEVER fall back to web zip or portable exe assets
    let web_only_assets = vec![gittd_server::updater::GhAsset {
        name: "gittd-web-v0.5.17.zip".to_string(),
        browser_download_url: "https://github.com/DuyDev1205/GitTD/releases/download/v0.5.17/gittd-web-v0.5.17.zip".to_string(),
        size: 123_456,
    }];
    assert!(gittd_server::updater::pick_platform_asset(&web_only_assets, "windows").0.is_none());
    assert!(gittd_server::updater::pick_platform_asset(&web_only_assets, "macos").0.is_none());
    assert!(gittd_server::updater::pick_platform_asset(&web_only_assets, "linux").0.is_none());

    let portable_only_assets = vec![gittd_server::updater::GhAsset {
        name: "Git-TD-v0.5.17-windows-x64.exe".to_string(),
        browser_download_url: "https://github.com/DuyDev1205/GitTD/releases/download/v0.5.17/Git-TD-v0.5.17-windows-x64.exe".to_string(),
        size: 14_000_000,
    }];
    assert!(gittd_server::updater::pick_platform_asset(&portable_only_assets, "windows").0.is_none());

    // Update apply must strictly reject portable .exe payloads even from the official GitHub URL
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/update/apply")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "asset_url": "https://github.com/DuyDev1205/GitTD/releases/download/v0.5.16/Git-TD-v0.5.16-windows-x64.exe",
                        "asset_name": "Git-TD-v0.5.16-windows-x64.exe"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn ui_prefs_get_merge_and_disk_persistence() {
    let (app, token, tmp) = setup_test_app().await;

    // 1. Initial GET returns {}
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/ui/prefs")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let initial = read_json(resp).await;
    assert_eq!(initial, json!({}));

    // 2. Partial POST #1: diffLayout = "split"
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/ui/prefs")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "diffLayout": "split" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let merged_1 = read_json(resp).await;
    assert_eq!(merged_1["diffLayout"], "split");

    // 3. Partial POST #2: shallow merges inspectorFileView = "tree" while preserving diffLayout
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/ui/prefs")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "inspectorFileView": "tree" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let merged_2 = read_json(resp).await;
    assert_eq!(merged_2["diffLayout"], "split");
    assert_eq!(merged_2["inspectorFileView"], "tree");

    // 4. Reject non-object & > 64KB payloads
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/ui/prefs")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("[1,2,3]"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    let oversized = json!({ "big": "a".repeat(66 * 1024) }).to_string();
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/ui/prefs")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(oversized))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // 5. Simulate restart by building a brand-new AppState from the same data_dir
    let token2 = gittd_server::generate_session_token();
    let state2 =
        gittd_server::AppState::new(gittd_server::ServerMode::Desktop, tmp.path().join("data"), token2.clone())
            .await;
    let app2 = gittd_server::build_router(state2);
    let resp = app2
        .oneshot(
            Request::builder()
                .uri("/api/v1/ui/prefs")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token2}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let reloaded = read_json(resp).await;
    assert_eq!(reloaded["diffLayout"], "split");
    assert_eq!(reloaded["inspectorFileView"], "tree");
}

#[tokio::test]
async fn open_url_guards_and_provider_host_status_detection() {
    let (app, token, tmp) = setup_test_app().await;

    // 1. /api/v1/system/open-url rejects non-https and dangerous URLs
    for bad in [
        "http://gitlab.com",
        "file:///C:/Windows/System32/calc.exe",
        "javascript:alert(1)",
        "https://gitlab.com/\rcalc",
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/system/open-url")
                    .header(header::HOST, "127.0.0.1:47831")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "url": bad }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "failed to reject {bad}");
    }

    // 2. Initialize a temp repo with a gitlab.com remote and verify host-status detection
    let repo_dir = tmp.path().join("gitlab-repo");
    let repo_str = gittd_core::clean_display_path(&repo_dir);
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/init")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "path": repo_str }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/git/remote/add")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": repo_str,
                        "name": "origin",
                        "url": "https://gitlab.com/team/apiapp.git"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let enc_repo = repo_str
        .replace('%', "%25")
        .replace(' ', "%20")
        .replace(':', "%3A")
        .replace('\\', "%5C")
        .replace('/', "%2F");
    let resp = app
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/providers/host-status?repo={enc_repo}"))
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let hs = read_json(resp).await;
    let hosts = hs["active_repo_hosts"].as_array().unwrap();
    assert_eq!(hosts.len(), 1);
    assert_eq!(hosts[0]["host"], "gitlab.com");
    assert_eq!(hosts[0]["provider"], "gitlab");
    assert_eq!(hosts[0]["remote_name"], "origin");
    assert!(hs["cli_available"]["git_credential"].is_boolean());
    assert!(hs["cli_available"]["gh"].is_boolean());
    assert!(hs["cli_available"]["glab"].is_boolean());
}

#[tokio::test]
async fn oauth_callback_and_browser_login_session_guards() {
    let tmp = TempDir::new().expect("create temp dir");
    let token = generate_session_token();
    let state = AppState::new(ServerMode::Desktop, tmp.path().join("data"), token.clone()).await;

    // Seed a pending OAuth session to test status polling and cancellation
    state.oauth_sessions.lock().await.insert(
        "sess-123".to_string(),
        gittd_server::state::OAuthSessionRecord {
            session_id: "sess-123".to_string(),
            kind: gittd_providers::ProviderKind::GitLab,
            status: "pending".to_string(),
            mode: "gcm_browser".to_string(),
            message: "Waiting for browser...".to_string(),
            authorize_url: None,
            account: None,
            error: None,
            abort_handle: None,
        },
    );
    let app = build_router(state);

    // 1. /oauth/callback without Bearer header succeeds reaching handler, rejects invalid state with 400 HTML
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/oauth/callback?state=invalid-state&code=abc")
                .header(header::HOST, "127.0.0.1:47831")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let html = String::from_utf8(
        to_bytes(resp.into_body(), 64 * 1024).await.unwrap().to_vec(),
    )
    .unwrap();
    assert!(html.contains("Invalid or Expired OAuth State"));

    // 2. Nonexistent OAuth session status & cancel -> 404
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/providers/oauth/status/does-not-exist")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/providers/oauth/cancel/does-not-exist")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    // 3. Seeded session status -> pending, then cancel -> cancelled
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/providers/oauth/status/sess-123")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let st = read_json(resp).await;
    assert_eq!(st["status"], "pending");
    assert_eq!(st["mode"], "gcm_browser");

    let resp = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/providers/oauth/cancel/sess-123")
                .header(header::HOST, "127.0.0.1:47831")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let cancelled = read_json(resp).await;
    assert_eq!(cancelled["status"], "cancelled");
}

#[tokio::test]
async fn os_store_persists_provider_token_across_server_restart_without_vault() {
    let tmp = TempDir::new().unwrap();
    let data_dir = tmp.path().to_path_buf();

    let state1 = AppState::new(
        ServerMode::Web,
        data_dir.clone(),
        "test-session-token-1".to_string(),
    )
    .await;
    {
        let mut accounts = state1.accounts.lock().await;
        accounts.push(gittd_server::state::StoredAccount {
            metadata: gittd_providers::ProviderAccount {
                id: "gitlab:gitlab.com:oauth2".to_string(),
                provider: gittd_providers::ProviderKind::GitLab,
                base_url: "https://gitlab.com".to_string(),
                username: "oauth2".to_string(),
                display_name: None,
                avatar_url: None,
                email: None,
                scopes: vec!["write_repository".to_string()],
                auth_method: "oauth".to_string(),
            },
            label: "GitLab · gitlab.com".to_string(),
            host: "gitlab.com".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            token: gittd_providers::SecretToken::new("glpat-dpapi-persisted-secret"),
            username_for_git: "oauth2".to_string(),
            oauth_client_id: None,
            oauth_redirect_uri: None,
        });
    }
    state1.persist_accounts().await;
    state1.save_token_to_os_store("gitlab:gitlab.com:oauth2", "glpat-dpapi-persisted-secret");
    drop(state1);

    // Simulate full app restart with locked Vault
    let state2 = AppState::new(ServerMode::Web, data_dir, "test-session-token-2".to_string()).await;
    assert_eq!(state2.accounts.lock().await.len(), 1);
    let creds = state2
        .resolve_askpass_credentials(Some("gitlab:gitlab.com:oauth2"), None)
        .await;
    #[cfg(any(windows, target_os = "macos"))]
    {
        assert_eq!(
            creds,
            Some((
                "oauth2".to_string(),
                "glpat-dpapi-persisted-secret".to_string()
            ))
        );
        let by_url = state2
            .resolve_askpass_credentials(None, Some("https://gitlab.com/team/repo.git"))
            .await;
        assert_eq!(
            by_url,
            Some((
                "oauth2".to_string(),
                "glpat-dpapi-persisted-secret".to_string()
            ))
        );
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        assert_eq!(creds, None);
    }

    state2.delete_token_from_os_store("gitlab:gitlab.com:oauth2");
}

#[tokio::test]
async fn snapshot_endpoint_returns_graph_refs_and_optional_status() {
    let (app, token, tmp) = setup_test_app().await;
    let repo_dir = tmp.path().join("snapshot-repo");
    let repo_str = repo_dir.to_string_lossy().into_owned();

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/init")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "path": repo_str, "default_branch": "main" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // Seed initial commit + untracked file
    std::fs::write(repo_dir.join("README.md"), "# Snapshot\n").unwrap();
    for args in [
        vec!["config", "user.name", "GitTD Tester"],
        vec!["config", "user.email", "tester@gittd.local"],
        vec!["add", "README.md"],
        vec!["commit", "-m", "initial commit"],
    ] {
        let out = std::process::Command::new("git")
            .current_dir(&repo_dir)
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "git failed: {}", String::from_utf8_lossy(&out.stderr));
    }
    std::fs::write(repo_dir.join("notes.txt"), "untracked").unwrap();

    let enc_repo: String = url::form_urlencoded::byte_serialize(repo_str.as_bytes()).collect();

    // 1. include_status=true returns graph, refs, and populated status
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/git/snapshot?repo={enc_repo}&include_status=true"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let snap_with_status = read_json(resp).await;
    assert_eq!(snap_with_status["graph"]["nodes"].as_array().unwrap().len(), 1);
    assert!(snap_with_status["refs"]["local_branches"]
        .as_array()
        .unwrap()
        .iter()
        .any(|b| b["name"] == "main" && b["is_head"] == true));
    assert_eq!(snap_with_status["status"]["branch"], "main");
    let expected_head_oid = snap_with_status["graph"]["nodes"][0]["sha"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(!expected_head_oid.is_empty());
    assert_eq!(snap_with_status["status"]["head_oid"], expected_head_oid);
    assert!(snap_with_status["status"]["untracked"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["path"] == "notes.txt"));

    // 1b. GET /api/v1/git/status returns non-empty head_oid matching HEAD SHA
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/git/status?repo={enc_repo}"))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let direct_status = read_json(resp).await;
    assert_eq!(direct_status["head_oid"], expected_head_oid);

    // 2. include_status=false omits status while preserving graph & refs
    let resp = app
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/git/snapshot?repo={enc_repo}&include_status=false"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let snap_no_status = read_json(resp).await;
    assert_eq!(snap_no_status["graph"]["nodes"].as_array().unwrap().len(), 1);
    assert!(!snap_no_status["refs"]["local_branches"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(snap_no_status.get("status").is_none());
}

#[tokio::test]
async fn open_terminal_requires_auth_and_validates_dir_and_shell() {
    let (app, token, tmp) = setup_test_app().await;
    let file_path = tmp.path().join("plain-file.txt");
    std::fs::write(&file_path, "not a directory").unwrap();
    let missing_path = tmp.path().join("does-not-exist");

    // 1. Requires bearer token
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/system/open-terminal")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": tmp.path().to_string_lossy() }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // 2. Rejects non-existent path (400)
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/system/open-terminal")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": missing_path.to_string_lossy(), "shell": "auto" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // 3. Rejects file path (non-directory) (400)
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/system/open-terminal")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": file_path.to_string_lossy(), "shell": "auto" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // 4. Rejects unknown shell string (400)
    let resp = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/system/open-terminal")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": tmp.path().to_string_lossy(), "shell": "bash;rm -rf /" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn integrated_terminal_sessions_and_ws_security_guards() {
    let (app, token, tmp) = setup_test_app().await;
    let work_dir = tmp.path().join("pty-work");
    std::fs::create_dir_all(&work_dir).unwrap();
    let missing_dir = tmp.path().join("missing-dir");

    #[cfg(windows)]
    let test_shell = "cmd";
    #[cfg(unix)]
    let test_shell = "sh";

    // 1. Unauthenticated POST /api/v1/terminal/sessions -> 401
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/terminal/sessions")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": work_dir.to_string_lossy(), "shell": test_shell }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // 2. Invalid dir / invalid shell -> 400
    for payload in [
        json!({ "path": missing_dir.to_string_lossy(), "shell": test_shell }),
        json!({ "path": work_dir.to_string_lossy(), "shell": "explorer" }),
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/terminal/sessions")
                    .header(header::HOST, "127.0.0.1:3141")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    // 3. Valid POST -> 200 creates live PTY + single-use ticket
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/terminal/sessions")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "path": work_dir.to_string_lossy(),
                        "shell": test_shell,
                        "cols": 100,
                        "rows": 28
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let created = read_json(resp).await;
    let session_id = created["session_id"].as_str().unwrap().to_string();
    let ticket = created["ticket"].as_str().unwrap().to_string();
    assert!(!session_id.is_empty());
    assert_eq!(ticket.len(), 64);

    // 4. GET /api/v1/terminal/ws with evil Origin -> 403
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/terminal/ws?session_id={session_id}&ticket={ticket}"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::ORIGIN, "https://evil.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    // 5. GET /api/v1/terminal/ws with missing or invalid ticket -> 401
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/terminal/ws?session_id={session_id}&ticket=wrong-ticket"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::ORIGIN, "http://127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // 5b. POST /api/v1/terminal/sessions/:id/ticket requires Bearer auth -> 401
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/terminal/sessions/{session_id}/ticket"))
                .header(header::HOST, "127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // 5c. POST /api/v1/terminal/sessions/nonexistent/ticket -> 404
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/terminal/sessions/nonexistent-session/ticket")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    // 5d. POST /api/v1/terminal/sessions/:id/ticket -> 200 fresh single-use ticket
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/terminal/sessions/{session_id}/ticket"))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let reissued = read_json(resp).await;
    assert_eq!(reissued["session_id"], session_id);
    assert_eq!(reissued["exited"], false);
    assert!(reissued["exit_code"].is_null());
    let fresh_ticket = reissued["ticket"].as_str().unwrap().to_string();
    assert_eq!(fresh_ticket.len(), 64);
    assert_ne!(fresh_ticket, ticket);

    // Consuming fresh ticket reaches WS upgrade check once (400 missing upgrade header),
    // and fails ticket validation on second attempt (401).
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/terminal/ws?session_id={session_id}&ticket={fresh_ticket}&replay=0"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::ORIGIN, "http://127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/v1/terminal/ws?session_id={session_id}&ticket={fresh_ticket}&replay=0"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::ORIGIN, "http://127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // 6. DELETE /api/v1/terminal/sessions/:id cleans up PTY session
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!("/api/v1/terminal/sessions/{session_id}"))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let deleted = read_json(resp).await;
    assert_eq!(deleted["ok"], true);
}

#[tokio::test]
async fn changelog_provider_config_generate_export_and_commit_message() {
    let (app, token, tmp) = setup_test_app().await;
    let repo_dir = tmp.path().join("fairvalue-webapp");
    let repo_str = repo_dir.to_string_lossy().into_owned();

    // Initialize repository
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/repos/init")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "path": repo_str, "default_branch": "main" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // 1. Provider endpoint requires Bearer auth and never returns raw key
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/changelog/provider")
                .header(header::HOST, "127.0.0.1:3141")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    let fake_gemini_key = concat!("AIza", "SyTestSecretKeyValue", "1234567890XYZ");
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/changelog/provider")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "enabled": true,
                        "model": "gemini-2.5-flash",
                        "api_key": fake_gemini_key
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let saved_provider = read_json(resp).await;
    assert_eq!(saved_provider["model"], "gemini-2.5-flash");
    assert!(!saved_provider.to_string().contains(fake_gemini_key));
    #[cfg(windows)]
    {
        assert_eq!(saved_provider["has_api_key"], true);
        assert_eq!(saved_provider["masked_key"], "AIza…0XYZ");
    }

    // Clear key before offline tests
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/changelog/provider")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "clear_api_key": true }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let cleared_provider = read_json(resp).await;
    assert_eq!(cleared_provider["has_api_key"], false);

    // 2. Seed Fair Value CHANGELOG.md with multi-line <!-- ... --> comment + same-day heading
    let today = chrono::Utc::now().format("%Y.%m.%d").to_string();
    let webapp_dir = repo_dir.join("reactjs_webapp");
    let page_dir = webapp_dir.join("src").join("pages").join("hop-dong-ban-hang");
    std::fs::create_dir_all(&page_dir).unwrap();
    let initial_changelog = format!(
        "# Có gì mới\n\n<!--\n  Giữ nguyên comment hướng dẫn đầu file\n-->\n\n## {today} — Bản cập nhật sáng\n\n### Mới\n- **Tổng quan:** Thêm biểu đồ doanh thu.\n"
    );
    std::fs::write(webapp_dir.join("CHANGELOG.md"), &initial_changelog).unwrap();

    for args in [
        vec!["config", "user.name", "GitTD Tester"],
        vec!["config", "user.email", "tester@gittd.local"],
        vec!["add", "."],
        vec!["commit", "-m", "update"],
    ] {
        let out = std::process::Command::new("git")
            .current_dir(&repo_dir)
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success());
    }

    // Add real page change + injected secret with commit message literally "update"
    let leaked_pat = concat!("ghp_", "1234567890", "abcdefghijklmnopqrstuvwxyz");
    std::fs::write(
        page_dir.join("index.tsx"),
        format!("export function HopDongPage() {{ const k = \"{leaked_pat}\"; return k; }}\n"),
    )
    .unwrap();
    for args in [vec!["add", "."], vec!["commit", "-m", "update"]] {
        let out = std::process::Command::new("git")
            .current_dir(&repo_dir)
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success());
    }

    let enc_repo: String = url::form_urlencoded::byte_serialize(repo_str.as_bytes()).collect();

    // 3. Auto-detect target_file = reactjs_webapp/CHANGELOG.md
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/changelog/config?repo={enc_repo}"))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let cfg = read_json(resp).await;
    assert_eq!(cfg["target_file"], "reactjs_webapp/CHANGELOG.md");

    // 4. Generate offline changelog on commits with "update" message and verify secret redaction
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/changelog/generate")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": repo_str,
                        "scope": { "kind": "last_n_commits", "count": 1, "include_wip": false },
                        "preset": "fairvalue",
                        "language": "vi",
                        "engine": "offline",
                        "save_entry": true
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let generated = read_json(resp).await;
    assert_eq!(generated["engine_used"], "offline");
    assert!(generated["entry"]["redacted_secrets"].as_u64().unwrap() >= 1);
    assert!(!generated.to_string().contains(leaked_pat));
    let entry_id = generated["entry"]["id"].as_str().unwrap().to_string();

    // 5. Export & smart same-day merge preserves <!-- ... --> comment and old bullet; blocks traversal
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/changelog/export")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": repo_str,
                        "markdown": format!("## {today} — Hợp đồng bán hàng\n\n### Mới\n- **Hợp đồng bán hàng:** Thêm màn hình quản lý **hợp đồng** mới.\n"),
                        "merge_same_day": true,
                        "preset": "fairvalue",
                        "entry_id": entry_id,
                        "update_checkpoint": true,
                        "head_sha": generated["entry"]["head_sha"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let exported = read_json(resp).await;
    assert_eq!(exported["target_file"], "reactjs_webapp/CHANGELOG.md");
    assert_eq!(exported["merged_same_day"], true);
    let disk_md = std::fs::read_to_string(webapp_dir.join("CHANGELOG.md")).unwrap();
    assert!(disk_md.contains("Giữ nguyên comment hướng dẫn đầu file"));
    assert!(disk_md.contains("Thêm biểu đồ doanh thu."));
    assert!(disk_md.contains("Thêm màn hình quản lý **hợp đồng** mới."));

    // Path traversal blocked -> 400
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/changelog/export")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": repo_str,
                        "markdown": "## Test\n",
                        "target_file": "../../escape.md"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // 6. Entries list & delete
    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/v1/changelog/entries?repo={enc_repo}"))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let entries = read_json(resp).await;
    assert_eq!(entries.as_array().unwrap().len(), 1);
    assert_eq!(entries[0]["exported_to"], "reactjs_webapp/CHANGELOG.md");

    let resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::DELETE)
                .uri(format!(
                    "/api/v1/changelog/entries/{entry_id}?repo={enc_repo}"
                ))
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    // 7. Commit message suggestion from staged diff
    std::fs::write(
        page_dir.join("detail.tsx"),
        "export const Detail = () => <div>Detail</div>;\n",
    )
    .unwrap();
    let out = std::process::Command::new("git")
        .current_dir(&repo_dir)
        .args(["add", "."])
        .output()
        .unwrap();
    assert!(out.status.success());

    let resp = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/changelog/commit-message")
                .header(header::HOST, "127.0.0.1:3141")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "repo": repo_str,
                        "language": "vi",
                        "engine": "offline"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let suggested = read_json(resp).await;
    let summary = suggested["summary"].as_str().unwrap();
    assert!(!summary.is_empty() && summary.chars().count() <= 72);
    assert_eq!(suggested["engine_used"], "offline");
}
