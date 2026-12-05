//! What an account keeps: its page settings (TACCT-18), its watches
//! (TACCT-19), and their timings (TACCT-20).

use crate::accounts::Account;
use crate::error::{taken_or, ApiError, Result};
use axum::http::StatusCode;
use common::db::DbPool;
use serde_json::{json, Map, Value};
use sqlx::Row;

/// The beat rates the page knows (TICK-10).
pub const BPH: [i64; 8] = [12000, 14400, 18000, 19800, 21600, 25200, 28800, 36000];
const AVERAGES: [i64; 4] = [4, 10, 30, 60];
const SPANS: [i64; 3] = [30, 60, 300];
const SENSITIVITIES: [&str; 4] = ["low", "normal", "high", "max"];
const TARGETS: [&str; 6] = ["off", "cosc", "5", "10", "20", "30"];
const MAX_CORRECTION: f64 = 100.0;

/// Positions in table order (TICK-29).
pub const POSITIONS: [&str; 6] = ["DU", "DD", "CU", "CD", "CL", "CR"];
/// A fit further off than this is noise (TICK-12).
const MAX_RATE: f64 = 1500.0;
const MAX_BEAT_ERROR: f64 = 100.0;

pub const MAX_WATCHES: i64 = 100;
pub const MAX_WATCH_NAME_CHARS: usize = 40;
pub const MAX_TIMINGS: i64 = 500;
pub const MAX_NOTE_CHARS: usize = 200;

/// A whole number from a json number, so `10` and `10.0` read the same.
fn whole(v: Option<&Value>) -> Option<i64> {
    let f = v?.as_f64()?;
    (f.fract() == 0.0).then_some(f as i64)
}

/// The page settings as the page cleans `tick.settings` (TICK-18): unknown
/// keys dropped, a missing or invalid value at its default.
pub fn clean_settings(raw: &Value) -> Value {
    let get = |k: &str| raw.get(k);
    let bph = match get("bph") {
        Some(Value::String(s)) if s == "auto" => json!("auto"),
        v => match whole(v) {
            Some(n) if BPH.contains(&n) => json!(n),
            _ => json!("auto"),
        },
    };
    let pick = |k: &str, allowed: &[i64], default: i64| match whole(get(k)) {
        Some(n) if allowed.contains(&n) => n,
        _ => default,
    };
    let word = |k: &str, allowed: &[&str], default: &str| match get(k).and_then(Value::as_str) {
        Some(s) if allowed.contains(&s) => s.to_string(),
        _ => default.to_string(),
    };
    let correction = get("correction")
        .and_then(Value::as_f64)
        .filter(|c| c.is_finite())
        .map_or(0.0, |c| c.clamp(-MAX_CORRECTION, MAX_CORRECTION));
    json!({
        "bph": bph,
        "average": pick("average", &AVERAGES, 10),
        "span": pick("span", &SPANS, 60),
        "correction": correction,
        "sensitivity": word("sensitivity", &SENSITIVITIES, "normal"),
        "target": word("target", &TARGETS, "off"),
    })
}

/// Store the account's settings, cleaned, and return them (TACCT-18).
pub async fn save_settings(db: &DbPool, account: &Account, raw: &Value) -> Result<Value> {
    let settings = clean_settings(raw);
    sqlx::query("UPDATE accounts SET settings = $2 WHERE id = $1")
        .bind(account.id)
        .bind(&settings)
        .execute(db)
        .await?;
    Ok(settings)
}

/// A watch name as stored: trimmed, 1-40 characters, no control characters.
pub fn clean_watch_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    let n = name.chars().count();
    if n == 0 || n > MAX_WATCH_NAME_CHARS {
        return Err(ApiError::invalid(format!(
            "a watch name is 1-{MAX_WATCH_NAME_CHARS} characters"
        )));
    }
    if name.chars().any(char::is_control) {
        return Err(ApiError::invalid(
            "a watch name can't hold control characters",
        ));
    }
    Ok(name.to_string())
}

const NAME_TAKEN: &str = "you already have a watch with that name";

