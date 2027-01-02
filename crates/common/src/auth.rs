//! Pieces shared by the sites with password accounts: hashing off the async
//! workers with a bounded number of slots, a per-address limit on password
//! checks, and the client details a session records.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

/// The client's address as the fly proxy saw it, which it sets on every
/// request it forwards.
pub const CLIENT_IP_HEADER: &str = "fly-client-ip";

/// The most of a user agent a session keeps.
pub const MAX_AGENT_CHARS: usize = 200;

/// Password checks one address may start at once, and how fast it gets
/// more after.
pub const AUTH_BURST: f64 = 30.0;
pub const AUTH_REFILL_SECS: f64 = 2.0;
/// How many times what one IPv6 /64 may do the /48 it is in may: anyone can be
/// given a whole /48, which has 65,536 of them.
const WIDE: f64 = 8.0;
/// Addresses the limiter remembers before it forgets the ones back to full.
const LIMITER_KEYS: usize = 10_000;
/// How long a password check waits for a free hashing slot.
const HASH_WAIT: Duration = Duration::from_secs(10);

/// Hashing slots for the whole machine: half its cores, so password checks
/// can't take every core from everything else.
static HASHING: LazyLock<Arc<Semaphore>> = LazyLock::new(|| {
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    Arc::new(Semaphore::new(cores.div_ceil(2)))
});

/// Hashed once, so an unknown username costs a sign in as much as a wrong
/// password and the two can't be told apart by timing.
static DUMMY_HASH: LazyLock<String> = LazyLock::new(|| {
    crate::crypto::hash_password(b"no-such-account").expect("a dummy password hash")
});

/// Why a password hash or check did not run.
#[derive(Debug, PartialEq, Eq)]
pub enum HashError {
    /// No hashing slot came free in time.
    Busy,
    /// The hash itself failed.
    Failed,
}

/// Hashing is slow on purpose, so `f`, which does some, runs off the async
/// workers, and only a few at a time. A slot is held until the hash is done,
/// even when nobody waits for it anymore.
pub async fn hashing<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, HashError> {
    let slot = tokio::time::timeout(HASH_WAIT, HASHING.clone().acquire_owned())
        .await
        .map_err(|_| HashError::Busy)?
        .map_err(|_| HashError::Failed)?;
    tokio::task::spawn_blocking(move || {
        let done = f();
        drop(slot);
        done
    })
    .await
    .map_err(|_| HashError::Failed)
}

/// [`crate::crypto::hash_password`] in a hashing slot.
pub async fn hash_password(pw: String) -> Result<String, HashError> {
    hashing(move || crate::crypto::hash_password(pw.as_bytes()))
        .await?
        .map_err(|_| HashError::Failed)
}

/// [`crate::crypto::verify_password`] in a hashing slot.
pub async fn verify_password(pw: String, hash: String) -> Result<bool, HashError> {
    hashing(move || crate::crypto::verify_password(pw.as_bytes(), &hash)).await
}

/// Spend what a password check costs without an account to check against.
/// The dummy hash is first made inside the slot too, never on a worker.
pub async fn verify_nothing(pw: String) -> Result<(), HashError> {
    hashing(move || crate::crypto::verify_password(pw.as_bytes(), &DUMMY_HASH))
        .await
        .map(|_| ())
}

/// A random 256-bit token in hex, for a cookie or a link.
pub fn new_token() -> crate::Result<String> {
    Ok(hex::encode(crate::crypto::rand_bytes(32)?))
}

/// What a table stores for a token: its SHA-256, so a read of the table
/// can't use it.
pub fn token_hash(token: &str) -> String {
    hex::encode(crate::crypto::sha256(token.as_bytes()))
}

/// Characters in a recovery code, 5 bits each.
pub const RECOVERY_CHARS: usize = 25;
/// Lower case, without `i`, `l`, `o`, and `u`, which read as other things.
const RECOVERY_ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";

/// A new recovery code, which sets a new password for whoever kept it:
/// [`RECOVERY_CHARS`] random characters in groups of five.
pub fn new_recovery_code() -> crate::Result<String> {
    random_code(RECOVERY_CHARS, 5)
}

/// Characters in an emailed code: few enough to type from a phone, for one
/// that lasts minutes and takes only a few guesses.
pub const EMAIL_CODE_CHARS: usize = 8;

/// A new code to email: [`EMAIL_CODE_CHARS`] random characters in two groups,
/// from the same alphabet as a recovery code and hashed the same.
pub fn new_email_code() -> crate::Result<String> {
    random_code(EMAIL_CODE_CHARS, 4)
}

