use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::Json;
use gittd_core::{
    browse_directory, clean_display_path, clone_repo, init_repo, open_repo, BrowseResponse,
};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::state::{AppState, RepoSummaryDto};

#[derive(Debug, Serialize)]
pub struct ReposResponseDto {
    pub recent: Vec<RepoSummaryDto>,
    pub active_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OpenRepoRequest {
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct InitRepoRequest {
    pub path: String,
    pub default_branch: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CloneRepoRequest {
    pub url: String,
    pub destination: String,
    pub account_id: Option<String>,
    pub depth: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct BrowseRequest {
    pub path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CloseRepoRequest {
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct ReorderReposRequest {
    pub paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct SetRepoAliasRequest {
    pub path: String,
    pub alias: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PickFolderRequest {
    pub initial_path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PickFolderResponse {
    pub cancelled: bool,
    pub path: Option<String>,
}

pub async fn list_repos(State(state): State<Arc<AppState>>) -> Json<ReposResponseDto> {
    let recent = state.recent_repos.lock().await.clone();
    let active_path = state.active_repo.lock().await.clone();
    Json(ReposResponseDto {
        recent,
        active_path,
    })
}

pub async fn open_repo_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<OpenRepoRequest>,
) -> Result<Json<ReposResponseDto>, ApiError> {
    let info = open_repo(PathBuf::from(&req.path).as_path()).await?;
    state
        .remember_repo(info.path.clone(), info.name, info.head_branch)
        .await;
    state.record_audit("repo.open", "user", &info.path, "success", "Opened repository");

    let bg_state = Arc::clone(&state);
    let bg_repo = PathBuf::from(&info.path);
    tokio::spawn(async move {
        let Ok(remotes) = gittd_core::read_remotes_fast(&bg_repo).await else {
            return;
        };
        let mut urls = Vec::new();
        for r in remotes {
            if !r.fetch_url.trim().is_empty() && !urls.contains(&r.fetch_url) {
                urls.push(r.fetch_url);
            }
            if !r.push_url.trim().is_empty() && !urls.contains(&r.push_url) {
                urls.push(r.push_url);
            }
        }
        if urls.is_empty() {
            return;
        }
        let matched = bg_state.resolve_remote_auth_accounts(None, &urls).await;
        let matched_origins: std::collections::HashSet<String> =
            matched.into_iter().map(|(o, _)| o).collect();
        let mut seen = std::collections::HashSet::new();
        for url_str in &urls {
            let Some(origin) = gittd_security::extract_http_origin(url_str) else {
                continue;
            };
            if !seen.insert(origin.clone()) || matched_origins.contains(&origin) {
                continue;
            }
            if bg_state.get_ephemeral_http_cred(&origin).await.is_none() {
                bg_state.spawn_warm_http_cred_from_system(origin);
            }
        }
    });

    Ok(list_repos(State(state)).await)
}

pub async fn init_repo_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<InitRepoRequest>,
) -> Result<Json<ReposResponseDto>, ApiError> {
    let info = init_repo(
        PathBuf::from(&req.path).as_path(),
        req.default_branch.as_deref(),
    )
    .await?;
    state
        .remember_repo(info.path.clone(), info.name, info.head_branch)
        .await;
    state.record_audit("repo.init", "user", &info.path, "success", "Initialized repository");
    Ok(list_repos(State(state)).await)
}

pub async fn clone_repo_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CloneRepoRequest>,
) -> Result<Json<ReposResponseDto>, ApiError> {
    let url = &req.url;
    let dest = PathBuf::from(&req.destination);
    let info = crate::routes::git::run_git_op_with_urls_fast_auth(
        &state,
        req.account_id.as_deref(),
        std::slice::from_ref(url),
        |env_map| {
            let dest_ref = &dest;
            async move { clone_repo(url, dest_ref, req.depth, env_map.as_ref()).await }
        },
    )
    .await?;

    state
        .remember_repo(info.path.clone(), info.name, info.head_branch)
        .await;
    state.record_audit(
        "repo.clone",
        "user",
        &info.path,
        "success",
        &format!("Cloned repository from {}", req.url),
    );
    Ok(list_repos(State(state)).await)
}

pub async fn browse_handler(
    Json(req): Json<BrowseRequest>,
) -> Result<Json<BrowseResponse>, ApiError> {
    let target = req.path.as_deref().map(PathBuf::from);
    let resp = browse_directory(target.as_deref()).await?;
    Ok(Json(resp))
}

pub async fn close_repo_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CloseRepoRequest>,
) -> Json<ReposResponseDto> {
    state.close_repo(&req.path).await;
    list_repos(State(state)).await
}

pub async fn reorder_repos_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ReorderReposRequest>,
) -> Json<ReposResponseDto> {
    state.reorder_repos(&req.paths).await;
    state.record_audit(
        "repo.reorder",
        "user",
        "recent_repos",
        "success",
        &format!("Reordered {} repository tabs", req.paths.len()),
    );
    list_repos(State(state)).await
}

pub async fn set_repo_alias_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SetRepoAliasRequest>,
) -> Result<Json<ReposResponseDto>, ApiError> {
    let found = state
        .set_repo_alias(&req.path, req.alias.clone(), req.color.clone())
        .await
        .map_err(ApiError::bad_request)?;
    if !found {
        return Err(ApiError::not_found(format!(
            "repository '{}' is not in recent repositories",
            req.path
        )));
    }
    state.record_audit(
        "repo.alias",
        "user",
        &req.path,
        "success",
        &format!(
            "Updated alias={:?} color={:?}",
            req.alias.as_deref().unwrap_or(""),
            req.color.as_deref().unwrap_or("")
        ),
    );
    Ok(list_repos(State(state)).await)
}

pub async fn pick_folder_handler(
    Json(req): Json<PickFolderRequest>,
) -> Result<Json<PickFolderResponse>, ApiError> {
    let initial = req
        .initial_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.chars().any(|c| c == '\0' || c.is_control()));

    let picked = tokio::time::timeout(
        Duration::from_secs(60),
        run_native_folder_picker(initial),
    )
    .await
    .map_err(|_| ApiError::bad_request("folder picker timed out"))??;

    match picked {
        Some(raw) => {
            let cleaned = clean_display_path(Path::new(raw.trim()));
            Ok(Json(PickFolderResponse {
                cancelled: false,
                path: Some(cleaned),
            }))
        }
        None => Ok(Json(PickFolderResponse {
            cancelled: true,
            path: None,
        })),
    }
}

async fn run_native_folder_picker(initial_path: Option<String>) -> Result<Option<String>, ApiError> {
    #[cfg(windows)]
    {
        let init_line = match initial_path {
            Some(p) => {
                let escaped = p.replace('\'', "''");
                format!("if (Test-Path '{escaped}') {{ $dlg.SelectedPath = '{escaped}' }}")
            }
            None => String::new(),
        };
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $owner = New-Object System.Windows.Forms.Form; \
             $owner.TopMost = $true; \
             $owner.StartPosition = 'Manual'; \
             $owner.Location = New-Object System.Drawing.Point(-32000, -32000); \
             $owner.Size = New-Object System.Drawing.Size(1, 1); \
             $owner.ShowInTaskbar = $false; \
             $dlg = New-Object System.Windows.Forms.FolderBrowserDialog; \
             $dlg.Description = 'Select Repository Folder'; \
             $dlg.UseDescriptionForTitle = $true; \
             {init_line}; \
             $res = $dlg.ShowDialog($owner); \
             $owner.Dispose(); \
             if ($res -eq [System.Windows.Forms.DialogResult]::OK) {{ [Console]::Out.Write($dlg.SelectedPath) }}"
        );
        let mut cmd = tokio::process::Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-Command",
            &script,
        ]);
        crate::hide_tokio_console_window(&mut cmd);
        let out = cmd
            .output()
            .await
            .map_err(|e| ApiError::internal(format!("failed to launch folder picker: {e}")))?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if stdout.is_empty() {
            Ok(None)
        } else {
            Ok(Some(stdout))
        }
    }

    #[cfg(target_os = "macos")]
    {
        let prompt_cmd = match initial_path {
            Some(p) => {
                let escaped = p.replace('"', "\\\"");
                format!("POSIX path of (choose folder with prompt \"Select Repository Folder\" default location POSIX file \"{escaped}\")")
            }
            None => "POSIX path of (choose folder with prompt \"Select Repository Folder\")".to_string(),
        };
        let out = tokio::process::Command::new("osascript")
            .args(["-e", &prompt_cmd])
            .output()
            .await
            .map_err(|e| ApiError::internal(format!("failed to launch macOS folder picker: {e}")))?;
        if !out.status.success() {
            return Ok(None);
        }
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if stdout.is_empty() {
            Ok(None)
        } else {
            Ok(Some(stdout))
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut cmd = tokio::process::Command::new("zenity");
        cmd.args(["--file-selection", "--directory", "--title=Select Repository Folder"]);
        if let Some(ref p) = initial_path {
            cmd.arg(format!("--filename={p}/"));
        }
        let out = match cmd.output().await {
            Ok(o) => o,
            Err(_) => {
                let mut kcmd = tokio::process::Command::new("kdialog");
                kcmd.arg("--getexistingdirectory");
                if let Some(ref p) = initial_path {
                    kcmd.arg(p);
                }
                kcmd.output()
                    .await
                    .map_err(|_| ApiError::bad_request("no native folder picker (zenity/kdialog) available"))?
            }
        };
        if !out.status.success() {
            return Ok(None);
        }
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if stdout.is_empty() {
            Ok(None)
        } else {
            Ok(Some(stdout))
        }
    }
}
