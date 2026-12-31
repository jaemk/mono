use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::{Condvar, Mutex, PoisonError};

/// The databases that no test has at the moment, by the URL they are copies of.
static FREE: Mutex<BTreeMap<String, Vec<String>>> = Mutex::new(BTreeMap::new());
static FREED: Condvar = Condvar::new();

thread_local! {
    static LENT: RefCell<Vec<Lent>> = const { RefCell::new(Vec::new()) };
}

/// A database that a test has until its thread ends.
struct Lent {
    of: String,
    url: String,
}

impl Drop for Lent {
    fn drop(&mut self) {
        let mut free = FREE.lock().unwrap_or_else(PoisonError::into_inner);
        let urls = free.entry(std::mem::take(&mut self.of)).or_default();
        urls.push(std::mem::take(&mut self.url));
        FREED.notify_all();
    }
}

/// The URL of a database like the one at `url` that no other test uses until this one ends, so that
/// tests can run side by side. It has what tests before left in it. There are `TEST_DB_COPIES` of
/// them, which `bin/test-db.sh` makes, and a test waits while others have them all. Without copies
/// the tests take turns with the one at `url`.
///
/// Each test has a thread of its own, and its database goes by that: asking again gives the same one.
pub fn own_database(url: &str) -> String {
    lend(url, || {
        copies(url, std::env::var("TEST_DB_COPIES").ok().as_deref())
    })
}

/// The URLs of the `count` copies of the database at `url`, or `url` when there are none.
fn copies(url: &str, count: Option<&str>) -> Vec<String> {
    match count.and_then(|count| count.parse::<u32>().ok()) {
        None | Some(0) => vec![url.to_string()],
        Some(count) => (1..=count).map(|n| format!("{url}_{n}")).collect(),
    }
}

fn lend(url: &str, all: impl FnOnce() -> Vec<String>) -> String {
    let had = LENT.with_borrow(|lent| {
        let had = lent.iter().find(|lent| lent.of == url);
        had.map(|lent| lent.url.clone())
    });
    if let Some(had) = had {
        return had;
    }
    let mut free = FREE.lock().unwrap_or_else(PoisonError::into_inner);
    if !free.contains_key(url) {
        free.insert(url.to_string(), all());
    }
    let mine = loop {
        if let Some(mine) = free.get_mut(url).and_then(Vec::pop) {
            break mine;
        }
        free = FREED.wait(free).unwrap_or_else(PoisonError::into_inner);
    };
    drop(free);
    let (of, url) = (url.to_string(), mine.clone());
    LENT.with_borrow_mut(|lent| lent.push(Lent { of, url }));
    mine
}

/// Truncate each named table (schema-qualified names are fine, e.g.
/// `"spot.one_time_tokens"`).  Rows are removed, sequences reset, and
/// cascading foreign-key deletions applied automatically.
///
/// Panics if any TRUNCATE statement fails so that a broken test setup is
/// immediately visible rather than silently producing wrong results.
pub async fn truncate_tables(pool: &crate::db::DbPool, tables: &[&str]) {
    for table in tables {
        let sql = format!("TRUNCATE {} RESTART IDENTITY CASCADE", table);
        // table names come from test-code literals (see `clean_db!`)
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .execute(pool)
            .await
            .unwrap_or_else(|e| panic!("test_utils: truncate {} failed: {}", table, e));
    }
}

/// Truncate all of `tables`, separated by commas, in one statement. A site's own
/// sweep may be running and locks the tables in another order, so a deadlock is
/// tried again.
pub async fn truncate_together(pool: &crate::db::DbPool, tables: &'static str) {
    for _ in 0..5 {
        // table names come from test-code literals
        let sql = sqlx::AssertSqlSafe(format!("TRUNCATE {tables} RESTART IDENTITY CASCADE"));
        match sqlx::query(sql).execute(pool).await {
            Ok(_) => return,
            Err(sqlx::Error::Database(e)) if e.code().as_deref() == Some("40P01") => {}
            Err(e) => panic!("test_utils: truncate {tables} failed: {e}"),
        }
    }
    panic!("test_utils: truncate {tables} kept deadlocking");
}

/// Convenience macro: truncate a fixed list of tables at the start of a test.
///
/// ```ignore
/// clean_db!(&pool, ["spot.one_time_tokens", "spot.users"]);
/// ```
#[macro_export]
macro_rules! clean_db {
    ($pool:expr, [$($table:literal),+ $(,)?]) => {
        common::test_utils::truncate_tables($pool, &[$($table),+]).await
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn a_database_without_copies_is_the_one_there_is() {
        for none in [None, Some(""), Some("0"), Some("few")] {
            assert_eq!(copies("pg://h/nod", none), ["pg://h/nod"]);
        }
        assert_eq!(
            copies("pg://h/nod", Some("2")),
            ["pg://h/nod_1", "pg://h/nod_2"]
        );
    }

    #[test]
    fn a_test_has_its_database_until_it_ends() {
        let two = || vec!["one".to_string(), "two".to_string()];
        let mine = lend("pg://h/two", two);
        assert_eq!(lend("pg://h/two", two), mine);

        // the other one is another test's, and the next test waits for it
        let (end, ended) = mpsc::channel::<()>();
        let (has, had) = mpsc::channel();
        let first = {
            let has = has.clone();
            std::thread::spawn(move || {
                has.send(lend("pg://h/two", two)).unwrap();
                ended.recv().ok();
            })
        };
        let theirs = had.recv().unwrap();
        assert_ne!(theirs, mine);
        let second = std::thread::spawn(move || has.send(lend("pg://h/two", two)).unwrap());
        assert!(had.recv_timeout(Duration::from_millis(100)).is_err());
        drop(end);
        first.join().unwrap();
        assert_eq!(had.recv().unwrap(), theirs);
        second.join().unwrap();
        assert_eq!(lend("pg://h/two", two), mine);
    }
}
