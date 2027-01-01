//! What a requester has to do before a yes counts (NOD-79): the list the
//! approver writes with their decision, marking what's done, and saying that
//! it isn't done yet.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::notify::{self, Note};
use crate::offers;
use crate::requests::{
    self, approve, event, event_as, lock, not_now, optional, own_only, partner_only, text, Req,
    MAX_NOTE_CHARS,
};
use crate::split;
use common::db::DbPool;
use serde::Deserialize;
use serde_json::json;
use sqlx::PgConnection;
use std::collections::HashSet;

/// The most to-dos on a request, and the longest one.
pub const MAX_TODOS: usize = 10;
pub const MAX_TODO_CHARS: usize = 120;

/// The to-dos as written, without blank ones and repeats.
fn clean(raw: &[String]) -> Result<Vec<String>> {
    let how_many = || ApiError::invalid(format!("say 1 to {MAX_TODOS} things to do first"));
    let mut list: Vec<String> = vec![];
    for what in raw.iter().filter(|w| !w.trim().is_empty()) {
        let what = text(what, "each to-do", 1, MAX_TODO_CHARS, false)?;
        if list.contains(&what) {
            continue;
        }
        // before going through the rest, however many were sent (NOD-72)
        if list.len() == MAX_TODOS {
            return Err(how_many());
        }
        list.push(what);
    }
    if list.is_empty() {
        return Err(how_many());
    }
    Ok(list)
}

/// To-dos in a sentence: `get rid of 1 pan; clean the stove.`
pub fn sentence(list: &[String]) -> String {
    let list: Vec<&str> = list.iter().map(|w| w.trim_end_matches('.')).collect();
    format!("{}.", list.join("; "))
}

/// How many of a request's to-dos aren't done.
async fn left(conn: &mut PgConnection, request: i64) -> Result<i64> {
    Ok(
        sqlx::query_scalar("SELECT count(*) FROM todos WHERE request_id = $1 AND done_at IS NULL")
            .bind(request)
            .fetch_one(&mut *conn)
            .await?,
    )
}

/// Make `raw` the to-dos of `r`, which moves to `todo`. One that was on the
/// list before, by its text, stays as it is unless the list is a new one.
/// Returns the list, or none if it is what it was.
pub async fn set(
    conn: &mut PgConnection,
    r: &Req,
    raw: &[String],
    check: bool,
) -> Result<Option<Vec<String>>> {
    let list = clean(raw)?;
    let changing = r.state == "todo";
    let gone =
        sqlx::query("DELETE FROM todos WHERE request_id = $1 AND NOT ($2 AND what = ANY($3))")
            .bind(r.id)
            .bind(changing)
            .bind(&list)
            .execute(&mut *conn)
            .await?
            .rows_affected();
    let new = sqlx::query(
        "INSERT INTO todos (request_id, what)
         SELECT $1, w.what FROM unnest($2::text[]) WITH ORDINALITY w(what, n)
         WHERE NOT EXISTS (SELECT 1 FROM todos t WHERE t.request_id = $1 AND t.what = w.what)
         ORDER BY w.n",
    )
    .bind(r.id)
    .bind(&list)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if left(conn, r.id).await? == 0 {
        return Err(ApiError::invalid(
            "all of that is done already, so say yes instead",
        ));
    }
    if changing && gone + new == 0 && check == r.todo_check {
        return Ok(None);
    }
    sqlx::query("UPDATE requests SET state = 'todo', todo_check = $2 WHERE id = $1")
        .bind(r.id)
        .bind(check)
        .execute(&mut *conn)
        .await?;
    Ok(Some(list))
}

