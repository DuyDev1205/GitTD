use gittd_providers::bitbucket::{parse_bitbucket_pull_requests_json, parse_bitbucket_repos_json};
use gittd_providers::github::{
    parse_github_ci_json, parse_github_issues_json, parse_github_pull_requests_json,
    parse_github_repos_json,
};
use gittd_providers::gitlab::{
    parse_gitlab_issues_json, parse_gitlab_merge_requests_json, parse_gitlab_pipelines_json,
    parse_gitlab_projects_json,
};
use gittd_providers::{
    compute_pkce_s256_challenge, generate_pkce_pair, parse_remote_url, redact_error_text,
    validate_api_base_url, validate_remote_url, BitbucketClient, CreatePullRequest,
    DetectedProvider, DeviceCodePollResult, DeviceCodeStart, GitHubClient, GitLabAuthMode,
    GitLabClient, MergeMethod, PkceStart, PkceTokenResult, ProviderAccount, ProviderError,
    ProviderKind, RemoteScheme, SecretToken,
};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Clone)]
struct MockResponse {
    status: &'static str,
    headers: Vec<(&'static str, &'static str)>,
    body: String,
}

impl MockResponse {
    fn json(body: impl Into<String>) -> Self {
        Self {
            status: "200 OK",
            headers: vec![("Content-Type", "application/json")],
            body: body.into(),
        }
    }

    fn with_status(status: &'static str, body: impl Into<String>) -> Self {
        Self {
            status,
            headers: vec![("Content-Type", "application/json")],
            body: body.into(),
        }
    }
}

