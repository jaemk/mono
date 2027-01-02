//! Email about what happened (PLUME-28, PLUME-30, PLUME-40). It is queued by the transaction in which
//! it happened and sent by the sweeper.

use crate::error::{ApiError, Result};
use crate::{email, words, State};
use common::db::DbPool;
use common::email::valid_address;
use serde_json::Value;
use sqlx::{PgConnection, Row};

/// How often one that the service didn't take is tried: at once, and at so many minutes after it was
/// queued, and at four times as many.
const MAX_TRIES: i32 = 3;
const RETRY_MINUTES: i32 = 30;
/// How many are sent in one sweep, so that it ends.
const AT_ONCE: i64 = 10;
/// The most to one member in 24 hours.
pub const MEMBER_NOTICES_A_DAY: i64 = 10;
/// The fewest hours between two emails to the operator about reports.
const REPORT_HOURS: i32 = 3;

/// Whether member `m` has an address and wants the mail `q`.
const WANTED: &str = "m.email IS NOT NULL AND m.suspended IS NULL AND CASE q.kind
    WHEN 'letter' THEN m.mail_letters
    WHEN 'corrections' THEN m.mail_corrections
    WHEN 'invitation' THEN m.mail_invitations
    ELSE m.mail_rounds END";

/// Queue mail of `kind` to `member`, if they have a confirmed address and want those, unless one of
/// that kind about the same was queued today or they had many. `about` is the id of a thread or, for a
/// round or an invitation, of a group, and `fields` what its words have in them.
pub async fn queue(
    conn: &mut PgConnection,
    member: i64,
    kind: &str,
    about: i64,
    fields: Value,
) -> Result<()> {
    let sql = format!(
        "INSERT INTO mails (member_id, kind, about, fields)
         SELECT m.id, q.kind, $3, $4 FROM members m, (SELECT $2::text AS kind) q
         WHERE m.id = $1 AND {WANTED} AND (
             SELECT count(*) FROM mails o
             WHERE o.member_id = m.id AND o.created > now() - make_interval(days => 1)) < $5
         ON CONFLICT (member_id, kind, about, day) DO NOTHING"
    );
    sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(member)
        .bind(kind)
        .bind(about)
        .bind(fields)
        .bind(MEMBER_NOTICES_A_DAY)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The page that mail of a kind leads to.
fn page(kind: &str, about: i64) -> String {
    match kind {
        "round" => format!("/group/{about}"),
        "invitation" => "/groups".to_string(),
        _ => format!("/thread/{about}"),
    }
}

/// Send what is queued and still wanted, as far as the day's limit goes, returning how many were
/// sent. Only the sweeper does, one at a time.
pub async fn send_queued(state: &State) -> Result<u64> {
    let Some(mailer) = &state.mailer else {
        return Ok(0);
    };
    let unwanted = format!(
        "DELETE FROM mails q USING members m
         WHERE m.id = q.member_id AND q.sent IS NULL AND NOT ({WANTED})"
    );
    sqlx::query(sqlx::AssertSqlSafe(unwanted))
        .execute(&state.db)
        .await?;
    let queued: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT id, member_id FROM mails
         WHERE sent IS NULL AND tries < $1 AND created > now() - make_interval(days => 1)
             AND created <= now() - make_interval(mins => $3 * tries * tries)
         ORDER BY id LIMIT $2",
    )
    .bind(MAX_TRIES)
    .bind(AT_ONCE)
    .bind(RETRY_MINUTES)
    .fetch_all(&state.db)
    .await?;
    // as it is now, since the ones before it may have taken a while
    let take = format!(
        "UPDATE mails q SET tries = q.tries + 1 FROM members m
         WHERE q.id = $1 AND m.id = q.member_id AND {WANTED}
         RETURNING q.kind, q.about, q.fields, m.email, m.locale, m.unsubscribe"
    );
    let mut sent = 0;
    for (id, member) in queued {
        let mut tx = state.db.begin().await?;
        // counted whether it goes out or not, as one that failed may have
        if !email::count(&mut tx, state.config.emails_a_day, member, "notice").await? {
            // as many as a day may have; [`sweep`] says so once they are dropped
            return Ok(sent);
        }
        let taken = sqlx::query(sqlx::AssertSqlSafe(&*take))
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
        let Some(row) = taken else { continue };
        tx.commit().await?;

        let (kind, locale): (String, String) = (row.get("kind"), row.get("locale"));
        let unsubscribe = format!("/unsubscribe/{}", row.get::<String, _>("unsubscribe"));
        let unsubscribe = state.config.url(&unsubscribe);
        let url = state.config.url(&page(&kind, row.get("about")));
        let fields: Value = row.get("fields");
        let mut said = vec![("url", url.as_str())];
        if let Some(fields) = fields.as_object() {
            said.extend(fields.iter().filter_map(|(k, v)| Some((&**k, v.as_str()?))));
        }
        let subject = words::say(&locale, &format!("mail.{kind}.subject"), &said);
        let text = words::say(&locale, &format!("mail.{kind}.text"), &said);
        let end = words::say(&locale, "mail.unsubscribe", &[("url", &unsubscribe)]);
        let text = format!("{text}\n\n{end}");
        let headers = [
            ("List-Unsubscribe", format!("<{unsubscribe}>")),
            (
                "List-Unsubscribe-Post",
                "List-Unsubscribe=One-Click".to_string(),
            ),
        ];
        let to: String = row.get("email");
        match mailer.send_with(&to, &subject, &text, &headers).await {
            Ok(()) => {
                sqlx::query("UPDATE mails SET sent = now() WHERE id = $1")
                    .bind(id)
                    .execute(&state.db)
                    .await?;
                sent += 1;
            }
            Err(e) => tracing::warn!("plume notification to member {member} not sent: {e}"),
        }
    }
    Ok(sent)
}

