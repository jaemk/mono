/// Wipe all nod tables.
pub async fn clean_nod_db(pool: &common::db::DbPool) {
    sqlx::query(
        "TRUNCATE households, members, sessions, login_locks, links, rules, rule_changes,
         requests, request_events, small_buys, notifications, push_subs RESTART IDENTITY CASCADE",
    )
    .execute(pool)
    .await
    .unwrap_or_else(|e| panic!("test_utils: truncate nod tables failed: {e}"));
}