async fn spawn_mock_server(responses: Vec<MockResponse>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let queue = Arc::new(Mutex::new(VecDeque::from(responses)));
    let recorded = Arc::new(Mutex::new(Vec::new()));

    let queue_clone = queue.clone();
    let recorded_clone = recorded.clone();

    let handle = tokio::spawn(async move {
        loop {
            let next_resp = {
                let mut q = queue_clone.lock().unwrap();
                q.pop_front()
            };
            let Some(resp) = next_resp else {
                break;
            };
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = socket.read(&mut buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
            recorded_clone.lock().unwrap().push(req_text);

            let mut raw = format!(
                "HTTP/1.1 {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                resp.status,
                resp.body.len()
            );
            for (k, v) in resp.headers {
                raw.push_str(&format!("{k}: {v}\r\n"));
            }
            raw.push_str("\r\n");
            raw.push_str(&resp.body);
            socket.write_all(raw.as_bytes()).await.unwrap();
            let _ = socket.shutdown().await;
        }
        recorded_clone.lock().unwrap().clone()
    });

    (format!("http://127.0.0.1:{}", addr.port()), handle)
}

#[test]
fn test_pkce_s256_generation_and_rfc7636_vector() {
    // RFC 7636 Appendix B test vector
    let rfc_verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    let expected_challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    assert_eq!(compute_pkce_s256_challenge(rfc_verifier), expected_challenge);

    let (v1, c1) = generate_pkce_pair();
    let (v2, c2) = generate_pkce_pair();
    assert_ne!(v1, v2);
    assert_ne!(c1, c2);
    assert_eq!(v1.len(), 43);
    assert_eq!(c1.len(), 43);
    assert!(!v1.contains('='));
    assert!(!c1.contains('='));
    assert_eq!(compute_pkce_s256_challenge(&v1), c1);

    let gl = GitLabClient::with_base_url("https://gitlab.example.com", None).unwrap();
    let pkce = gl
        .start_pkce("app-client-123", "http://127.0.0.1:3141/callback", &["read_user", "api"])
        .unwrap();
    assert_eq!(pkce.code_challenge_method, "S256");
    assert_eq!(compute_pkce_s256_challenge(&pkce.code_verifier), pkce.code_challenge);
    assert!(pkce.authorize_url.starts_with("https://gitlab.example.com/oauth/authorize?"));
    assert!(pkce.authorize_url.contains("code_challenge_method=S256"));
    assert!(pkce.authorize_url.contains(&pkce.code_challenge));
    assert!(!pkce.authorize_url.contains(&pkce.code_verifier));
}

#[test]
fn test_remote_url_parsing_all_providers() {
    let gh_https = parse_remote_url("https://github.com/rust-lang/rust.git").unwrap();
    assert_eq!(gh_https.provider, DetectedProvider::GitHub);
    assert_eq!(gh_https.scheme, RemoteScheme::Https);
    assert_eq!(gh_https.host, "github.com");
    assert_eq!(gh_https.owner, "rust-lang");
    assert_eq!(gh_https.repo, "rust");

    let gh_ssh = parse_remote_url("git@github.com:octocat/Hello-World.git").unwrap();
    assert_eq!(gh_ssh.provider, DetectedProvider::GitHub);
    assert_eq!(gh_ssh.scheme, RemoteScheme::Ssh);
    assert_eq!(gh_ssh.owner, "octocat");
    assert_eq!(gh_ssh.repo, "Hello-World");

    let ghes = parse_remote_url("https://github.corp.example.com/platform/git-td").unwrap();
    assert_eq!(ghes.provider, DetectedProvider::GitHub);
    assert_eq!(ghes.host, "github.corp.example.com");
    assert_eq!(ghes.owner, "platform");
    assert_eq!(ghes.repo, "git-td");

    let gl_nested =
        parse_remote_url("https://gitlab.example.com/group/sub/team/repo.git").unwrap();
    assert_eq!(gl_nested.provider, DetectedProvider::GitLab);
    assert_eq!(gl_nested.scheme, RemoteScheme::Https);
    assert_eq!(gl_nested.host, "gitlab.example.com");
    assert_eq!(gl_nested.owner, "group/sub/team");
    assert_eq!(gl_nested.repo, "repo");
    assert_eq!(gl_nested.full_path, "group/sub/team/repo");

    let gl_ssh =
        parse_remote_url("ssh://git@gitlab.example.com:2222/group/sub/repo.git").unwrap();
    assert_eq!(gl_ssh.provider, DetectedProvider::GitLab);
    assert_eq!(gl_ssh.scheme, RemoteScheme::Ssh);
    assert_eq!(gl_ssh.port, Some(2222));
    assert_eq!(gl_ssh.owner, "group/sub");
    assert_eq!(gl_ssh.repo, "repo");

    let bb = parse_remote_url("git@bitbucket.org:myworkspace/service-api.git").unwrap();
    assert_eq!(bb.provider, DetectedProvider::Bitbucket);
    assert_eq!(bb.owner, "myworkspace");
    assert_eq!(bb.repo, "service-api");

    let generic = parse_remote_url("https://codeberg.org/forge/client.git").unwrap();
    assert_eq!(generic.provider, DetectedProvider::Generic);
    assert_eq!(generic.owner, "forge");
    assert_eq!(generic.repo, "client");
}

#[test]
fn test_ssrf_and_unsafe_url_rejection() {
    let blocked_urls = [
        "",
        "file:///etc/passwd",
        "file://C:/Windows/win.ini",
        "ftp://github.com/owner/repo.git",
        "javascript:alert(1)",
        "ext::sh -c id",
        "http://github.com/owner/repo.git",
        "http://gitlab.example.com/group/repo.git",
        "http://169.254.169.254/latest/meta-data/",
        "https://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1:8080/api",
        "https://127.0.0.1/owner/repo.git",
        "http://localhost:3141/api",
        "http://[::1]:8080/api",
        "https://0.0.0.0/owner/repo.git",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://user:secretpass@github.com/owner/repo.git",
        "https://ghp_supersecret123@github.com/owner/repo.git",
        "https://github.com/owner/repo.git\nX-Injected: 1",
        "https://github.com/owner/repo.git\0",
        "C:\\Users\\test\\repo",
        "https://github.com/owner/../etc/passwd",
    ];

    for raw in blocked_urls {
        assert!(
            validate_remote_url(raw).is_err(),
            "validate_remote_url unexpectedly allowed: {raw}"
        );
        assert!(
            parse_remote_url(raw).is_err(),
            "parse_remote_url unexpectedly allowed: {raw}"
        );
    }

    // Localhost HTTP allowed ONLY when explicitly enabled for test mocks
    assert!(validate_api_base_url("http://127.0.0.1:18080", false).is_err());
    assert!(validate_api_base_url("http://127.0.0.1:18080", true).is_ok());
    assert!(validate_api_base_url("http://localhost:8080", true).is_ok());
    // Remote HTTP remains blocked even when localhost HTTP is permitted
    assert!(validate_api_base_url("http://evil.example.com", true).is_err());
    assert!(validate_api_base_url("http://169.254.169.254", true).is_err());
}

#[test]
fn test_token_redaction_in_debug_display_and_errors() {
    let gh_secret = "ghp_TestSecretToken1234567890abcdef";
    let gl_secret = "glpat-SecretGitLabTokenXYZ987654";
    let bb_secret = "ATBB_SecretAppPassword99999";

    let sec = SecretToken::new(gh_secret);
    assert_eq!(format!("{sec:?}"), "[REDACTED]");
    assert_eq!(format!("{sec}"), "[REDACTED]");

    let account = ProviderAccount {
        id: "github:42".into(),
        provider: ProviderKind::GitHub,
        base_url: "https://api.github.com".into(),
        username: "octocat".into(),
        display_name: Some("The Octocat".into()),
        avatar_url: None,
        email: None,
        scopes: vec!["repo".into()],
        auth_method: "pat".into(),
    };
    let acc_dbg = format!("{account:?}");
    assert!(acc_dbg.contains("[REDACTED]"));
    assert!(acc_dbg.contains("octocat"));

    let gh_client = GitHubClient::new(Some(gh_secret.to_string())).unwrap();
    let gh_dbg = format!("{gh_client:?}");
    assert!(!gh_dbg.contains(gh_secret));
    assert!(gh_dbg.contains("[REDACTED]"));

    let gl_client = GitLabClient::new(Some(gl_secret.to_string())).unwrap();
    let gl_dbg = format!("{gl_client:?}");
    assert!(!gl_dbg.contains(gl_secret));
    assert!(gl_dbg.contains("[REDACTED]"));

    let bb_client = BitbucketClient::with_app_password("bbuser", bb_secret).unwrap();
    let bb_dbg = format!("{bb_client:?}");
    assert!(!bb_dbg.contains(bb_secret));
    assert!(bb_dbg.contains("[REDACTED]"));

    let dev_start = DeviceCodeStart {
        device_code: "secret_device_code_abc".into(),
        user_code: "ABCD-1234".into(),
        verification_uri: "https://github.com/login/device".into(),
        verification_uri_complete: None,
        expires_in: 900,
        interval: 5,
    };
    let dev_dbg = format!("{dev_start:?}");
    assert!(!dev_dbg.contains("secret_device_code_abc"));
    assert!(dev_dbg.contains("ABCD-1234"));

    let poll_auth = DeviceCodePollResult::Authorized {
        access_token: gh_secret.into(),
        token_type: "bearer".into(),
        scope: "repo".into(),
    };
    let poll_dbg = format!("{poll_auth:?}");
    assert!(!poll_dbg.contains(gh_secret));
    assert!(poll_dbg.contains("[REDACTED]"));

    let pkce = PkceStart {
        authorize_url: "https://gitlab.com/oauth/authorize".into(),
        code_verifier: "super_secret_verifier_value".into(),
        code_challenge: "challenge_val".into(),
        code_challenge_method: "S256".into(),
        state: "state_val".into(),
    };
    assert!(!format!("{pkce:?}").contains("super_secret_verifier_value"));

    let pkce_tok = PkceTokenResult {
        access_token: gl_secret.into(),
        refresh_token: Some("refresh_secret_123".into()),
        token_type: "Bearer".into(),
        scope: Some("api".into()),
        expires_in: Some(7200),
    };
    let pkce_tok_dbg = format!("{pkce_tok:?}");
    assert!(!pkce_tok_dbg.contains(gl_secret));
    assert!(!pkce_tok_dbg.contains("refresh_secret_123"));

    let redacted = redact_error_text(
        &format!("Bad token {gh_secret} and {gl_secret} and custom_secret"),
        &["custom_secret"],
    );
    assert!(!redacted.contains(gh_secret));
    assert!(!redacted.contains(gl_secret));
    assert!(!redacted.contains("custom_secret"));
}

#[test]
fn test_github_json_deserialization() {
    let repos_json = r#"[
        {
            "id": 101,
            "name": "GitTD",
            "full_name": "DuyDev1205/GitTD",
            "owner": { "login": "DuyDev1205", "avatar_url": "https://avatars.githubusercontent.com/u/1" },
            "description": "Fast Git client",
            "default_branch": "main",
            "clone_url": "https://github.com/DuyDev1205/GitTD.git",
            "ssh_url": "git@github.com:DuyDev1205/GitTD.git",
            "html_url": "https://github.com/DuyDev1205/GitTD",
            "private": false,
            "stargazers_count": 42,
            "forks_count": 7,
            "updated_at": "2026-12-05T10:00:00Z"
        }
    ]"#;
    let repos = parse_github_repos_json(repos_json).unwrap();
    assert_eq!(repos.len(), 1);
    assert_eq!(repos[0].provider, ProviderKind::GitHub);
    assert_eq!(repos[0].full_name, "DuyDev1205/GitTD");
    assert_eq!(repos[0].stars, 42);

    let prs_json = r#"[
        {
            "id": 9001,
            "number": 12,
            "title": "feat: swimlane commit graph",
            "body": "Adds Bezier lane layout",
            "state": "open",
            "user": { "login": "alice", "avatar_url": "https://avatars.githubusercontent.com/u/2" },
            "head": { "ref": "feat/graph", "sha": "abc123def" },
            "base": { "ref": "main", "sha": "000111222" },
            "html_url": "https://github.com/DuyDev1205/GitTD/pull/12",
            "draft": false,
            "mergeable": true,
            "merged_at": null,
            "created_at": "2026-12-04T09:00:00Z",
            "updated_at": "2026-12-05T09:00:00Z",
            "labels": [{ "name": "enhancement" }]
        }
    ]"#;
    let prs = parse_github_pull_requests_json(prs_json).unwrap();
    assert_eq!(prs.len(), 1);
    assert_eq!(prs[0].number, 12);
    assert_eq!(prs[0].source_branch, "feat/graph");
    assert_eq!(prs[0].target_branch, "main");
    assert_eq!(prs[0].labels, vec!["enhancement"]);

    // GitHub /issues includes PRs when pull_request key is present; verify filtering
    let issues_json = r#"[
        {
            "id": 501,
            "number": 3,
            "title": "Support dark mode",
            "body": "Theme toggle",
            "state": "open",
            "user": { "login": "bob", "avatar_url": null },
            "labels": [{ "name": "ui" }],
            "html_url": "https://github.com/DuyDev1205/GitTD/issues/3",
            "created_at": "2026-12-01T00:00:00Z",
            "updated_at": "2026-12-02T00:00:00Z",
            "comments": 4
        },
        {
            "id": 502,
            "number": 12,
            "title": "feat: swimlane commit graph",
            "body": null,
            "state": "open",
            "user": { "login": "alice", "avatar_url": null },
            "labels": [],
            "html_url": "https://github.com/DuyDev1205/GitTD/pull/12",
            "created_at": "2026-12-04T09:00:00Z",
            "updated_at": "2026-12-05T09:00:00Z",
            "comments": 0,
            "pull_request": { "url": "https://api.github.com/repos/DuyDev1205/GitTD/pulls/12" }
        }
    ]"#;
    let issues = parse_github_issues_json(issues_json).unwrap();
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].number, 3);
    assert_eq!(issues[0].comments_count, 4);

    let check_runs_json = r#"{
        "total_count": 1,
        "check_runs": [
            {
                "id": 777,
                "name": "cargo test",
                "status": "completed",
                "conclusion": "success",
                "html_url": "https://github.com/DuyDev1205/GitTD/runs/777",
                "started_at": "2026-12-05T10:00:00Z",
                "completed_at": "2026-12-05T10:02:00Z",
                "head_sha": "abc123def"
            }
        ]
    }"#;
    let combined_status_json = r#"{
        "sha": "abc123def",
        "statuses": [
            {
                "id": 888,
                "context": "ci/lint",
                "state": "pending",
                "target_url": "https://ci.example.com/888",
                "created_at": "2026-12-05T10:01:00Z",
                "updated_at": "2026-12-05T10:01:30Z"
            }
        ]
    }"#;
    let checks = parse_github_ci_json(check_runs_json, Some(combined_status_json)).unwrap();
    assert_eq!(checks.len(), 2);
    assert_eq!(checks[0].name, "cargo test");
    assert_eq!(checks[0].conclusion.as_deref(), Some("success"));
    assert_eq!(checks[1].name, "ci/lint");
    assert_eq!(checks[1].status, "in_progress");
}

