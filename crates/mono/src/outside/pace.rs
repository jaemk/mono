//! How much visitors can have asked of other services (OUT-11).

use super::{kept::Kept, spot::Spot};
use axum::http::HeaderMap;
use common::auth::{Limiter, CLIENT_IP_HEADER};
use std::{
    sync::{LazyLock, OnceLock},
    time::Instant,
};

/// An allowance for each address, and one for all of them together.
struct Pace {
    each: Limiter,
    all: Limiter,
}

/// How many visits an address has at once, and in how many seconds it gets another. Then the same
/// for all visitors of this machine. A visit is up to four requests.
static PACE: LazyLock<Pace> = LazyLock::new(|| Pace {
    each: Limiter::new(16.0, 10.0),
    all: Limiter::new(40.0, 2.0),
});

impl Pace {
    /// An address that has none left takes nothing from the others.
    fn allows(&self, address: Option<&str>) -> bool {
        self.each.allow(address) && self.all.take("", Instant::now())
    }
}

/// Said when there is nothing to show, with how many seconds to wait.
pub const TOO_MANY: &str = "Too many forecasts were opened in a short time. Try again in a minute.";
pub const WAIT: &str = "60";

/// The address of whoever asks.
pub fn address(headers: &HeaderMap) -> Option<&str> {
    headers.get(CLIENT_IP_HEADER).and_then(|a| a.to_str().ok())
}

/// One opening of a page. It counts once, when the first thing has to be asked for it.
pub struct Visit {
    address: Option<String>,
    /// Whether things can be asked for it, once that was needed.
    allowed: OnceLock<bool>,
}

impl Visit {
    pub fn new(headers: &HeaderMap, spot: &Spot) -> Self {
        Visit {
            address: address(headers).map(str::to_string),
            // the one spot that is asked for anyway
            allowed: if spot.home {
                true.into()
            } else {
                OnceLock::new()
            },
        }
    }

    /// Whether it was one too many, so that something is old or missing.
    pub fn refused(&self) -> bool {
        self.allowed.get() == Some(&false)
    }

    /// What [`Kept::get`] gives, or the last answer when nothing can be asked for this visit. None
    /// when there is no such answer.
    pub async fn get<T, E>(&self, kept: &'static Kept<T, E>, url: &str) -> Option<Result<T, E>>
    where
        T: Clone + Send + Sync + 'static,
        E: Clone + Send + Sync + 'static,
    {
        let allowed = || PACE.allows(self.address.as_deref());
        if kept.asks(url) && !*self.allowed.get_or_init(allowed) {
            return kept.had(url).map(Ok);
        }
        Some(kept.get(url).await)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;
    use std::time::Duration;

    fn pace(each: f64, all: f64) -> Pace {
        // an hour until there is another
        Pace {
            each: Limiter::new(each, 3600.0),
            all: Limiter::new(all, 3600.0),
        }
    }

    #[test]
    fn test_an_address_has_its_own_and_a_part_of_all() {
        let (one, two, three) = (Some("192.0.2.1"), Some("192.0.2.2"), Some("192.0.2.3"));
        let pace = pace(2.0, 3.0);
        assert!(pace.allows(one) && pace.allows(one));
        // what is refused here takes nothing from the third that all have
        assert!(!pace.allows(one) && !pace.allows(one));
        assert!(pace.allows(two));
        assert!(!pace.allows(three), "all are used");
    }

    /// Answers at once, with the address. It is old after a minute.
    static KEPT: LazyLock<Kept<String, ()>> = LazyLock::new(|| {
        let minute = Duration::from_secs(60);
        Kept::new(minute, minute, |url| async { Ok(url) }.boxed())
    });

    fn visit(allowed: impl Into<OnceLock<bool>>) -> Visit {
        Visit {
            address: None,
            allowed: allowed.into(),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn test_a_visit_that_is_refused_gets_what_is_kept() {
        let refused = visit(false);
        assert_eq!(refused.get(&KEPT, "refused").await, None);
        assert_eq!(KEPT.had("refused"), None, "it wasn't asked for");

        let known = Some(Ok("known".to_string()));
        assert_eq!(visit(true).get(&KEPT, "known").await, known);
        assert_eq!(refused.get(&KEPT, "known").await, known);
        tokio::time::sleep(Duration::from_secs(3600)).await;
        assert!(KEPT.asks("known"));
        assert_eq!(refused.get(&KEPT, "known").await, known);
        assert!(KEPT.asks("known"), "it is as old as before");
        assert!(refused.refused());
    }

    #[tokio::test]
    async fn test_a_visit_counts_when_something_has_to_be_asked() {
        let headers = HeaderMap::new();
        let elsewhere = Spot::parse("39.74,-104.99").unwrap();
        KEPT.get("new").await.unwrap();
        let visit = Visit::new(&headers, &elsewhere);
        assert!(visit.get(&KEPT, "new").await.is_some());
        assert_eq!(visit.allowed.get(), None, "nothing had to be");
        assert!(!visit.refused());
        assert!(visit.get(&KEPT, "another").await.is_some());
        assert_eq!(visit.allowed.get(), Some(&true));
        // and Quonnie's is never held back
        let home = Visit::new(&headers, &Spot::home());
        assert_eq!(home.allowed.get(), Some(&true));
    }
}
