/// Truncate every nod table.
pub async fn clean_nod_db(pool: &common::db::DbPool) {
    common::test_utils::truncate_together(
        pool,
        "households, members, sessions, login_locks, links, rules, rule_changes,
         requests, request_events, small_buys, goals, shared_goals, no_buys, wants,
         notifications, push_subs,
         agent_clients, agents, agent_codes, agent_tokens,
         email_codes, emails_sent, signup_codes",
    )
    .await
}
