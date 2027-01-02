//! Email, sent through Resend (<https://resend.com/docs/api-reference/emails/send-email>).

use std::time::Duration;

pub const RESEND_URL: &str = "https://api.resend.com";
/// The longest an address may be.
pub const MAX_ADDRESS_CHARS: usize = 254;
const MAX_LOCAL_CHARS: usize = 64;
const SEND_TIMEOUT: Duration = Duration::from_secs(10);

/// What sends email: a key, who it is from, and the http client.
pub struct Mailer {
    key: String,
    from: String,
    url: String,
    client: reqwest::Client,
}

impl Mailer {
    /// A mailer with an api `key`, sending as `from` (`Name <address>`), or
    /// none when either is empty, which turns email off. `url` is
    /// [`RESEND_URL`], or a stand-in for it in tests.
    pub fn new(key: &str, from: &str, url: &str) -> crate::Result<Option<Mailer>> {
        if key.is_empty() || from.is_empty() {
            return Ok(None);
        }
        let client = reqwest::Client::builder()
            // refused without one
            .user_agent("mono")
            .redirect(reqwest::redirect::Policy::none())
            .timeout(SEND_TIMEOUT)
            .build()?;
        Ok(Some(Mailer {
            key: key.to_string(),
            from: from.to_string(),
            url: format!("{}/emails", url.trim_end_matches('/')),
            client,
        }))
    }

    /// Send plain text to one address, which [`valid_address`] gave. An error
    /// doesn't say who it was to, so it can be logged.
    pub async fn send(&self, to: &str, subject: &str, text: &str) -> crate::Result<()> {
        self.send_with(to, subject, text, &[]).await
    }

    /// [`Mailer::send`] with headers of its own, such as `List-Unsubscribe`.
    pub async fn send_with(
        &self,
        to: &str,
        subject: &str,
        text: &str,
        headers: &[(&str, String)],
    ) -> crate::Result<()> {
        let mut body = serde_json::json!({
            "from": self.from, "to": [to], "subject": subject, "text": text,
        });
        if !headers.is_empty() {
            body["headers"] = headers
                .iter()
                .map(|(name, v)| (*name, v.as_str()))
                .collect();
        }
        let sent = self.client.post(&self.url).bearer_auth(&self.key);
        let sent = crate::trace::upstream("the email service", sent.json(&body).send());
        let status = sent.await?.status();
        if status.is_success() {
            Ok(())
        } else {
            Err(format!("the email service answered {status}").into())
        }
    }
}

/// An email address as typed, trimmed, or none if it can't be one. It is
/// looser than the standard about which exist and stricter about how they are
/// written: nothing that needs quotes, and nothing outside ascii.
pub fn valid_address(raw: &str) -> Option<String> {
    let address = raw.trim();
    let (local, domain) = address.split_once('@')?;
    let local_ok = (1..=MAX_LOCAL_CHARS).contains(&local.len())
        && local
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "!#$%&'*+-/=?^_`{|}~.".contains(c));
    let labels: Vec<&str> = domain.split('.').collect();
    let domain_ok = labels.len() > 1
        && labels.iter().all(|l| {
            !l.is_empty()
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        });
    (address.len() <= MAX_ADDRESS_CHARS && local_ok && domain_ok).then(|| address.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_plain() {
        for good in [
            "a@b.co",
            "First.Last+nod@mail.example.com",
            "o'neil@x-y.org",
        ] {
            assert_eq!(valid_address(good).as_deref(), Some(good));
        }
        assert_eq!(valid_address(" a@b.co ").as_deref(), Some("a@b.co"));
        let long = format!("{}@b.co", "a".repeat(MAX_LOCAL_CHARS + 1));
        let longer = format!("a@{}.co", "b".repeat(MAX_ADDRESS_CHARS));
        for bad in [
            "",
            "a",
            "@b.co",
            "a@",
            "a@b",
            "a@b..co",
            "a@.co",
            "a@-b.co",
            "a@b.co, c@d.co",
            "a@b.co\nbcc: c@d.co",
            "Ann <a@b.co>",
            "a b@c.co",
            "a@b@c.co",
            "\u{e4}@b.co",
            &long,
            &longer,
        ] {
            assert_eq!(valid_address(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn email_is_off_without_a_key_or_a_sender() {
        assert!(Mailer::new("", "a@b.co", RESEND_URL).unwrap().is_none());
        assert!(Mailer::new("key", "", RESEND_URL).unwrap().is_none());
        assert!(Mailer::new("key", "a@b.co", RESEND_URL).unwrap().is_some());
    }
}
