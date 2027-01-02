#[derive(Clone)]
pub struct Config {
    /// Gate for the whole site: when false the mono binary skips nod (no db
    /// pool, no routes) (NOD-2).
    pub enabled: bool,

    pub database_url: String,

    /// Let anyone create a household; otherwise nobody can (NOD-6).
    pub signup_open: bool,

    /// External origin of the host nod shares, where it is under `/nod`.
    pub real_hostname: String,

    /// External origin of nod's own host, where it is at the root (NOD-73).
    /// Empty means it has none.
    pub own_origin: String,

    /// The VAPID key pair that signs pushes, base64url: the P-256 private
    /// scalar and the uncompressed public point. Both empty turns pushes off
    /// (NOD-28).
    pub vapid_private_key: String,
    pub vapid_public_key: String,

    /// Who the push services can reach about this sender: an https or
    /// mailto url. Empty means `<real_hostname>/nod`.
    pub vapid_subject: String,

    /// Hosts a push subscription may point at; `*.` matches any subdomain
    /// (NOD-26).
    pub push_hosts: Vec<String>,

    /// Let subscriptions use plain http, for a local push server in tests.
    pub push_allow_http: bool,

    /// Addresses an app may send a member back to once they connect it,
    /// besides their own computer (NOD-68). One that ends in `*` is the start
    /// of one.
    pub agent_redirects: Vec<String>,

    /// The Resend api key that sends email, and who it is from, like
    /// `nod <nod@mail.test>`. Either empty turns email off (NOD-81).
    pub resend_api_key: String,
    pub email_from: String,

    /// Where Resend's api is; a stand-in for it in tests and on a local copy.
    pub resend_url: String,

    /// Sweep in the background (NOD-37). Tests turn it off and sweep when
    /// they mean to, at the hour they mean.
    pub sweep: bool,
}

/// The push services of Chrome, Firefox, Safari, and Edge.
pub const DEFAULT_PUSH_HOSTS: &str =
    "fcm.googleapis.com,updates.push.services.mozilla.com,*.push.apple.com,*.notify.windows.com";

/// Where Claude, ChatGPT, and Gemini finish connecting, as Anthropic, OpenAI,
/// and Google list them:
/// <https://claude.com/docs/connectors/building/authentication>,
/// <https://developers.openai.com/apps-sdk/build/auth>, and
/// <https://developers.google.com/connected-apps/mcp/oauth>.
///
/// ChatGPT uses its first one with a server that says who answered (`iss`), as
/// nod does, and otherwise the second, with an id for the connection.
///
/// Google lists all of `/r/` and `/a/`, where any developer's project has an
/// address. These are the ones Gemini registers for an app that someone added
/// themselves. A project's id can't have a `_`, so none is under them.
pub const DEFAULT_AGENT_REDIRECTS: &str = "https://claude.ai/api/mcp/auth_callback,\
https://chatgpt.com/connector_platform_oauth_redirect,\
https://chatgpt.com/connector/oauth/*,\
https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-*,\
https://oauth-redirect.googleusercontent.com/a/user_bound_custom-mcp-*,\
https://oauth-redirect-sandbox.googleusercontent.com/r/user_bound_custom-mcp-*,\
https://oauth-redirect-sandbox.googleusercontent.com/a/user_bound_custom-mcp-*,\
https://oauth-redirect-test.googleusercontent.com/r/user_bound_custom-mcp-*,\
https://oauth-redirect-test.googleusercontent.com/a/user_bound_custom-mcp-*";

/// A comma separated list.
fn list(name: &str, default: &str) -> Vec<String> {
    common::utils::env_or(name, default)
        .split(',')
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .collect()
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: common::utils::env_or("NOD_ENABLED", "false") == "true",
            database_url: common::utils::env_or("NOD_DATABASE_URL", "postgres://localhost/nod"),
            signup_open: common::utils::env_or("NOD_SIGNUP_OPEN", "false") == "true",
            real_hostname: common::utils::env_or("NOD_REAL_HOSTNAME", "http://localhost:3000"),
            own_origin: common::utils::env_or("NOD_ORIGIN", ""),
            vapid_private_key: common::utils::env_or("NOD_VAPID_PRIVATE_KEY", ""),
            vapid_public_key: common::utils::env_or("NOD_VAPID_PUBLIC_KEY", ""),
            vapid_subject: common::utils::env_or("NOD_VAPID_SUBJECT", ""),
            push_hosts: list("NOD_PUSH_HOSTS", DEFAULT_PUSH_HOSTS)
                .iter()
                .map(|h| h.to_ascii_lowercase())
                .collect(),
            push_allow_http: false,
            agent_redirects: list("NOD_AGENT_REDIRECTS", DEFAULT_AGENT_REDIRECTS),
            resend_api_key: common::utils::env_or("NOD_RESEND_API_KEY", ""),
            email_from: common::utils::env_or("NOD_EMAIL_FROM", ""),
            resend_url: common::utils::env_or("NOD_RESEND_URL", common::email::RESEND_URL),
            sweep: true,
        }
    }
}
