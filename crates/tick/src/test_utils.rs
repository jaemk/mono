/// Wipe all tick tables, first deleting the recordings' S3 objects. The S3
/// deletes are best effort.
pub async fn clean_tick_db(state: &crate::State) {
    let keys: Vec<String> = sqlx::query_scalar("SELECT s3_key FROM recordings")
        .fetch_all(&state.db)
        .await
        .unwrap_or_default();
    crate::recordings::delete_best_effort(state, &keys).await;
    sqlx::query(
        "TRUNCATE accounts, sessions, login_locks, watches, timings, recordings
         RESTART IDENTITY CASCADE",
    )
    .execute(&state.db)
    .await
    .unwrap_or_else(|e| panic!("test_utils: truncate tick tables failed: {e}"));
}
