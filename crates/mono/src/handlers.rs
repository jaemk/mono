use crate::{dev, homepage, outside, ugh, CONFIG, TERA};
use axum::{
    body::Body,
    extract::Path,
    http::{header, HeaderMap, Request, StatusCode, Uri},
    response::{Html, IntoResponse, Response},
};
use tower::ServiceExt;
use tower_http::services::ServeFile;

fn extract_host(headers: &HeaderMap) -> String {
    headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string()
}

pub fn is_host(host: &str, targets: &[&str]) -> bool {
    let host = host.to_lowercase();
    targets.iter().any(|&t| host == t)
}

#[allow(unused)]
pub fn is_localhost(host: &str) -> bool {
    let host = host.to_lowercase();
    host == CONFIG.get_localhost_port() || host == CONFIG.get_127_port()
}

#[derive(serde::Serialize)]
pub struct Status<'a> {
    pub version: &'a str,
    pub ok: &'a str,
}

pub async fn status_handler() -> impl IntoResponse {
    axum::Json(Status {
        version: &CONFIG.version,
        ok: "ok",
    })
}

pub async fn ip_index(headers: HeaderMap) -> impl IntoResponse {
    let ip = headers
        .get("fly-client-ip")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown");
    format!("{ip}\n")
}

pub async fn root_handler(headers: HeaderMap, uri: Uri) -> impl IntoResponse {
    let host = extract_host(&headers);
    if is_host(&host, &["spotie.app"]) {
        return axum::response::Redirect::temporary("/spot").into_response();
    }
    if is_host(&host, &["paste.kominick.com"]) {
        return axum::response::Redirect::temporary("/paste").into_response();
    }
    if is_host(&host, &["mapour.org", "www.mapour.org"]) {
        return axum::response::Redirect::temporary("/mapour").into_response();
    }
    if is_host(&host, &["ugh.kominick.com"]) {
        return ugh::index().await.into_response();
    }
    if is_host(&host, &["ip.kominick.com"]) {
        return ip_index(headers).await.into_response();
    }
    if is_host(&host, &["outside.kominick.com"]) {
        return outside::index(headers, uri).await;
    }
    if is_host(&host, &["git.jaemk.me"]) {
        return axum::response::Redirect::temporary("https://github.com/jaemk/").into_response();
    }

    // homepage hosts
    if is_host(
        &host,
        &["kominick.com", "james.kominick.com", "kominick.org"],
    ) {
        return homepage::index().await.into_response();
    }

    if is_host(&host, &["kominick.dev", "jaemk.me"]) {
        return dev::index().await.into_response();
    }

    // Default to homepage
    homepage::index().await.into_response()
}

pub async fn wildcard_handler(headers: HeaderMap, Path(path): Path<String>) -> impl IntoResponse {
    let host = extract_host(&headers);
    if is_host(&host, &["git.jaemk.me"]) {
        return axum::response::Redirect::temporary(&format!("https://github.com/jaemk/{path}"))
            .into_response();
    }
    fallback_handler(headers).await.into_response()
}

pub async fn favicon_handler(headers: HeaderMap) -> impl IntoResponse {
    let host = extract_host(&headers);
    let path = if is_host(&host, &["spotie.app"]) {
        "crates/spot/assets/favicon.ico"
    } else if is_host(&host, &["ugh.kominick.com"]) {
        "static/think.jpg"
    } else if is_host(&host, &["mapour.org", "www.mapour.org"]) {
        "crates/mapour/assets/favicon.svg"
    } else {
        "static/assets/favicon.ico"
    };
    serve_file(path, headers).await
}

