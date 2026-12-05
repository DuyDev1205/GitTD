use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use gittd_core::GitError;
use gittd_providers::{redact_error_text, ProviderError};
use gittd_security::{SecretFinding, SecurityError};
use serde::Serialize;

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub secret_warnings: Option<Vec<SecretFinding>>,
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    secret_warnings: Option<Vec<SecretFinding>>,
}

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: redact_error_text(&msg.into(), &[]),
            secret_warnings: None,
        }
    }

    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            message: msg.into(),
            secret_warnings: None,
        }
    }

    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            message: msg.into(),
            secret_warnings: None,
        }
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: msg.into(),
            secret_warnings: None,
        }
    }

    pub fn conflict_with_secrets(msg: impl Into<String>, findings: Vec<SecretFinding>) -> Self {
        Self {
            status: StatusCode::CONFLICT,
            message: msg.into(),
            secret_warnings: Some(findings),
        }
    }

    pub fn internal(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: redact_error_text(&msg.into(), &[]),
            secret_warnings: None,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ErrorBody {
            error: self.message,
            secret_warnings: self.secret_warnings,
        };
        (self.status, Json(body)).into_response()
    }
}

impl From<GitError> for ApiError {
    fn from(err: GitError) -> Self {
        let status = match &err {
            GitError::InvalidInput { .. }
            | GitError::ArgumentInjection { .. }
            | GitError::PathTraversal(_)
            | GitError::NothingToUndo
            | GitError::NothingToRedo => StatusCode::BAD_REQUEST,
            GitError::RepoNotFound(_) | GitError::NotARepo(_) => StatusCode::NOT_FOUND,
            GitError::CommandFailed { .. } => StatusCode::UNPROCESSABLE_ENTITY,
            GitError::Parse(_) | GitError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self {
            status,
            message: redact_error_text(&err.to_string(), &[]),
            secret_warnings: None,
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
            secret_warnings: None,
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
            secret_warnings: None,
        }
    }
}
