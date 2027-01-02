//! Threads, letters, drafts, and corrections (PLUME-24 to PLUME-27).

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::invitations::LIVE;
use crate::mails;
use crate::profiles::{clean, lines};
use common::db::DbPool;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

pub const MIN_LETTER_CHARS: usize = 200;
pub const MAX_LETTER_CHARS: usize = 10_000;
/// A draft may be longer, to be cut before it's sent.
pub const MAX_DRAFT_CHARS: usize = 20_000;
pub const MAX_LETTERS_A_DAY: i64 = 50;
pub const MAX_REPLACEMENT_CHARS: usize = 500;
pub const MAX_COMMENT_CHARS: usize = 300;
/// Most corrections of one letter.
pub const MAX_CORRECTIONS: usize = 200;

/// A thread that someone is in, locked, as it was then.
struct Thread {
    id: i64,
    open: bool,
    group: i64,
}

/// Lock thread `id`, or `404` if `me` isn't in it. What is written in a thread takes turns by this.
async fn lock(conn: &mut PgConnection, me: &Me, id: i64) -> Result<Thread> {
    let row = sqlx::query(
        "SELECT open, group_id FROM threads
         WHERE id = $1 AND $2 IN (a_id, b_id) FOR UPDATE",
    )
    .bind(id)
    .bind(me.id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(ApiError::not_found())?;
    Ok(Thread {
        id,
        open: row.get("open"),
        group: row.get("group_id"),
    })
}

/// A letter as it's written.
#[derive(Deserialize)]
pub struct Written {
    pub body: String,
    /// The group's if none is given.
    pub language: Option<String>,
    #[serde(default = "yes")]
    pub corrections_welcome: bool,
}

fn yes() -> bool {
    true
}

impl Written {
    async fn language(&self, conn: &mut PgConnection, thread: &Thread) -> Result<String> {
        let language: Option<String> = sqlx::query_scalar(
            "SELECT l.code FROM languages l JOIN groups g ON g.id = $1
             WHERE l.code = coalesce($2, g.language)",
        )
        .bind(thread.group)
        .bind(&self.language)
        .fetch_optional(&mut *conn)
        .await?;
        language.ok_or(ApiError::invalid("languages"))
    }
}

/// Refuse unless `me` can write in the thread now: it's open, and no letter of theirs is on its way
/// in it (PLUME-27).
async fn check_writable(conn: &mut PgConnection, me: &Me, thread: &Thread) -> Result<()> {
    if !thread.open {
        return Err(ApiError::conflict("thread_closed"));
    }
    let on_its_way: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM letters
             WHERE thread_id = $1 AND author_id = $2 AND deliver_at > now())",
    )
    .bind(thread.id)
    .bind(me.id)
    .fetch_one(&mut *conn)
    .await?;
    match on_its_way {
        true => Err(ApiError::conflict("letter_on_its_way")),
        false => Ok(()),
    }
}

