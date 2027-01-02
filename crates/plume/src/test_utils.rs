/// Truncate every plume table but the languages, which a migration put there.
pub async fn clean_plume_db(pool: &common::db::DbPool) {
    common::test_utils::truncate_together(
        pool,
        "members, member_languages, sessions, login_locks, email_codes, emails_sent, acts, groups,
         memberships, invitations, rounds, threads, assignments, letters, drafts, corrections,
         blocks, reports, mails",
    )
    .await
}
