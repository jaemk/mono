/// Truncate every nod table. A state's own sweeper may be running and locks
/// the tables in another order, so a deadlock is tried again.
pub async fn clean_nod_db(pool: &common::db::DbPool) {
    for _ in 0..5 {
        match sqlx::query(
            "TRUNCATE households, members, sessions, login_locks, links, rules, rule_changes,
             requests, request_events, small_buys, goals, no_buys, wants, notifications, push_subs,
             agent_clients, agents, agent_codes, agent_tokens,
             email_codes, emails_sent, signup_codes
             RESTART IDENTITY CASCADE",
        )
        .execute(pool)
        .await
        {
            Ok(_) => return,
            Err(sqlx::Error::Database(e)) if e.code().as_deref() == Some("40P01") => {}
            Err(e) => panic!("test_utils: truncate nod tables failed: {e}"),
        }
    }
    panic!("test_utils: truncate nod tables kept deadlocking");
}
