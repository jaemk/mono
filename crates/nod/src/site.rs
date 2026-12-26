//! Where nod is served (NOD-73): under `/nod` on a host it shares, and at the
//! root of its own.

use crate::Config;
use reqwest::Url;

/// The path nod has on a host it shares, which stored notifications have in
/// their addresses too.
const SHARED: &str = "/nod";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Site {
    /// The external origin, which is also the OAuth issuer: with no path in
    /// it, every app looks for the metadata in the same place.
    pub origin: String,
    /// What every path starts with: `/nod`, or nothing on nod's own host.
    pub base: &'static str,
}

impl Site {
    pub fn shared(config: &Config) -> Self {
        Self::new(&config.real_hostname, SHARED)
    }

    /// nod's own host, if it has one.
    pub fn own(config: &Config) -> Option<Self> {
        (!config.own_origin.is_empty()).then(|| Self::new(&config.own_origin, ""))
    }

    fn new(origin: &str, base: &'static str) -> Self {
        Self {
            origin: origin.trim_end_matches('/').to_string(),
            base,
        }
    }

    /// The host by itself, lower case and without a port.
    pub fn host(&self) -> Option<String> {
        Url::parse(&self.origin).ok()?.host_str().map(String::from)
    }

    /// The path of the first page, which the cookie and the service worker
    /// are for all of.
    pub fn home(&self) -> &'static str {
        match self.base {
            "" => "/",
            base => base,
        }
    }

    /// A page's path here: `/ask` is `/nod/ask` on a shared host.
    pub fn path(&self, page: &str) -> String {
        format!("{}{page}", self.base)
    }

    /// A page's whole address.
    pub fn url(&self, page: &str) -> String {
        format!("{}{}{page}", self.origin, self.base)
    }

    /// The address an app is given to connect to nod.
    pub fn mcp_url(&self) -> String {
        self.url("/mcp")
    }

    /// A notification's stored path as it is here.
    pub fn local(&self, stored: &str) -> String {
        match stored.strip_prefix(SHARED).unwrap_or(stored) {
            "" => self.home().to_string(),
            page => self.path(page),
        }
    }

    /// A document as it is here. The file has it as it is on a shared host,
    /// with `{nod}` where the whole address of the first page goes.
    pub fn document(&self, html: String) -> String {
        let html = html.replace("{nod}", &self.url(""));
        if self.base == SHARED {
            return html;
        }
        html.replace("=\"/nod\"", "=\"/\"")
            .replace("=\"/nod/", "=\"/")
            .replace("<html lang=\"en\">", "<html lang=\"en\" data-base=\"\">")
            .replace("/manifest.webmanifest", "/needanod.webmanifest")
            .replace("<title>nod</title>", "<title>Need a Nod</title>")
            .replace("content=\"nod: ", "content=\"Need a Nod: ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        Config {
            real_hostname: "https://shared.test/".to_string(),
            own_origin: "https://Own.test:8443/".to_string(),
            ..Config::load()
        }
    }

    #[test]
    fn shared_host_keeps_nod_in_its_paths() {
        let site = Site::shared(&config());
        assert_eq!(site.home(), "/nod");
        assert_eq!(site.path("/ask"), "/nod/ask");
        assert_eq!(site.url("/r/3"), "https://shared.test/nod/r/3");
        assert_eq!(site.mcp_url(), "https://shared.test/nod/mcp");
        assert_eq!(site.local("/nod/r/3"), "/nod/r/3");
        assert_eq!(
            site.document("<a href=\"/nod\">".into()),
            "<a href=\"/nod\">"
        );
    }

    #[test]
    fn own_host_has_nod_at_its_root() {
        let site = Site::own(&config()).unwrap();
        assert_eq!(site.host().as_deref(), Some("own.test"));
        assert_eq!(site.home(), "/");
        assert_eq!(site.path("/ask"), "/ask");
        assert_eq!(site.mcp_url(), "https://Own.test:8443/mcp");
        assert_eq!(site.local("/nod/r/3"), "/r/3");
        assert_eq!(site.local("/nod/settings"), "/settings");
        assert_eq!(site.local("/nod"), "/");
    }

    #[test]
    fn there_is_no_own_host_unless_it_is_set() {
        let none = Config {
            own_origin: String::new(),
            ..config()
        };
        assert_eq!(Site::own(&none), None);
    }

    /// A document in the assets, as it is on nod's own host and names nothing
    /// under `/nod`.
    fn on_own_host(name: &str) -> String {
        let file = format!("{}/assets/{name}", env!("CARGO_MANIFEST_DIR"));
        let html = std::fs::read_to_string(file).unwrap();
        let own = Site::own(&config()).unwrap().document(html);
        assert!(!own.contains("/nod"), "{own}");
        assert!(!own.contains("{nod}"), "{own}");
        own
    }

    #[test]
    fn public_page_on_the_own_host_has_its_whole_address() {
        let own = on_own_host("about.html");
        for has in [
            "<link rel=\"canonical\" href=\"https://Own.test:8443\">",
            "content=\"https://Own.test:8443/static/card.png\"",
            "href=\"/static/about.css\"",
            "href=\"/start\"",
            "href=\"/sign-in\"",
            "href=\"/agents\"",
        ] {
            assert!(own.contains(has), "no {has}");
        }
    }

    #[test]
    fn document_on_the_own_host_names_no_shared_path() {
        let own = on_own_host("index.html");
        for has in [
            "<html lang=\"en\" data-base=\"\">",
            "<title>Need a Nod</title>",
            "content=\"Need a Nod: ask before you buy\"",
            "href=\"/static/needanod.webmanifest\"",
            "src=\"/static/app.js\"",
            "<a href=\"/\" data-nav data-tab=\"mine\">",
            "<a href=\"/decide\"",
        ] {
            assert!(own.contains(has), "no {has}");
        }
    }
}
