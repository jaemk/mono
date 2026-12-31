//! Web Push (NOD-26, NOD-28). A push carries no payload: it only wakes the
//! service worker, which fetches the notifications itself, so the push
//! service never sees what a request is. Pushes are signed with VAPID
//! (ES256).

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::{Config, State};
use axum::http::StatusCode;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use reqwest::Url;
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::task::JoinSet;
use tracing::{error, info, warn};

/// How long a push service holds a push for a device that is off.
const PUSH_TTL_SECS: u32 = 2 * 24 * 3600;
/// How long a VAPID token is good for (at most 24 hours).
const TOKEN_SECS: u64 = 12 * 3600;
/// Longest subscription endpoint accepted.
pub const MAX_ENDPOINT_CHARS: usize = 1000;
/// Most notifications claimed for pushing at a time.
pub const CLAIM_LIMIT: i64 = 200;
/// Most pushes on their way at once.
const SENDS_AT_ONCE: usize = 16;
/// How often the pusher looks for notifications nobody kicked it about.
const POLL: Duration = Duration::from_secs(30);
const SEND_TIMEOUT: Duration = Duration::from_secs(10);

/// The key pair that signs pushes.
pub struct Vapid {
    key: EcdsaKeyPair,
    public: String,
    subject: String,
}

impl Vapid {
    /// The key pair from base64url text: the private scalar and the
    /// uncompressed public point, as `web-push generate-vapid-keys` prints
    /// them. Both empty is no key; one alone, or a mismatched pair, fails.
    pub fn from_keys(private: &str, public: &str, subject: String) -> anyhow::Result<Option<Self>> {
        let (private, public) = (private.trim(), public.trim());
        if private.is_empty() && public.is_empty() {
            return Ok(None);
        }
        let decode = |name: &str, text: &str| {
            B64.decode(text.trim_end_matches('='))
                .map_err(|e| anyhow::anyhow!("{name} is not base64url: {e}"))
        };
        let private = decode("NOD_VAPID_PRIVATE_KEY", private)?;
        let public = decode("NOD_VAPID_PUBLIC_KEY", public)?;
        let key = EcdsaKeyPair::from_private_key_and_public_key(
            &ECDSA_P256_SHA256_FIXED_SIGNING,
            &private,
            &public,
            &SystemRandom::new(),
        )
        .map_err(|e| anyhow::anyhow!("NOD_VAPID keys are not a P-256 key pair: {e}"))?;
        let public = B64.encode(key.public_key().as_ref());
        Ok(Some(Vapid {
            key,
            public,
            subject,
        }))
    }

    /// The public key the browser subscribes with.
    pub fn public_key(&self) -> &str {
        &self.public
    }

    /// The `Authorization` header for a push to `audience` (the endpoint's
    /// origin), with a token good for [`TOKEN_SECS`] from `now`.
    pub fn authorization(&self, audience: &str, now: u64) -> anyhow::Result<String> {
        let header = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
        let claims = json!({ "aud": audience, "exp": now + TOKEN_SECS, "sub": self.subject });
        let input = format!("{header}.{}", B64.encode(claims.to_string()));
        let sig = self
            .key
            .sign(&SystemRandom::new(), input.as_bytes())
            .map_err(|_| anyhow::anyhow!("vapid signing failed"))?;
        Ok(format!(
            "vapid t={input}.{}, k={}",
            B64.encode(sig.as_ref()),
            self.public
        ))
    }
}

/// Whether `host` is one of `hosts`, where `*.example.com` matches any
/// subdomain of example.com.
pub fn host_allowed(host: &str, hosts: &[String]) -> bool {
    let host = host.to_ascii_lowercase();
    hosts.iter().any(|h| match h.strip_prefix("*.") {
        Some(suffix) => host.ends_with(&format!(".{suffix}")),
        None => host == *h,
    })
}

/// A subscription endpoint, if it is an https url on an allowed push
/// service (NOD-26). This keeps the server from being pointed elsewhere.
pub fn check_endpoint(endpoint: &str, hosts: &[String], allow_http: bool) -> Result<Url> {
    let bad = || ApiError::invalid("that isn't a push service this server sends to");
    if endpoint.len() > MAX_ENDPOINT_CHARS {
        return Err(bad());
    }
    let url = Url::parse(endpoint).map_err(|_| bad())?;
    let scheme_ok = url.scheme() == "https" || (allow_http && url.scheme() == "http");
    if !scheme_ok || !url.username().is_empty() || url.password().is_some() {
        return Err(bad());
    }
    // no push service has a port of its own, and one that doesn't answer
    // would hold up a push until it times out
    if url.port().is_some() && !allow_http {
        return Err(bad());
    }
    match url.host_str() {
        Some(host) if host_allowed(host, hosts) => Ok(url),
        _ => Err(bad()),
    }
}

