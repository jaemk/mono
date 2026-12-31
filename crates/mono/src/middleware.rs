use axum::{
    body::Body,
    http::{Request, Uri},
    middleware::Next,
    response::Response,
};
use common::trace::{millis, SLOW};
use std::time::Instant;

/// The length of the tokens in links that let someone in, a sha-256's in hex.
const TOKEN_CHARS: usize = 64;

/// The path of `uri` for the log, never its query (a search is typed text), and without the
/// tokens in it: whoever has a link to join or to set a password can use it. A radar tile's is
/// left out too, as it says where a visitor to the weather page is.
fn loggable(uri: &Uri) -> String {
    let path = uri.path();
    if path.starts_with("/outside/radar/") {
        return "/outside/radar/(tile)".to_string();
    }
    let parts: Vec<&str> = path
        .split('/')
        .map(|part| {
            let token = part.len() == TOKEN_CHARS && part.bytes().all(|b| b.is_ascii_hexdigit());
            if token {
                "(token)"
            } else {
                part
            }
        })
        .collect();
    parts.join("/")
}

/// The line of a request that ends without an answer: its visitor left meanwhile, which drops what
/// makes it, or that panicked. Only a slow one gets a line (WATCH-11).
struct Unanswered<'a> {
    path: &'a str,
    host: &'a str,
    remote: &'a str,
    began: Instant,
    answered: bool,
}

impl Drop for Unanswered<'_> {
    fn drop(&mut self) {
        let took = self.began.elapsed();
        if !self.answered && took > SLOW {
            tracing::info!(
                path = %self.path,
                host = %self.host,
                remote = %self.remote,
                ms = millis(took),
                slow = true,
                "ended without an answer",
            );
        }
    }
}

/// Logs each request with how long its answer took to make, in `ms`, and `slow` when that is over a
/// second. It ends when the answer is ready, before its body is sent. Fly's proxy measures at its end
/// of the connection, so when it counts slow requests that aren't slow here, what took long was
/// sending the body, the proxy, or the visitor's connection. A stream isn't in `ms`, as it is made
/// while it is sent, and neither is what a websocket does, which is answered as soon as it opens. A
/// large body that a visitor sends slowly is, as the handler waits for it.
pub async fn trace_middleware(request: Request<Body>, next: Next) -> Response {
    let path = loggable(request.uri());
    let host = request
        .headers()
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let remote = request
        .headers()
        .get("fly-client-ip")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();

    tracing::debug!(
        path = %path,
        host = %host,
        remote = %remote,
        method = %request.method(),
        "handling request",
    );

    let mut unanswered = Unanswered {
        path: &path,
        host: &host,
        remote: &remote,
        began: Instant::now(),
        answered: false,
    };
    let response = next.run(request).await;
    unanswered.answered = true;

    let took = unanswered.began.elapsed();
    let ms = millis(took);
    // left out of the line when it is none
    let slow = (took > SLOW).then_some(true);
    let status = response.status();
    if status.is_server_error() {
        tracing::error!(
            path = %path,
            host = %host,
            remote = %remote,
            status = %status,
            ms,
            slow,
        );
    } else if status.is_client_error() {
        tracing::warn!(
            path = %path,
            host = %host,
            remote = %remote,
            status = %status,
            ms,
            slow,
        );
    } else {
        tracing::info!(
            path = %path,
            host = %host,
            remote = %remote,
            status = %status,
            ms,
            slow,
        );
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    fn logged(text: &str) -> String {
        loggable(&text.parse::<Uri>().expect("a uri"))
    }

    #[test]
    fn what_is_private_in_a_path_is_not_logged() {
        let token = common::auth::new_token().unwrap();
        assert_eq!(logged(&format!("/nod/join/{token}")), "/nod/join/(token)");
        assert_eq!(logged(&format!("/join/{token}")), "/join/(token)");
        assert_eq!(
            logged(&format!("/nod/api/reset/{token}/")),
            "/nod/api/reset/(token)/"
        );
        assert_eq!(
            logged("/outside/radar/seen-202612251750/6/19/23.png"),
            "/outside/radar/(tile)"
        );
        let commit = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
        for path in ["/", "/nod/api/reset/use", &format!("/pr/{commit}")] {
            assert_eq!(logged(path), path);
        }
    }

    #[test]
    fn what_is_searched_for_is_not_logged() {
        assert_eq!(logged("/outside/places?q=x"), "/outside/places");
        assert_eq!(logged("/?q=x"), "/");
    }
}
