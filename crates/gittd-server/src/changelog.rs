use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use gittd_core::{
    ensure_within_repo, extract_changelog_digest, extract_commit_message_digest,
    is_dev_infra_file, merge_into_changelog_markdown, suggest_commit_message_offline,
    summarize_digests_offline, validate_ref_or_rev, validate_repo_dir, ChangelogDigest,
    ChangelogScope,
};
use gittd_providers::redact_error_text;
use gittd_security::redact_secrets_in_text;
use rand::rngs::OsRng;
use rand::RngCore;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::os_store;
use crate::state::AppState;

const GEMINI_OS_ACCOUNT_ID: &str = "ai:gemini";
const DEFAULT_GEMINI_MODEL: &str = "gemini-3.8-flash";
const FALLBACK_GEMINI_MODELS: &[&str] = &[
    "gemini-3.8-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
];
const GEMINI_API_BASE: &str = "https://generativelanguage.googleapis.com/v1beta";
const MAX_CHANGELOG_ENTRIES: usize = 100;
const DEFAULT_MAX_DIFF_BYTES: usize = 24_000;
const GEMINI_TIMEOUT_SECS: u64 = 90;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoTrigger {
    Commit,
    Push,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedGeminiConfig {
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default = "default_gemini_model")]
    model: String,
}

impl Default for PersistedGeminiConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            model: default_gemini_model(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeminiProviderConfigDto {
    pub enabled: bool,
    pub model: String,
    pub has_api_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub masked_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storage_backend: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeminiTestResponseDto {
    pub ok: bool,
    pub models: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoChangelogConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub auto_on_commit: bool,
    #[serde(default)]
    pub auto_on_push: bool,
    #[serde(default = "default_preset")]
    pub preset: String,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default)]
    pub target_file: String,
    #[serde(default = "default_true")]
    pub merge_same_day: bool,
    #[serde(default)]
    pub auto_write_file: bool,
    #[serde(default)]
    pub extra_repos: Vec<String>,
    #[serde(default)]
    pub ignore_patterns: Vec<String>,
    #[serde(default)]
    pub custom_instructions: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_checkpoint_sha: Option<String>,
}

