use common::utils::env_or;

#[derive(Clone)]
pub struct Config {
    /// Gate for the whole site: when false the mono binary does not serve it (DWEB-1).
    pub enabled: bool,
    /// The site's origin, whose host is the one it answers on.
    pub origin: String,
    /// Hosts the site was on before, whose pages lead to the same ones here (DWEB-151).
    pub moved_from: Vec<String>,
    /// The GitHub App's client id and secret.
    pub client_id: String,
    pub client_secret: String,
    /// A GitHub OAuth app's client id and secret, for signing in with wider access: it acts
    /// wherever the user can, without the GitHub App being installed. Optional (DWEB-48).
    pub oauth_client_id: String,
    pub oauth_client_secret: String,
    /// The GitHub App's name in its URL, to link to where its repositories are chosen.
    pub app_slug: String,
    /// What the session cookies are encrypted with, 32 characters or more. With several
    /// separated by commas, the first seals and each opens: `new,old` changes the key
    /// without signing anyone out (DWEB-50).
    pub session_key: String,
    /// The GitHub logins that may sign in, lowercase. Anyone may when empty (DWEB-6).
    pub allowed_users: Vec<String>,
    /// Where GitHub's pages and API are; changed by tests (DWEB-63).
    pub github_url: String,
    pub api_url: String,
}

/// What the variable `name` lists, with commas between, in lowercase.
fn listed(name: &str) -> Vec<String> {
    let all = env_or(name, "").to_ascii_lowercase();
    let parts = all.split(',').map(|part| part.trim().to_owned());
    parts.filter(|part| !part.is_empty()).collect()
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: env_or("DETENTE_ENABLED", "false") == "true",
            origin: env_or("DETENTE_ORIGIN", "http://localhost:3000"),
            moved_from: listed("DETENTE_MOVED_FROM"),
            client_id: env_or("DETENTE_GITHUB_CLIENT_ID", ""),
            client_secret: env_or("DETENTE_GITHUB_CLIENT_SECRET", ""),
            oauth_client_id: env_or("DETENTE_OAUTH_CLIENT_ID", ""),
            oauth_client_secret: env_or("DETENTE_OAUTH_CLIENT_SECRET", ""),
            app_slug: env_or("DETENTE_GITHUB_APP_SLUG", ""),
            session_key: env_or("DETENTE_SESSION_KEY", ""),
            allowed_users: listed("DETENTE_ALLOWED_USERS"),
            github_url: env_or("DETENTE_GITHUB_URL", "https://github.com"),
            api_url: env_or("DETENTE_GITHUB_API", "https://api.github.com"),
        }
    }

    /// What is missing for the site to work, if anything (DWEB-1).
    pub fn missing(&self) -> Option<&'static str> {
        if self.client_id.is_empty() {
            Some("DETENTE_GITHUB_CLIENT_ID")
        } else if self.client_secret.is_empty() {
            Some("DETENTE_GITHUB_CLIENT_SECRET")
        } else if self.session_keys().any(|key| key.len() < 32) {
            Some("DETENTE_SESSION_KEY")
        } else {
            None
        }
    }

    /// The session keys, the one that seals first.
    pub fn session_keys(&self) -> impl Iterator<Item = &str> {
        self.session_key.split(',').map(str::trim)
    }

    /// Whether signing in with wider access is offered: the OAuth app is set.
    pub fn wider(&self) -> bool {
        !self.oauth_client_id.is_empty() && !self.oauth_client_secret.is_empty()
    }

    /// The client id and secret a sign in is made with: the OAuth app's for a `wide` one.
    pub fn client(&self, wide: bool) -> (&str, &str) {
        match wide {
            true => (&self.oauth_client_id, &self.oauth_client_secret),
            false => (&self.client_id, &self.client_secret),
        }
    }

    /// The host the site answers on, without a port.
    pub fn host(&self) -> String {
        let host = self.origin.split("://").last().unwrap_or_default();
        without_port(host)
    }

    pub fn secure(&self) -> bool {
        self.origin.starts_with("https://")
    }

    pub fn allows(&self, login: &str) -> bool {
        let login = login.to_ascii_lowercase();
        self.allowed_users.is_empty() || self.allowed_users.contains(&login)
    }
}

/// `host` in lowercase, without its port.
pub fn without_port(host: &str) -> String {
    let host = host.split(':').next().unwrap_or_default();
    host.trim_end_matches('.').to_ascii_lowercase()
}
