/// Wipe all komino tables.
pub async fn clean_komino_db(pool: &common::db::DbPool) {
    common::test_utils::truncate_together(
        pool,
        "players, rooms, room_members, games, room_stats, game_events, room_observers,
         client_keys, reveal_fetches, sessions, player_stats, player_match_times,
         player_partners",
    )
    .await
}
