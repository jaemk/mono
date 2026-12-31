//! What the log says of things that took long, for whoever looks into it afterwards (WATCH-11).
//!
//! What is slow is a line at WARN with `slow`, the milliseconds of the longest in `ms`, and how many
//! there were in `count`. The watcher reads them (`watch/logs.mjs`).

use std::{
    collections::BTreeMap,
    future::Future,
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};
use tokio::task::JoinHandle;
use tracing::{Instrument, Span};

/// What takes longer is slow, as it is for the watcher's count of answers (WATCH-2).
pub const SLOW: Duration = Duration::from_secs(1);

/// How often there can be a line about the same thing.
const TELL_EVERY: Duration = Duration::from_secs(10);

/// How long [`keep_watch`] sleeps, and how much later than that is a stall.
const NAP: Duration = Duration::from_millis(500);
const LATE: Duration = Duration::from_millis(500);

struct Seen {
    count: u64,
    longest: Duration,
    detail: String,
}

/// What was slow since [`tell_slow`] last told of it.
static SEEN: Mutex<BTreeMap<String, Seen>> = Mutex::new(BTreeMap::new());

/// Has the next line about `what` count one more, which took `took`. They can come by the hundred, so
/// a line is for all of them, with the `detail` of the longest. `what` is one of a few, and neither
/// it nor `detail` may say what a visitor asked for.
pub fn slow(what: &str, took: Duration, detail: String) {
    let mut seen = SEEN.lock().unwrap_or_else(PoisonError::into_inner);
    match seen.get_mut(what) {
        Some(had) => {
            had.count += 1;
            if took > had.longest {
                (had.longest, had.detail) = (took, detail);
            }
        }
        None => {
            let first = Seen {
                count: 1,
                longest: took,
                detail,
            };
            seen.insert(what.to_string(), first);
        }
    }
}

/// Logs what was [`slow`] since the last time.
pub fn tell_slow() {
    let seen = std::mem::take(&mut *SEEN.lock().unwrap_or_else(PoisonError::into_inner));
    let every = TELL_EVERY.as_secs();
    for (
        what,
        Seen {
            count,
            longest,
            detail,
        },
    ) in seen
    {
        let ms = millis(longest);
        tracing::warn!(
            slow = true,
            ms,
            count,
            "{what}: {count} in {every} s, the longest {ms} ms{detail}"
        );
    }
}

pub fn millis(took: Duration) -> u64 {
    took.as_millis().try_into().unwrap_or(u64::MAX)
}

/// Tells of what is [`slow`] now and then, for as long as the program runs. It also notices when the
/// program stood still, as it then wakes much later than it asked to: something held its only
/// thread, or the machine didn't run it. Whatever is served waits meanwhile.
pub async fn keep_watch() {
    let mut told = Instant::now();
    loop {
        let due = tokio::time::Instant::now() + NAP;
        tokio::time::sleep_until(due).await;
        let late = due.elapsed();
        if late > LATE {
            slow("stalled", late, String::new());
        }
        if told.elapsed() >= TELL_EVERY {
            tell_slow();
            told = Instant::now();
        }
    }
}

/// `call`, which asks the service `name`. When it is slow the log says so, also when it was given up.
pub async fn upstream<T>(name: &str, call: impl Future<Output = T>) -> T {
    let _asked = Asked {
        name,
        began: Instant::now(),
    };
    call.await
}

struct Asked<'a> {
    name: &'a str,
    began: Instant,
}

impl Drop for Asked<'_> {
    fn drop(&mut self) {
        let took = self.began.elapsed();
        if took > SLOW {
            slow(&format!("slow call to {}", self.name), took, String::new());
        }
    }
}

/// The host in `url`, to name an [`upstream`] by. The rest can say where a visitor is.
pub fn host(url: &str) -> String {
    let url = reqwest::Url::parse(url).ok();
    let host = url.as_ref().and_then(|url| url.host_str());
    host.unwrap_or("somewhere").to_string()
}

/// Everything that `site` does is in this span, and so are the lines that sqlx logs meanwhile: they
/// say neither whose pool nor which database it was. At ERROR, so that no level leaves it out.
pub fn site(site: &'static str) -> Span {
    tracing::error_span!("site", site)
}

/// `tokio::spawn`, for a `task` of the site that begins it.
pub fn spawn<F>(task: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    tokio::spawn(task.in_current_span())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_service_is_named_by_its_host_alone() {
        for (url, name) in [
            (
                "https://api.weather.gov/points/41.35,-71.72",
                "api.weather.gov",
            ),
            ("https://user:secret@example.com/?q=Denver", "example.com"),
            ("no url", "somewhere"),
        ] {
            assert_eq!(host(url), name);
        }
    }
}
