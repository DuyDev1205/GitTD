use std::sync::Arc;

use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderValue, Method, Request};
use axum::middleware::Next;
use axum::response::Response;
use gittd_security::verify_authorization_header;
use url::Url;

use crate::error::ApiError;
use crate::state::AppState;

const CSP_VALUE: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* ipc: http://ipc.localhost https://api.github.com https://github.com https://gitlab.com https://api.bitbucket.org; object-src 'none'; frame-ancestors 'none'";

pub async fn security_headers_middleware(req: Request<Body>, next: Next) -> Response {
    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    headers.insert(
        header::HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static(CSP_VALUE),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    resp
}

pub async fn loopback_and_auth_middleware(
    State(state): State<Arc<AppState>>,
    req: Request<Body>,
    next: Next,
) -> Result<Response, ApiError> {
    // 1. Strict Host header validation against DNS rebinding
    if let Some(host_val) = req.headers().get(header::HOST) {
        let host_str = host_val
            .to_str()
            .map_err(|_| ApiError::forbidden("invalid Host header"))?;
        if !is_loopback_host_header(host_str) {
            return Err(ApiError::forbidden(
                "forbidden: non-loopback Host header rejected (DNS-rebinding protection)",
            ));
        }
    }

    // 2. Strict Origin / Referer validation against CSRF
    if let Some(origin_val) = req.headers().get(header::ORIGIN) {
        let origin_str = origin_val
            .to_str()
            .map_err(|_| ApiError::forbidden("invalid Origin header"))?;
        if !is_loopback_url_origin(origin_str) {
            return Err(ApiError::forbidden(
                "forbidden: cross-origin request rejected",
            ));
        }
    } else if is_mutating_method(req.method()) {
        if let Some(referer_val) = req.headers().get(header::REFERER) {
            let ref_str = referer_val
                .to_str()
                .map_err(|_| ApiError::forbidden("invalid Referer header"))?;
            if !is_loopback_url_origin(ref_str) {
                return Err(ApiError::forbidden(
                    "forbidden: cross-origin Referer rejected",
                ));
            }
        }
    }

    // 3. Bearer token verification for API routes (excluding /health, /auth/bootstrap, and
    // /terminal/ws which validates & consumes a single-use 256-bit CSPRNG ticket in its handler)
    let path = req.uri().path();
    if path.starts_with("/api/")
        && path != "/api/v1/health"
        && path != "/api/v1/auth/bootstrap"
        && path != "/api/v1/terminal/ws"
    {
        let auth_header = req
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok());
        if !verify_authorization_header(&state.session_token, auth_header) {
            return Err(ApiError::unauthorized(
                "unauthorized: missing or invalid bearer session token",
            ));
        }
    }

    Ok(next.run(req).await)
}

fn is_mutating_method(method: &Method) -> bool {
    matches!(
        *method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    )
}

fn is_loopback_hostname(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    matches!(lower.as_str(), "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

fn is_loopback_host_header(host_header: &str) -> bool {
    let trimmed = host_header.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some((ip, port_part)) = rest.split_once(']') {
            let port_ok = port_part.is_empty()
                || port_part
                    .strip_prefix(':')
                    .is_some_and(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
            return port_ok && ip == "::1";
        }
        return false;
    }
    let hostname = match trimmed.rsplit_once(':') {
        Some((h, port)) if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => h,
        Some(_) => return false,
        None => trimmed,
    };
    is_loopback_hostname(hostname)
}

fn is_loopback_url_origin(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("null") || trimmed.is_empty() {
        return false;
    }
    let Ok(parsed) = Url::parse(trimmed) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    parsed.host_str().is_some_and(is_loopback_hostname)
}