impl RepoChangelogConfig {
    pub fn default_for_repo(canon_repo: &Path) -> Self {
        Self {
            enabled: false,
            auto_on_commit: false,
            auto_on_push: false,
            preset: default_preset(),
            language: default_language(),
            target_file: default_target_file_for_repo(canon_repo),
            merge_same_day: true,
            auto_write_file: false,
            extra_repos: Vec::new(),
            ignore_patterns: Vec::new(),
            custom_instructions: String::new(),
            last_checkpoint_sha: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangelogEntry {
    pub id: String,
    pub created_at: String,
    pub repo_path: String,
    #[serde(default)]
    pub extra_repos: Vec<String>,
    pub scope_label: String,
    pub engine: String,
    pub preset: String,
    pub language: String,
    pub title: String,
    pub markdown: String,
    pub redacted_secrets: usize,
    pub files_changed: usize,
    pub additions: usize,
    pub deletions: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exported_to: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RepoChangelogStore {
    config: RepoChangelogConfig,
    #[serde(default)]
    entries: Vec<ChangelogEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangelogGenerateResult {
    pub entry: ChangelogEntry,
    pub engine_used: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    pub digests: Vec<ChangelogDigest>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChangelogExportResult {
    pub ok: bool,
    pub target_file: String,
    pub full_path: String,
    pub merged_same_day: bool,
    pub bytes_written: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitMessageSuggestionResult {
    pub summary: String,
    pub description: String,
    pub engine_used: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    pub redacted_secrets: usize,
}

fn default_true() -> bool {
    true
}

fn default_gemini_model() -> String {
    DEFAULT_GEMINI_MODEL.to_string()
}

fn default_preset() -> String {
    "fairvalue".to_string()
}

fn default_language() -> String {
    "vi".to_string()
}

pub fn default_target_file_for_repo(canon_repo: &Path) -> String {
    if canon_repo.join("reactjs_webapp").join("CHANGELOG.md").is_file() {
        "reactjs_webapp/CHANGELOG.md".to_string()
    } else {
        "CHANGELOG.md".to_string()
    }
}

pub fn os_storage_backend_label() -> Option<String> {
    #[cfg(windows)]
    {
        Some("Windows DPAPI".to_string())
    }
    #[cfg(target_os = "macos")]
    {
        Some("macOS Keychain".to_string())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        None
    }
}

pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "*".repeat(chars.len().max(4));
    }
    let prefix: String = chars.iter().take(4).collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}…{suffix}")
}

pub fn validate_gemini_model(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("Gemini model name must be 1..=64 ASCII characters".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(
            "Gemini model name may only contain ASCII letters, digits, '.', '_', or '-'"
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

pub fn normalize_preset(raw: Option<&str>) -> Result<String, String> {
    match raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("fairvalue") => Ok("fairvalue".to_string()),
        Some("team_update") => Ok("team_update".to_string()),
        Some("keep_a_changelog") => Ok("keep_a_changelog".to_string()),
        Some("pr_description") => Ok("pr_description".to_string()),
        Some(other) => Err(format!("unsupported changelog preset '{other}'")),
    }
}

pub fn normalize_language(raw: Option<&str>) -> Result<String, String> {
    match raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("vi") => Ok("vi".to_string()),
        Some("en") => Ok("en".to_string()),
        Some(other) => Err(format!("unsupported changelog language '{other}'")),
    }
}

pub fn normalize_engine(raw: Option<&str>) -> Result<String, String> {
    match raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("auto") => Ok("auto".to_string()),
        Some("gemini") => Ok("gemini".to_string()),
        Some("offline") => Ok("offline".to_string()),
        Some(other) => Err(format!("unsupported changelog engine '{other}'")),
    }
}

fn gemini_config_path(data_dir: &Path) -> PathBuf {
    data_dir.join("gemini_config.json")
}

fn load_persisted_gemini_config(data_dir: &Path) -> PersistedGeminiConfig {
    let path = gemini_config_path(data_dir);
    let Ok(bytes) = fs::read(path) else {
        return PersistedGeminiConfig::default();
    };
    let mut cfg: PersistedGeminiConfig = serde_json::from_slice(&bytes).unwrap_or_default();
    if validate_gemini_model(&cfg.model).is_err() {
        cfg.model = default_gemini_model();
    }
    cfg
}

fn save_persisted_gemini_config(
    data_dir: &Path,
    cfg: &PersistedGeminiConfig,
) -> Result<(), String> {
    fs::create_dir_all(data_dir).map_err(|e| format!("failed to create data dir: {e}"))?;
    let json = serde_json::to_vec_pretty(cfg)
        .map_err(|e| format!("failed to serialize gemini config: {e}"))?;
    let path = gemini_config_path(data_dir);
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, json).map_err(|e| format!("failed to write gemini config: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("failed to commit gemini config: {e}"))?;
    Ok(())
}

pub fn get_gemini_provider_config(data_dir: &Path) -> GeminiProviderConfigDto {
    let cfg = load_persisted_gemini_config(data_dir);
    let stored_key = os_store::load_os_token(data_dir, GEMINI_OS_ACCOUNT_ID);
    GeminiProviderConfigDto {
        enabled: cfg.enabled,
        model: cfg.model,
        has_api_key: stored_key.as_deref().is_some_and(|k| !k.trim().is_empty()),
        masked_key: stored_key.as_deref().map(mask_api_key),
        storage_backend: os_storage_backend_label(),
    }
}

pub fn save_gemini_provider_config(
    data_dir: &Path,
    enabled: Option<bool>,
    model: Option<&str>,
    api_key: Option<&str>,
    clear_api_key: bool,
) -> Result<GeminiProviderConfigDto, String> {
    let mut cfg = load_persisted_gemini_config(data_dir);
    if let Some(en) = enabled {
        cfg.enabled = en;
    }
    if let Some(m) = model {
        if !m.trim().is_empty() {
            cfg.model = validate_gemini_model(m)?;
        }
    }
    if clear_api_key {
        os_store::delete_os_token(data_dir, GEMINI_OS_ACCOUNT_ID);
    } else if let Some(raw_key) = api_key {
        let trimmed = raw_key.trim();
        if !trimmed.is_empty() {
            if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
                return Err("Gemini API key must not contain whitespace or control characters".to_string());
            }
            os_store::save_os_token(data_dir, GEMINI_OS_ACCOUNT_ID, trimmed)?;
        }
    }
    save_persisted_gemini_config(data_dir, &cfg)?;
    Ok(get_gemini_provider_config(data_dir))
}

pub fn load_gemini_api_key(data_dir: &Path) -> Option<String> {
    os_store::load_os_token(data_dir, GEMINI_OS_ACCOUNT_ID)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn repo_store_path(data_dir: &Path, canon_repo: &Path) -> PathBuf {
    let key = canon_repo.to_string_lossy();
    let digest = hex::encode(Sha256::digest(key.as_bytes()));
    data_dir.join("changelogs").join(format!("{digest}.json"))
}

fn load_repo_store(data_dir: &Path, canon_repo: &Path) -> RepoChangelogStore {
    let path = repo_store_path(data_dir, canon_repo);
    let default_cfg = RepoChangelogConfig::default_for_repo(canon_repo);
    let Ok(bytes) = fs::read(path) else {
        return RepoChangelogStore {
            config: default_cfg,
            entries: Vec::new(),
        };
    };
    let mut store: RepoChangelogStore = match serde_json::from_slice(&bytes) {
        Ok(s) => s,
        Err(_) => {
            return RepoChangelogStore {
                config: default_cfg,
                entries: Vec::new(),
            };
        }
    };
    if store.config.target_file.trim().is_empty() {
        store.config.target_file = default_target_file_for_repo(canon_repo);
    }
    if normalize_preset(Some(&store.config.preset)).is_err() {
        store.config.preset = default_preset();
    }
    if normalize_language(Some(&store.config.language)).is_err() {
        store.config.language = default_language();
    }
    store
}

fn save_repo_store(
    data_dir: &Path,
    canon_repo: &Path,
    store: &RepoChangelogStore,
) -> Result<(), String> {
    let path = repo_store_path(data_dir, canon_repo);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create changelogs dir: {e}"))?;
    }
    let json = serde_json::to_vec_pretty(store)
        .map_err(|e| format!("failed to serialize changelog store: {e}"))?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, json).map_err(|e| format!("failed to write changelog store: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("failed to commit changelog store: {e}"))?;
    Ok(())
}

pub fn get_repo_changelog_config(data_dir: &Path, canon_repo: &Path) -> RepoChangelogConfig {
    load_repo_store(data_dir, canon_repo).config
}

pub async fn save_repo_changelog_config(
    data_dir: &Path,
    canon_repo: &Path,
    mut cfg: RepoChangelogConfig,
) -> Result<RepoChangelogConfig, String> {
    cfg.preset = normalize_preset(Some(&cfg.preset))?;
    cfg.language = normalize_language(Some(&cfg.language))?;
    if cfg.target_file.trim().is_empty() {
        cfg.target_file = default_target_file_for_repo(canon_repo);
    } else {
        let trimmed = cfg.target_file.trim().replace('\\', "/");
        ensure_within_repo(canon_repo, &trimmed).map_err(|e| e.to_string())?;
        cfg.target_file = trimmed;
    }

    let mut clean_extras = Vec::new();
    for raw_extra in cfg.extra_repos {
        let trimmed = raw_extra.trim();
        if trimmed.is_empty() {
            continue;
        }
        let extra_canon = validate_repo_dir(Path::new(trimmed))
            .await
            .map_err(|e| format!("invalid extra repo: {e}"))?;
        if extra_canon != canon_repo {
            let s = extra_canon.to_string_lossy().to_string();
            if !clean_extras.contains(&s) {
                clean_extras.push(s);
            }
        }
    }
    cfg.extra_repos = clean_extras;
    cfg.ignore_patterns = cfg
        .ignore_patterns
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(50)
        .collect();
    cfg.custom_instructions = cfg.custom_instructions.trim().chars().take(2000).collect();
    if let Some(ref ck) = cfg.last_checkpoint_sha {
        let trimmed = ck.trim().to_string();
        if trimmed.is_empty() {
            cfg.last_checkpoint_sha = None;
        } else {
            validate_ref_or_rev(&trimmed, "last_checkpoint_sha").map_err(|e| e.to_string())?;
            cfg.last_checkpoint_sha = Some(trimmed);
        }
    }

    let mut store = load_repo_store(data_dir, canon_repo);
    store.config = cfg.clone();
    save_repo_store(data_dir, canon_repo, &store)?;
    Ok(cfg)
}

pub fn list_repo_changelog_entries(data_dir: &Path, canon_repo: &Path) -> Vec<ChangelogEntry> {
    load_repo_store(data_dir, canon_repo).entries
}

pub fn delete_repo_changelog_entry(
    data_dir: &Path,
    canon_repo: &Path,
    entry_id: &str,
) -> Result<bool, String> {
    let mut store = load_repo_store(data_dir, canon_repo);
    let before = store.entries.len();
    store.entries.retain(|e| e.id != entry_id);
    if store.entries.len() == before {
        return Ok(false);
    }
    save_repo_store(data_dir, canon_repo, &store)?;
    Ok(true)
}

fn generate_entry_id() -> String {
    let mut bytes = [0u8; 8];
    OsRng.fill_bytes(&mut bytes);
    format!("chg_{}", hex::encode(bytes))
}

fn build_gemini_client() -> Result<Client, String> {
    Client::builder()
        // Force HTTP/1.1 to avoid Windows Schannel HTTP/2 GOAWAY drops on large POST payloads.
        .http1_only()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(GEMINI_TIMEOUT_SECS))
        .user_agent(concat!("GitTD/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("failed to construct HTTP client: {e}"))
}

fn describe_reqwest_error(err: &reqwest::Error) -> String {
    use std::error::Error as StdError;
    let kind = if err.is_timeout() {
        "timed out"
    } else if err.is_connect() {
        "connection error"
    } else {
        "request error"
    };
    let mut chain = vec![format!("{kind}: {err}")];
    let mut src = err.source();
    let mut depth = 0usize;
    while let Some(cause) = src {
        let msg = cause.to_string();
        if !chain.last().is_some_and(|prev| prev.contains(&msg)) {
            chain.push(msg);
        }
        src = cause.source();
        depth += 1;
        if depth >= 4 {
            break;
        }
    }
    chain.join(" -> ")
}

#[derive(Debug, Deserialize)]
struct GeminiModelsListResponse {
    #[serde(default)]
    models: Vec<GeminiModelInfo>,
}

#[derive(Debug, Deserialize)]
struct GeminiModelInfo {
    name: String,
    #[serde(default, rename = "supportedGenerationMethods")]
    supported_generation_methods: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct GeminiGenerateResponse {
    #[serde(default)]
    candidates: Vec<GeminiCandidate>,
    #[serde(default)]
    error: Option<GeminiApiErrorBody>,
}

#[derive(Debug, Deserialize)]
struct GeminiCandidate {
    #[serde(default)]
    content: Option<GeminiContent>,
}

#[derive(Debug, Deserialize)]
struct GeminiContent {
    #[serde(default)]
    parts: Vec<GeminiPart>,
}

#[derive(Debug, Deserialize)]
struct GeminiPart {
    #[serde(default)]
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GeminiApiErrorBody {
    #[serde(default)]
    message: Option<String>,
}

fn sanitize_gemini_error(raw: &str, api_key: &str) -> String {
    let scrubbed = redact_error_text(raw, &[api_key]);
    let (redacted, _) = redact_secrets_in_text(&scrubbed);
    redacted
}

#[derive(Debug, Clone)]
pub struct GeminiCallError {
    pub status: Option<u16>,
    pub message: String,
}

pub fn is_failover_status(status: Option<u16>) -> bool {
    status.is_none() || matches!(status, Some(404 | 408 | 429 | 500 | 502 | 503 | 504))
}

pub fn build_fallback_candidates(preferred_model: &str) -> Vec<String> {
    let mut out = Vec::new();
    let pref = preferred_model.trim();
    if !pref.is_empty() {
        out.push(pref.to_string());
    }
    for &m in FALLBACK_GEMINI_MODELS {
        if !out.iter().any(|existing| existing == m) {
            out.push(m.to_string());
        }
    }
    out
}

pub fn is_usable_text_gemini_model(name: &str) -> bool {
    if !name.starts_with("gemini-") || validate_gemini_model(name).is_err() {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    !["embedding", "aqa", "imagen", "veo", "tts", "audio", "thinking-exp", "image"]
        .iter()
        .any(|needle| lower.contains(needle))
}

fn parse_gemini_version_tuple(name: &str) -> (u32, u32) {
    let after = name.strip_prefix("gemini-").unwrap_or(name);
    let mut parts = after.split('-');
    let Some(ver) = parts.next() else {
        return (0, 0);
    };
    let mut nums = ver.split('.');
    let major = nums.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    let minor = nums.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    (major, minor)
}

pub fn filter_and_sort_gemini_models(raw_models: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut models: Vec<String> = raw_models
        .into_iter()
        .map(|s| s.strip_prefix("models/").unwrap_or(&s).trim().to_string())
        .filter(|name| is_usable_text_gemini_model(name))
        .collect();
    models.sort();
    models.dedup();
    models.sort_by(|a, b| {
        let la = a.to_ascii_lowercase();
        let lb = b.to_ascii_lowercase();
        let key_a = (
            !la.contains("flash"),
            std::cmp::Reverse(parse_gemini_version_tuple(&la)),
            la.contains("lite"),
            la.contains("preview") || la.contains("-exp"),
            la,
        );
        let key_b = (
            !lb.contains("flash"),
            std::cmp::Reverse(parse_gemini_version_tuple(&lb)),
            lb.contains("lite"),
            lb.contains("preview") || lb.contains("-exp"),
            lb,
        );
        key_a.cmp(&key_b)
    });
    models
}

pub async fn test_gemini_key(api_key: &str) -> Result<Vec<String>, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("No Gemini API key configured".to_string());
    }
    let client = build_gemini_client()?;
    let url = format!("{GEMINI_API_BASE}/models");
    let resp = client
        .get(url)
        .header("x-goog-api-key", trimmed)
        .send()
        .await
        .map_err(|e| {
            sanitize_gemini_error(
                &format!("Gemini connection failed ({})", describe_reqwest_error(&e)),
                trimmed,
            )
        })?;

    let status = resp.status();
    let body = resp.text().await.map_err(|e| {
        sanitize_gemini_error(
            &format!("failed reading Gemini response ({})", describe_reqwest_error(&e)),
            trimmed,
        )
    })?;

    if !status.is_success() {
        let msg = serde_json::from_str::<GeminiGenerateResponse>(&body)
            .ok()
            .and_then(|g| g.error)
            .and_then(|e| e.message)
            .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        return Err(sanitize_gemini_error(&format!("Gemini API rejected key: {msg}"), trimmed));
    }

    let parsed: GeminiModelsListResponse = serde_json::from_str(&body)
        .map_err(|e| format!("failed to parse Gemini models list: {e}"))?;

    let models = filter_and_sort_gemini_models(
        parsed
            .models
            .into_iter()
            .filter(|m| {
                m.supported_generation_methods
                    .iter()
                    .any(|meth| meth == "generateContent")
            })
            .map(|m| m.name),
    );
    Ok(models)
}

fn strip_accidental_markdown_fence(raw: &str) -> String {
    let trimmed = raw.trim();
    let Some(rest) = trimmed.strip_prefix("```") else {
        return trimmed.to_string();
    };
    let mut lines = rest.lines();
    let first_line = lines.next().unwrap_or("");
    if !matches!(
        first_line.trim().to_ascii_lowercase().as_str(),
        "" | "markdown" | "md" | "json"
    ) {
        return trimmed.to_string();
    }
    let body: Vec<&str> = lines.collect();
    if body
        .last()
        .is_some_and(|last| last.trim() == "```")
    {
        body[..body.len() - 1].join("\n").trim().to_string()
    } else {
        trimmed.to_string()
    }
}

async fn call_gemini_generate_with_status(
    api_key: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
    json_mode: bool,
) -> Result<String, GeminiCallError> {
    let safe_model = validate_gemini_model(model).map_err(|message| GeminiCallError {
        status: Some(400),
        message,
    })?;
    let trimmed_key = api_key.trim();
    if trimmed_key.is_empty() {
        return Err(GeminiCallError {
            status: Some(401),
            message: "No Gemini API key configured".to_string(),
        });
    }

    let client = build_gemini_client().map_err(|message| GeminiCallError {
        status: None,
        message,
    })?;
    let url = format!("{GEMINI_API_BASE}/models/{safe_model}:generateContent");

    let mut gen_cfg = serde_json::json!({
        "temperature": 0.25,
        "maxOutputTokens": 4096,
    });
    if json_mode {
        if let Some(obj) = gen_cfg.as_object_mut() {
            obj.insert(
                "responseMimeType".to_string(),
                serde_json::Value::String("application/json".to_string()),
            );
        }
    }

    let payload = serde_json::json!({
        "systemInstruction": {
            "parts": [{ "text": system_prompt }]
        },
        "contents": [{
            "role": "user",
            "parts": [{ "text": user_prompt }]
        }],
        "generationConfig": gen_cfg,
    });

    let resp = client
        .post(url)
        .header("x-goog-api-key", trimmed_key)
        .json(&payload)
        .send()
        .await
        .map_err(|e| GeminiCallError {
            status: None,
            message: sanitize_gemini_error(
                &format!("Gemini request failed ({})", describe_reqwest_error(&e)),
                trimmed_key,
            ),
        })?;

    let status = resp.status();
    let body = resp.text().await.map_err(|e| GeminiCallError {
        status: None,
        message: sanitize_gemini_error(
            &format!("failed reading Gemini response ({})", describe_reqwest_error(&e)),
            trimmed_key,
        ),
    })?;

    if !status.is_success() {
        let msg = serde_json::from_str::<GeminiGenerateResponse>(&body)
            .ok()
            .and_then(|g| g.error)
            .and_then(|e| e.message)
            .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        return Err(GeminiCallError {
            status: Some(status.as_u16()),
            message: sanitize_gemini_error(
                &format!("Gemini API error ({}): {msg}", status.as_u16()),
                trimmed_key,
            ),
        });
    }

    let parsed: GeminiGenerateResponse = serde_json::from_str(&body).map_err(|e| GeminiCallError {
        status: None,
        message: format!("failed to decode Gemini response: {e}"),
    })?;
    if let Some(err) = parsed.error.and_then(|e| e.message) {
        return Err(GeminiCallError {
            status: Some(status.as_u16()),
            message: sanitize_gemini_error(&format!("Gemini API error: {err}"), trimmed_key),
        });
    }

    let text: String = parsed
        .candidates
        .into_iter()
        .next()
        .and_then(|c| c.content)
        .map(|c| {
            c.parts
                .into_iter()
                .filter_map(|p| p.text)
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default();

    let cleaned = strip_accidental_markdown_fence(&text);
    if cleaned.is_empty() {
        return Err(GeminiCallError {
            status: None,
            message: "Gemini returned an empty response".to_string(),
        });
    }
    Ok(cleaned)
}

pub async fn call_gemini_generate(
    api_key: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
    json_mode: bool,
) -> Result<String, String> {
    call_gemini_generate_with_status(api_key, model, system_prompt, user_prompt, json_mode)
        .await
        .map_err(|e| e.message)
}

pub async fn call_gemini_generate_resilient(
    api_key: &str,
    preferred_model: &str,
    system_prompt: &str,
    user_prompt: &str,
    json_mode: bool,
) -> Result<(String, String), String> {
    call_gemini_generate_resilient_inner(
        None,
        api_key,
        preferred_model,
        system_prompt,
        user_prompt,
        json_mode,
    )
    .await
}

async fn call_gemini_generate_resilient_inner(
    migrate_data_dir: Option<&Path>,
    api_key: &str,
    preferred_model: &str,
    system_prompt: &str,
    user_prompt: &str,
    json_mode: bool,
) -> Result<(String, String), String> {
    let candidates = build_fallback_candidates(preferred_model);
    let primary = candidates
        .first()
        .cloned()
        .unwrap_or_else(|| DEFAULT_GEMINI_MODEL.to_string());

    let mut last_err = match call_gemini_generate_with_status(
        api_key,
        &primary,
        system_prompt,
        user_prompt,
        json_mode,
    )
    .await
    {
        Ok(text) => return Ok((primary, text)),
        Err(err) => err,
    };

    let primary_was_404 = last_err.status == Some(404);

    // On rate limit or server overload, pause briefly and retry primary once;
    // on transport/timeout (status: None), skip waiting and immediately fail over to a faster sibling.
    if matches!(last_err.status, Some(429 | 500 | 502 | 503 | 504)) {
        tokio::time::sleep(Duration::from_millis(1200)).await;
        match call_gemini_generate_with_status(
            api_key,
            &primary,
            system_prompt,
            user_prompt,
            json_mode,
        )
        .await
        {
            Ok(text) => return Ok((primary, text)),
            Err(err) => last_err = err,
        }
    }

    if !is_failover_status(last_err.status) {
        return Err(last_err.message);
    }

    let maybe_migrate = |actual_model: &str| {
        if primary_was_404 && actual_model != primary {
            if let Some(dir) = migrate_data_dir {
                let _ = save_gemini_provider_config(dir, None, Some(actual_model), None, false);
            }
        }
    };

    let mut tried = vec![primary.clone()];
    for candidate in candidates.into_iter().skip(1) {
        if tried.len() >= 3 {
            break;
        }
        if tried.iter().any(|t| t == &candidate) {
            continue;
        }
        tried.push(candidate.clone());
        match call_gemini_generate_with_status(
            api_key,
            &candidate,
            system_prompt,
            user_prompt,
            json_mode,
        )
        .await
        {
            Ok(text) => {
                maybe_migrate(&candidate);
                return Ok((candidate, text));
            }
            Err(err) => {
                if !is_failover_status(err.status) {
                    return Err(err.message);
                }
                last_err = err;
            }
        }
    }

    if let Ok(discovered) = test_gemini_key(api_key).await {
        let mut extra_attempts = 0usize;
        for candidate in discovered {
            if extra_attempts >= 2 {
                break;
            }
            if tried.iter().any(|t| t == &candidate) {
                continue;
            }
            extra_attempts += 1;
            tried.push(candidate.clone());
            match call_gemini_generate_with_status(
                api_key,
                &candidate,
                system_prompt,
                user_prompt,
                json_mode,
            )
            .await
            {
                Ok(text) => {
                    maybe_migrate(&candidate);
                    return Ok((candidate, text));
                }
                Err(err) => {
                    if !is_failover_status(err.status) {
                        return Err(err.message);
                    }
                    last_err = err;
                }
            }
        }
    }

    Err(last_err.message)
}

pub fn redact_digests(digests: &mut [ChangelogDigest]) -> usize {
    let mut total = 0usize;
    for digest in digests {
        for subject in &mut digest.commit_subjects {
            let (scrubbed, count) = redact_secrets_in_text(subject);
            *subject = scrubbed;
            total += count;
        }
        for file in &mut digest.files {
            if !file.patch_excerpt.is_empty() {
                let (scrubbed, count) = redact_secrets_in_text(&file.patch_excerpt);
                file.patch_excerpt = scrubbed;
                total += count;
            }
        }
    }
    total
}

fn build_changelog_prompts(
    digests: &[ChangelogDigest],
    preset: &str,
    language: &str,
    date_str: &str,
    custom_instructions: &str,
) -> (String, String) {
    let lang_label = if language == "en" {
        "English"
    } else {
        "Vietnamese (Tiếng Việt)"
    };

    let format_rules = match preset {
        "fairvalue" => format!(
            "Format STRICTLY for Fair Value's end-user `CHANGELOG.md`:\n\
- Start directly with `## {date_str} — <Tiêu đề ngắn 4-8 từ dễ hiểu cho người dùng cuối>` (no `# ` H1 header, no preamble).\n\
- Include ONLY non-empty subsections from: `### Mới`, `### Cải tiến`, `### Sửa lỗi`, `### Thay đổi` (or English equivalents ONLY if language is English: `### Added`, `### Improved`, `### Fixed`, `### Changed`).\n\
- Merge related frontend + backend changes into 3–8 concise, friendly bullets. Every bullet MUST follow: `- **<Tên màn hình / Chức năng bằng ngôn ngữ tự nhiên>:** <1 short friendly sentence explaining what the end user sees or gets, with **key points** bolded>.`\n\
- Translate folder/module paths into natural screen names (e.g. `Hợp đồng bán hàng`, `So sánh tài sản`, `Tài khoản ngân hàng`, `Chứng thư & Xuất PDF`, `Bảng tổng quan`).\n\
- STRICTLY FORBIDDEN in output: raw file names (`.tsx`, `.py`, `.rs`, `.css`, `.md`), function/component/interface names (`def ...`, `const ...`, `React.FC`, `interface`), line counts (`+100/-20`), or developer jargon (`refactor`, `endpoint`, `props`, `state`, `CI/CD`, `Cargo.toml`, `README`).\n\
- Style examples to match:\n\
  - `- **Hợp đồng bán hàng:** bấm một bước ở Tiến độ xử lý để lọc bảng và số liệu theo bước đó. Bấm lại để bỏ lọc.`\n\
  - `- **Hợp đồng bán hàng:** lọc nhanh hơn, có hiệu ứng chờ khi đang tải.`\n\
  - `- **Tài khoản ngân hàng:** **tạm dừng đồng bộ BIDV** trong lúc chờ API mới.`"
        ),
        "team_update" => format!(
            "Format as a concise team chat update (Zalo / Slack) grouped by feature/module:\n\
- Start with `## {date_str} — <Title>`.\n\
- Use clear short bullets `- **<Feature/Module>:** <practical summary of changes & impact>`."
        ),
        "keep_a_changelog" => format!(
            "Format strictly as Keep a Changelog:\n\
- Start with `## [{date_str}] — <Title>`.\n\
- Include only non-empty subsections among `### Added`, `### Changed`, `### Fixed`, `### Removed`."
        ),
        "pr_description" => {
            "Format as a Pull Request / Merge Request description:\n\
- Include `## Summary`, `## Key Changes`, and `## Testing / Impact`."
                .to_string()
        }
        _ => String::new(),
    };

    let system_prompt = format!(
        "You are an expert software release note writer inside Git TD.\n\
Language: {lang_label}.\n\
CRITICAL RULE: Ignore uninformative or generic commit messages such as \"update\", \"fix\", \"wip\", \"test\", or \"Merge branch ...\". Derive the REAL functional, UI, API, and bugfix changes directly by analyzing the actual git code diffs, UI labels, routes, and logic below.\n\
Output pure Markdown only (do not wrap the entire output in ```markdown code fences).\n\n\
{format_rules}{custom_note}",
        custom_note = if custom_instructions.trim().is_empty() {
            String::new()
        } else {
            format!("\n\nAdditional user instructions:\n{}", custom_instructions.trim())
        }
    );

    let has_product_files = preset != "fairvalue"
        || digests
            .iter()
            .any(|d| d.files.iter().any(|f| !is_dev_infra_file(&f.path)));

    let mut user_prompt = String::new();
    for digest in digests {
        user_prompt.push_str(&format!(
            "=== REPOSITORY: {} ({}) ===\nBranch: {} | Scope: {} | Commits: {} | +{} -{} lines\n",
            digest.repo_name,
            digest.repo_path,
            digest.branch.as_deref().unwrap_or("unknown"),
            digest.scope_label,
            digest.commit_count,
            digest.total_additions,
            digest.total_deletions,
        ));
        if !digest.modules.is_empty() {
            user_prompt.push_str(&format!("Modules: {}\n", digest.modules.join(", ")));
        }
        if !digest.commit_subjects.is_empty() {
            user_prompt.push_str("Commit messages (reference only, may be uninformative):\n");
            for subj in digest.commit_subjects.iter().take(20) {
                user_prompt.push_str(&format!("  - {subj}\n"));
            }
        }
        user_prompt.push_str("Changed files & real code diff excerpts:\n");
        for file in &digest.files {
            if preset == "fairvalue" && has_product_files && is_dev_infra_file(&file.path) {
                continue;
            }
            if let Some(reason) = &file.omitted_reason {
                user_prompt.push_str(&format!(
                    "- [{}] {} (+{} -{}) [omitted: {}]\n",
                    file.status, file.path, file.additions, file.deletions, reason
                ));
                continue;
            }
            user_prompt.push_str(&format!(
                "\n--- File: {} [{}] module={} (+{} -{}) ---\n",
                file.path, file.status, file.module, file.additions, file.deletions
            ));
            if !file.symbols.is_empty() {
                user_prompt.push_str(&format!("Symbols: {}\n", file.symbols.join(" | ")));
            }
            if !file.patch_excerpt.is_empty() {
                user_prompt.push_str(&file.patch_excerpt);
                if !file.patch_excerpt.ends_with('\n') {
                    user_prompt.push('\n');
                }
            }
        }
        user_prompt.push('\n');
    }

    (system_prompt, user_prompt)
}

fn extract_title_from_markdown(markdown: &str, fallback: &str) -> String {
    for line in markdown.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("## ") {
            let clean = rest.trim();
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    fallback.to_string()
}

fn extract_heading_date_token(markdown: &str) -> Option<String> {
    for line in markdown.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("## ") {
            let cleaned = rest.trim().trim_start_matches('[');
            let token: String = cleaned
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
                .collect();
            let digits: String = token.chars().filter(|c| c.is_ascii_digit()).collect();
            if digits.len() == 8 {
                return Some(digits);
            }
        }
    }
    None
}

pub struct GenerateChangelogOptions<'a> {
    pub repo_raw: &'a str,
    pub extra_repos_override: Option<Vec<String>>,
    pub scope: ChangelogScope,
    pub preset: Option<&'a str>,
    pub language: Option<&'a str>,
    pub engine: Option<&'a str>,
    pub save_entry: bool,
    pub update_checkpoint: bool,
    pub custom_instructions: Option<&'a str>,
}

pub async fn generate_changelog_for_repo(
    state: &Arc<AppState>,
    opts: GenerateChangelogOptions<'_>,
) -> Result<ChangelogGenerateResult, String> {
    let GenerateChangelogOptions {
        repo_raw,
        extra_repos_override,
        scope,
        preset: preset_opt,
        language: language_opt,
        engine: engine_opt,
        save_entry,
        update_checkpoint,
        custom_instructions: custom_instructions_opt,
    } = opts;
    let canon_repo = validate_repo_dir(Path::new(repo_raw.trim()))
        .await
        .map_err(|e| e.to_string())?;
    let cfg = get_repo_changelog_config(&state.data_dir, &canon_repo);

    let preset = normalize_preset(preset_opt.or(Some(cfg.preset.as_str())))?;
    let language = normalize_language(language_opt.or(Some(cfg.language.as_str())))?;
    let engine = normalize_engine(engine_opt)?;
    let custom_instructions = custom_instructions_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(cfg.custom_instructions.as_str())
        .to_string();

    let extra_raw_list = extra_repos_override.unwrap_or_else(|| cfg.extra_repos.clone());
    let mut repo_paths = vec![canon_repo.clone()];
    let mut extra_canon_strs = Vec::new();
    for extra in extra_raw_list {
        let trimmed = extra.trim();
        if trimmed.is_empty() {
            continue;
        }
        let extra_canon = validate_repo_dir(Path::new(trimmed))
            .await
            .map_err(|e| format!("invalid extra repository '{trimmed}': {e}"))?;
        if !repo_paths.contains(&extra_canon) {
            extra_canon_strs.push(extra_canon.to_string_lossy().to_string());
            repo_paths.push(extra_canon);
        }
    }

    let per_repo_budget = DEFAULT_MAX_DIFF_BYTES / repo_paths.len().max(1);
    let mut digests = Vec::with_capacity(repo_paths.len());
    for rp in &repo_paths {
        let d = extract_changelog_digest(rp, &scope, &cfg.ignore_patterns, per_repo_budget.max(8_000))
            .await
            .map_err(|e| e.to_string())?;
        digests.push(d);
    }

    let redacted_secrets = redact_digests(&mut digests);
    let date_str = Utc::now().format("%Y.%m.%d").to_string();

    let gemini_cfg = load_persisted_gemini_config(&state.data_dir);
    let gemini_key = load_gemini_api_key(&state.data_dir);

    let mut fallback_reason: Option<String> = None;
    let (engine_used, title, markdown) = match engine.as_str() {
        "offline" => {
            let (t, md) = summarize_digests_offline(&digests, &preset, &language, &date_str);
            ("offline".to_string(), t, md)
        }
        "gemini" => {
            let key = gemini_key.ok_or_else(|| {
                "Gemini API key is not configured. Open Settings -> AI & Changelog to add your Gemini key."
                    .to_string()
            })?;
            if !gemini_cfg.enabled {
                return Err(
                    "Gemini integration is disabled in Settings -> AI & Changelog.".to_string(),
                );
            }
            let (sys_p, usr_p) =
                build_changelog_prompts(&digests, &preset, &language, &date_str, &custom_instructions);
            let (used_model, raw_md) = call_gemini_generate_resilient_inner(
                Some(&state.data_dir),
                &key,
                &gemini_cfg.model,
                &sys_p,
                &usr_p,
                false,
            )
            .await?;
            let (clean_md, extra_redactions) = redact_secrets_in_text(&raw_md);
            let _ = extra_redactions;
            let title = extract_title_from_markdown(&clean_md, &format!("{date_str} Changelog"));
            (used_model, title, clean_md)
        }
        _ => {
            // auto
            if gemini_cfg.enabled {
                if let Some(key) = gemini_key {
                    let (sys_p, usr_p) = build_changelog_prompts(
                        &digests,
                        &preset,
                        &language,
                        &date_str,
                        &custom_instructions,
                    );
                    match call_gemini_generate_resilient_inner(
                        Some(&state.data_dir),
                        &key,
                        &gemini_cfg.model,
                        &sys_p,
                        &usr_p,
                        false,
                    )
                    .await
                    {
                        Ok((used_model, raw_md)) => {
                            let (clean_md, _) = redact_secrets_in_text(&raw_md);
                            let title = extract_title_from_markdown(
                                &clean_md,
                                &format!("{date_str} Changelog"),
                            );
                            (used_model, title, clean_md)
                        }
                        Err(err) => {
                            fallback_reason = Some(err);
                            let (t, md) =
                                summarize_digests_offline(&digests, &preset, &language, &date_str);
                            ("offline".to_string(), t, md)
                        }
                    }
                } else {
                    fallback_reason =
                        Some("Gemini API key not configured; used offline diff summarizer".to_string());
                    let (t, md) = summarize_digests_offline(&digests, &preset, &language, &date_str);
                    ("offline".to_string(), t, md)
                }
            } else {
                fallback_reason =
                    Some("Gemini integration disabled; used offline diff summarizer".to_string());
                let (t, md) = summarize_digests_offline(&digests, &preset, &language, &date_str);
                ("offline".to_string(), t, md)
            }
        }
    };

    let primary = &digests[0];
    let files_changed: usize = digests.iter().map(|d| d.total_files).sum();
    let additions: usize = digests.iter().map(|d| d.total_additions).sum();
    let deletions: usize = digests.iter().map(|d| d.total_deletions).sum();

    let entry = ChangelogEntry {
        id: generate_entry_id(),
        created_at: Utc::now().to_rfc3339(),
        repo_path: canon_repo.to_string_lossy().to_string(),
        extra_repos: extra_canon_strs,
        scope_label: primary.scope_label.clone(),
        engine: engine_used.clone(),
        preset: preset.clone(),
        language: language.clone(),
        title,
        markdown,
        redacted_secrets,
        files_changed,
        additions,
        deletions,
        base_sha: primary.base_sha.clone(),
        head_sha: primary.head_sha.clone(),
        exported_to: None,
    };

    if save_entry || update_checkpoint {
        let mut store = load_repo_store(&state.data_dir, &canon_repo);
        if save_entry {
            store.entries.insert(0, entry.clone());
            store.entries.truncate(MAX_CHANGELOG_ENTRIES);
        }
        if update_checkpoint {
            if let Some(sha) = &primary.head_sha {
                store.config.last_checkpoint_sha = Some(sha.clone());
            }
        }
        save_repo_store(&state.data_dir, &canon_repo, &store)?;
    }

    Ok(ChangelogGenerateResult {
        entry,
        engine_used,
        fallback_reason,
        digests,
    })
}

pub struct ExportChangelogOptions<'a> {
    pub markdown: &'a str,
    pub target_file: Option<&'a str>,
    pub merge_same_day: Option<bool>,
    pub preset: Option<&'a str>,
    pub entry_id: Option<&'a str>,
    pub update_checkpoint: bool,
    pub head_sha: Option<&'a str>,
}

pub fn export_changelog_to_repo_file(
    data_dir: &Path,
    canon_repo: &Path,
    opts: ExportChangelogOptions<'_>,
) -> Result<ChangelogExportResult, String> {
    let ExportChangelogOptions {
        markdown,
        target_file: target_file_opt,
        merge_same_day: merge_same_day_opt,
        preset: preset_opt,
        entry_id: entry_id_opt,
        update_checkpoint,
        head_sha: head_sha_opt,
    } = opts;
    let mut store = load_repo_store(data_dir, canon_repo);
    let target_rel = target_file_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.replace('\\', "/"))
        .unwrap_or_else(|| {
            if store.config.target_file.trim().is_empty() {
                default_target_file_for_repo(canon_repo)
            } else {
                store.config.target_file.clone()
            }
        });

    let full_path = ensure_within_repo(canon_repo, &target_rel).map_err(|e| e.to_string())?;
    let preset = normalize_preset(preset_opt.or(Some(store.config.preset.as_str())))?;
    let merge_same_day = merge_same_day_opt.unwrap_or(store.config.merge_same_day);

    let existing = fs::read_to_string(&full_path).unwrap_or_default();
    let merged_same_day = merge_same_day
        && !existing.trim().is_empty()
        && extract_heading_date_token(&existing)
            .zip(extract_heading_date_token(markdown))
            .is_some_and(|(a, b)| a == b);

    let final_content =
        merge_into_changelog_markdown(&existing, markdown, merge_same_day, &preset);

    if let Some(parent) = full_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create target folder: {e}"))?;
    }
    fs::write(&full_path, final_content.as_bytes())
        .map_err(|e| format!("failed to write '{}': {e}", full_path.display()))?;

    let mut store_dirty = false;
    if let Some(eid) = entry_id_opt {
        if let Some(entry) = store.entries.iter_mut().find(|e| e.id == eid) {
            entry.exported_to = Some(target_rel.clone());
            store_dirty = true;
        }
    }
    if update_checkpoint {
        if let Some(sha) = head_sha_opt.map(str::trim).filter(|s| !s.is_empty()) {
            validate_ref_or_rev(sha, "head_sha").map_err(|e| e.to_string())?;
            store.config.last_checkpoint_sha = Some(sha.to_string());
            store_dirty = true;
        }
    }
    if store_dirty {
        save_repo_store(data_dir, canon_repo, &store)?;
    }

    Ok(ChangelogExportResult {
        ok: true,
        target_file: target_rel,
        full_path: full_path.to_string_lossy().to_string(),
        merged_same_day,
        bytes_written: final_content.len(),
    })
}

#[derive(Debug, Deserialize)]
struct GeminiCommitJson {
    summary: String,
    #[serde(default)]
    description: String,
}

pub async fn generate_commit_message_for_repo(
    state: &Arc<AppState>,
    repo_raw: &str,
    language_opt: Option<&str>,
    engine_opt: Option<&str>,
) -> Result<CommitMessageSuggestionResult, String> {
    let canon_repo = validate_repo_dir(Path::new(repo_raw.trim()))
        .await
        .map_err(|e| e.to_string())?;
    let cfg = get_repo_changelog_config(&state.data_dir, &canon_repo);
    let language = normalize_language(language_opt.or(Some(cfg.language.as_str())))?;
    let engine = normalize_engine(engine_opt)?;

    let mut digest = extract_commit_message_digest(&canon_repo, DEFAULT_MAX_DIFF_BYTES)
        .await
        .map_err(|e| e.to_string())?;
    if digest.files.is_empty() {
        return Err("No staged or working tree changes to summarize".to_string());
    }

    let redacted_secrets = redact_digests(std::slice::from_mut(&mut digest));
    let gemini_cfg = load_persisted_gemini_config(&state.data_dir);
    let gemini_key = load_gemini_api_key(&state.data_dir);

    let mut fallback_reason: Option<String> = None;
    let use_gemini = match engine.as_str() {
        "offline" => false,
        "gemini" => {
            if gemini_key.is_none() {
                return Err(
                    "Gemini API key is not configured. Open Settings -> AI & Changelog."
                        .to_string(),
                );
            }
            if !gemini_cfg.enabled {
                return Err("Gemini integration is disabled in Settings.".to_string());
            }
            true
        }
        _ => gemini_cfg.enabled && gemini_key.is_some(),
    };

    if use_gemini {
        if let Some(key) = gemini_key {
            let lang_label = if language == "en" {
                "English"
            } else {
                "concise English Conventional Commit summary (or Vietnamese if clearest) with clear bullet description"
            };
            let sys_prompt = format!(
                "You write accurate git commit messages from real code diffs.\n\
Language preference: {lang_label}.\n\
Return strict JSON object `{{\"summary\": \"<72 chars max Conventional Commit like feat(scope): ...>\", \"description\": \"<optional 1-4 concise bullet lines starting with - >\"}}`."
            );
            let (_, user_prompt) = build_changelog_prompts(
                std::slice::from_ref(&digest),
                "fairvalue",
                &language,
                &Utc::now().format("%Y.%m.%d").to_string(),
                "",
            );
            match call_gemini_generate_resilient_inner(
                Some(&state.data_dir),
                &key,
                &gemini_cfg.model,
                &sys_prompt,
                &user_prompt,
                true,
            )
            .await
            {
                Ok((used_model, raw_json)) => {
                    if let Ok(parsed) = serde_json::from_str::<GeminiCommitJson>(&raw_json) {
                        let (clean_summary, _) = redact_secrets_in_text(parsed.summary.trim());
                        let (clean_desc, _) = redact_secrets_in_text(parsed.description.trim());
                        if !clean_summary.is_empty() {
                            return Ok(CommitMessageSuggestionResult {
                                summary: clean_summary.chars().take(72).collect(),
                                description: clean_desc,
                                engine_used: used_model,
                                fallback_reason: None,
                                redacted_secrets,
                            });
                        }
                    }
                    fallback_reason =
                        Some("Gemini returned unparseable commit JSON; used offline heuristic".to_string());
                }
                Err(err) => {
                    if engine == "gemini" {
                        return Err(err);
                    }
                    fallback_reason = Some(err);
                }
            }
        }
    }

    let (summary, description) = suggest_commit_message_offline(&digest);
    let (clean_summary, _) = redact_secrets_in_text(&summary);
    let (clean_desc, _) = redact_secrets_in_text(&description);

    Ok(CommitMessageSuggestionResult {
        summary: clean_summary,
        description: clean_desc,
        engine_used: "offline".to_string(),
        fallback_reason,
        redacted_secrets,
    })
}

pub fn maybe_spawn_auto_changelog(
    state: Arc<AppState>,
    repo_path: PathBuf,
    trigger: AutoTrigger,
) {
    tokio::spawn(async move {
        let Ok(canon_repo) = validate_repo_dir(&repo_path).await else {
            return;
        };
        let cfg = get_repo_changelog_config(&state.data_dir, &canon_repo);
        if !cfg.enabled {
            return;
        }
        let trigger_active = match trigger {
            AutoTrigger::Commit => cfg.auto_on_commit,
            AutoTrigger::Push => cfg.auto_on_push,
        };
        if !trigger_active {
            return;
        }

        let scope = match trigger {
            AutoTrigger::Commit => ChangelogScope::LastNCommits {
                count: 1,
                include_wip: false,
            },
            AutoTrigger::Push => {
                if let Some(base) = cfg.last_checkpoint_sha.clone() {
                    ChangelogScope::SinceCommit {
                        base,
                        include_wip: false,
                    }
                } else {
                    ChangelogScope::Today { include_wip: false }
                }
            }
        };

        let repo_str = canon_repo.to_string_lossy().to_string();
        let Ok(gen_res) = generate_changelog_for_repo(
            &state,
            GenerateChangelogOptions {
                repo_raw: &repo_str,
                extra_repos_override: None,
                scope,
                preset: None,
                language: None,
                engine: Some("auto"),
                save_entry: true,
                update_checkpoint: false,
                custom_instructions: None,
            },
        )
        .await
        else {
            return;
        };

        if cfg.auto_write_file && gen_res.entry.files_changed > 0 {
            let _ = export_changelog_to_repo_file(
                &state.data_dir,
                &canon_repo,
                ExportChangelogOptions {
                    markdown: &gen_res.entry.markdown,
                    target_file: Some(&cfg.target_file),
                    merge_same_day: Some(cfg.merge_same_day),
                    preset: Some(&cfg.preset),
                    entry_id: Some(&gen_res.entry.id),
                    update_checkpoint: true,
                    head_sha: gen_res.entry.head_sha.as_deref(),
                },
            );
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ServerMode;
    use tempfile::TempDir;

    #[test]
    fn validate_gemini_model_accepts_valid_and_rejects_unsafe() {
        assert_eq!(validate_gemini_model("gemini-3.8-flash").unwrap(), "gemini-3.8-flash");
        assert_eq!(validate_gemini_model(" gemini-3.5-flash ").unwrap(), "gemini-3.5-flash");
        for bad in ["", "gemini/3.8", "../evil", "gemini 3.8", "model?key=1"] {
            assert!(validate_gemini_model(bad).is_err(), "expected '{bad}' to fail");
        }
    }

    #[test]
    fn failover_status_and_fallback_candidate_order() {
        assert!(is_failover_status(None));
        for failover in [404, 408, 429, 500, 502, 503, 504] {
            assert!(
                is_failover_status(Some(failover)),
                "expected failover for HTTP {failover}"
            );
        }
        for non_failover in [Some(400), Some(401), Some(403), Some(422)] {
            assert!(
                !is_failover_status(non_failover),
                "unexpected failover for {non_failover:?}"
            );
        }

        assert_eq!(
            build_fallback_candidates("gemini-3.8-flash"),
            vec![
                "gemini-3.8-flash",
                "gemini-3.5-flash",
                "gemini-3.5-flash-lite",
            ]
        );
        assert_eq!(
            build_fallback_candidates("gemini-3.5-pro"),
            vec![
                "gemini-3.5-pro",
                "gemini-3.8-flash",
                "gemini-3.5-flash",
                "gemini-3.5-flash-lite",
            ]
        );
    }

    #[test]
    fn filter_and_sort_gemini_models_prioritizes_newest_flash_and_excludes_nontext() {
        let filtered = filter_and_sort_gemini_models(vec![
            "models/gemini-2.5-pro".to_string(),
            "models/gemini-embedding-001".to_string(),
            "models/gemini-3.5-flash-tts".to_string(),
            "models/gemini-3.5-flash-image".to_string(),
            "models/gemini-2.5-flash-thinking-exp".to_string(),
            "models/gemini-3.5-flash-lite".to_string(),
            "models/gemini-3.8-pro".to_string(),
            "models/gemini-3.8-flash".to_string(),
            "models/gemini-3.5-flash".to_string(),
            "models/imagen-3.0-generate-002".to_string(),
            "models/veo-2.0".to_string(),
            "models/aqa".to_string(),
            "models/gemini-2.5-flash-native-audio-dialog".to_string(),
        ]);
        assert_eq!(
            filtered,
            vec![
                "gemini-3.8-flash",
                "gemini-3.5-flash",
                "gemini-3.5-flash-lite",
                "gemini-3.8-pro",
                "gemini-2.5-pro",
            ]
        );
    }

    #[test]
    fn mask_api_key_never_exposes_middle_chars() {
        let masked = mask_api_key(concat!("AIza", "SyDummySecretValue", "1234567890ABCD"));
        assert_eq!(masked, "AIza…ABCD");
        assert!(!masked.contains("DummySecret"));
        assert_eq!(mask_api_key("short"), "*****");
    }

    #[test]
    fn gemini_api_key_roundtrip_stores_encrypted_and_masks_dto() {
        let tmp = TempDir::new().expect("tempdir");
        let data_dir = tmp.path();
        let secret = concat!("AIza", "SyTestSecretKeyValue", "1234567890XYZ");

        let saved = save_gemini_provider_config(
            data_dir,
            Some(true),
            Some("gemini-3.5-flash"),
            Some(secret),
            false,
        )
        .expect("save gemini provider");
        assert!(saved.enabled);
        assert_eq!(saved.model, "gemini-3.5-flash");
        #[cfg(windows)]
        {
            assert!(saved.has_api_key);
            assert_eq!(saved.masked_key.as_deref(), Some("AIza…0XYZ"));
            assert_eq!(load_gemini_api_key(data_dir).as_deref(), Some(secret));
        }

        let cleared = save_gemini_provider_config(data_dir, None, None, None, true)
            .expect("clear gemini key");
        assert!(!cleared.has_api_key);
        assert!(cleared.masked_key.is_none());
        assert!(load_gemini_api_key(data_dir).is_none());
    }

    #[tokio::test]
    async fn prompt_builder_and_digest_redaction_scrub_all_secrets() {
        let tmp = TempDir::new().expect("tempdir");
        let state = AppState::new(ServerMode::Web, tmp.path().join("data"), "tok".to_string()).await;
        let _ = state;

        let secret_pat = concat!("ghp_", "1234567890", "abcdefghijklmnopqrstuvwxyz");
        let secret_gemini = concat!("AIza", "SyA1b2C3d4E5f6G7h8I9j0", "K1l2M3n4O5p6Q");
        let mut digests = vec![ChangelogDigest {
            repo_path: "/tmp/demo".to_string(),
            repo_name: "demo".to_string(),
            branch: Some("main".to_string()),
            head_sha: Some("abc1234".to_string()),
            base_sha: None,
            scope_label: "WIP".to_string(),
            commit_count: 1,
            commit_subjects: vec![format!("update with key {secret_gemini}")],
            total_files: 1,
            included_files: 1,
            omitted_files: 0,
            total_additions: 2,
            total_deletions: 0,
            modules: vec!["auth".to_string()],
            files: vec![gittd_core::ChangelogFileDigest {
                path: "src/auth.ts".to_string(),
                status: "M".to_string(),
                module: "auth".to_string(),
                additions: 2,
                deletions: 0,
                symbols: vec![],
                patch_excerpt: format!("+const token = \"{secret_pat}\";\n"),
                omitted_reason: None,
            }],
        }];

        let count = redact_digests(&mut digests);
        assert!(count >= 2, "expected >= 2 redacted secrets, got {count}");
        let (_sys, usr) = build_changelog_prompts(&digests, "fairvalue", "vi", "2026.12.10", "");
        assert!(!usr.contains(secret_pat), "PAT leaked into prompt");
        assert!(!usr.contains(secret_gemini), "Gemini key leaked into prompt");
        assert!(usr.contains("[REDACTED_SECRET]"));
    }

    #[test]
    fn fairvalue_prompt_filters_dev_infra_files_and_includes_examples() {
        let digests = vec![ChangelogDigest {
            repo_path: "/tmp/demo".to_string(),
            repo_name: "demo".to_string(),
            branch: Some("main".to_string()),
            head_sha: Some("abc1234".to_string()),
            base_sha: None,
            scope_label: "WIP".to_string(),
            commit_count: 1,
            commit_subjects: vec!["update".to_string()],
            total_files: 3,
            included_files: 3,
            omitted_files: 0,
            total_additions: 10,
            total_deletions: 2,
            modules: vec!["hop-dong-ban-hang".to_string()],
            files: vec![
                gittd_core::ChangelogFileDigest {
                    path: ".github/workflows/release.yml".to_string(),
                    status: "M".to_string(),
                    module: ".github".to_string(),
                    additions: 2,
                    deletions: 1,
                    symbols: vec![],
                    patch_excerpt: "+name: Release".to_string(),
                    omitted_reason: None,
                },
                gittd_core::ChangelogFileDigest {
                    path: "README.md".to_string(),
                    status: "M".to_string(),
                    module: "README.md".to_string(),
                    additions: 2,
                    deletions: 0,
                    symbols: vec![],
                    patch_excerpt: "+docs".to_string(),
                    omitted_reason: None,
                },
                gittd_core::ChangelogFileDigest {
                    path: "reactjs_webapp/src/pages/hop-dong-ban-hang/index.tsx".to_string(),
                    status: "M".to_string(),
                    module: "hop-dong-ban-hang".to_string(),
                    additions: 6,
                    deletions: 1,
                    symbols: vec![],
                    patch_excerpt: "+<Button>Lọc nhanh</Button>".to_string(),
                    omitted_reason: None,
                },
            ],
        }];

        let (sys, usr) = build_changelog_prompts(&digests, "fairvalue", "vi", "2026.12.10", "");
        assert!(sys.contains("tạm dừng đồng bộ BIDV"));
        assert!(sys.contains("STRICTLY FORBIDDEN"));
        assert!(!usr.contains(".github/workflows/release.yml"));
        assert!(!usr.contains("README.md"));
        assert!(usr.contains("reactjs_webapp/src/pages/hop-dong-ban-hang/index.tsx"));
    }
}
