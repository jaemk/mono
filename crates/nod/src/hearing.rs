//! What someone is notified of, and when: their quiet hours (NOD-51) and the
//! topics they turned off (NOD-88). Both are of the account, as its devices
//! hear of every household it is in (NOD-86).

use crate::accounts::{self, Me};
use crate::error::{ApiError, Result};
use crate::notify;
use common::db::DbPool;
use jiff::{tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

/// What can be turned off, as it is stored, what it is called, and the kinds
/// of notifications in it.
pub const TOPICS: [(&str, &str, &[&str]); 7] = [
    (
        "requests",
        "requests",
        &[
            "waiting",
            "done",
            "nudge",
            "ask_time",
            "back",
            "edited",
            "todos_done",
            "offer",
        ],
    ),
    (
        "answers",
        "answers",
        &[
            "approved",
            "todo",
            "parked",
            "refused",
            "reopened",
            "skipped",
            "give_time",
            "not_done",
            "bought_for",
        ],
    ),
    ("comments", "comments", &["comment"]),
    (
        "purchases",
        "purchases",
        &[
            "bought",
            "recorded",
            "not_bought",
            "corrected",
            "returned",
            "changed",
            "cancelled",
            "resumed",
        ],
    ),
    (
        "reminders",
        "reminders",
        &[
            "ready",
            "ending",
            "offer_yours",
            "worth",
            "use",
            "still",
            "return",
            "showing",
        ],
    ),
    ("recap", "the monthly recap", &["recap"]),
    (
        "rules",
        "rules, categories, no-buys, and your shared goal",
        &["rules", "categories", "no_buy", "goal"],
    ),
];

/// Hours that nothing goes out in, from and to a minute of the day in a time
/// zone. They go past midnight if they end before they start.
#[derive(Debug, Clone, PartialEq)]
pub struct Quiet {
    from: i16,
    to: i16,
    tz: String,
}

impl Quiet {
    /// From and to times like `22:00`.
    pub fn new(from: &str, to: &str, tz: &str) -> Result<Quiet> {
        let (from, to) = (minute(from)?, minute(to)?);
        if from == to {
            return Err(ApiError::invalid(
                "quiet hours can't start and end at the same time",
            ));
        }
        Ok(Quiet {
            from,
            to,
            tz: accounts::validate_tz(tz)?,
        })
    }

    /// When the quiet hours that `at` is in are over, if it is in any.
    pub fn over(&self, at: Timestamp) -> Result<Option<Timestamp>> {
        let tz = TimeZone::get(&self.tz).unwrap_or(TimeZone::UTC);
        let here = at.to_zoned_datetime(tz.clone());
        let minute = i16::from(here.hour()) * 60 + i16::from(here.minute());
        let past_midnight = self.to < self.from;
        let day = if past_midnight && minute >= self.from {
            here.date().checked_add(1.day())?
        } else if minute < self.to && (past_midnight || minute >= self.from) {
            here.date()
        } else {
            return Ok(None);
        };
        let end = day
            .at((self.to / 60) as i8, (self.to % 60) as i8, 0, 0)
            .to_zoned_datetime(tz)?
            .timestamp();
        Ok(Some(end))
    }

    /// For people: `10 pm to 7:30 am`.
    fn text(&self) -> String {
        format!("{} to {}", clock(self.from), clock(self.to))
    }

    fn to_json(&self) -> Value {
        let time = |m: i16| format!("{:02}:{:02}", m / 60, m % 60);
        json!({ "from": time(self.from), "to": time(self.to), "tz": self.tz })
    }
}

/// The minute of the day of a time like `22:00`.
fn minute(time: &str) -> Result<i16> {
    let digits = |s: &str| {
        let two = s.len() == 2 && s.bytes().all(|b| b.is_ascii_digit());
        two.then(|| s.parse::<u8>().ok()).flatten()
    };
    time.trim()
        .split_once(':')
        .and_then(|(h, m)| Some((digits(h)?, digits(m)?)))
        .filter(|(h, m)| *h < 24 && *m < 60)
        .map(|(h, m)| i16::from(h) * 60 + i16::from(m))
        .ok_or_else(|| ApiError::invalid("write a time like 22:00"))
}

/// A minute of the day for people: `10 pm`, `7:30 am`.
fn clock(minute: i16) -> String {
    let (hour, rest) = (minute / 60, minute % 60);
    let half = if hour < 12 { "am" } else { "pm" };
    let hour = if hour % 12 == 0 { 12 } else { hour % 12 };
    if rest == 0 {
        format!("{hour} {half}")
    } else {
        format!("{hour}:{rest:02} {half}")
    }
}

/// How someone wants to be notified. By default of everything, at any hour.
#[derive(Debug, Default)]
pub struct Hearing {
    pub quiet: Option<Quiet>,
    muted: Vec<String>,
}

impl Hearing {
    /// Of the account that `member` is part of.
    pub async fn of(conn: &mut PgConnection, member: i64) -> Result<Hearing> {
        let row = sqlx::query(
            "SELECT a.quiet_from, a.quiet_to, a.quiet_tz, a.muted
             FROM members m JOIN members a ON a.id = coalesce(m.account_id, m.id)
             WHERE m.id = $1",
        )
        .bind(member)
        .fetch_optional(&mut *conn)
        .await?;
        let Some(row) = row else {
            return Ok(Hearing::default());
        };
        let quiet = match (
            row.get("quiet_from"),
            row.get("quiet_to"),
            row.get("quiet_tz"),
        ) {
            (Some(from), Some(to), Some(tz)) => Some(Quiet { from, to, tz }),
            _ => None,
        };
        Ok(Hearing {
            quiet,
            muted: row.get("muted"),
        })
    }

    /// Whether notifications of `kind` are turned off. One in no topic, about
    /// the account or an app that acts for it, never is.
    pub fn mutes(&self, kind: &str) -> bool {
        TOPICS
            .iter()
            .any(|(key, _, kinds)| kinds.contains(&kind) && self.muted.iter().any(|m| m == key))
    }

    pub fn to_json(&self) -> Value {
        json!({ "quiet": self.quiet.as_ref().map(Quiet::to_json), "muted": self.muted })
    }
}

/// Set quiet hours, or none. What is held already goes out when the new ones
/// end, or now if it isn't in them.
pub async fn set_quiet(db: &DbPool, me: &Me, quiet: Option<Quiet>) -> Result<()> {
    let now = Timestamp::now();
    let until = match &quiet {
        Some(q) => q.over(now)?,
        None => None,
    };
    let mut tx = db.begin().await?;
    accounts::take_turn(&mut tx, me).await?;
    // by what was set until now, so an app can't hide it in the new hours
    let what = match &quiet {
        Some(q) => format!("Quiet hours from {}", q.text()),
        None => "No quiet hours".to_string(),
    };
    let did = "An agent changed your quiet hours for you".to_string();
    notify::agent_did(&mut tx, me, "hearing", did, &what).await?;
    sqlx::query("UPDATE members SET quiet_from = $2, quiet_to = $3, quiet_tz = $4 WHERE id = $1")
        .bind(me.account)
        .bind(quiet.as_ref().map(|q| q.from))
        .bind(quiet.as_ref().map(|q| q.to))
        .bind(quiet.as_ref().map(|q| &q.tz))
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE notifications SET hold_until = $2 WHERE hold_until IS NOT NULL
             AND member_id IN (SELECT id FROM members WHERE id = $1 OR account_id = $1)",
    )
    .bind(me.account)
    .bind(until.unwrap_or(now).to_sqlx())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Turn the topic `key` on or off.
pub async fn set_topic(db: &DbPool, me: &Me, key: &str, on: bool) -> Result<()> {
    let Some((key, name, _)) = TOPICS.iter().find(|(k, ..)| *k == key) else {
        return Err(ApiError::invalid(format!(
            "topic must be one of {}",
            TOPICS.map(|(k, ..)| k).join(", ")
        )));
    };
    let mut tx = db.begin().await?;
    accounts::take_turn(&mut tx, me).await?;
    sqlx::query(
        "UPDATE members SET muted = CASE WHEN $3 THEN array_remove(muted, $2)
             ELSE array_append(array_remove(muted, $2), $2) END
         WHERE id = $1",
    )
    .bind(me.account)
    .bind(key)
    .bind(on)
    .execute(&mut *tx)
    .await?;
    let did = format!(
        "An agent turned {} some notifications for you",
        if on { "on" } else { "off" }
    );
    let what = format!("Those about {name}");
    notify::agent_did(&mut tx, me, "hearing", did, &what).await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// When what is due at `at` may go out, in quiet hours in New York.
    fn over(from: &str, to: &str, at: &str) -> Option<String> {
        Quiet::new(from, to, "America/New_York")
            .unwrap()
            .over(at.parse().unwrap())
            .unwrap()
            .map(|t| t.to_string())
    }

    #[test]
    fn the_night_ends_in_the_morning_where_they_are() {
        let until = |at: &str| over("22:00", "08:00", at);
        // 9:59 pm, 10 pm, midnight, 7:59 am, and 8 am
        assert_eq!(until("2027-01-16T02:59:59Z"), None);
        let morning = Some("2027-01-16T13:00:00Z".to_string());
        assert_eq!(until("2027-01-16T03:00:00Z"), morning);
        assert_eq!(until("2027-01-16T05:00:00Z"), morning);
        assert_eq!(until("2027-01-16T12:59:59Z"), morning);
        assert_eq!(until("2027-01-16T13:00:00Z"), None);
        // the night daylight time starts is an hour shorter
        assert_eq!(
            until("2027-03-14T03:00:00Z"),
            Some("2027-03-14T12:00:00Z".to_string())
        );
    }

    #[test]
    fn hours_within_a_day_end_that_day() {
        // 8:59 am, 9 am, 5:29 pm, 5:30 pm, and 11 pm
        let until = |at: &str| over("09:00", "17:30", at);
        let end = Some("2027-01-16T22:30:00Z".to_string());
        assert_eq!(until("2027-01-16T13:59:59Z"), None);
        assert_eq!(until("2027-01-16T14:00:00Z"), end);
        assert_eq!(until("2027-01-16T22:29:59Z"), end);
        assert_eq!(until("2027-01-16T22:30:00Z"), None);
        assert_eq!(until("2027-01-17T04:00:00Z"), None);
        // to midnight, and from it
        let end = Some("2027-01-16T05:00:00Z".to_string());
        assert_eq!(over("22:00", "00:00", "2027-01-16T04:59:00Z"), end);
        assert_eq!(over("22:00", "00:00", "2027-01-16T05:00:00Z"), None);
        let end = Some("2027-01-16T11:00:00Z".to_string());
        assert_eq!(over("00:00", "06:00", "2027-01-16T05:00:00Z"), end);
        assert_eq!(over("00:00", "06:00", "2027-01-16T04:59:00Z"), None);
    }

    #[test]
    fn times_are_read_strictly_and_said_plainly() {
        for bad in [
            "", "22", "24:00", "22:60", "2:00", "022:0", "a:bc", "+1:00", "22:00:00",
        ] {
            assert!(Quiet::new(bad, "07:00", "UTC").is_err(), "{bad}");
        }
        assert!(Quiet::new("22:00", "22:00", "UTC").is_err());
        assert!(Quiet::new("22:00", "07:00", "Mars/Olympus").is_err());
        let q = Quiet::new(" 22:00", "07:30", "UTC").unwrap();
        assert_eq!(q.text(), "10 pm to 7:30 am");
        assert_eq!(
            q.to_json(),
            json!({ "from": "22:00", "to": "07:30", "tz": "UTC" })
        );
        assert_eq!(clock(0), "12 am");
        assert_eq!(clock(12 * 60 + 5), "12:05 pm");
    }

    #[test]
    fn every_kind_is_in_one_topic_or_always_comes() {
        // about the account, an app that acts for it, or who is in the household
        const ALWAYS: [&str; 6] = ["agent", "reset", "email", "joined", "left", "hearing"];
        let mut all: Vec<&str> = TOPICS.iter().flat_map(|(.., k)| k.to_vec()).collect();
        all.extend(ALWAYS);
        let count = all.len();
        all.sort();
        all.dedup();
        assert_eq!(all.len(), count, "in two topics");
        // those written where the notification is
        let mut found = 0;
        for source in [
            include_str!("accounts.rs"),
            include_str!("agents.rs"),
            include_str!("categories.rs"),
            include_str!("email.rs"),
            include_str!("no_buy.rs"),
            include_str!("offers.rs"),
            include_str!("purchases.rs"),
            include_str!("requests.rs"),
            include_str!("returns.rs"),
            include_str!("rules.rs"),
            include_str!("subs.rs"),
            include_str!("sweep.rs"),
            include_str!("todos.rs"),
        ] {
            for rest in source.split("kind: \"").skip(1) {
                let kind = rest.split('"').next().unwrap();
                assert!(all.contains(&kind), "{kind} is in no topic");
                found += 1;
            }
        }
        assert!(found > 20, "{found}");
        let off = Hearing {
            quiet: None,
            muted: TOPICS.map(|(k, ..)| k.to_string()).to_vec(),
        };
        assert!(ALWAYS.iter().all(|k| !off.mutes(k)));
        assert!(off.mutes("comment"));
        assert!(!Hearing::default().mutes("comment"));
    }
}
