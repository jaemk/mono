//! What is for both of them, and whose cost they split (NOD-99). `own_share`
//! is the percent of it that whoever asked pays, and `sharer_id` is who pays
//! the rest. Amounts are kept whole, and each one's part is made of them as
//! they are read, so the two always add up.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::requests::event_as;
use crate::subs::{self, per, Every};
use serde_json::json;
use sqlx::PgConnection;

/// The percent that is no split: all of it is the requester's.
const ALL: i32 = 100;

/// The SQL for what of `$cents` the requester of `$r` pays: all of it if it
/// isn't split.
macro_rules! own_part {
    ($r:literal, $cents:literal) => {
        concat!(
            "round(",
            $cents,
            " * coalesce(",
            $r,
            ".own_share, 100) / 100.0)::bigint"
        )
    };
}
pub(crate) use own_part;

/// The SQL for what of `$cents` whoever pays the rest of `$r` does.
macro_rules! other_part {
    ($r:literal, $cents:literal) => {
        concat!(
            "(",
            $cents,
            " - ",
            $crate::split::own_part!($r, $cents),
            ")"
        )
    };
}
pub(crate) use other_part;

/// The SQL for what of `$cents` the member `$who` pays, who is one of the two.
macro_rules! part_of {
    ($who:literal, $r:literal, $cents:literal) => {
        concat!(
            "CASE WHEN ",
            $r,
            ".requester_id = ",
            $who,
            " THEN ",
            $crate::split::own_part!($r, $cents),
            " ELSE ",
            $crate::split::other_part!($r, $cents),
            " END"
        )
    };
}
pub(crate) use part_of;

/// The percent that was asked for, or none for what isn't split.
pub fn read(raw: Option<i32>) -> Result<Option<i32>> {
    match raw {
        None | Some(ALL) => Ok(None),
        Some(own) if (1..ALL).contains(&own) => Ok(Some(own)),
        Some(_) => Err(ApiError::invalid("your part must be 1 to 100 percent")),
    }
}

/// What of `cents` who asked pays at `own_share` percent, and what the other
/// one does.
pub fn parts(cents: i64, own_share: i32) -> (i64, i64) {
    let own = (cents * i64::from(own_share) + 50) / 100;
    (own, cents - own)
}

/// What a notification says after a price to who didn't ask, if they pay a
/// part of it: ` ($630 of it yours)`.
pub fn yours(cents: i64, every: Option<Every>, own_share: Option<i32>) -> String {
    match own_share {
        Some(own) => format!(" ({} of it yours)", per(parts(cents, own).1, every)),
        None => String::new(),
    }
}

/// [`subs::cost`] with the part of it that is theirs.
pub fn cost(cents: i64, every: Option<Every>, own_share: Option<i32>) -> String {
    subs::cost(cents, every) + &yours(cents, every, own_share)
}

/// Settle what `me`, who leaves, split with `partner` (NOD-76). What the
/// partner paid of what `me` asked for stays theirs, as small buys. What is
/// open of their own requests, and their subscriptions, are theirs alone from
/// here on.
pub async fn leave(conn: &mut PgConnection, me: &Me, partner: i64) -> Result<()> {
    sqlx::query(concat!(
        "INSERT INTO small_buys (member_id, title, price_cents, category, at, logged)
         SELECT $2, x.title, x.cents, x.category, x.at, x.at FROM (
             SELECT r.title, ",
        other_part!("r", "r.actual_cents"),
        " AS cents, r.category, r.bought_at AS at
             FROM requests r
             WHERE r.requester_id = $1 AND r.sharer_id = $2 AND r.state = 'bought'
             UNION ALL
             SELECT r.title, ",
        other_part!("r", "p.cents"),
        ", r.category, p.at
             FROM renewals p JOIN requests r ON r.id = p.request_id
             WHERE r.requester_id = $1 AND r.sharer_id = $2 AND r.state = 'bought'
                 AND NOT p.voided
         ) x WHERE x.cents > 0"
    ))
    .bind(me.id())
    .bind(partner)
    .execute(&mut *conn)
    .await?;
    let theirs: Vec<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT r.id FROM requests r WHERE r.requester_id = $2 AND r.sharer_id = $1
             AND (r.state IN ('cooling', 'waiting', 'todo', 'parked', 'approved') OR {})
         ORDER BY r.id FOR UPDATE",
        subs::ACTIVE
    )))
    .bind(me.id())
    .bind(partner)
    .fetch_all(&mut *conn)
    .await?;
    end(conn, &theirs, &me.member.name).await
}

/// The same for request `id`, which just became open or went on again, if who
/// it was split with left while it wasn't.
pub async fn end_if_left(conn: &mut PgConnection, id: i64) -> Result<()> {
    let left: Option<String> = sqlx::query_scalar(
        "SELECT m.name FROM requests r JOIN members m ON m.id = r.sharer_id
         WHERE r.id = $1 AND m.left_at IS NOT NULL",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    match left {
        Some(name) => end(conn, &[id], &name).await,
        None => Ok(()),
    }
}

/// Make the requests `ids`, which were split with `name`, their requester's
/// alone. What was paid so far stays what they paid of it.
async fn end(conn: &mut PgConnection, ids: &[i64], name: &str) -> Result<()> {
    sqlx::query(concat!(
        "UPDATE renewals p SET cents = ",
        own_part!("r", "p.cents"),
        " FROM requests r WHERE r.id = p.request_id AND r.id = ANY($1)"
    ))
    .bind(ids)
    .execute(&mut *conn)
    .await?;
    sqlx::query(concat!(
        "UPDATE requests r SET actual_cents = ",
        own_part!("r", "r.actual_cents"),
        ", own_share = NULL, sharer_id = NULL WHERE r.id = ANY($1)"
    ))
    .bind(ids)
    .execute(&mut *conn)
    .await?;
    for id in ids {
        event_as(conn, *id, None, None, "unsplit", &json!({ "with": name })).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_split_is_a_whole_percent_that_leaves_some_for_the_other() {
        assert_eq!(read(None).unwrap(), None);
        assert_eq!(read(Some(100)).unwrap(), None);
        for own in [1, 50, 99] {
            assert_eq!(read(Some(own)).unwrap(), Some(own));
        }
        for bad in [-1, 0, 101] {
            assert_eq!(read(Some(bad)).unwrap_err().code, "invalid", "{bad}");
        }
    }

    #[test]
    fn the_parts_add_up_to_all_of_it() {
        assert_eq!(parts(90_000, 30), (27_000, 63_000));
        // half a cent goes to who asked
        assert_eq!(parts(1_001, 50), (501, 500));
        assert_eq!(parts(10, 1), (0, 10));
    }

    #[test]
    fn a_price_says_what_of_it_is_theirs() {
        assert_eq!(cost(90_000, None, None), "$900");
        assert_eq!(cost(90_000, None, Some(30)), "$900 ($630 of it yours)");
        assert_eq!(
            cost(2_000, Some(Every::Month), Some(50)),
            "$20 a month, $240 a year ($10 a month of it yours)"
        );
    }
}
