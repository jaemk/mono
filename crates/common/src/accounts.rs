//! What komino's and tick's accounts share: username and password rules,
//! password hashing off the async workers in a pool shared by the whole
//! machine, the per-address limiter for password checks, session tokens,
//! and recovery codes (ACCT-3, ACCT-4, ACCT-18, ACCT-22, TACCT-4).

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

pub const MIN_USERNAME_CHARS: usize = 3;
pub const MAX_USERNAME_CHARS: usize = 24;
pub const MIN_PASSWORD_CHARS: usize = 8;
pub const MAX_PASSWORD_BYTES: usize = 256;

/// The most of a user agent a session keeps (ACCT-19).
pub const MAX_AGENT_CHARS: usize = 200;

/// Password checks one address may start at once, and how fast it gets
/// more after (ACCT-22).
pub const AUTH_BURST: f64 = 30.0;
pub const AUTH_REFILL_SECS: f64 = 2.0;
/// Addresses the limiter remembers before it forgets the ones back to full.
const LIMITER_KEYS: usize = 10_000;
/// How long a password check waits for a free hashing slot (ACCT-22).
const HASH_WAIT: Duration = Duration::from_secs(10);

/// Characters in a recovery code, 5 bits each (ACCT-18).
pub const RECOVERY_CHARS: usize = 25;
/// Lower case, without `i`, `l`, `o`, and `u`, which read as other things.
const RECOVERY_ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";

/// Hashing slots for the whole machine: half its cores, so password checks
/// can't take every core from the apps (ACCT-22). Every app's accounts draw
/// from this one pool (TACCT-4).
static HASHING: LazyLock<Semaphore> = LazyLock::new(|| {
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    Semaphore::new(cores.div_ceil(2))
});

/// Hashed once, so an unknown username costs a login as much as a wrong
/// password and the two can't be told apart by timing.
static DUMMY_HASH: LazyLock<String> = LazyLock::new(|| {
    crate::crypto::hash_password(b"no-such-account").expect("a dummy password hash")
});

/// Why password hashing gave no answer.
#[derive(Debug, PartialEq, Eq)]
pub enum HashError {
    /// No hashing slot came free in time.
    Busy,
    /// The hash or its task failed.
    Failed,
}

/// Usernames are case-insensitive, so they are kept lower case.
pub fn normalize_username(raw: &str) -> String {
    raw.trim().to_lowercase()
}

/// The username as stored, or what is wrong with it.
pub fn validate_username(raw: &str) -> Result<String, String> {
    let name = normalize_username(raw);
    let n = name.chars().count();
    if !(MIN_USERNAME_CHARS..=MAX_USERNAME_CHARS).contains(&n) {
        return Err(format!(
            "username must be {MIN_USERNAME_CHARS}-{MAX_USERNAME_CHARS} characters"
        ));
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_-.".contains(c))
    {
        return Err("username may only use letters, digits, '_', '-', and '.'".to_string());
    }
    Ok(name)
}

/// What is wrong with a new password, if anything.
pub fn validate_password(pw: &str) -> Result<(), String> {
    if pw.chars().count() < MIN_PASSWORD_CHARS {
        return Err(format!(
            "password must be at least {MIN_PASSWORD_CHARS} characters"
        ));
    }
    if pw.len() > MAX_PASSWORD_BYTES {
        return Err(format!(
            "password must be at most {MAX_PASSWORD_BYTES} bytes"
        ));
    }
    Ok(())
}

/// What a session table stores for a cookie token.
pub fn token_hash(token: &str) -> String {
    hex::encode(crate::crypto::sha256(token.as_bytes()))
}

/// A new session token for a cookie: 256 random bits in hex.
pub fn new_token() -> crate::Result<String> {
    Ok(hex::encode(crate::crypto::rand_bytes(32)?))
}

/// Hashing is slow on purpose, so it runs off the async workers, and only a
/// few at a time (ACCT-22).
pub async fn hashing<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, HashError> {
    let _slot = tokio::time::timeout(HASH_WAIT, HASHING.acquire())
        .await
        .map_err(|_| HashError::Busy)?
        .map_err(|_| HashError::Failed)?;
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| HashError::Failed)
}

pub async fn hash_password(pw: String) -> Result<String, HashError> {
    hashing(move || crate::crypto::hash_password(pw.as_bytes()))
        .await?
        .map_err(|_| HashError::Failed)
}

pub async fn verify_password(pw: String, hash: String) -> Result<bool, HashError> {
    hashing(move || crate::crypto::verify_password(pw.as_bytes(), &hash)).await
}

/// Spend one password check on nothing, for an unknown username (ACCT-5).
/// The dummy hash is first made inside the slot too, never on a worker.
pub async fn verify_nothing(pw: String) -> Result<(), HashError> {
    hashing(move || crate::crypto::verify_password(pw.as_bytes(), &DUMMY_HASH))
        .await
        .map(|_| ())
}

