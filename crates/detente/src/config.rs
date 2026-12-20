use common::utils::env_or;

#[derive(Clone)]
pub struct Config {
    /// Gate for the whole site: when false the mono binary does not serve it (DWEB-1).
    pub enabled: bool,
    /// The site's origin, whose host is the one it answers on.
    pub origin: String,
    /// The GitHub App's client id and secret.
    pub client_id: String,
    pub client_secret: String,
    /// The GitHub App's name in its URL, to link to where its repositories are chosen.
    pub app_slug: String,
    /// What the session cookies are encrypted with, 32 characters or more.
    pub session_key: String,
    /// The GitHub logins that may sign in, lowercase. None may when empty.
    pub allowed_users: Vec<String>,
    /// Where GitHub's pages and API are; changed by tests.
    pub github_url: String,
    pub api_url: String,
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: env_or("DETENTE_ENABLED", "false") == "true",
            origin: env_or("DETENTE_ORIGIN", "http://localhost:3000"),
            client_id: env_or("DETENTE_GITHUB_CLIENT_ID", ""),
            client_secret: env_or("DETENTE_GITHUB_CLIENT_SECRET", ""),
            app_slug: env_or("DETENTE_GITHUB_APP_SLUG", ""),
            session_key: env_or("DETENTE_SESSION_KEY", ""),
            allowed_users: env_or("DETENTE_ALLOWED_USERS", "")
                .split(',')
                .map(|u| u.trim().to_ascii_lowercase())
                .filter(|u| !u.is_empty())
                .collect(),
            github_url: "https://github.com".into(),
            api_url: "https://api.github.com".into(),
        }
    }

    /// What is missing for the site to work, if anything (DWEB-1).
    pub fn missing(&self) -> Option<&'static str> {
        if self.client_id.is_empty() {
            Some("DETENTE_GITHUB_CLIENT_ID")
        } else if self.client_secret.is_empty() {
            Some("DETENTE_GITHUB_CLIENT_SECRET")
        } else if self.session_key.len() < 32 {
            Some("DETENTE_SESSION_KEY")
        } else if self.allowed_users.is_empty() {
            Some("DETENTE_ALLOWED_USERS")
        } else {
            None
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
        self.allowed_users.contains(&login)
    }
}

/// `host` in lowercase, without its port.
pub fn without_port(host: &str) -> String {
    let host = host.split(':').next().unwrap_or_default();
    host.trim_end_matches('.').to_ascii_lowercase()
}