/// Turn all notifications off for whoever `token` was sent to.
pub async fn unsubscribe(db: &DbPool, token: &str) -> Result<()> {
    let done = sqlx::query(
        "UPDATE members SET mail_rounds = false, mail_letters = false, mail_corrections = false,
             mail_invitations = false
         WHERE unsubscribe = $1",
    )
    .bind(token)
    .execute(db)
    .await?;
    match done.rows_affected() {
        0 => Err(ApiError::not_found()),
        _ => Ok(()),
    }
}

/// Tell the operator, if there is an address for one, that there are reports they weren't told of,
/// and nothing of them (PLUME-33). Only the sweeper does.
pub async fn tell_operator(state: &State) -> Result<()> {
    let to = valid_address(&state.config.operator_email);
    let (Some(mailer), Some(to)) = (&state.mailer, to) else {
        return Ok(());
    };
    let mut tx = state.db.begin().await?;
    let new: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM reports WHERE NOT told AND closed IS NULL AND NOT EXISTS (
             SELECT 1 FROM emails_sent
             WHERE kind = 'report' AND at > now() - make_interval(hours => $1))",
    )
    .bind(REPORT_HOURS)
    .fetch_all(&mut *tx)
    .await?;
    let a_day = state.config.emails_a_day;
    if new.is_empty() || !email::count(&mut tx, a_day, 0, "report").await? {
        return Ok(());
    }
    tx.commit().await?;
    let subject = words::say("en", "mail.report.subject", &[]);
    let text = words::say("en", "mail.report.text", &[]);
    if let Err(e) = mailer.send(&to, &subject, &text).await {
        tracing::warn!("plume has a report and couldn't email about it: {e}");
        return Ok(());
    }
    sqlx::query("UPDATE reports SET told = true WHERE id = ANY($1)")
        .bind(&new)
        .execute(&state.db)
        .await?;
    Ok(())
}

/// Delete what was queued longer ago than two days, with the hourly cleanup: it was sent or never
/// will be.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    let unsent: Vec<bool> = sqlx::query_scalar(
        "DELETE FROM mails WHERE created < now() - make_interval(days => 2)
         RETURNING sent IS NULL",
    )
    .fetch_all(db)
    .await?;
    let dropped = unsent.iter().filter(|unsent| **unsent).count();
    if dropped > 0 {
        tracing::warn!("plume dropped {dropped} notifications that it couldn't send in a day");
    }
    Ok(unsent.len() as u64)
}
