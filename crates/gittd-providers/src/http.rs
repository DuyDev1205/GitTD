use crate::detect::reject_control_chars;
use crate::models::{redact_error_text, sanitize_reqwest_error, ProviderError, SecretToken};
use reqwest::{redirect, Client, Response, StatusCode};
use serde::de::DeserializeOwned;
use std::time::Duration;

pub(crate) fn build_http_client(allow_localhost_http: bool) -> Result<Client, ProviderError> {
    let policy = redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= 3 {
            return attempt.error("too many redirects");
        }
        let url = attempt.url();
        match url.scheme() {
            "https" => attempt.follow(),
            "http" if allow_localhost_http => {
                let is_local = url
                    .host_str()
                    .map(|h| {
                        let lower = h.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
                        lower == "localhost" || lower == "127.0.0.1" || lower == "::1"
                    })
                    .unwrap_or(false);
                if is_local {
                    attempt.follow()
                } else {
                    attempt.error("blocked non-localhost HTTP redirect")
                }
            }
            _ => attempt.error("blocked insecure redirect scheme"),
        }
    });

    Client::builder()
        .user_agent("GitTD/0.1.0")
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .redirect(policy)
        .build()
        .map_err(|e| sanitize_reqwest_error(e, &[]))
}

pub(crate) fn validate_segment(value: &str, name: &str) -> Result<(), ProviderError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ProviderError::InvalidInput(format!(
            "{name} must not be empty"
        )));
    }
    reject_control_chars(trimmed)?;
    if trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains('?')
        || trimmed.contains('#')
    {
        return Err(ProviderError::InvalidInput(format!(
            "{name} contains forbidden path or query characters"
        )));
    }
    Ok(())
}

pub(crate) fn validate_ref_or_path(value: &str, name: &str) -> Result<(), ProviderError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ProviderError::InvalidInput(format!(
            "{name} must not be empty"
        )));
    }
    reject_control_chars(trimmed)?;
    if trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.contains('?')
        || trimmed.contains('#')
    {
        return Err(ProviderError::InvalidInput(format!(
            "{name} contains forbidden characters"
        )));
    }
    Ok(())
}

pub(crate) fn secret_slice(token: Option<&SecretToken>) -> Vec<&str> {
    match token {
        Some(t) if !t.expose().is_empty() => vec![t.expose()],
        _ => Vec::new(),
    }
}

pub(crate) fn extract_error_message(body: &str) -> String {
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body) {
        for key in ["message", "error_description", "error"] {
            if let Some(s) = val.get(key).and_then(|v| v.as_str()) {
                return s.to_string();
            }
        }
        if let Some(obj) = val.get("error").and_then(|v| v.get("message")).and_then(|v| v.as_str()) {
            return obj.to_string();
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        "empty error response".to_string()
    } else if trimmed.len() > 300 {
        format!("{}...", &trimmed[..300])
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn map_status_error(
    status: StatusCode,
    retry_after: Option<u64>,
    body: &str,
    secrets: &[&str],
) -> ProviderError {
    let raw_msg = extract_error_message(body);
    let safe_msg = redact_error_text(&raw_msg, secrets);

    match status {
        StatusCode::UNAUTHORIZED => ProviderError::Unauthorized(safe_msg),
        StatusCode::FORBIDDEN => {
            let lower = safe_msg.to_ascii_lowercase();
            if retry_after.is_some() || lower.contains("rate limit") {
                ProviderError::RateLimited {
                    retry_after,
                    message: safe_msg,
                }
            } else {
                ProviderError::Forbidden(safe_msg)
            }
        }
        StatusCode::NOT_FOUND => ProviderError::NotFound(safe_msg),
        StatusCode::TOO_MANY_REQUESTS => ProviderError::RateLimited {
            retry_after,
            message: safe_msg,
        },
        _ => ProviderError::ApiError {
            status: status.as_u16(),
            message: safe_msg,
        },
    }
}

pub(crate) async fn read_json_response<T: DeserializeOwned>(
    resp: Response,
    secrets: &[&str],
) -> Result<T, ProviderError> {
    let status = resp.status();
    let retry_after = resp
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok());

    let text = resp
        .text()
        .await
        .map_err(|e| sanitize_reqwest_error(e, secrets))?;

    if !status.is_success() {
        return Err(map_status_error(status, retry_after, &text, secrets));
    }

    serde_json::from_str::<T>(&text).map_err(|e| {
        ProviderError::ParseError(redact_error_text(
            &format!("failed to parse JSON response: {e}"),
            secrets,
        ))
    })
}

pub(crate) fn percent_encode_path_segment(input: &str) -> String {
    url::form_urlencoded::byte_serialize(input.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}