/// Keep a draft in place of the one there is. An empty one deletes it.
pub async fn save_draft(db: &DbPool, me: &Me, thread: i64, draft: Written) -> Result<()> {
    let body = clean(&draft.body);
    if body.chars().count() > MAX_DRAFT_CHARS {
        return Err(ApiError::invalid("letter_long"));
    }
    let mut tx = db.begin().await?;
    let thread = lock(&mut tx, me, thread).await?;
    check_writable(&mut tx, me, &thread).await?;
    if body.trim().is_empty() {
        delete_draft(&mut tx, me, &thread).await?;
    } else {
        let language = draft.language(&mut tx, &thread).await?;
        put_draft(
            &mut tx,
            me,
            &thread,
            &body,
            &language,
            draft.corrections_welcome,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn put_draft(
    conn: &mut PgConnection,
    me: &Me,
    thread: &Thread,
    body: &str,
    language: &str,
    corrections_welcome: bool,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO drafts (thread_id, member_id, body, language, corrections_welcome)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (thread_id, member_id) DO UPDATE SET body = excluded.body,
             language = excluded.language, corrections_welcome = excluded.corrections_welcome,
             updated = now()",
    )
    .bind(thread.id)
    .bind(me.id)
    .bind(body)
    .bind(language)
    .bind(corrections_welcome)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

async fn delete_draft(conn: &mut PgConnection, me: &Me, thread: &Thread) -> Result<()> {
    sqlx::query("DELETE FROM drafts WHERE thread_id = $1 AND member_id = $2")
        .bind(thread.id)
        .bind(me.id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Send a letter, which is delivered after the group's delay. It takes the place of the draft.
pub async fn send(db: &DbPool, me: &Me, thread: i64, letter: Written) -> Result<()> {
    let body = lines(&letter.body, MAX_LETTER_CHARS, "letter_long")?;
    if body.chars().count() < MIN_LETTER_CHARS {
        return Err(ApiError::invalid("letter_short"));
    }
    let mut tx = db.begin().await?;
    let thread = lock(&mut tx, me, thread).await?;
    check_writable(&mut tx, me, &thread).await?;
    let language = letter.language(&mut tx, &thread).await?;
    let sent: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM letters
         WHERE author_id = $1 AND sent > now() - make_interval(days => 1)",
    )
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    if sent >= MAX_LETTERS_A_DAY {
        return Err(ApiError::slow_down("too_many_letters"));
    }
    sqlx::query(
        "INSERT INTO letters (thread_id, author_id, language, body, corrections_welcome,
             deliver_at)
         SELECT $1, $2, $3, $4, $5, now() + make_interval(hours => g.delay_hours)
         FROM groups g WHERE g.id = $6",
    )
    .bind(thread.id)
    .bind(me.id)
    .bind(&language)
    .bind(&body)
    .bind(letter.corrections_welcome)
    .bind(thread.group)
    .execute(&mut *tx)
    .await?;
    delete_draft(&mut tx, me, &thread).await?;
    tx.commit().await?;
    Ok(())
}

/// The thread of letter `id`, if `me` is in that.
async fn thread_of(conn: &mut PgConnection, me: &Me, id: i64) -> Result<Thread> {
    let thread: Option<i64> = sqlx::query_scalar("SELECT thread_id FROM letters WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    lock(conn, me, thread.ok_or(ApiError::not_found())?).await
}

/// Take a letter back that isn't delivered. It is a draft again, or gone if its thread closed
/// (PLUME-27), which the answer says.
pub async fn recall(db: &DbPool, me: &Me, id: i64) -> Result<bool> {
    let mut tx = db.begin().await?;
    let thread = thread_of(&mut tx, me, id).await?;
    let letter: Option<(String, String, bool)> = sqlx::query_as(
        "DELETE FROM letters WHERE id = $1 AND author_id = $2 AND deliver_at > now()
         RETURNING body, language, corrections_welcome",
    )
    .bind(id)
    .bind(me.id)
    .fetch_optional(&mut *tx)
    .await?;
    let (body, language, welcome) = letter.ok_or(ApiError::conflict("already_delivered"))?;
    if thread.open {
        put_draft(&mut tx, me, &thread, &body, &language, welcome).await?;
    }
    tx.commit().await?;
    Ok(thread.open)
}

/// A correction of the characters `from` up to `to` of a letter.
#[derive(Deserialize)]
pub struct Correction {
    pub from: usize,
    pub to: usize,
    pub replacement: String,
    #[serde(default)]
    pub comment: String,
}

/// Check corrections of `body` against it and the spans that have one, giving each replacement and
/// comment as they're kept.
fn check_corrections(
    body: &str,
    mut taken: Vec<(usize, usize)>,
    corrections: &[Correction],
) -> Result<Vec<(String, String)>> {
    let body: Vec<char> = body.chars().collect();
    if corrections.is_empty() || taken.len() + corrections.len() > MAX_CORRECTIONS {
        return Err(ApiError::invalid("corrections_count"));
    }
    let check = |c: &Correction| {
        let overlaps = taken.iter().any(|&(from, to)| c.from < to && from < c.to);
        if c.from >= c.to || c.to > body.len() || overlaps {
            return Err(ApiError::invalid("correction_span"));
        }
        taken.push((c.from, c.to));
        let replacement = clean(&c.replacement);
        if replacement.chars().count() > MAX_REPLACEMENT_CHARS {
            return Err(ApiError::invalid("correction_long"));
        }
        let comment = lines(&c.comment, MAX_COMMENT_CHARS, "comment_long")?;
        // one that changes nothing has to say something
        if replacement.chars().eq(body[c.from..c.to].iter().copied()) && comment.is_empty() {
            return Err(ApiError::invalid("correction_same"));
        }
        Ok((replacement, comment))
    };
    corrections.iter().map(check).collect()
}

/// Send corrections of a letter to who wrote it (PLUME-26).
pub async fn correct(db: &DbPool, me: &Me, id: i64, corrections: Vec<Correction>) -> Result<()> {
    let mut tx = db.begin().await?;
    let thread = thread_of(&mut tx, me, id).await?;
    let letter: Option<(i64, String, bool)> = sqlx::query_as(
        "SELECT author_id, body, corrections_welcome FROM letters
         WHERE id = $1 AND author_id <> $2 AND deliver_at <= now() AND NOT withheld",
    )
    .bind(id)
    .bind(me.id)
    .fetch_optional(&mut *tx)
    .await?;
    let (author, body, welcome) = letter.ok_or(ApiError::not_found())?;
    let blocked: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM blocks WHERE (member_id = $1 AND blocked_id = $2)
             OR (member_id = $2 AND blocked_id = $1))",
    )
    .bind(me.id)
    .bind(author)
    .fetch_one(&mut *tx)
    .await?;
    if !welcome || blocked {
        return Err(ApiError::forbidden("no_corrections"));
    }
    let taken: Vec<(i32, i32)> =
        sqlx::query_as("SELECT span_from, span_to FROM corrections WHERE letter_id = $1")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    let taken = taken
        .into_iter()
        .map(|(from, to)| (from as usize, to as usize))
        .collect();
    let kept = check_corrections(&body, taken, &corrections)?;
    for (c, (replacement, comment)) in corrections.iter().zip(&kept) {
        sqlx::query(
            "INSERT INTO corrections (letter_id, span_from, span_to, replacement, comment)
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(c.from as i32)
        .bind(c.to as i32)
        .bind(replacement)
        .bind(comment)
        .execute(&mut *tx)
        .await?;
    }
    let fields = json!({ "name": me.name });
    mails::queue(&mut tx, author, "corrections", thread.id, fields).await?;
    tx.commit().await?;
    Ok(())
}

/// Say that letters were delivered, to those who want mail about it. Returns how many were.
pub async fn announce(db: &DbPool) -> Result<u64> {
    let mut tx = db.begin().await?;
    let rows = sqlx::query(
        "UPDATE letters l SET announced = true FROM threads t, members m
         WHERE NOT l.announced AND NOT l.withheld AND l.deliver_at <= now()
             AND t.id = l.thread_id
             AND m.id = l.author_id
         RETURNING t.id AS thread, m.name,
             CASE WHEN t.a_id = l.author_id THEN t.b_id ELSE t.a_id END AS recipient",
    )
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        // none if they deleted their account
        if let Some(recipient) = row.get("recipient") {
            let fields = json!({ "name": row.get::<String, _>("name") });
            mails::queue(&mut tx, recipient, "letter", row.get("thread"), fields).await?;
        }
    }
    tx.commit().await?;
    Ok(rows.len() as u64)
}

/// What a thread `t` of `$1` is, without its letters.
const THREAD: &str = "jsonb_build_object('id', t.id, 'open', t.open,
    'group', jsonb_build_object('id', g.id, 'name', g.name,
        'past', NOT EXISTS (SELECT 1 FROM memberships s
            WHERE s.group_id = g.id AND s.member_id = $1)),
    'partner', (SELECT jsonb_build_object('id', p.id, 'name', p.name) FROM members p
        WHERE p.id IN (t.a_id, t.b_id) AND p.id <> $1),
    'round_ends', CASE WHEN t.open THEN g.next_round END,
    'arrives', (SELECT min(l.deliver_at) FROM letters l WHERE l.thread_id = t.id
        AND l.author_id <> $1 AND l.deliver_at > now() AND NOT l.withheld),
    'leaves', (SELECT min(l.deliver_at) FROM letters l WHERE l.thread_id = t.id
        AND l.author_id = $1 AND l.deliver_at > now()))";

/// The threads that `me` is in, but for closed ones in which nothing was written, the open ones
/// first.
pub async fn list(db: &DbPool, me: &Me) -> Result<Value> {
    let sql = format!(
        "SELECT coalesce(jsonb_agg(shown ORDER BY open DESC, last DESC, id DESC), '[]') FROM (
             SELECT t.id, t.open, coalesce(w.last, t.created) AS last,
                 {THREAD} || jsonb_build_object('letters', coalesce(w.letters, 0),
                     'unread', coalesce(w.unread, 0), 'last', w.last,
                     'corrected', EXISTS (SELECT 1 FROM corrections c
                         JOIN letters l ON l.id = c.letter_id
                         WHERE l.thread_id = t.id AND l.author_id = $1 AND c.seen IS NULL),
                     'draft', EXISTS (SELECT 1 FROM drafts d
                         WHERE d.thread_id = t.id AND d.member_id = $1)) AS shown
             FROM threads t JOIN groups g ON g.id = t.group_id
                 LEFT JOIN LATERAL (
                     SELECT count(*) AS letters,
                         count(*) FILTER (WHERE l.author_id <> $1 AND l.read_at IS NULL) AS unread,
                         max(CASE WHEN l.author_id = $1 THEN l.sent ELSE l.deliver_at END) AS last
                     FROM letters l WHERE l.thread_id = t.id
                         AND (l.author_id = $1 OR (l.deliver_at <= now() AND NOT l.withheld))) w ON true
             WHERE $1 IN (t.a_id, t.b_id) AND (t.open OR w.letters > 0)) s"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id)
        .fetch_one(db)
        .await?)
}

