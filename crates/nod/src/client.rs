//! The client's script and styles, which a page names with the version it goes
//! with (NOD-3). A browser that brings a page back, such as an installed app that
//! was closed in the background, asks for the page again but takes what it has of
//! these without checking, so the address has to differ for it to get new ones.

use axum::extract::Request;
use axum::http::{header, HeaderValue, Uri};
use axum::middleware::Next;
use axum::response::Response;
use std::sync::LazyLock;
use tracing::error;

/// The folder of nod's files, from the one the server runs in.
pub const DIR: &str = "crates/nod/assets/static";

const VERSIONED: [&str; 3] = ["app.css", "app.js", "about.css"];
const VERSION_BYTES: usize = 6;

/// Each file with its version on this machine, the start of its hash.
static VERSIONS: LazyLock<Vec<(&str, String)>> = LazyLock::new(|| {
    let version = |name| match std::fs::read(format!("{DIR}/{name}")) {
        Ok(bytes) => Some((name, version_of(&bytes))),
        Err(e) => {
            error!("nod {name} read error: {e:?}");
            None
        }
    };
    VERSIONED.into_iter().filter_map(version).collect()
});

fn version_of(bytes: &[u8]) -> String {
    let hash = common::crypto::sha256(bytes);
    let start = hash.iter().take(VERSION_BYTES);
    start.map(|byte| format!("{byte:02x}")).collect()
}

/// A document with the version of each of the files it names.
pub fn with_versions(html: String) -> String {
    name_versions(html, &VERSIONS)
}

fn name_versions(html: String, versions: &[(&str, String)]) -> String {
    versions.iter().fold(html, |html, (name, version)| {
        html.replace(
            &format!("/static/{name}\""),
            &format!("/static/{name}?v={version}\""),
        )
    })
}

/// Whether `uri` asks for a version of a file that isn't the one in `versions`.
fn is_other(uri: &Uri, versions: &[(&str, String)]) -> bool {
    let Some(asked) = uri.query().and_then(|q| q.strip_prefix("v=")) else {
        return false;
    };
    let name = uri.path().trim_start_matches('/');
    versions.iter().any(|(n, v)| *n == name && v != asked)
}

/// Keeps browsers from storing a file under the version of another one: during a
/// deploy, a page from one machine may ask the other for its files.
pub async fn store_own_version(req: Request, next: Next) -> Response {
    let other = is_other(req.uri(), &VERSIONS);
    let mut resp = next.run(req).await;
    if other {
        resp.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    fn versions() -> Vec<(&'static str, String)> {
        vec![
            ("app.css", version_of(b"body {}")),
            ("app.js", "b".to_string()),
        ]
    }

    #[test]
    fn a_version_is_of_what_is_in_the_file() {
        // the start of what sha256sum says
        assert_eq!(version_of(b"abc"), "ba7816bf8f01");
        assert_ne!(version_of(b"abc"), version_of(b"abd"));
    }

    #[test]
    fn a_page_names_the_version_of_each_file_that_has_one() {
        let css = &versions()[0].1;
        let html = "<link href=\"/nod/static/app.css\"><link href=\"/static/about.css\">\
                    <script src=\"/static/app.js\"></script><a href=\"/static/app.json\">";
        assert_eq!(
            name_versions(html.to_string(), &versions()),
            format!(
                "<link href=\"/nod/static/app.css?v={css}\"><link href=\"/static/about.css\">\
                 <script src=\"/static/app.js?v=b\"></script><a href=\"/static/app.json\">"
            )
        );
    }

    #[test]
    fn only_another_version_of_a_file_is_another_one() {
        for (uri, other) in [
            ("/app.js?v=a", true),
            ("/app.js?v=", true),
            ("/app.js?v=b", false),
            ("/app.js", false),
            ("/app.js?x=a", false),
            ("/icon-192.png?v=a", false),
        ] {
            assert_eq!(is_other(&uri.parse().unwrap(), &versions()), other, "{uri}");
        }
    }
}
