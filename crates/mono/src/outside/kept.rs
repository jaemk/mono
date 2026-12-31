//! What weather.gov answered, kept for the next visitor (OUT-9). It can take
//! seconds to answer, so an old answer is shown when a new one takes long, and
//! the new one is there for whoever comes next.

use cached::{Cached, LruCache};
use futures_util::future::{BoxFuture, Shared};
use futures_util::FutureExt;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::time::{timeout, Instant};

/// Anyone can ask for any spot, so only so many answers are kept.
const MOST: usize = 200;
/// How long a visitor waits for a new answer when there is an old one.
const PATIENCE: Duration = Duration::from_secs(1);
/// How long after a failure it is asked again when there is an old one.
const AFTER_FAILURE: Duration = Duration::from_secs(60);
/// How long before an answer is old [`Kept::renew`] asks for the next. It is
/// called every minute.
const AHEAD: Duration = Duration::from_secs(90);

type Asked<T, E> = Shared<BoxFuture<'static, Result<T, E>>>;

#[derive(Clone)]
struct Answer<T> {
    what: T,
    came: Instant,
    /// When to ask again.
    until: Instant,
}

/// The answers of one kind, by the address that is asked.
pub struct Kept<T, E> {
    /// How long an answer is new.
    new_for: Duration,
    /// How old one can be and still be shown because a new one takes long.
    good_for: Duration,
    ask: fn(String) -> BoxFuture<'static, Result<T, E>>,
    answers: Mutex<LruCache<String, Answer<T>>>,
    /// Those that are on their way.
    asked: Mutex<HashMap<String, Asked<T, E>>>,
}

fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<T, E> Kept<T, E>
where
    T: Clone + Send + Sync + 'static,
    E: Clone + Send + Sync + 'static,
{
    pub fn new(
        new_for: Duration,
        good_for: Duration,
        ask: fn(String) -> BoxFuture<'static, Result<T, E>>,
    ) -> Self {
        Kept {
            new_for,
            good_for,
            ask,
            answers: Mutex::new(LruCache::new(MOST)),
            asked: Mutex::default(),
        }
    }

    /// The answer at `url`: a new one, or else an old one. It fails only when
    /// there is none.
    pub async fn get(&'static self, url: &str) -> Result<T, E> {
        self.answer(url, Duration::ZERO).await
    }

    /// Like [`Kept::get`], and asks already when the answer is old soon.
    pub async fn renew(&'static self, url: &str) -> Result<T, E> {
        self.answer(url, AHEAD).await
    }

    /// The last answer at `url`, however old. This asks nothing.
    pub fn had(&self, url: &str) -> Option<T> {
        self.last(url).map(|had| had.what)
    }

    /// Whether [`Kept::get`] would have to ask at `url`: there is no new
    /// answer, and none is on its way.
    pub fn asks(&self, url: &str) -> bool {
        let new = self.last(url).is_some_and(|a| Instant::now() < a.until);
        !new && !lock(&self.asked).contains_key(url)
    }

    fn last(&self, url: &str) -> Option<Answer<T>> {
        lock(&self.answers).cache_get(url).cloned()
    }

    async fn answer(&'static self, url: &str, ahead: Duration) -> Result<T, E> {
        let Some(had) = self.last(url) else {
            return self.ask(url).await;
        };
        if Instant::now() + ahead < had.until {
            return Ok(had.what);
        }
        let new = self.ask(url);
        let new = if had.came.elapsed() < self.good_for {
            timeout(PATIENCE, new).await.ok()
        } else {
            Some(new.await)
        };
        Ok(new.and_then(Result::ok).unwrap_or(had.what))
    }

    /// Asks, unless that is under way. It goes on when nobody waits for it any
    /// more, and is kept.
    fn ask(&'static self, url: &str) -> Asked<T, E> {
        /// Also when it panics, or the next visitors would wait forever.
        struct Done<T: 'static, E: 'static>(&'static Kept<T, E>, String);
        impl<T, E> Drop for Done<T, E> {
            fn drop(&mut self) {
                lock(&self.0.asked).remove(&self.1);
            }
        }

        let mut asked = lock(&self.asked);
        if let Some(under_way) = asked.get(url) {
            return under_way.clone();
        }
        let done = Done(self, url.to_string());
        let answer = (self.ask)(url.to_string());
        let task = common::trace::spawn(async move {
            let answer = answer.await;
            self.keep(&done.1, &answer);
            answer
        });
        let answer = async { task.await.expect("asking weather.gov doesn't panic") };
        let answer = answer.boxed().shared();
        asked.insert(url.to_string(), answer.clone());
        answer
    }

    fn keep(&self, url: &str, answer: &Result<T, E>) {
        let mut answers = lock(&self.answers);
        let now = Instant::now();
        match answer {
            Ok(what) => {
                let answer = Answer {
                    what: what.clone(),
                    came: now,
                    until: now + self.new_for,
                };
                answers.cache_set(url.to_string(), answer);
            }
            Err(_) => {
                if let Some(had) = answers.cache_get_mut(url) {
                    had.until = now + AFTER_FAILURE;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::sleep;

    const MS: Duration = Duration::from_millis(1);
    const MINUTE: Duration = Duration::from_secs(60);

    /// Answers with which call it was. The address says how many milliseconds
    /// each call takes, after a name of its own, and which of them `fail`.
    fn service(url: String) -> BoxFuture<'static, Result<usize, String>> {
        static CALLS: Mutex<Vec<String>> = Mutex::new(Vec::new());
        let mut calls = lock(&CALLS);
        calls.push(url.clone());
        let call = calls.iter().filter(|u| **u == url).count();
        async move {
            let does = url.split(", ").nth(call).expect("one call too many");
            let ms: u32 = does.trim_end_matches(" fail").parse().unwrap();
            sleep(MS * ms).await;
            match does.ends_with("fail") {
                true => Err(format!("call {call} failed")),
                false => Ok(call),
            }
        }
        .boxed()
    }

    /// Answers are new for 10 minutes, and good for an hour.
    fn kept() -> &'static Kept<usize, String> {
        Box::leak(Box::new(Kept::new(MINUTE * 10, MINUTE * 60, service)))
    }

    /// The answer, and how many milliseconds it took.
    async fn timed<T>(answer: impl std::future::Future<Output = T>) -> (T, u128) {
        let began = Instant::now();
        (answer.await, began.elapsed().as_millis())
    }

    #[tokio::test(start_paused = true)]
    async fn test_an_answer_is_shared_and_kept_while_it_is_new() {
        let (kept, url) = (kept(), "shared, 300, 200");
        let both = async { tokio::join!(kept.get(url), kept.get(url)) };
        assert_eq!(timed(both).await, ((Ok(1), Ok(1)), 300));
        sleep(MINUTE * 9).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(1), 0));
        sleep(MINUTE).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(2), 200));
    }

    #[tokio::test(start_paused = true)]
    async fn test_it_says_when_it_would_ask() {
        let (kept, url) = (kept(), "asks, 300, 200 fail");
        assert!(kept.asks(url));
        let while_under_way = async {
            sleep(MS * 100).await;
            kept.asks(url)
        };
        let (_, asks) = tokio::join!(kept.get(url), while_under_way);
        assert!(!asks, "it is on its way");
        assert!(!kept.asks(url), "it is new");
        sleep(MINUTE * 10).await;
        assert!(kept.asks(url));
        // not at once again after a failure
        assert_eq!(kept.get(url).await, Ok(1));
        assert!(!kept.asks(url));
        sleep(MINUTE).await;
        assert!(kept.asks(url));
    }

    #[tokio::test(start_paused = true)]
    async fn test_an_old_answer_is_shown_when_a_new_one_takes_long() {
        let (kept, url) = (kept(), "slow, 300, 8000, 8000");
        assert_eq!(kept.get(url).await, Ok(1));
        sleep(MINUTE * 59).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(1), 1000));
        assert_eq!(timed(kept.get(url)).await, (Ok(1), 1000));
        // the new one came for whoever is next
        sleep(MS * 6000).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(2), 0));
        // this one is too old to be shown for that
        sleep(MINUTE * 60).await;
        assert_eq!(kept.had(url), Some(2));
        assert_eq!(timed(kept.get(url)).await, (Ok(3), 8000));
        assert_eq!(kept.had(url), Some(3));
    }

    #[tokio::test(start_paused = true)]
    async fn test_an_old_answer_is_shown_when_there_is_no_new_one() {
        let (kept, url) = (kept(), "down, 300, 400 fail, 400, 5000 fail, 300");
        assert_eq!(kept.get(url).await, Ok(1));
        sleep(MINUTE * 11).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(1), 400));
        // it isn't asked at once again
        assert_eq!(timed(kept.get(url)).await, (Ok(1), 0));
        sleep(MINUTE).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(3), 400));
        // however old it is
        sleep(MINUTE * 60 * 24).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(3), 5000));
        sleep(MINUTE).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(5), 300));
    }

    #[tokio::test(start_paused = true)]
    async fn test_it_fails_when_there_is_no_answer_at_all() {
        let (kept, url) = (kept(), "none, 200 fail, 300");
        let failed = Err("call 1 failed".to_string());
        assert_eq!(timed(kept.get(url)).await, (failed, 200));
        assert_eq!(timed(kept.get(url)).await, (Ok(2), 300));
    }

    #[tokio::test(start_paused = true)]
    async fn test_it_comes_also_when_the_visitor_left() {
        let (kept, url) = (kept(), "left, 3000");
        assert!(timeout(MS * 500, kept.get(url)).await.is_err());
        assert_eq!(timed(kept.get(url)).await, (Ok(1), 2500));
    }

    #[tokio::test(start_paused = true)]
    async fn test_it_is_renewed_before_it_is_old() {
        let (kept, url) = (kept(), "renewed, 300, 200, 100");
        assert_eq!(kept.renew(url).await, Ok(1));
        sleep(MINUTE * 8).await;
        assert_eq!(timed(kept.renew(url)).await, (Ok(1), 0));
        sleep(MINUTE).await;
        assert_eq!(timed(kept.get(url)).await, (Ok(1), 0));
        assert_eq!(timed(kept.renew(url)).await, (Ok(2), 200));
    }

    #[tokio::test(start_paused = true)]
    async fn test_a_panic_is_over_with_its_call() {
        let (kept, url) = (kept(), "panic, what, 300");
        let ask = || tokio::spawn(kept.get(url));
        assert!(ask().await.is_err());
        assert_eq!(ask().await.unwrap(), Ok(2));
    }

    #[tokio::test(start_paused = true)]
    async fn test_only_so_many_are_kept() {
        let kept = kept();
        let url = |i: usize| format!("many {i}, 1, 1");
        for i in 0..=MOST {
            assert_eq!(kept.get(&url(i)).await, Ok(1));
        }
        assert_eq!(kept.get(&url(MOST)).await, Ok(1));
        assert_eq!(kept.get(&url(0)).await, Ok(2), "the first is gone");
        assert!(lock(&kept.asked).is_empty());
    }
}