#[test]
fn test_gitlab_and_bitbucket_json_deserialization() {
    let gl_projects_json = r#"[
        {
            "id": 456,
            "path": "core-api",
            "path_with_namespace": "acme/platform/core-api",
            "namespace": { "full_path": "acme/platform" },
            "description": "Core API",
            "default_branch": "main",
            "http_url_to_repo": "https://gitlab.example.com/acme/platform/core-api.git",
            "ssh_url_to_repo": "git@gitlab.example.com:acme/platform/core-api.git",
            "web_url": "https://gitlab.example.com/acme/platform/core-api",
            "visibility": "private",
            "star_count": 15,
            "forks_count": 3,
            "last_activity_at": "2026-12-05T12:00:00Z"
        }
    ]"#;
    let projects = parse_gitlab_projects_json(gl_projects_json).unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].provider, ProviderKind::GitLab);
    assert_eq!(projects[0].owner, "acme/platform");
    assert!(projects[0].private);

    let gl_mrs_json = r#"[
        {
            "id": 333,
            "iid": 18,
            "title": "Draft: sec: rotate keys",
            "description": "Rotates signing keys",
            "state": "opened",
            "author": { "username": "carol", "avatar_url": null },
            "source_branch": "sec/rotate",
            "target_branch": "main",
            "web_url": "https://gitlab.example.com/acme/platform/core-api/-/merge_requests/18",
            "draft": true,
            "work_in_progress": false,
            "merge_status": "can_be_merged",
            "created_at": "2026-12-05T08:00:00Z",
            "updated_at": "2026-12-05T09:00:00Z",
            "sha": "deadbeef",
            "merge_commit_sha": null,
            "labels": ["security"]
        }
    ]"#;
    let mrs = parse_gitlab_merge_requests_json(gl_mrs_json).unwrap();
    assert_eq!(mrs.len(), 1);
    assert_eq!(mrs[0].number, 18);
    assert_eq!(mrs[0].state, "open");
    assert!(mrs[0].draft);
    assert_eq!(mrs[0].mergeable, Some(true));

    let gl_issues_json = r#"[
        {
            "id": 700,
            "iid": 9,
            "title": "Add audit export",
            "description": null,
            "state": "opened",
            "author": { "username": "dave", "avatar_url": null },
            "labels": ["audit"],
            "web_url": "https://gitlab.example.com/acme/platform/core-api/-/issues/9",
            "created_at": "2026-12-01T00:00:00Z",
            "updated_at": "2026-12-02T00:00:00Z",
            "user_notes_count": 2
        }
    ]"#;
    let gl_issues = parse_gitlab_issues_json(gl_issues_json).unwrap();
    assert_eq!(gl_issues.len(), 1);
    assert_eq!(gl_issues[0].number, 9);
    assert_eq!(gl_issues[0].state, "open");

    let gl_pipes_json = r#"[
        {
            "id": 910,
            "ref": "main",
            "sha": "deadbeef",
            "status": "success",
            "web_url": "https://gitlab.example.com/acme/platform/core-api/-/pipelines/910",
            "created_at": "2026-12-05T08:10:00Z",
            "updated_at": "2026-12-05T08:15:00Z"
        }
    ]"#;
    let pipes = parse_gitlab_pipelines_json(gl_pipes_json).unwrap();
    assert_eq!(pipes.len(), 1);
    assert_eq!(pipes[0].status, "completed");
    assert_eq!(pipes[0].conclusion.as_deref(), Some("success"));

    let bb_repos_json = r#"{
        "values": [
            {
                "uuid": "{repo-1}",
                "slug": "gittd-bb",
                "name": "gittd-bb",
                "full_name": "myteam/gittd-bb",
                "description": "BB repo",
                "is_private": true,
                "mainbranch": { "name": "main" },
                "workspace": { "slug": "myteam" },
                "links": {
                    "html": { "href": "https://bitbucket.org/myteam/gittd-bb" },
                    "clone": [
                        { "name": "https", "href": "https://bitbucket.org/myteam/gittd-bb.git" },
                        { "name": "ssh", "href": "git@bitbucket.org:myteam/gittd-bb.git" }
                    ]
                },
                "updated_on": "2026-12-05T11:00:00Z"
            }
        ]
    }"#;
    let bb_repos = parse_bitbucket_repos_json(bb_repos_json).unwrap();
    assert_eq!(bb_repos.len(), 1);
    assert_eq!(bb_repos[0].provider, ProviderKind::Bitbucket);
    assert_eq!(bb_repos[0].owner, "myteam");

    let bb_prs_json = r#"{
        "values": [
            {
                "id": 5,
                "title": "Fix auth header",
                "description": "Cleanup",
                "state": "OPEN",
                "author": { "nickname": "eve", "display_name": "Eve" },
                "source": { "branch": { "name": "fix/auth" }, "commit": { "hash": "1234567" } },
                "destination": { "branch": { "name": "main" } },
                "links": { "html": { "href": "https://bitbucket.org/myteam/gittd-bb/pull-requests/5" } },
                "created_on": "2026-12-05T07:00:00Z",
                "updated_on": "2026-12-05T07:30:00Z"
            }
        ]
    }"#;
    let bb_prs = parse_bitbucket_pull_requests_json(bb_prs_json).unwrap();
    assert_eq!(bb_prs.len(), 1);
    assert_eq!(bb_prs[0].state, "open");
    assert_eq!(bb_prs[0].source_branch, "fix/auth");
}