/// What sends pushes: the key, if pushes are on, and the http client.
pub struct Pusher {
    pub vapid: Option<Vapid>,
    hosts: Vec<String>,
    allow_http: bool,
    client: reqwest::Client,
}

impl Pusher {
    pub fn new(config: &Config) -> anyhow::Result<Self> {
        let subject = if config.vapid_subject.is_empty() {
            format!("{}/nod", config.real_hostname.trim_end_matches('/'))
        } else {
            config.vapid_subject.clone()
        };
        let vapid = Vapid::from_keys(&config.vapid_private_key, &config.vapid_public_key, subject)?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(SEND_TIMEOUT)
            .build()?;
        Ok(Pusher {
            vapid,
            hosts: config.push_hosts.clone(),
            allow_http: config.push_allow_http,
            client,
        })
    }

    fn vapid(&self) -> Result<&Vapid> {
        self.vapid.as_ref().ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "push_off",
                "notifications aren't set up on this server",
            )
        })
    }

    pub fn public_key(&self) -> Result<&str> {
        Ok(self.vapid()?.public_key())
    }

    pub fn check(&self, endpoint: &str) -> Result<Url> {
        check_endpoint(endpoint, &self.hosts, self.allow_http)
    }
}

/// Subscribe this session's device (NOD-26). The device starts after the
/// newest notification, so nothing old floods it; an endpoint or session
/// already subscribed is moved over, keeping its place. It hears of every
/// household its account is in (NOD-86).
pub async fn subscribe(state: &State, me: &Me, session: i64, endpoint: &str) -> Result<()> {
    state.push.public_key()?;
    let url = state.push.check(endpoint)?;
    let mut tx = state.db.begin().await?;
    let kept: Option<i64> = sqlx::query_scalar(
        "SELECT max(last_note_id) FROM push_subs
         WHERE member_id = $1 AND (session_id = $2 OR endpoint = $3)",
    )
    .bind(me.account)
    .bind(session)
    .bind(url.as_str())
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM push_subs WHERE session_id = $1 OR endpoint = $2")
        .bind(session)
        .bind(url.as_str())
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO push_subs (member_id, session_id, endpoint, last_note_id)
         VALUES ($1, $2, $3, coalesce($4,
             (SELECT coalesce(max(id), 0) FROM notifications WHERE member_id IN (
                 SELECT id FROM members WHERE id = $1 OR account_id = $1))))",
    )
    .bind(me.account)
    .bind(session)
    .bind(url.as_str())
    .bind(kept)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn unsubscribe(state: &State, me: &Me, endpoint: &str) -> Result<()> {
    sqlx::query("DELETE FROM push_subs WHERE member_id = $1 AND endpoint = $2")
        .bind(me.account)
        .bind(endpoint)
        .execute(&state.db)
        .await?;
    Ok(())
}

/// The notifications this session's device hasn't shown, oldest first, and
/// move its place past them; all are marked seen (NOD-28). A session
/// without a subscription gets the member's unseen ones.
pub async fn take_for_session(state: &State, me: &Me, session: i64) -> Result<Value> {
    let mut tx = state.db.begin().await?;
    let sub: Option<(i64, i64)> =
        sqlx::query_as("SELECT id, last_note_id FROM push_subs WHERE session_id = $1 FOR UPDATE")
            .bind(session)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((sub, after)) = sub else {
        tx.rollback().await?;
        return crate::notify::take_unseen(&state.db, me.account).await;
    };
    let v: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "WITH picked AS (
             SELECT * FROM notifications
             WHERE member_id IN (SELECT id FROM members WHERE id = $1 OR account_id = $1)
                 AND id > $2 AND hold_until IS NULL
             ORDER BY id LIMIT $3
         ), marked AS (
             UPDATE notifications SET seen = true WHERE id IN (SELECT id FROM picked)
         )
         SELECT coalesce(jsonb_agg({} ORDER BY n.id), '[]') FROM picked n",
        crate::notify::NOTE_JSON
    )))
    .bind(me.account)
    .bind(after)
    .bind(crate::notify::FETCH_LIMIT)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(last) = v
        .as_array()
        .and_then(|a| a.last())
        .and_then(|n| n["id"].as_i64())
    {
        sqlx::query("UPDATE push_subs SET last_note_id = $2 WHERE id = $1")
            .bind(sub)
            .bind(last)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(crate::notify::with_buttons(v))
}