/// Take what isn't done off the list, once it was decided on otherwise.
pub async fn settle(conn: &mut PgConnection, request: i64) -> Result<()> {
    sqlx::query("DELETE FROM todos WHERE request_id = $1 AND done_at IS NULL")
        .bind(request)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// One marked done, or not done after all.
#[derive(Debug, Deserialize)]
pub struct Mark {
    pub todo: i64,
    pub done: bool,
}

fn list_changed() -> ApiError {
    ApiError::conflict("the list changed, look again")
}

/// Mark one of `me`'s to-dos. The last one done sends the request back to be
/// decided on, or approves it, whichever the approver picked. A mark can be
/// taken back while the approver is still to check it.
pub async fn mark(db: &DbPool, me: &Me, id: i64, m: &Mark) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    let row: Option<(String, bool)> = sqlx::query_as(
        "SELECT what, done_at IS NOT NULL FROM todos WHERE id = $1 AND request_id = $2",
    )
    .bind(m.todo)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (what, done) = row.ok_or_else(list_changed)?;
    // sent twice
    if done == m.done {
        return Ok(());
    }
    let checking = r.is(&["waiting"]) && r.todo_check;
    if !r.is(&["todo"]) && !checking {
        return Err(not_now(&r));
    }
    sqlx::query("UPDATE todos SET done_at = CASE WHEN $2 THEN now() END WHERE id = $1")
        .bind(m.todo)
        .bind(m.done)
        .execute(&mut *tx)
        .await?;
    let kind = if m.done { "done" } else { "undone" };
    event(&mut tx, id, Some(me), kind, json!({ "what": what })).await?;
    let left = left(&mut tx, id).await?;
    let state = match (left, r.todo_check) {
        (0, true) => "waiting",
        _ => "todo",
    };
    sqlx::query("UPDATE requests SET state = $2 WHERE id = $1")
        .bind(id)
        .bind(state)
        .execute(&mut *tx)
        .await?;
    if left == 0 {
        all_done(&mut tx, me, &r).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// What follows once all of it is done: the approver is asked to check, or
/// what they said yes to is approved.
async fn all_done(conn: &mut PgConnection, me: &Me, r: &Req) -> Result<()> {
    let price = split::cost(r.price_cents, r.every, r.own_share);
    let (kind, title, body) = if r.todo_check {
        (
            "done",
            format!("{} did what was asked for {}", me.member.name, r.title),
            offers::with_end(
                conn,
                r.id,
                &me.time_zone(),
                format!("{price}. Check it, then decide."),
            )
            .await?,
        )
    } else {
        let (days, time) = approve(conn, me, r, r.price_cents).await?;
        // the yes is of whoever wrote the list, who may have left since
        let by: Option<i64> = sqlx::query_scalar(
            "SELECT member_id FROM request_events WHERE request_id = $1 AND kind = 'todo'
             ORDER BY id DESC LIMIT 1",
        )
        .bind(r.id)
        .fetch_optional(&mut *conn)
        .await?;
        let data = json!({ "amount_cents": r.price_cents, "up_to": false, "days": days,
                           "todos_done": true });
        event_as(conn, r.id, by, None, "approved", &data).await?;
        (
            "todos_done",
            format!(
                "{} did what was asked, so {} is approved",
                me.member.name, r.title
            ),
            format!("{price}. {time} to {} it.", r.verb()),
        )
    };
    if let Some(partner) = &me.partner {
        let note = Note {
            member: partner.id,
            kind,
            request: Some(r.id),
            title,
            body,
        };
        notify::add(conn, note).await?;
    }
    Ok(())
}

/// What an approver says isn't done yet.
#[derive(Debug, Deserialize)]
pub struct NotDone {
    pub todos: Vec<i64>,
    #[serde(default)]
    pub note: Option<String>,
}

/// Say that some of what a partner marked done isn't. It goes back on their
/// list, and `me` checks it from then on.
pub async fn not_done(db: &DbPool, me: &Me, id: i64, n: &NotDone) -> Result<()> {
    let note = optional(n.note.as_deref(), "note", MAX_NOTE_CHARS, true)?;
    let ids: HashSet<i64> = n.todos.iter().copied().collect();
    if ids.is_empty() {
        return Err(ApiError::invalid("say what isn't done yet"));
    }
    let ids: Vec<i64> = ids.into_iter().collect();
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    partner_only(&r, me)?;
    if !r.is(&["waiting"]) {
        return Err(not_now(&r));
    }
    let mut undone: Vec<(i64, String)> = sqlx::query_as(
        "UPDATE todos SET done_at = NULL
         WHERE request_id = $1 AND id = ANY($2) AND done_at IS NOT NULL RETURNING id, what",
    )
    .bind(id)
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    if undone.len() != ids.len() {
        return Err(list_changed());
    }
    undone.sort();
    let list: Vec<String> = undone.into_iter().map(|(_, what)| what).collect();
    sqlx::query("UPDATE requests SET state = 'todo', todo_check = true WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let data = json!({ "items": list, "note": note });
    event(&mut tx, id, Some(me), "not_done", data).await?;
    let title = format!(
        "{} says something isn't done yet for {}",
        me.member.name,
        r.own_title()
    );
    let body = requests::with_note(sentence(&list), note.as_deref());
    let to = Note {
        member: r.requester_id,
        kind: "not_done",
        request: Some(id),
        title,
        body,
    };
    notify::add(&mut tx, to).await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(of: &[&str]) -> Vec<String> {
        of.iter().map(|w| w.to_string()).collect()
    }

    #[test]
    fn a_list_drops_blanks_and_repeats_and_has_something_on_it() {
        assert_eq!(
            clean(&list(&[
                " sell a pan ",
                "",
                "sell a pan",
                "clean the stove"
            ]))
            .unwrap(),
            ["sell a pan", "clean the stove"]
        );
        let many: Vec<String> = (0..=MAX_TODOS).map(|n| format!("thing {n}")).collect();
        assert!(clean(&many[..MAX_TODOS]).is_ok());
        for bad in [
            many,
            vec![],
            list(&["  "]),
            list(&["a\nb"]),
            vec!["x".repeat(MAX_TODO_CHARS + 1)],
        ] {
            assert_eq!(clean(&bad).unwrap_err().code, "invalid", "{bad:?}");
        }
    }

    #[test]
    fn a_list_far_too_long_is_refused_at_once() {
        let mut many: Vec<String> = (0..200_000).map(|n| format!("{n}")).collect();
        // what comes after one too many isn't looked at
        many.push("a\nb".to_string());
        let e = clean(&many).unwrap_err();
        assert_eq!(e.message, "say 1 to 10 things to do first");
    }

    #[test]
    fn a_list_reads_as_a_sentence() {
        assert_eq!(sentence(&list(&["sell a pan."])), "sell a pan.");
        assert_eq!(
            sentence(&list(&["sell a pan", "clean the stove"])),
            "sell a pan; clean the stove."
        );
    }
}
