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