#[tokio::test]
async fn test_github_client_http_roundtrips() {
    let secret = "ghp_MockToken999999999999";
    let (base, handle) = spawn_mock_server(vec![
        MockResponse {
            status: "200 OK",
            headers: vec![
                ("Content-Type", "application/json"),
                ("x-oauth-scopes", "repo, read:user, write:public_key"),
            ],
            body: r#"{"id":7,"login":"octocat","name":"Octo Cat","avatar_url":null,"email":"octo@example.com"}"#.into(),
        },
        MockResponse::json(
            r#"{"device_code":"dev_123","user_code":"WXYZ-5678","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
        ),
        MockResponse::json(r#"{"error":"authorization_pending"}"#),
        MockResponse::json(r#"{"error":"slow_down","interval":10}"#),
        MockResponse::json(
            r#"{"access_token":"gho_new_token_abc","token_type":"bearer","scope":"repo"}"#,
        ),
        MockResponse::json(
            r#"{"merged":true,"sha":"mergedsha123","message":"Pull Request successfully merged"}"#,
        ),
        MockResponse::with_status(
            "401 Unauthorized",
            format!(r#"{{"message":"Bad credentials for {secret}"}}"#),
        ),
    ])
    .await;

    let client =
        GitHubClient::with_base_urls_and_policy(&base, &base, Some(secret.into()), "pat", true)
            .unwrap();

    let acc = client.verify_pat().await.unwrap();
    assert_eq!(acc.username, "octocat");
    assert_eq!(acc.scopes, vec!["repo", "read:user", "write:public_key"]);

    let start = client.start_device_flow("cid_1", &["repo"]).await.unwrap();
    assert_eq!(start.user_code, "WXYZ-5678");

    assert!(matches!(
        client.poll_device_flow("cid_1", &start.device_code).await.unwrap(),
        DeviceCodePollResult::Pending
    ));
    assert!(matches!(
        client.poll_device_flow("cid_1", &start.device_code).await.unwrap(),
        DeviceCodePollResult::SlowDown { interval: Some(10) }
    ));
    assert!(matches!(
        client.poll_device_flow("cid_1", &start.device_code).await.unwrap(),
        DeviceCodePollResult::Authorized { access_token, .. } if access_token == "gho_new_token_abc"
    ));

    let merged = client
        .merge_pull_request("DuyDev1205", "GitTD", 12, MergeMethod::Squash, None, None)
        .await
        .unwrap();
    assert!(merged.merged);
    assert_eq!(merged.sha.as_deref(), Some("mergedsha123"));

    let err = client.verify_pat().await.unwrap_err();
    match &err {
        ProviderError::Unauthorized(msg) => {
            assert!(!msg.contains(secret), "token leaked in error: {msg}");
            assert!(msg.contains("[REDACTED]"));
        }
        other => panic!("expected Unauthorized, got {other:?}"),
    }

    let requests = handle.await.unwrap();
    assert_eq!(requests.len(), 7);
    assert!(requests[0].contains(&format!("authorization: Bearer {secret}")) || requests[0].contains(&format!("Authorization: Bearer {secret}")));
}

#[tokio::test]
async fn test_gitlab_and_bitbucket_client_http_roundtrips() {
    let gl_secret = "glpat-MockGitLab12345";
    let (gl_base, gl_handle) = spawn_mock_server(vec![
        MockResponse::json(r#"{"id":19,"username":"gluser","name":"GitLab User"}"#),
        MockResponse::json(
            r#"{"access_token":"gl_oauth_tok","refresh_token":"gl_ref","token_type":"Bearer","scope":"api","expires_in":7200}"#,
        ),
        MockResponse::json(
            r#"{"id":55,"iid":4,"title":"Add CI","description":"ci","state":"opened","author":{"username":"gluser"},"source_branch":"feat/ci","target_branch":"main","web_url":"https://gitlab.example.com/g/r/-/merge_requests/4","draft":false,"work_in_progress":false,"created_at":"2026-12-05T00:00:00Z","updated_at":"2026-12-05T00:00:00Z","labels":[]}"#,
        ),
        MockResponse::json(
            r#"{"id":99,"title":"Work Laptop","key":"ssh-ed25519 AAAA...","created_at":"2026-12-05T00:00:00Z"}"#,
        ),
    ])
    .await;

    let gl_client = GitLabClient::with_base_url_and_policy(
        &gl_base,
        Some(gl_secret.into()),
        GitLabAuthMode::Pat,
        "pat",
        true,
    )
    .unwrap();

    let acc = gl_client.verify_pat().await.unwrap();
    assert_eq!(acc.username, "gluser");
    assert_eq!(acc.provider, ProviderKind::GitLab);

    let tok = gl_client
        .exchange_pkce_code("cid", "http://127.0.0.1:3141/cb", "authcode", "verifier123")
        .await
        .unwrap();
    assert_eq!(tok.access_token, "gl_oauth_tok");

    let mr = gl_client
        .create_merge_request(
            "group/sub/repo",
            &CreatePullRequest {
                title: "Add CI".into(),
                body: Some("ci".into()),
                source_branch: "feat/ci".into(),
                target_branch: "main".into(),
                draft: false,
            },
        )
        .await
        .unwrap();
    assert_eq!(mr.number, 4);

    let key = gl_client
        .upload_ssh_key("Work Laptop", "ssh-ed25519 AAAA...")
        .await
        .unwrap();
    assert_eq!(key.id, "99");

    let gl_reqs = gl_handle.await.unwrap();
    assert!(gl_reqs[2].contains("POST /api/v4/projects/group%2Fsub%2Frepo/merge_requests"));

    let (bb_base, bb_handle) = spawn_mock_server(vec![
        MockResponse::json(r#"{"uuid":"{u1}","username":"bbuser","display_name":"BB User"}"#),
        MockResponse::json(
            r#"{"uuid":"{k1}","label":"Laptop","key":"ssh-ed25519 AAAA...","created_on":"2026-12-05T00:00:00Z"}"#,
        ),
    ])
    .await;

    let bb_client =
        BitbucketClient::with_custom_base_and_token(&bb_base, Some("bbuser"), "app_pw", true)
            .unwrap();
    let bb_acc = bb_client.verify_account().await.unwrap();
    assert_eq!(bb_acc.provider, ProviderKind::Bitbucket);
    assert_eq!(bb_acc.username, "bbuser");

    let bb_key = bb_client
        .upload_ssh_key("bbuser", "Laptop", "ssh-ed25519 AAAA...")
        .await
        .unwrap();
    assert_eq!(bb_key.id, "{k1}");
    let _ = bb_handle.await.unwrap();
}

#[tokio::test]
async fn test_additional_github_gitlab_bitbucket_endpoints() {
    let (gh_base, gh_handle) = spawn_mock_server(vec![
        MockResponse::json(r#"[{"id":1,"name":"repo1","full_name":"o/repo1","owner":{"login":"o"},"description":null,"default_branch":"main","clone_url":"https://github.com/o/repo1.git","ssh_url":"git@github.com:o/repo1.git","html_url":"https://github.com/o/repo1","private":false,"stargazers_count":1,"forks_count":0}]"#),
        MockResponse::json(r#"{"items":[{"id":2,"name":"repo2","full_name":"o/repo2","owner":{"login":"o"},"description":null,"default_branch":"main","clone_url":"https://github.com/o/repo2.git","ssh_url":"git@github.com:o/repo2.git","html_url":"https://github.com/o/repo2","private":true,"stargazers_count":5,"forks_count":1}]}"#),
        MockResponse::json(r#"{"check_runs":[{"id":10,"name":"build","status":"completed","conclusion":"success","html_url":null,"started_at":null,"completed_at":null,"head_sha":"deadbeef"}]}"#),
        MockResponse::json(r#"{"sha":"deadbeef","statuses":[{"id":11,"context":"lint","state":"success","target_url":null,"created_at":null,"updated_at":null}]}"#),
        MockResponse::json(r#"{"id":200,"title":"Laptop","key":"ssh-ed25519 AAAA...","created_at":null}"#),
    ])
    .await;

    let gh = GitHubClient::with_base_urls_and_policy(
        &gh_base,
        &gh_base,
        Some("ghp_tok".into()),
        "pat",
        true,
    )
    .unwrap();
    assert_eq!(gh.list_repos(1, 20).await.unwrap().len(), 1);
    assert_eq!(gh.search_repos("repo2", 1, 10).await.unwrap().len(), 1);
    assert_eq!(gh.get_ci_checks("o", "repo1", "deadbeef").await.unwrap().len(), 2);
    assert_eq!(
        gh.upload_ssh_key("Laptop", "ssh-ed25519 AAAA...")
            .await
            .unwrap()
            .id,
        "200"
    );
    let _ = gh_handle.await.unwrap();

    let (gl_base, gl_handle) = spawn_mock_server(vec![
        MockResponse::json(r#"[{"id":10,"path":"sub","path_with_namespace":"grp/sub","namespace":{"full_path":"grp"},"description":null,"default_branch":"main","http_url_to_repo":"https://gitlab.com/grp/sub.git","ssh_url_to_repo":"git@gitlab.com:grp/sub.git","web_url":"https://gitlab.com/grp/sub","visibility":"public","star_count":3,"forks_count":1}]"#),
        MockResponse::json(r#"{"id":55,"iid":4,"title":"MR","description":null,"state":"merged","author":{"username":"u"},"source_branch":"f","target_branch":"main","web_url":"https://gitlab.com/grp/sub/-/merge_requests/4","created_at":"2026-12-05T00:00:00Z","updated_at":"2026-12-05T00:00:00Z","merge_commit_sha":"cafebabe"}"#),
        MockResponse::json(r#"[{"id":77,"ref":"main","sha":"cafebabe","status":"running","web_url":null,"created_at":null,"updated_at":null}]"#),
    ])
    .await;
    let gl = GitLabClient::with_base_url_and_policy(
        &gl_base,
        Some("glpat-tok".into()),
        GitLabAuthMode::Pat,
        "pat",
        true,
    )
    .unwrap();
    assert_eq!(gl.list_projects(Some("sub"), 1, 20).await.unwrap().len(), 1);
    let gl_merged = gl
        .merge_merge_request("grp/sub", 4, MergeMethod::Squash)
        .await
        .unwrap();
    assert!(gl_merged.merged);
    assert_eq!(gl_merged.sha.as_deref(), Some("cafebabe"));
    assert_eq!(gl.get_pipelines("grp/sub", Some("main")).await.unwrap().len(), 1);
    let _ = gl_handle.await.unwrap();

    let (bb_base, bb_handle) = spawn_mock_server(vec![
        MockResponse::json(r#"{"values":[{"uuid":"{r1}","slug":"app","name":"app","full_name":"ws/app","description":null,"is_private":true,"mainbranch":{"name":"main"}}]}"#),
        MockResponse::json(r#"{"values":[{"id":1,"title":"PR1","description":null,"state":"OPEN","source":{"branch":{"name":"feat"}},"destination":{"branch":{"name":"main"}},"created_on":"2026-12-05T00:00:00Z","updated_on":"2026-12-05T00:00:00Z"}]}"#),
        MockResponse::json(r#"{"id":2,"title":"PR2","description":"body","state":"OPEN","source":{"branch":{"name":"fix"}},"destination":{"branch":{"name":"main"}},"created_on":"2026-12-05T00:00:00Z","updated_on":"2026-12-05T00:00:00Z"}"#),
    ])
    .await;
    let bb = BitbucketClient::with_custom_base_and_token(&bb_base, None, "bb_bearer_tok", true)
        .unwrap();
    assert_eq!(bb.list_repos(Some("ws"), 1, 25).await.unwrap().len(), 1);
    assert_eq!(
        bb.list_pull_requests("ws", "app", Some("open"))
            .await
            .unwrap()
            .len(),
        1
    );
    let created_bb_pr = bb
        .create_pull_request(
            "ws",
            "app",
            &CreatePullRequest {
                title: "PR2".into(),
                body: Some("body".into()),
                source_branch: "fix".into(),
                target_branch: "main".into(),
                draft: false,
            },
        )
        .await
        .unwrap();
    assert_eq!(created_bb_pr.number, 2);
    let _ = bb_handle.await.unwrap();
}

#[tokio::test]
async fn test_gitlab_refresh_pkce_token_validation_and_redaction() {
    let dummy_client = GitLabClient::with_base_url("https://gitlab.example.com", None).unwrap();
    assert!(matches!(
        dummy_client
            .refresh_pkce_token("", "http://127.0.0.1:47831/oauth/callback", "rt_123")
            .await,
        Err(ProviderError::InvalidInput(_))
    ));
    assert!(matches!(
        dummy_client
            .refresh_pkce_token("cid_1", "   ", "rt_123")
            .await,
        Err(ProviderError::InvalidInput(_))
    ));
    assert!(matches!(
        dummy_client
            .refresh_pkce_token("cid_1", "http://127.0.0.1:47831/oauth/callback", "")
            .await,
        Err(ProviderError::InvalidInput(_))
    ));

    let old_refresh = "refresh_secret_tok_98765";
    let (gl_base, gl_handle) = spawn_mock_server(vec![
        MockResponse::json(
            r#"{"access_token":"gl_new_access_111","refresh_token":"gl_new_refresh_222","token_type":"Bearer","scope":"api read_user read_repository write_repository","expires_in":7200}"#,
        ),
        MockResponse::with_status(
            "401 Unauthorized",
            format!(r#"{{"error":"invalid_grant","error_description":"Invalid refresh token {old_refresh}"}}"#),
        ),
    ])
    .await;

    let gl = GitLabClient::with_base_url_and_policy(
        &gl_base,
        None,
        GitLabAuthMode::Bearer,
        "oauth_pkce",
        true,
    )
    .unwrap();

    let refreshed = gl
        .refresh_pkce_token(
            "12862e65c4b4486946beb0d3a6b5e25a09d72dd9c1002eb0d7d8df19b379e247",
            "http://127.0.0.1:47831/oauth/callback",
            old_refresh,
        )
        .await
        .unwrap();
    assert_eq!(refreshed.access_token, "gl_new_access_111");
    assert_eq!(refreshed.refresh_token.as_deref(), Some("gl_new_refresh_222"));
    assert_eq!(refreshed.token_type, "Bearer");
    assert_eq!(
        refreshed.scope.as_deref(),
        Some("api read_user read_repository write_repository")
    );
    assert_eq!(refreshed.expires_in, Some(7200));

    let err = gl
        .refresh_pkce_token(
            "12862e65c4b4486946beb0d3a6b5e25a09d72dd9c1002eb0d7d8df19b379e247",
            "http://127.0.0.1:47831/oauth/callback",
            old_refresh,
        )
        .await
        .unwrap_err();
    match &err {
        ProviderError::Unauthorized(msg) => {
            assert!(!msg.contains(old_refresh), "refresh token leaked: {msg}");
            assert!(msg.contains("[REDACTED]"));
        }
        other => panic!("expected Unauthorized, got {other:?}"),
    }

    let reqs = gl_handle.await.unwrap();
    assert_eq!(reqs.len(), 2);
    assert!(reqs[0].starts_with("POST /oauth/token "));
    assert!(reqs[0].contains("grant_type=refresh_token"));
    assert!(reqs[0].contains(&format!("refresh_token={old_refresh}")));
    assert!(reqs[0].contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A47831%2Foauth%2Fcallback"));
}
