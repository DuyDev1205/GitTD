use std::path::Path;
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::Json;
use gittd_core::{validate_repo_dir, ChangelogScope};
use serde::Deserialize;

use crate::changelog::{
    delete_repo_changelog_entry, export_changelog_to_repo_file, generate_changelog_for_repo,
    generate_commit_message_for_repo, get_gemini_provider_config, get_repo_changelog_config,
    list_repo_changelog_entries, load_gemini_api_key, save_gemini_provider_config,
    save_repo_changelog_config, test_gemini_key, ChangelogEntry, ChangelogExportResult,
    ChangelogGenerateResult, CommitMessageSuggestionResult, ExportChangelogOptions,
    GeminiProviderConfigDto, GeminiTestResponseDto, GenerateChangelogOptions, RepoChangelogConfig,
};
use crate::error::ApiError;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct RepoQuery {
    pub repo: String,
}

#[derive(Debug, Deserialize)]
pub struct SaveProviderRequest {
    pub enabled: Option<bool>,
    pub model: Option<String>,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
}

#[derive(Debug, Deserialize)]
pub struct TestProviderRequest {
    pub api_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SaveRepoConfigRequest {
    pub repo: String,
    pub config: RepoChangelogConfig,
}

#[derive(Debug, Deserialize)]
pub struct GenerateChangelogRequest {
    pub repo: String,
    pub extra_repos: Option<Vec<String>>,
    pub scope: ChangelogScope,
    pub preset: Option<String>,
    pub language: Option<String>,
    pub engine: Option<String>,
    #[serde(default = "default_true")]
    pub save_entry: bool,
    #[serde(default)]
    pub update_checkpoint: bool,
    pub custom_instructions: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ExportChangelogRequest {
    pub repo: String,
    pub markdown: String,
    pub target_file: Option<String>,
    pub merge_same_day: Option<bool>,
    pub preset: Option<String>,
    pub entry_id: Option<String>,
    #[serde(default)]
    pub update_checkpoint: bool,
    pub head_sha: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CommitMessageRequest {
    pub repo: String,
    pub language: Option<String>,
    pub engine: Option<String>,
}

fn default_true() -> bool {
    true
}

pub async fn get_provider_handler(
    State(state): State<Arc<AppState>>,
) -> Json<GeminiProviderConfigDto> {
    Json(get_gemini_provider_config(&state.data_dir))
}

pub async fn save_provider_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SaveProviderRequest>,
) -> Result<Json<GeminiProviderConfigDto>, ApiError> {
    let dto = save_gemini_provider_config(
        &state.data_dir,
        req.enabled,
        req.model.as_deref(),
        req.api_key.as_deref(),
        req.clear_api_key,
    )
    .map_err(ApiError::bad_request)?;

    state.record_audit(
        "changelog.provider_save",
        "user",
        &dto.model,
        "success",
        &format!(
            "Updated Gemini config (enabled={}, has_key={})",
            dto.enabled, dto.has_api_key
        ),
    );
    Ok(Json(dto))
}

pub async fn test_provider_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<TestProviderRequest>,
) -> Result<Json<GeminiTestResponseDto>, ApiError> {
    let key = req
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| load_gemini_api_key(&state.data_dir))
        .ok_or_else(|| ApiError::bad_request("No Gemini API key provided or saved"))?;

    match test_gemini_key(&key).await {
        Ok(models) => {
            state.record_audit(
                "changelog.provider_test",
                "user",
                "gemini",
                "success",
                &format!("Verified Gemini API key ({} models)", models.len()),
            );
            Ok(Json(GeminiTestResponseDto {
                ok: true,
                models,
                error: None,
            }))
        }
        Err(err) => {
            state.record_audit("changelog.provider_test", "user", "gemini", "failed", &err);
            Ok(Json(GeminiTestResponseDto {
                ok: false,
                models: Vec::new(),
                error: Some(err),
            }))
        }
    }
}

