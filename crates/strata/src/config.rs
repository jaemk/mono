use common::utils::env_or;

#[derive(Clone)]
pub struct Config {
    /// Gate for signing in: when false, only the examples are served, at `/strata/` (STRATA-1).
    pub enabled: bool,
    /// The site's origin, whose host is the one it answers on.
    pub origin: String,
    /// The GitHub App's client id and secret.
    pub client_id: String,
    pub client_secret: String,
    /// A GitHub OAuth app's, for signing in without the GitHub App being installed. Optional
    /// (STRATA-8).
    pub oauth_client_id: String,
    pub oauth_client_secret: String,
    /// The GitHub App's name in its URL, to link to where its repositories are chosen.
    pub app_slug: String,
    /// What the session cookies are encrypted with, 32 characters or more.
    pub session_key: String,
    /// The GitHub logins that may sign in, lowercase. Anyone may when empty.
    pub allowed_users: Vec<String>,
    /// Where GitHub's pages, git, and API are; changed by tests.
    pub github_url: String,
    pub api_url: String,
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: env_or("STRATA_ENABLED", "false") == "true",
            origin: env_or("STRATA_ORIGIN", "http://localhost:3000"),
            client_id: env_or("STRATA_GITHUB_CLIENT_ID", ""),
            client_secret: env_or("STRATA_GITHUB_CLIENT_SECRET", ""),
            oauth_client_id: env_or("STRATA_OAUTH_CLIENT_ID", ""),
            oauth_client_secret: env_or("STRATA_OAUTH_CLIENT_SECRET", ""),
            app_slug: env_or("STRATA_GITHUB_APP_SLUG", ""),
            session_key: env_or("STRATA_SESSION_KEY", ""),
            allowed_users: env_or("STRATA_ALLOWED_USERS", "")
                .split(',')
                .map(|u| u.trim().to_ascii_lowercase())
                .filter(|u| !u.is_empty())
                .collect(),
            github_url: env_or("STRATA_GITHUB_URL", "https://github.com"),
            api_url: env_or("STRATA_GITHUB_API", "https://api.github.com"),
        }
    }

    /// What is missing for signing in to work, if anything.
    pub fn missing(&self) -> Option<&'static str> {
        if self.client_id.is_empty() {
            Some("STRATA_GITHUB_CLIENT_ID")
        } else if self.client_secret.is_empty() {
            Some("STRATA_GITHUB_CLIENT_SECRET")
        } else if self.session_key.len() < 32 {
            Some("STRATA_SESSION_KEY")
        } else {
            None
        }
    }

    /// Whether signing in through the OAuth app is offered too.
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
        let host = host.split(':').next().unwrap_or_default();
        host.to_ascii_lowercase()
    }

    pub fn secure(&self) -> bool {
        self.origin.starts_with("https://")
    }

    pub fn allows(&self, login: &str) -> bool {
        self.allowed_users.is_empty() || self.allowed_users.contains(&login.to_ascii_lowercase())
    }

    /// Where the GitHub App is given repositories, when its name is known.
    pub fn install_url(&self) -> Option<String> {
        let slug = &self.app_slug;
        (!slug.is_empty()).then(|| format!("{}/apps/{slug}/installations/new", self.github_url))
    }
}
