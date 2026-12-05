use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use gittd_core::GitError;
use gittd_providers::{redact_error_text, ProviderError};
use gittd_security::{SecretFinding, SecurityError};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct PushRejectedDto {
    pub local_ref: String,
    pub remote_ref: String,
    pub remote: String,
    pub branch: String,
    pub ahead: u32,
    pub behind: u32,
    pub can_fast_forward: bool,
}

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub code: Option<String>,
    pub secret_warnings: Option<Vec<SecretFinding>>,
    pub push_rejected: Option<Box<PushRejectedDto>>,
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    secret_warnings: Option<Vec<SecretFinding>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    push_rejected: Option<Box<PushRejectedDto>>,
}

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: redact_error_text(&msg.into(), &[]),
            code: None,
            secret_warnings: None,
            push_rejected: None,
        }
    }

    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            message: msg.into(),
            code: None,
            secret_warnings: None,
            push_rejected: None,
        }
    }

    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            message: msg.into(),
            code: None,
            secret_warnings: None,
            push_rejected: None,
        }
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: msg.into(),
            code: None,
            secret_warnings: None,
            push_rejected: None,
        }
    }

    pub fn conflict_with_secrets(msg: impl Into<String>, findings: Vec<SecretFinding>) -> Self {
        Self {
            status: StatusCode::CONFLICT,
            message: msg.into(),
            code: Some("secret_guard_blocked".to_string()),
            secret_warnings: Some(findings),
            push_rejected: None,
        }
    }

    pub fn internal(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: redact_error_text(&msg.into(), &[]),
            code: None,
            secret_warnings: None,
            push_rejected: None,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ErrorBody {
            error: self.message,
            code: self.code,
            secret_warnings: self.secret_warnings,
            push_rejected: self.push_rejected,
        };
        (self.status, Json(body)).into_response()
    }
}

impl From<GitError> for ApiError {
    fn from(err: GitError) -> Self {
        if let GitError::PushRejectedBehind {
            local_ref,
            remote_ref,
            remote,
            branch,
            ahead,
            behind,
            can_fast_forward,
            message,
        } = err
        {
            return Self {
                status: StatusCode::CONFLICT,
                message: redact_error_text(&message, &[]),
                code: Some("push_rejected_behind".to_string()),
                secret_warnings: None,
                push_rejected: Some(Box::new(PushRejectedDto {
                    local_ref,
                    remote_ref,
                    remote,
                    branch,
                    ahead,
                    behind,
                    can_fast_forward,
                })),
            };
        }

        let status = match &err {
            GitError::InvalidInput { .. }
            | GitError::ArgumentInjection { .. }
            | GitError::PathTraversal(_)
            | GitError::NothingToUndo
            | GitError::NothingToRedo => StatusCode::BAD_REQUEST,
            GitError::RepoNotFound(_) | GitError::NotARepo(_) => StatusCode::NOT_FOUND,
            GitError::CommandFailed { .. } => StatusCode::UNPROCESSABLE_ENTITY,
            GitError::Parse(_) | GitError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
            GitError::PushRejectedBehind { .. } => StatusCode::CONFLICT,
        };
        Self {
            status,
            message: redact_error_text(&err.to_string(), &[]),
            code: None,
            secret_warnings: None,
            push_rejected: None,
        }
    }
}

impl From<SecurityError> for ApiError {
    fn from(err: SecurityError) -> Self {
        let status = match &err {
            SecurityError::InvalidInput(_) | SecurityError::PathTraversal(_) => {
                StatusCode::BAD_REQUEST
            }
            SecurityError::VaultLocked
            | SecurityError::InvalidPassphrase
            | SecurityError::VaultNotInitialized => StatusCode::UNAUTHORIZED,
            SecurityError::VaultAlreadyInitialized => StatusCode::CONFLICT,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self {
            status,
            message: redact_error_text(&err.to_string(), &[]),
            code: None,
            secret_warnings: None,
            push_rejected: None,
        }
    }
}

impl From<ProviderError> for ApiError {
    fn from(err: ProviderError) -> Self {
        let status = match &err {
            ProviderError::InvalidUrl(_)
            | ProviderError::SsrfRejected(_)
            | ProviderError::InvalidInput(_) => StatusCode::BAD_REQUEST,
            ProviderError::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            ProviderError::Forbidden(_) => StatusCode::FORBIDDEN,
            ProviderError::NotFound(_) => StatusCode::NOT_FOUND,
            ProviderError::RateLimited { .. } => StatusCode::TOO_MANY_REQUESTS,
            ProviderError::ApiError { status, .. } => {
                StatusCode::from_u16(*status).unwrap_or(StatusCode::BAD_GATEWAY)
            }
            _ => StatusCode::BAD_GATEWAY,
        };
        Self {
            status,
            message: redact_error_text(&err.to_string(), &[]),
            code: None,
            secret_warnings: None,
            push_rejected: None,
        }
    }
}