fn watch_json(row: &sqlx::postgres::PgRow) -> Value {
    json!({
        "id": row.get::<i64, _>("id"),
        "name": row.get::<String, _>("name"),
        "created": row.get::<chrono::DateTime<chrono::Utc>, _>("created"),
    })
}

/// The account's watches by name, each with its timing count and newest
/// timing (TACCT-19).
pub async fn list_watches(db: &DbPool, account: &Account) -> Result<Value> {
    let watches: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', w.id, 'name', w.name, 'created', w.created,
             'timings', (SELECT count(*) FROM timings t WHERE t.watch_id = w.id),
             'last', (SELECT jsonb_build_object(
                          'id', t.id, 'taken', t.taken, 'note', t.note, 'positions', t.positions)
                      FROM timings t WHERE t.watch_id = w.id
                      ORDER BY t.taken DESC, t.id DESC LIMIT 1)
         ) ORDER BY lower(w.name), w.id), '[]')
         FROM watches w WHERE w.account_id = $1",
    )
    .bind(account.id)
    .fetch_one(db)
    .await?;
    Ok(json!({ "watches": watches }))
}

/// Add a watch (TACCT-19).
pub async fn add_watch(db: &DbPool, account: &Account, name: &str) -> Result<Value> {
    let name = clean_watch_name(name)?;
    let row = sqlx::query(
        "INSERT INTO watches (account_id, name)
         SELECT $1, $2 WHERE (SELECT count(*) FROM watches WHERE account_id = $1) < $3
         RETURNING id, name, created",
    )
    .bind(account.id)
    .bind(&name)
    .bind(MAX_WATCHES)
    .fetch_optional(db)
    .await
    .map_err(taken_or(NAME_TAKEN))?;
    let row = row.ok_or_else(|| {
        ApiError::new(
            StatusCode::CONFLICT,
            "full",
            format!("an account holds at most {MAX_WATCHES} watches"),
        )
    })?;
    Ok(watch_json(&row))
}

/// Rename one of the account's watches (TACCT-19).
pub async fn rename_watch(db: &DbPool, account: &Account, id: i64, name: &str) -> Result<Value> {
    let name = clean_watch_name(name)?;
    let row = sqlx::query(
        "UPDATE watches SET name = $3 WHERE id = $1 AND account_id = $2
         RETURNING id, name, created",
    )
    .bind(id)
    .bind(account.id)
    .bind(&name)
    .fetch_optional(db)
    .await
    .map_err(taken_or(NAME_TAKEN))?;
    row.map(|r| watch_json(&r))
        .ok_or_else(|| ApiError::not_found("watch"))
}

/// Delete one of the account's watches with its timings (TACCT-19).
pub async fn delete_watch(db: &DbPool, account: &Account, id: i64) -> Result<()> {
    let gone = sqlx::query("DELETE FROM watches WHERE id = $1 AND account_id = $2")
        .bind(id)
        .bind(account.id)
        .execute(db)
        .await?
        .rows_affected();
    if gone == 0 {
        return Err(ApiError::not_found("watch"));
    }
    Ok(())
}

/// Whether watch `id` is the account's.
pub async fn owns_watch(db: &DbPool, account: &Account, id: i64) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM watches WHERE id = $1 AND account_id = $2)",
    )
    .bind(id)
    .bind(account.id)
    .fetch_one(db)
    .await?)
}