/// Takes the request's headers so a browser that has the file already gets a
/// 304.
pub async fn serve_file(path: &'static str, headers: HeaderMap) -> impl IntoResponse {
    let mut request = Request::new(Body::empty());
    *request.headers_mut() = headers;
    match ServeFile::new(path).oneshot(request).await {
        Ok(res) => res.into_response(),
        Err(e) => {
            tracing::error!("error serving {}: {:?}", path, e);
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

/// A browser asks for html; curl, scripts, and pages' own requests send `*/*`.
pub fn wants_html(headers: &HeaderMap) -> bool {
    headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("text/html"))
}

pub async fn fallback_handler(headers: HeaderMap) -> Response {
    if wants_html(&headers) {
        match TERA.render("not_found.html", &tera::Context::new()) {
            Ok(page) => return (StatusCode::NOT_FOUND, Html(page)).into_response(),
            Err(e) => tracing::error!("tera render error: {e}"),
        }
    }
    (
        StatusCode::NOT_FOUND,
        axum::Json(serde_json::json!({
            "code": 404,
            "message": "NOT_FOUND"
        })),
    )
        .into_response()
}

/// How soon to ask a site again that waits for its database, in seconds.
const SOON: &str = "10";

/// What a site answers while it waits for its database (DB-7): a page that loads itself again, and
/// what the sites' own scripts show as the reason.
pub async fn back_soon(headers: HeaderMap) -> Response {
    let mut body = axum::Json(serde_json::json!({
        "code": 503,
        "message": "This site is back soon. Try again in a minute.",
    }))
    .into_response();
    if wants_html(&headers) {
        let mut context = tera::Context::new();
        context.insert("seconds", SOON);
        match TERA.render("back_soon.html", &context) {
            Ok(page) => body = Html(page).into_response(),
            Err(e) => tracing::error!("tera render error: {e}"),
        }
    }
    let headers = [
        (header::RETRY_AFTER, SOON),
        (header::CACHE_CONTROL, "no-store"),
    ];
    (StatusCode::SERVICE_UNAVAILABLE, headers, body).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_browsers_want_html_and_curl_does_not() {
        let mut browser = HeaderMap::new();
        browser.insert(
            header::ACCEPT,
            "text/html,application/xhtml+xml,*/*;q=0.8".parse().unwrap(),
        );
        assert!(wants_html(&browser));
        let mut curl = HeaderMap::new();
        curl.insert(header::ACCEPT, "*/*".parse().unwrap());
        assert!(!wants_html(&curl));
        assert!(!wants_html(&HeaderMap::new()));
    }

    #[test]
    fn test_is_host_logic() {
        assert!(is_host("kominick.com", &["kominick.com"]));
        assert!(is_host("KOMINICK.COM", &["kominick.com"]));
        assert!(!is_host("localhost:3003", &["something.else"]));
        assert!(!is_host("127.0.0.1:3003", &["something.else"]));
        assert!(!is_host("google.com", &["kominick.com"]));
    }

    #[test]
    fn test_is_host_exact_match_only() {
        // "kominick.com" should NOT match "sub.kominick.com"
        assert!(!is_host("sub.kominick.com", &["kominick.com"]));
    }

    #[test]
    fn test_is_host_multiple_targets() {
        assert!(is_host(
            "james.kominick.com",
            &["kominick.com", "james.kominick.com"]
        ));
        assert!(is_host("kominick.org", &["kominick.com", "kominick.org"]));
        assert!(!is_host("other.com", &["kominick.com", "kominick.org"]));
    }

    #[test]
    fn test_is_host_empty_targets() {
        // Without localhost fallback in is_host, these should NOT match
        assert!(!is_host("localhost:3003", &[]));
        assert!(!is_host("127.0.0.1:3003", &[]));
        assert!(!is_host("example.com", &[]));
    }

    #[test]
    fn test_is_host_mixed_case_target() {
        // Host is lowercased before comparison
        assert!(is_host("Kominick.COM", &["kominick.com"]));
        assert!(is_host("SPOTIE.APP", &["spotie.app"]));
    }

    #[test]
    fn test_is_host_git_domain() {
        assert!(is_host("git.jaemk.me", &["git.jaemk.me"]));
        assert!(!is_host("jaemk.me", &["git.jaemk.me"]));
    }
}
