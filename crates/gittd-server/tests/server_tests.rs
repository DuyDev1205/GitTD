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
    let fake_token = "ghp_TestSecret1234567890abcdefghijklmnop";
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