/// A thread with its letters, oldest first, and the draft in it. What is new in it is seen by this,
/// which its answer is from before. Nothing comes in between the two, as it's locked.
pub async fn show(db: &DbPool, me: &Me, thread: i64) -> Result<Value> {
    let mut tx = db.begin().await?;
    lock(&mut tx, me, thread).await?;
    let sql = format!(
        "SELECT {THREAD} || jsonb_build_object('language', g.language,
             'delay_hours', g.delay_hours,
             'draft', (SELECT jsonb_build_object('body', d.body, 'language', d.language,
                     'corrections_welcome', d.corrections_welcome, 'updated', d.updated)
                 FROM drafts d WHERE d.thread_id = t.id AND d.member_id = $1),
             'letters', coalesce((
                 SELECT jsonb_agg(jsonb_build_object('id', l.id, 'mine', l.author_id = $1,
                     'body', l.body, 'language', l.language, 'sent', l.sent,
                     'corrections_welcome', l.corrections_welcome, 'deliver_at', l.deliver_at,
                     'delivered', l.deliver_at <= now(),
                     'new', l.author_id <> $1 AND l.read_at IS NULL,
                     'corrections', coalesce((
                         SELECT jsonb_agg(jsonb_build_object('from', c.span_from,
                             'to', c.span_to, 'replacement', c.replacement,
                             'comment', c.comment, 'sent', c.sent,
                             'new', l.author_id = $1 AND c.seen IS NULL
                         ) ORDER BY c.span_from)
                         FROM corrections c WHERE c.letter_id = l.id), '[]')
                 ) ORDER BY l.deliver_at, l.id)
                 FROM letters l WHERE l.thread_id = t.id
                     AND (l.author_id = $1 OR (l.deliver_at <= now() AND NOT l.withheld))), '[]'))
         FROM threads t JOIN groups g ON g.id = t.group_id WHERE t.id = $2"
    );
    let shown: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id)
        .bind(thread)
        .fetch_one(&mut *tx)
        .await?;
    for sql in [
        "UPDATE letters SET read_at = now() WHERE thread_id = $2 AND author_id <> $1
             AND deliver_at <= now() AND read_at IS NULL",
        "UPDATE corrections c SET seen = now() FROM letters l
         WHERE l.id = c.letter_id AND l.thread_id = $2 AND l.author_id = $1 AND c.seen IS NULL",
        "UPDATE assignments SET seen = now()
         WHERE thread_id = $2 AND member_id = $1 AND seen IS NULL",
    ] {
        sqlx::query(sql)
            .bind(me.id)
            .bind(thread)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(shown)
}