/// Whether a code as typed is as long as an emailed one, which no recovery
/// code is.
pub fn is_email_code(raw: &str) -> bool {
    normalize_recovery_code(raw).chars().count() == EMAIL_CODE_CHARS
}

fn random_code(chars: usize, group: usize) -> crate::Result<String> {
    let bytes = crate::crypto::rand_bytes(chars)?;
    // 256 is a multiple of 32, so the low five bits are uniform
    let chars: Vec<char> = bytes
        .iter()
        .map(|b| RECOVERY_ALPHABET[usize::from(b & 31)] as char)
        .collect();
    Ok(chars
        .chunks(group)
        .map(|c| c.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("-"))
}

/// A recovery code as typed: case, spaces, and dashes don't matter, and the
/// letters it leaves out read as the digits they look like.
fn normalize_recovery_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_lowercase() {
            'i' | 'l' => '1',
            'o' => '0',
            c => c,
        })
        .collect()
}

/// What a table stores for a recovery code. The code is random enough that a
/// plain hash keeps it safe.
pub fn recovery_hash(code: &str) -> String {
    token_hash(&normalize_recovery_code(code))
}

/// A bucket for each key, of `burst` that refills one every `refill_secs`.
/// By default it is for password checks per client address: [`AUTH_BURST`]
/// and [`AUTH_REFILL_SECS`]. Each machine keeps its own.
pub struct Limiter {
    burst: f64,
    refill_secs: f64,
    wide: f64,
    buckets: Mutex<HashMap<String, (f64, Instant)>>,
}

impl Default for Limiter {
    fn default() -> Self {
        Limiter::new(AUTH_BURST, AUTH_REFILL_SECS)
    }
}

impl Limiter {
    pub fn new(burst: f64, refill_secs: f64) -> Self {
        Limiter {
            burst,
            refill_secs,
            wide: WIDE,
            buckets: Mutex::default(),
        }
    }

    /// Let a whole IPv6 /48 have only `times` what a /64 in it may, where
    /// there is little for everyone.
    pub fn with_wide(self, times: f64) -> Self {
        Limiter {
            wide: times,
            ..self
        }
    }

    /// Take one for `key` at `now`, false when its bucket is empty.
    pub fn take(&self, key: &str, now: Instant) -> bool {
        self.spend(key, 1.0, now)
    }

    fn spend(&self, key: &str, cost: f64, now: Instant) -> bool {
        let mut buckets = self.buckets.lock().unwrap();
        let level = |(left, at): (f64, Instant)| {
            (left + now.saturating_duration_since(at).as_secs_f64() / self.refill_secs)
                .min(self.burst)
        };
        if buckets.len() >= LIMITER_KEYS {
            // a full bucket is the same as a forgotten one
            buckets.retain(|_, b| level(*b) < self.burst);
        }
        let left = buckets.get(key).map_or(self.burst, |b| level(*b));
        if left < cost {
            return false;
        }
        buckets.insert(key.to_string(), (left - cost, now));
        true
    }

    /// [`Limiter::take`] for a request from `addr`, false when it is
    /// refused. An IPv6 one draws from its /48 too, which gets [`WIDE`] times
    /// as many, or as [`Limiter::with_wide`] says. `addr` may be the
    /// [`limit_key`] of it. A request without an address (not through the proxy)
    /// is left to the hashing slots.
    pub fn allow(&self, addr: Option<&str>) -> bool {
        let Some(addr) = addr else { return true };
        let now = Instant::now();
        self.take(&limit_key(addr), now)
            && wide_key(addr).is_none_or(|key| self.spend(&key, 1.0 / self.wide, now))
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.buckets.lock().unwrap().len()
    }
}

/// An address, or the /64 that [`limit_key`] made of one.
fn parse_addr(addr: &str) -> Option<IpAddr> {
    let addr = addr.trim();
    addr.strip_suffix("/64").unwrap_or(addr).parse().ok()
}

/// The bucket a client address draws from. An IPv6 client usually holds a
/// whole /64, so the /64 shares one bucket.
pub fn limit_key(addr: &str) -> String {
    match parse_addr(addr) {
        Some(IpAddr::V6(v6)) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => {
                let s = v6.segments();
                format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
            }
        },
        Some(IpAddr::V4(v4)) => v4.to_string(),
        None => addr.trim().to_string(),
    }
}

/// The bucket of the /48 an IPv6 address is in, none for any other.
fn wide_key(addr: &str) -> Option<String> {
    let IpAddr::V6(v6) = parse_addr(addr)? else {
        return None;
    };
    if v6.to_ipv4_mapped().is_some() {
        return None;
    }
    let s = v6.segments();
    Some(format!("{:x}:{:x}:{:x}::/48", s[0], s[1], s[2]))
}

