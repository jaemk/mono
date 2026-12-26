use common::utils::env_or;

#[derive(Clone)]
pub struct Config {
    /// Whether there is a database. Without it only the page's files are served.
    pub enabled: bool,
    pub database_url: String,
    /// Where the page is, without the last slash.
    pub url: String,
    /// A GitHub app's or OAuth app's client id and secret. Nobody can sign in without them (WAY-8).
    pub client_id: String,
    pub client_secret: String,
    /// What adding puzzles takes. Nobody can when empty (WAY-4).
    pub write_token: String,
    /// Where GitHub's pages and API are; changed by tests.
    pub github_url: String,
    pub api_url: String,
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: env_or("THREEWAY_ENABLED", "false") == "true",
            database_url: env_or("THREEWAY_DATABASE_URL", "postgres://localhost/threeway"),
            url: env_or("THREEWAY_URL", "http://localhost:3003/threeway"),
            client_id: env_or("THREEWAY_GITHUB_CLIENT_ID", ""),
            client_secret: env_or("THREEWAY_GITHUB_CLIENT_SECRET", ""),
            write_token: env_or("THREEWAY_WRITE_TOKEN", ""),
            github_url: env_or("THREEWAY_GITHUB_URL", "https://github.com"),
            api_url: env_or("THREEWAY_GITHUB_API", "https://api.github.com"),
        }
    }

    pub fn offers_sign_in(&self) -> bool {
        !self.client_id.is_empty() && !self.client_secret.is_empty()
    }

    pub fn secure(&self) -> bool {
        self.url.starts_with("https://")
    }

    /// The scheme and host of `url`, as a browser says where a request is from.
    pub fn origin(&self) -> &str {
        let host = self.url.find("://").map_or(0, |at| at + 3);
        let end = self.url[host..].find('/').map(|at| host + at);
        &self.url[..end.unwrap_or(self.url.len())]
    }

    pub fn host(&self) -> &str {
        let origin = self.origin();
        origin.split_once("://").map_or(origin, |(_, host)| host)
    }

    /// Whether `given` is the write token. Digests are compared, so the time it takes says nothing
    /// of how much of it was right.
    pub fn may_write(&self, given: Option<&str>) -> bool {
        let digest = |token: &str| common::crypto::sha256(token.as_bytes());
        !self.write_token.is_empty()
            && given.is_some_and(|given| digest(given) == digest(&self.write_token))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(url: &str, write_token: &str) -> Config {
        Config {
            url: url.into(),
            write_token: write_token.into(),
            ..Config::load()
        }
    }

    #[test]
    fn the_origin_is_the_url_without_its_path() {
        let config = config("https://example.com/threeway", "");
        assert_eq!(config.origin(), "https://example.com");
        assert_eq!(config.host(), "example.com");
        assert_eq!(
            self::config("http://a:1", "").origin(),
            "http://a:1",
            "without a path"
        );
    }

    #[test]
    fn only_the_write_token_writes() {
        let config = config("http://a", "token");
        assert!(config.may_write(Some("token")));
        assert!(!config.may_write(Some("other")));
        assert!(!config.may_write(None));
        let without = self::config("http://a", "");
        assert!(!without.may_write(Some("")), "no token, nobody writes");
    }
}