pub async fn get_config_handler(
    State(state): State<Arc<AppState>>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<RepoChangelogConfig>, ApiError> {
    let canon = validate_repo_dir(Path::new(q.repo.trim())).await?;
    Ok(Json(get_repo_changelog_config(&state.data_dir, &canon)))
}

pub async fn save_config_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SaveRepoConfigRequest>,
) -> Result<Json<RepoChangelogConfig>, ApiError> {
    let canon = validate_repo_dir(Path::new(req.repo.trim())).await?;
    let saved = save_repo_changelog_config(&state.data_dir, &canon, req.config)
        .await
        .map_err(ApiError::bad_request)?;
    state.record_audit(
        "changelog.config_save",
        "user",
        &canon.to_string_lossy(),
        "success",
        &format!(
            "Saved repo changelog config (enabled={}, auto_on_commit={}, auto_on_push={})",
            saved.enabled, saved.auto_on_commit, saved.auto_on_push
        ),
    );
    Ok(Json(saved))
}

pub async fn generate_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<GenerateChangelogRequest>,
) -> Result<Json<ChangelogGenerateResult>, ApiError> {
    let res = generate_changelog_for_repo(
        &state,
        GenerateChangelogOptions {
            repo_raw: &req.repo,
            extra_repos_override: req.extra_repos,
            scope: req.scope,
            preset: req.preset.as_deref(),
            language: req.language.as_deref(),
            engine: req.engine.as_deref(),
            save_entry: req.save_entry,
            update_checkpoint: req.update_checkpoint,
            custom_instructions: req.custom_instructions.as_deref(),
        },
    )
    .await
    .map_err(ApiError::bad_request)?;

    state.record_audit(
        "changelog.generate",
        "user",
        &res.entry.repo_path,
        "success",
        &format!(
            "Generated changelog ({}, files={}, redacted_secrets={})",
            res.engine_used, res.entry.files_changed, res.entry.redacted_secrets
        ),
    );
    Ok(Json(res))
}

pub async fn list_entries_handler(
    State(state): State<Arc<AppState>>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<Vec<ChangelogEntry>>, ApiError> {
    let canon = validate_repo_dir(Path::new(q.repo.trim())).await?;
    Ok(Json(list_repo_changelog_entries(&state.data_dir, &canon)))
}

pub async fn delete_entry_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(entry_id): AxumPath<String>,
    Query(q): Query<RepoQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let canon = validate_repo_dir(Path::new(q.repo.trim())).await?;
    let deleted = delete_repo_changelog_entry(&state.data_dir, &canon, &entry_id)
        .map_err(ApiError::internal)?;
    if !deleted {
        return Err(ApiError::not_found("changelog entry not found"));
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn export_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ExportChangelogRequest>,
) -> Result<Json<ChangelogExportResult>, ApiError> {
    let canon = validate_repo_dir(Path::new(req.repo.trim())).await?;
    let res = export_changelog_to_repo_file(
        &state.data_dir,
        &canon,
        ExportChangelogOptions {
            markdown: &req.markdown,
            target_file: req.target_file.as_deref(),
            merge_same_day: req.merge_same_day,
            preset: req.preset.as_deref(),
            entry_id: req.entry_id.as_deref(),
            update_checkpoint: req.update_checkpoint,
            head_sha: req.head_sha.as_deref(),
        },
    )
    .map_err(ApiError::bad_request)?;

    state.record_audit(
        "changelog.export",
        "user",
        &res.full_path,
        "success",
        &format!(
            "Exported changelog to {} (merged_same_day={}, bytes={})",
            res.target_file, res.merged_same_day, res.bytes_written
        ),
    );
    Ok(Json(res))
}

pub async fn commit_message_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CommitMessageRequest>,
) -> Result<Json<CommitMessageSuggestionResult>, ApiError> {
    let res = generate_commit_message_for_repo(
        &state,
        &req.repo,
        req.language.as_deref(),
        req.engine.as_deref(),
    )
    .await
    .map_err(ApiError::bad_request)?;
    Ok(Json(res))
}
