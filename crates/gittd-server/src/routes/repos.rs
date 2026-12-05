use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::State;
use axum::Json;
use gittd_core::{browse_directory, clone_repo, init_repo, open_repo, BrowseResponse};
use gittd_security::EphemeralAskpass;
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
    let secret = state
        .resolve_askpass_secret(req.account_id.as_deref(), Some(&req.url))
        .await;

    let askpass = match secret.as_deref() {
        Some(sec) => Some(EphemeralAskpass::new(sec)?),
        None => None,
    };
    let askpass_env = askpass
        .as_ref()
        .map(|a| a.env_map().into_iter().collect::<std::collections::HashMap<_, _>>());

    let info = clone_repo(
        &req.url,
        PathBuf::from(&req.destination).as_path(),
        req.depth,
        askpass_env.as_ref(),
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