/// Password checks per client address (ACCT-22): a bucket of
/// [`AUTH_BURST`] that refills one every [`AUTH_REFILL_SECS`]. Each machine
/// keeps its own.
#[derive(Default)]
pub struct Limiter {
    buckets: Mutex<HashMap<String, (f64, Instant)>>,
}

impl Limiter {
    /// Take one check for `key` at `now`, false when its bucket is empty.
    pub fn take(&self, key: &str, now: Instant) -> bool {
        let mut buckets = self.buckets.lock().unwrap();
        let level = |(left, at): (f64, Instant)| {
            (left + now.saturating_duration_since(at).as_secs_f64() / AUTH_REFILL_SECS)
                .min(AUTH_BURST)
        };
        if buckets.len() >= LIMITER_KEYS {
            // a full bucket is the same as a forgotten one
            buckets.retain(|_, b| level(*b) < AUTH_BURST);
        }
        let left = buckets.get(key).map_or(AUTH_BURST, |b| level(*b));
        if left < 1.0 {
            return false;
        }
        buckets.insert(key.to_string(), (left - 1.0, now));
        true
    }

    /// [`Limiter::take`] for a request from `addr`. A request without an
    /// address (not through the proxy) is left to the hashing slots.
    pub fn allow(&self, addr: Option<&str>) -> bool {
        match addr.map(limit_key) {
            Some(key) => self.take(&key, Instant::now()),
            None => true,
        }
    }
}

/// The bucket a client address draws from (ACCT-22). An IPv6 client
/// usually holds a whole /64, so the /64 shares one bucket.
pub fn limit_key(addr: &str) -> String {
    use std::net::IpAddr;
    match addr.trim().parse::<IpAddr>() {
        Ok(IpAddr::V6(v6)) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => {
                let s = v6.segments();
                format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
            }
        },
        Ok(IpAddr::V4(v4)) => v4.to_string(),
        Err(_) => addr.trim().to_string(),
    }
}

/// Who is asking: the address a wrong password locks the account for
/// (ACCT-9), and the device a new session is shown as (ACCT-19).
#[derive(Clone, Debug, Default)]
pub struct Client {
    /// The client address as [`limit_key`] gives it, empty without one.
    pub addr: String,
    /// The user agent, cut to [`MAX_AGENT_CHARS`].
    pub agent: String,
}

impl Client {
    pub fn new(addr: Option<&str>, agent: Option<&str>) -> Client {
        Client {
            addr: addr.map(limit_key).unwrap_or_default(),
            agent: agent
                .unwrap_or("")
                .chars()
                .filter(|c| !c.is_control())
                .take(MAX_AGENT_CHARS)
                .collect(),
        }
    }
}

/// A new recovery code: [`RECOVERY_CHARS`] random characters in groups of
/// five (ACCT-18).
pub fn new_recovery_code() -> crate::Result<String> {
    let bytes = crate::crypto::rand_bytes(RECOVERY_CHARS)?;
    // 256 is a multiple of 32, so the low five bits are uniform
    let chars: Vec<char> = bytes
        .iter()
        .map(|b| RECOVERY_ALPHABET[usize::from(b & 31)] as char)
        .collect();
    Ok(chars
        .chunks(5)
        .map(|c| c.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("-"))
}

/// A recovery code as typed: case, spaces, and dashes don't matter, and the
/// letters it leaves out read as the digits they look like.
pub fn normalize_recovery_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_lowercase() {
            'i' | 'l' => '1',
            'o' => '0',
            c => c,
        })
        .collect()
}