/// How one push went.
#[derive(Debug, PartialEq, Eq)]
pub enum Delivery {
    Sent,
    /// The push service says the subscription is gone (404 or 410).
    Gone,
    Failed(u16),
}

async fn send(state: &State, vapid: &Vapid, endpoint: &str) -> anyhow::Result<Delivery> {
    // checked again, in case the allowed hosts changed since it was stored
    let url = state
        .push
        .check(endpoint)
        .map_err(|e| anyhow::anyhow!(e.message))?;
    let audience = url.origin().ascii_serialization();
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let res = state
        .push
        .client
        .post(url)
        .header("TTL", PUSH_TTL_SECS.to_string())
        // each one is shown, so a dozing phone should hear it now
        .header("Urgency", "high")
        // one fetch shows everything, so a push still undelivered is
        // replaced by the next: a second one would find nothing to show
        .header("Topic", "nod")
        .header(
            reqwest::header::AUTHORIZATION,
            vapid.authorization(&audience, now)?,
        )
        .header(reqwest::header::CONTENT_LENGTH, "0")
        .send();
    let res = common::trace::upstream("a push service", res)
        .await
        // the address is the phone's own, so it isn't for the log
        .map_err(|e| e.without_url())?;
    Ok(match res.status().as_u16() {
        200..=299 => Delivery::Sent,
        404 | 410 => Delivery::Gone,
        s => Delivery::Failed(s),
    })
}

/// Push subscription `id`'s device, which is forgotten if the subscription is
/// gone. Whether the push was sent.
async fn deliver(state: State, id: i64, endpoint: String) -> bool {
    let Some(vapid) = &state.push.vapid else {
        return false;
    };
    match send(&state, vapid, &endpoint).await {
        Ok(Delivery::Sent) => return true,
        Ok(Delivery::Gone) => {
            info!("nod push subscription {id} is gone");
            let gone = sqlx::query("DELETE FROM push_subs WHERE id = $1")
                .bind(id)
                .execute(&state.db)
                .await;
            if let Err(e) = gone {
                warn!("nod push subscription {id} is gone but still kept: {e}");
            }
        }
        Ok(Delivery::Failed(status)) => warn!("nod push to subscription {id}: {status}"),
        Err(e) => warn!("nod push to subscription {id}: {e:#}"),
    }
    false
}

/// Claim the notifications not yet pushed, [`CLAIM_LIMIT`] at a time until
/// there are none, and push each device of their members' accounts once for
/// each claim. Returns the pushes sent.
pub async fn run(state: &State) -> anyhow::Result<usize> {
    if state.push.vapid.is_none() {
        return Ok(0);
    }
    let mut sent = 0;
    loop {
        // one statement, so the devices are the ones subscribed when the
        // notifications were claimed
        let rows: Vec<(i64, Option<i64>, Option<String>)> = sqlx::query_as(
            "WITH claimed AS (
                 UPDATE notifications SET pushed = true
                 WHERE id IN (SELECT id FROM notifications WHERE NOT pushed AND hold_until IS NULL
                              ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
                 RETURNING member_id
             )
             SELECT c.n, s.id, s.endpoint FROM (SELECT count(*) AS n FROM claimed) c
             LEFT JOIN push_subs s ON s.member_id IN (
                 SELECT coalesce(m.account_id, m.id) FROM claimed JOIN members m ON m.id = member_id)",
        )
        .bind(CLAIM_LIMIT)
        .fetch_all(&state.db)
        .await?;
        let claimed = rows.first().map_or(0, |(n, ..)| *n);
        let mut sending = JoinSet::new();
        for (_, id, endpoint) in rows {
            let (Some(id), Some(endpoint)) = (id, endpoint) else {
                continue;
            };
            // a device that takes its time holds up only its own place
            if sending.len() >= SENDS_AT_ONCE {
                sent += usize::from(matches!(sending.join_next().await, Some(Ok(true))));
            }
            sending.spawn(deliver(state.clone(), id, endpoint));
        }
        while let Some(done) = sending.join_next().await {
            sent += usize::from(matches!(done, Ok(true)));
        }
        if claimed < CLAIM_LIMIT {
            return Ok(sent);
        }
    }
}