/// How much is new for `me`, for the counts in the bar (PLUME-29): letters not read and letters
/// with corrections not seen, and invitations and rounds not seen.
pub async fn counts(db: &DbPool, me: &Me) -> Result<Value> {
    let sql = format!(
        "SELECT jsonb_build_object(
             'letters', (SELECT count(*) FROM letters l JOIN threads t ON t.id = l.thread_id
                     WHERE $1 IN (t.a_id, t.b_id) AND l.author_id <> $1 AND l.read_at IS NULL
                         AND l.deliver_at <= now() AND NOT l.withheld)
                 + (SELECT count(DISTINCT l.id) FROM letters l
                     JOIN corrections c ON c.letter_id = l.id AND c.seen IS NULL
                     WHERE l.author_id = $1),
             'groups', (SELECT count(*) FROM invitations i
                     WHERE i.member_id = $1 AND {LIVE})
                 + (SELECT count(DISTINCT r.group_id) FROM assignments a
                     JOIN rounds r ON r.id = a.round_id AND r.ended IS NULL
                     JOIN memberships s ON s.group_id = r.group_id AND s.member_id = $1
                     WHERE a.member_id = $1 AND a.seen IS NULL))"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id)
        .fetch_one(db)
        .await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn correction(from: usize, to: usize, replacement: &str) -> Correction {
        Correction {
            from,
            to,
            replacement: replacement.to_string(),
            comment: String::new(),
        }
    }

    #[test]
    fn corrections_count_characters_and_do_not_overlap() {
        // 9 characters, 11 bytes
        let body = "\u{e9}t\u{e9} froid";
        let good = [correction(0, 3, "hiver"), correction(4, 9, "")];
        let kept = check_corrections(body, Vec::new(), &good).unwrap();
        assert_eq!(kept[0].0, "hiver");
        for (bad, code) in [
            (correction(8, 10, "x"), "correction_span"),
            (correction(3, 3, "x"), "correction_span"),
            (correction(4, 2, "x"), "correction_span"),
            (correction(2, 5, "x"), "correction_span"),
            (correction(4, 9, "froid"), "correction_same"),
            (correction(4, 9, &"x".repeat(501)), "correction_long"),
        ] {
            // the first three letters have one
            let error = check_corrections(body, vec![(0, 3)], &[bad]).unwrap_err();
            assert_eq!(error.code, code);
        }
        let error = check_corrections(body, Vec::new(), &[]).unwrap_err();
        assert_eq!(error.code, "corrections_count");
    }

    #[test]
    fn a_correction_may_only_comment() {
        let mut same = correction(0, 3, "\u{e9}t\u{e9}");
        same.comment = "Bravo".to_string();
        assert!(check_corrections("\u{e9}t\u{e9}", Vec::new(), &[same]).is_ok());
    }
}