/// What an account table stores for a recovery code. The code is random
/// enough that a plain hash keeps it safe.
pub fn recovery_hash(code: &str) -> String {
    hex::encode(crate::crypto::sha256(
        normalize_recovery_code(code).as_bytes(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_are_lower_case_and_plain() {
        assert_eq!(
            validate_username("  Ada_Lovelace ").unwrap(),
            "ada_lovelace"
        );
        assert_eq!(validate_username("a.b-c").unwrap(), "a.b-c");
        for bad in [
            "ab",
            &"a".repeat(25),
            "ada lovelace",
            "ädä",
            "ada!",
            "",
            "   ",
        ] {
            assert!(validate_username(bad).is_err(), "{bad:?}");
        }
        assert!(validate_username(&"a".repeat(24)).is_ok());
    }

    #[test]
    fn passwords_have_a_length_range() {
        assert!(validate_password("1234567").is_err());
        assert!(validate_password("12345678").is_ok());
        assert!(validate_password(&"x".repeat(256)).is_ok());
        assert!(validate_password(&"x".repeat(257)).is_err());
    }

    #[test]
    fn recovery_codes_are_grouped_and_forgiving() {
        let code = new_recovery_code().unwrap();
        assert_eq!(code.len(), RECOVERY_CHARS + 4);
        assert_eq!(code.split('-').count(), 5);
        assert!(code
            .chars()
            .all(|c| c == '-' || RECOVERY_ALPHABET.contains(&(c as u8))));
        assert_ne!(code, new_recovery_code().unwrap());
        // typed back with other spacing and case, it is the same code
        let typed = code.to_uppercase().replace('-', " ");
        assert_eq!(recovery_hash(&typed), recovery_hash(&code));
        assert_eq!(normalize_recovery_code("Il-O0 x"), "1100x");
        assert_ne!(recovery_hash(&code), recovery_hash("00000-00000"));
    }

    #[test]
    fn the_limiter_allows_a_burst_then_refills() {
        let limiter = Limiter::default();
        let start = Instant::now();
        for _ in 0..AUTH_BURST as usize {
            assert!(limiter.take("a", start));
        }
        assert!(!limiter.take("a", start));
        // another address has its own bucket
        assert!(limiter.take("b", start));
        let refill = Duration::from_secs_f64(AUTH_REFILL_SECS);
        assert!(!limiter.take("a", start + refill / 2));
        assert!(limiter.take("a", start + refill));
        assert!(!limiter.take("a", start + refill));
        // a long wait refills only up to the burst
        let later = start + refill * 100;
        for _ in 0..AUTH_BURST as usize {
            assert!(limiter.take("a", later));
        }
        assert!(!limiter.take("a", later));
    }

    #[test]
    fn an_ipv6_slash_64_shares_one_bucket() {
        assert_eq!(limit_key("1.2.3.4"), "1.2.3.4");
        assert_eq!(limit_key(" 1.2.3.4 "), "1.2.3.4");
        assert_eq!(limit_key("::ffff:1.2.3.4"), "1.2.3.4");
        assert_eq!(
            limit_key("2001:db8:1:2:aaaa::1"),
            limit_key("2001:db8:1:2:bbbb:cccc:dddd:eeee")
        );
        assert_eq!(limit_key("2001:db8:1:2::1"), "2001:db8:1:2::/64");
        assert_ne!(limit_key("2001:db8:1:2::1"), limit_key("2001:db8:1:3::1"));
        assert_eq!(limit_key("not an address"), "not an address");
        let limiter = Limiter::default();
        for i in 0..AUTH_BURST as usize {
            assert!(limiter.allow(Some(&format!("2001:db8::{i:x}"))));
        }
        assert!(!limiter.allow(Some("2001:db8::ffff")));
    }

    #[test]
    fn the_limiter_forgets_full_buckets_when_crowded() {
        let limiter = Limiter::default();
        let start = Instant::now();
        assert!(limiter.take("busy", start));
        for i in 0..LIMITER_KEYS {
            assert!(limiter.take(&format!("k{i}"), start));
        }
        let later = start + Duration::from_secs_f64(AUTH_REFILL_SECS * 2.0);
        assert!(limiter.take("new", later));
        // every bucket refilled by then, so all were forgotten
        assert_eq!(limiter.buckets.lock().unwrap().len(), 1);
        assert!(limiter.allow(None));
    }

    #[test]
    fn clients_keep_a_plain_agent_and_the_address_bucket() {
        let c = Client::new(Some("2001:db8::1"), Some("Mozilla\u{7}/5.0\n"));
        assert_eq!(c.addr, "2001:db8:0:0::/64");
        assert_eq!(c.agent, "Mozilla/5.0");
        let long = "x".repeat(MAX_AGENT_CHARS + 5);
        assert_eq!(Client::new(None, Some(&long)).agent.len(), MAX_AGENT_CHARS);
        assert_eq!(Client::new(None, None).addr, "");
    }

    #[test]
    fn tokens_are_random_and_stored_hashed() {
        let t = new_token().unwrap();
        assert_eq!(t.len(), 64);
        assert_ne!(t, new_token().unwrap());
        let h = token_hash("abc");
        assert_eq!(h.len(), 64);
        assert_ne!(h, "abc");
        assert_eq!(h, token_hash("abc"));
    }

    #[tokio::test]
    async fn hashing_round_trips_off_the_workers() {
        let hash = hash_password("correct horse".into()).await.unwrap();
        assert!(hash.starts_with("pbkdf2-sha512$"));
        assert!(verify_password("correct horse".into(), hash.clone())
            .await
            .unwrap());
        assert!(!verify_password("wrong horse".into(), hash).await.unwrap());
        assert_eq!(verify_nothing("anything".into()).await, Ok(()));
    }
}
