use common::utils::env_or;

#[derive(Clone)]
pub struct Config {
    /// When false the mono binary skips plume: no database and no routes (PLUME-1).
    pub enabled: bool,

    pub database_url: String,

    /// The external origin of the host that plume shares, where it is under `/plume`.
    pub real_hostname: String,

    /// The Resend api key that sends email, and who it is from, like `Plume <plume@mail.test>`.
    /// Either empty turns email off (PLUME-40).
    pub resend_api_key: String,
    pub email_from: String,

    /// Where Resend's api is; a stand-in for it in tests.
    pub resend_url: String,

    /// The most emails in 24 hours, to everyone together.
    pub emails_a_day: i64,

    /// Who is told that there is a new report, if anyone (PLUME-33).
    pub operator_email: String,

    /// Start rounds and announce letters in the background. Tests turn it off and sweep when they
    /// mean to.
    pub sweep: bool,
}

/// The default of `PLUME_EMAILS_A_DAY`, well under the 100 of Resend's free plan.
pub const EMAILS_A_DAY: i64 = 40;

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: env_or("PLUME_ENABLED", "false") == "true",
            database_url: env_or("PLUME_DATABASE_URL", "postgres://localhost/plume"),
            real_hostname: env_or("PLUME_REAL_HOSTNAME", "http://localhost:3000"),
            resend_api_key: env_or("PLUME_RESEND_API_KEY", ""),
            email_from: env_or("PLUME_EMAIL_FROM", ""),
            resend_url: env_or("PLUME_RESEND_URL", common::email::RESEND_URL),
            emails_a_day: env_or("PLUME_EMAILS_A_DAY", "")
                .parse()
                .unwrap_or(EMAILS_A_DAY),
            operator_email: env_or("PLUME_OPERATOR_EMAIL", ""),
            sweep: true,
        }
    }

    /// The whole address of a page, which starts with a slash.
    pub fn url(&self, page: &str) -> String {
        format!("{}/plume{page}", self.real_hostname.trim_end_matches('/'))
    }
}
