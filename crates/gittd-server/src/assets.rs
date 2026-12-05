use axum::body::Body;
use axum::http::{header, Response, StatusCode, Uri};
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "../../web/dist"]
struct WebAssets;

pub async fn static_asset_handler(uri: Uri) -> Response<Body> {
    let raw_path = uri.path().trim_start_matches('/');
    let path = if raw_path.is_empty() {
        "index.html"
    } else {
        raw_path
    };

    if let Some(file) = WebAssets::get(path) {
        return build_asset_response(path, file.data.into_owned());
    }

    // Never serve SPA index.html for missing /api/* routes
    if raw_path.starts_with("api/") {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"error":"endpoint not found"}"#))
            .unwrap();
    }

    // SPA fallback to index.html
    match WebAssets::get("index.html") {
        Some(index) => build_asset_response("index.html", index.data.into_owned()),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Body::from("Web UI bundle not found"))
            .unwrap(),
    }
}

fn build_asset_response(path: &str, bytes: Vec<u8>) -> Response<Body> {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CACHE_CONTROL, cache_control_for(path))
        .body(Body::from(bytes))
        .unwrap()
}

fn cache_control_for(path: &str) -> &'static str {
    if path == "index.html" {
        "no-store"
    } else if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=3600"
    }
}
