//! A host the site was on before (DWEB-151).

use super::*;

/// Leads from each page to the same one at `origin`. What a browser kept unsent does not move
/// along, so a page here shows it first; a worker takes the kept app of before out of the way.
pub(super) fn router(origin: &str) -> Router {
    let origin = origin.to_owned();
    let to_there = move |method: Method, uri: Uri, headers: HeaderMap| async move {
        if uri.path().starts_with("/api/") {
            // To the app still open here, which can not follow to another site.
            let host = origin.split("://").last().unwrap_or_default();
            let error = format!("detente is at {host} now: load this page again to go there.");
            return (StatusCode::GONE, Json(json!({ "error": error }))).into_response();
        }
        let accepts = headers.get(header::ACCEPT).and_then(|a| a.to_str().ok());
        let page = accepts.is_some_and(|a| a.contains("text/html"));
        match method == Method::GET && page {
            true => leading(&origin, &uri),
            false => on(&origin, &uri),
        }
    };
    let worker = include_str!("../../assets/moved-sw.js");
    let script = include_str!("../../assets/moved.js");
    guarded(
        Router::new()
            .route(
                "/sw.js",
                get(move |h: HeaderMap| async move { asset(&h, SCRIPT, worker) }),
            )
            .route(
                "/moved.js",
                get(move |h: HeaderMap| async move { asset(&h, SCRIPT, script) }),
            )
            .route("/app.css", get(styles))
            .route("/icon.svg", get(icon_svg))
            .fallback(to_there),
    )
}

/// The same address at `origin`.
fn there(origin: &str, uri: &Uri) -> String {
    let page = uri.path_and_query().map_or("/", |page| page.as_str());
    format!("{origin}{page}")
}

/// Leads there, for good.
pub(super) fn on(origin: &str, uri: &Uri) -> Response {
    Redirect::permanent(&there(origin, uri)).into_response()
}

/// The page that does, once it has shown what is kept here.
fn leading(origin: &str, uri: &Uri) -> Response {
    let html = [(header::CONTENT_TYPE, "text/html; charset=utf-8")];
    let host = origin.split("://").last().unwrap_or_default();
    let page = include_str!("../../assets/moved.html")
        .replace("{{host}}", &escaped(host))
        .replace("{{to}}", &escaped(&there(origin, uri)));
    (html, page).into_response()
}