/// Push whenever notifications are written, and now and then regardless.
pub fn init_pusher(state: State) {
    if state.push.vapid.is_none() {
        info!("nod pushes are off: no NOD_VAPID keys");
        return;
    }
    common::trace::spawn(async move {
        loop {
            tokio::select! {
                _ = state.pushes.notified() => {}
                _ = tokio::time::sleep(POLL) => {}
            }
            if let Err(e) = run(&state).await {
                error!("nod push error: {e:?}");
            }
        }
    });
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use ring::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    /// The P-256 key pair of RFC 6979 A.2.5, base64url.
    pub fn test_keys() -> (String, String) {
        let private = hex("C9AFA9D845BA75166B5C215767B1D6934E50C3DB36E89B127B8A622B120F6721");
        let public = hex(concat!(
            "04",
            "60FED4BA255A9D31C961EB74C6356D68C049B8923B61FA6CE669622E60F29FB6",
            "7903FE1008B8BC99A41AE9E95628BC64F2F1B20C2D7E9F5177A3C294D4462299"
        ));
        (B64.encode(private), B64.encode(public))
    }

    #[test]
    fn keys_are_both_or_neither_and_must_pair() {
        let (private, public) = test_keys();
        assert!(Vapid::from_keys("", "", String::new()).unwrap().is_none());
        assert!(Vapid::from_keys(&private, "", String::new()).is_err());
        assert!(Vapid::from_keys("", &public, String::new()).is_err());
        assert!(Vapid::from_keys("not base64!", &public, String::new()).is_err());
        // a public key from another pair
        let mut other = B64.decode(&public).unwrap();
        other[40] ^= 1;
        assert!(Vapid::from_keys(&private, &B64.encode(other), String::new()).is_err());
        // padding and whitespace are forgiven
        let v = Vapid::from_keys(&format!(" {private}= "), &public, String::new())
            .unwrap()
            .unwrap();
        assert_eq!(v.public_key(), public);
    }

    #[test]
    fn the_token_is_a_signed_es256_jwt_for_the_audience() {
        let (private, public) = test_keys();
        let v = Vapid::from_keys(&private, &public, "https://nod.test/nod".into())
            .unwrap()
            .unwrap();
        let auth = v
            .authorization("https://fcm.googleapis.com", 1_000)
            .unwrap();
        let rest = auth.strip_prefix("vapid t=").unwrap();
        let (token, k) = rest.split_once(", k=").unwrap();
        assert_eq!(k, public);
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        let header: Value = serde_json::from_slice(&B64.decode(parts[0]).unwrap()).unwrap();
        assert_eq!(header, json!({ "typ": "JWT", "alg": "ES256" }));
        let claims: Value = serde_json::from_slice(&B64.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(
            claims,
            json!({ "aud": "https://fcm.googleapis.com", "exp": 1_000 + TOKEN_SECS,
                    "sub": "https://nod.test/nod" })
        );
        let sig = B64.decode(parts[2]).unwrap();
        assert_eq!(sig.len(), 64);
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, B64.decode(&public).unwrap())
            .verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig)
            .expect("signature verifies");
    }

    #[test]
    fn endpoints_must_be_https_on_an_allowed_push_service() {
        let hosts: Vec<String> = crate::config::DEFAULT_PUSH_HOSTS
            .split(',')
            .map(String::from)
            .collect();
        let ok = |e: &str| check_endpoint(e, &hosts, false).is_ok();
        assert!(ok("https://fcm.googleapis.com/fcm/send/abc:def"));
        assert!(ok("https://updates.push.services.mozilla.com/wpush/v2/x"));
        assert!(ok("https://web.push.apple.com/QG9"));
        assert!(ok("https://wns2-by3p.notify.windows.com/w/?token=x"));
        assert!(ok("https://FCM.googleapis.com/fcm/send/x"));
        assert!(!ok("http://fcm.googleapis.com/fcm/send/x"));
        assert!(!ok("https://fcm.googleapis.com.evil.test/x"));
        assert!(!ok("https://evilfcm.googleapis.com/x"));
        assert!(!ok("https://push.apple.com/x"));
        assert!(!ok("https://user:pw@fcm.googleapis.com/x"));
        assert!(!ok("https://fcm.googleapis.com:81/x"));
        // the usual one is as good as none
        assert!(ok("https://fcm.googleapis.com:443/x"));
        assert!(!ok("https://127.0.0.1/x"));
        assert!(!ok("not a url"));
        assert!(!ok(&format!(
            "https://fcm.googleapis.com/{}",
            "a".repeat(MAX_ENDPOINT_CHARS)
        )));
        let local = vec!["127.0.0.1".to_string()];
        assert!(check_endpoint("http://127.0.0.1:9/push", &local, true).is_ok());
        assert!(check_endpoint("http://127.0.0.1:9/push", &local, false).is_err());
        assert!(check_endpoint("ftp://127.0.0.1/push", &local, true).is_err());
    }
}