/// A positions table as stored (TACCT-20): 1-6 rows, each position once,
/// in table order, with only the fields the page reads.
pub fn clean_positions(raw: &Value) -> Result<Value> {
    let rows = raw
        .as_array()
        .ok_or_else(|| ApiError::invalid("positions must be a list"))?;
    if rows.is_empty() || rows.len() > POSITIONS.len() {
        return Err(ApiError::invalid("a timing holds 1-6 positions"));
    }
    let mut out: Vec<(usize, Value)> = Vec::with_capacity(rows.len());
    for row in rows {
        let at = row
            .get("pos")
            .and_then(Value::as_str)
            .and_then(|p| POSITIONS.iter().position(|q| *q == p))
            .ok_or_else(|| ApiError::invalid("a position is one of DU, DD, CU, CD, CL, CR"))?;
        if out.iter().any(|(i, _)| *i == at) {
            return Err(ApiError::invalid("each position may appear once"));
        }
        let num = |k: &str| row.get(k).and_then(Value::as_f64).filter(|v| v.is_finite());
        let rate = num("rate")
            .filter(|r| r.abs() <= MAX_RATE)
            .ok_or_else(|| ApiError::invalid(format!("a rate is within {MAX_RATE} s/d")))?;
        let beat_error = num("beatError")
            .filter(|b| (0.0..=MAX_BEAT_ERROR).contains(b))
            .ok_or_else(|| ApiError::invalid(format!("a beat error is 0-{MAX_BEAT_ERROR} ms")))?;
        let bph = whole(row.get("bph"))
            .filter(|b| BPH.contains(b))
            .ok_or_else(|| ApiError::invalid("a beat rate is one the page offers"))?;
        let mut clean = Map::new();
        clean.insert("pos".into(), json!(POSITIONS[at]));
        clean.insert("rate".into(), json!(rate));
        clean.insert("beatError".into(), json!(beat_error));
        clean.insert("bph".into(), json!(bph));
        out.push((at, Value::Object(clean)));
    }
    out.sort_by_key(|(i, _)| *i);
    Ok(Value::Array(out.into_iter().map(|(_, v)| v).collect()))
}

/// A note as stored: trimmed, at most 200 characters, no control characters.
pub fn clean_note(raw: Option<&str>) -> Result<String> {
    let note = raw.unwrap_or("").trim();
    if note.chars().count() > MAX_NOTE_CHARS {
        return Err(ApiError::invalid(format!(
            "a note is at most {MAX_NOTE_CHARS} characters"
        )));
    }
    if note.chars().any(char::is_control) {
        return Err(ApiError::invalid("a note can't hold control characters"));
    }
    Ok(note.to_string())
}

fn timing_json(row: &sqlx::postgres::PgRow) -> Value {
    json!({
        "id": row.get::<i64, _>("id"),
        "taken": row.get::<chrono::DateTime<chrono::Utc>, _>("taken"),
        "note": row.get::<String, _>("note"),
        "positions": row.get::<Value, _>("positions"),
    })
}

/// Save a positions table under one of the account's watches (TACCT-20).
pub async fn add_timing(
    db: &DbPool,
    account: &Account,
    watch: i64,
    positions: &Value,
    note: Option<&str>,
) -> Result<Value> {
    let positions = clean_positions(positions)?;
    let note = clean_note(note)?;
    if !owns_watch(db, account, watch).await? {
        return Err(ApiError::not_found("watch"));
    }
    let row = sqlx::query(
        "INSERT INTO timings (watch_id, note, positions)
         SELECT $1, $2, $3 WHERE (SELECT count(*) FROM timings WHERE watch_id = $1) < $4
         RETURNING id, taken, note, positions",
    )
    .bind(watch)
    .bind(&note)
    .bind(&positions)
    .bind(MAX_TIMINGS)
    .fetch_optional(db)
    .await?;
    let row = row.ok_or_else(|| {
        ApiError::new(
            StatusCode::CONFLICT,
            "full",
            format!("a watch holds at most {MAX_TIMINGS} timings"),
        )
    })?;
    Ok(timing_json(&row))
}

/// One of the account's watches' timings, newest first (TACCT-20).
pub async fn list_timings(db: &DbPool, account: &Account, watch: i64) -> Result<Value> {
    if !owns_watch(db, account, watch).await? {
        return Err(ApiError::not_found("watch"));
    }
    let rows = sqlx::query(
        "SELECT id, taken, note, positions FROM timings WHERE watch_id = $1
         ORDER BY taken DESC, id DESC",
    )
    .bind(watch)
    .fetch_all(db)
    .await?;
    Ok(json!({ "timings": rows.iter().map(timing_json).collect::<Vec<_>>() }))
}

