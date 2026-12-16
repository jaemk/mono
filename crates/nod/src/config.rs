#[derive(Clone)]
pub struct Config {
    /// Gate for the whole site: when false the mono binary skips nod (no db
    /// pool, no routes) (NOD-2).
    pub enabled: bool,

    pub database_url: String,

    /// Needed to create a household; empty means no household can be
    /// created (NOD-6).
    pub signup_code: String,

    /// External origin used to build invite and reset links.
    pub real_hostname: String,
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: common::utils::env_or("NOD_ENABLED", "false") == "true",
            database_url: common::utils::env_or("NOD_DATABASE_URL", "postgres://localhost/nod"),
            signup_code: common::utils::env_or("NOD_SIGNUP_CODE", ""),
            real_hostname: common::utils::env_or("NOD_REAL_HOSTNAME", "http://localhost:3000"),
        }
    }
}