/// Who is asking: the address a wrong password locks an account for, and
/// the device a new session is shown as.
#[derive(Clone, Debug, Default)]
pub struct Client {
    /// The client address as [`limit_key`] gives it, empty without one.
    pub addr: String,
    /// The user agent, without control characters, cut to
    /// [`MAX_AGENT_CHARS`].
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn a_limiter_can_have_its_own_burst_and_refill() {
        let limiter = Limiter::new(2.0, 0.5);
        let start = Instant::now();
        assert!(limiter.take("a", start));
        assert!(limiter.take("a", start));
        assert!(!limiter.take("a", start));
        assert!(limiter.take("a", start + Duration::from_millis(500)));
        assert!(!limiter.take("a", start + Duration::from_millis(500)));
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
    fn an_ipv6_slash_48_has_only_so_many_64s() {
        // slow enough that nothing refills while this runs
        let limiter = Limiter::new(2.0, 3_600.0);
        for i in 0..(2.0 * WIDE) as usize {
            assert!(limiter.allow(Some(&format!("2001:db8:1:{i:x}::1"))), "{i}");
        }
        assert!(!limiter.allow(Some("2001:db8:1:ffff::1")));
        // the next /48 and IPv4 have their own
        assert!(limiter.allow(Some("2001:db8:2:ffff::1")));
        for i in 0..100 {
            assert!(limiter.allow(Some(&format!("10.0.0.{i}"))));
            assert!(limiter.allow(Some(&format!("::ffff:10.0.1.{i}"))));
        }
        assert_eq!(wide_key("::ffff:1.2.3.4"), None);
        assert_eq!(wide_key("not an address"), None);
    }

    #[test]
    fn a_client_draws_from_its_slash_48_as_its_address_does() {
        let client = |i: usize| Client::new(Some(&format!("2001:db8:1:{i:x}::1")), None).addr;
        assert_eq!(limit_key(&client(1)), client(1));
        assert_eq!(wide_key(&client(1)), wide_key("2001:db8:1:1::1"));
        let limiter = Limiter::new(2.0, 3_600.0);
        for i in 0..(2.0 * WIDE) as usize {
            assert!(limiter.allow(Some(&client(i))), "{i}");
        }
        assert!(!limiter.allow(Some(&client(0xffff))));
        // or only so many, where that is said
        let limiter = Limiter::new(2.0, 3_600.0).with_wide(1.5);
        for i in 0..3 {
            assert!(limiter.allow(Some(&client(i))), "{i}");
        }
        assert!(!limiter.allow(Some(&client(4))));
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
        assert_eq!(limiter.len(), 1);
        assert!(limiter.allow(None));
    }

    #[test]
    fn tokens_are_random_and_stored_hashed() {
        let t = new_token().unwrap();
        assert_eq!(t.len(), 64);
        assert_ne!(t, new_token().unwrap());
        let h = token_hash(&t);
        assert_eq!(h.len(), 64);
        assert_ne!(h, t);
        assert_eq!(h, token_hash(&t));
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
    fn emailed_codes_are_short_and_told_apart() {
        let code = new_email_code().unwrap();
        assert_eq!(code.len(), EMAIL_CODE_CHARS + 1);
        assert_eq!(code.find('-'), Some(4));
        assert_ne!(code, new_email_code().unwrap());
        assert!(is_email_code(&code));
        assert!(is_email_code(&code.to_uppercase().replace('-', " ")));
        assert!(!is_email_code(&new_recovery_code().unwrap()));
        assert!(!is_email_code(""));
    }

    #[test]
    fn a_client_keeps_a_plain_short_agent() {
        let long = format!("a\u{7}b{}", "x".repeat(300));
        let client = Client::new(Some("::ffff:1.2.3.4"), Some(&long));
        assert_eq!(client.addr, "1.2.3.4");
        assert_eq!(client.agent.chars().count(), MAX_AGENT_CHARS);
        assert!(client.agent.starts_with("abx"));
        assert_eq!(Client::new(None, None).addr, "");
    }

    #[tokio::test]
    async fn hashing_runs_in_a_slot() {
        let hash = hash_password("hunter22".into()).await.unwrap();
        assert!(verify_password("hunter22".into(), hash.clone())
            .await
            .unwrap());
        assert!(!verify_password("hunter23".into(), hash).await.unwrap());
        assert_eq!(verify_nothing("x".into()).await, Ok(()));
    }
}