/// Delete one timing of the account's (TACCT-20).
pub async fn delete_timing(db: &DbPool, account: &Account, id: i64) -> Result<()> {
    let gone = sqlx::query(
        "DELETE FROM timings t USING watches w
         WHERE t.id = $1 AND w.id = t.watch_id AND w.account_id = $2",
    )
    .bind(id)
    .bind(account.id)
    .execute(db)
    .await?
    .rows_affected();
    if gone == 0 {
        return Err(ApiError::not_found("timing"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_are_cleaned_as_the_page_cleans_them() {
        let defaults = json!({
            "bph": "auto", "average": 10, "span": 60, "correction": 0.0,
            "sensitivity": "normal", "target": "off",
        });
        assert_eq!(clean_settings(&json!(null)), defaults);
        assert_eq!(clean_settings(&json!("nope")), defaults);
        assert_eq!(clean_settings(&json!({})), defaults);
        let s = clean_settings(&json!({
            "bph": 28800.0, "average": 30, "span": 300, "correction": 2.5,
            "sensitivity": "max", "target": "cosc", "extra": true,
        }));
        assert_eq!(
            s,
            json!({
                "bph": 28800, "average": 30, "span": 300, "correction": 2.5,
                "sensitivity": "max", "target": "cosc",
            })
        );
        let bad = clean_settings(&json!({
            "bph": 28801, "average": 11, "span": "60", "correction": "1",
            "sensitivity": "loud", "target": 5,
        }));
        assert_eq!(bad, defaults);
        assert_eq!(clean_settings(&json!({ "bph": "28800" }))["bph"], "auto");
        assert_eq!(clean_settings(&json!({ "bph": 12000.5 }))["bph"], "auto");
        assert_eq!(
            clean_settings(&json!({ "correction": 250 }))["correction"],
            100.0
        );
        assert_eq!(
            clean_settings(&json!({ "correction": -250 }))["correction"],
            -100.0
        );
    }

    #[test]
    fn watch_names_and_notes_are_plain_and_short() {
        assert_eq!(clean_watch_name("  Seiko 5 ").unwrap(), "Seiko 5");
        for bad in ["", "   ", &"x".repeat(41), "a\u{7}b"] {
            assert_eq!(
                clean_watch_name(bad).unwrap_err().code,
                "invalid",
                "{bad:?}"
            );
        }
        assert!(clean_watch_name(&"é".repeat(40)).is_ok());
        assert_eq!(clean_note(None).unwrap(), "");
        assert_eq!(
            clean_note(Some(" after service ")).unwrap(),
            "after service"
        );
        assert!(clean_note(Some(&"x".repeat(201))).is_err());
        assert!(clean_note(Some("a\nb")).is_err());
    }

    #[test]
    fn positions_are_checked_and_put_in_table_order() {
        let p = clean_positions(&json!([
            { "pos": "CD", "rate": -3.5, "beatError": 0.4, "bph": 28800, "extra": 1 },
            { "pos": "DU", "rate": 6, "beatError": 0, "bph": 28800.0 },
        ]))
        .unwrap();
        assert_eq!(
            p,
            json!([
                { "pos": "DU", "rate": 6.0, "beatError": 0.0, "bph": 28800 },
                { "pos": "CD", "rate": -3.5, "beatError": 0.4, "bph": 28800 },
            ])
        );
        let row = |pos: &str, rate: f64, be: f64, bph: i64| json!({ "pos": pos, "rate": rate, "beatError": be, "bph": bph });
        for bad in [
            json!({}),
            json!([]),
            json!([row("DU", 1.0, 0.1, 28800), row("DU", 2.0, 0.1, 28800)]),
            json!([row("XX", 1.0, 0.1, 28800)]),
            json!([row("DU", 1501.0, 0.1, 28800)]),
            json!([row("DU", 1.0, -0.1, 28800)]),
            json!([row("DU", 1.0, 101.0, 28800)]),
            json!([row("DU", 1.0, 0.1, 28000)]),
            json!([{ "pos": "DU", "rate": "1", "beatError": 0.1, "bph": 28800 }]),
            json!(POSITIONS
                .iter()
                .chain(["DU"].iter())
                .map(|p| row(p, 1.0, 0.1, 28800))
                .collect::<Vec<_>>()),
        ] {
            assert_eq!(clean_positions(&bad).unwrap_err().code, "invalid", "{bad}");
        }
    }
}
