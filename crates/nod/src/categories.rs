//! What a member's purchases are sorted into (NOD-85). Each has a list of
//! their own, which either member can change.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::notify::{self, Note};
use crate::requests::text;
use common::db::DbPool;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgConnection;

/// The list everyone starts with.
pub const DEFAULTS: [&str; 9] = [
    "clothes",
    "tech",
    "hobby",
    "home",
    "books",
    "media",
    "food and drink",
    "health",
    "other",
];
pub const MAX_CATEGORIES: usize = 20;
pub const MAX_NAME_CHARS: usize = 30;

/// A category given another name.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rename {
    pub from: String,
    pub to: String,
}

/// What to change in a list. What isn't named stays, so two who change one at
/// the same time don't undo each other.
#[derive(Debug, Default, Deserialize)]
pub struct Change {
    #[serde(default)]
    pub add: Vec<String>,
    #[serde(default)]
    pub remove: Vec<String>,
    #[serde(default)]
    pub rename: Vec<Rename>,
}

/// A list after a [`Change`], and what that did to it.
#[derive(Debug, Default, PartialEq)]
struct Changed {
    list: Vec<String>,
    added: Vec<String>,
    removed: Vec<String>,
    /// The old names and the new ones.
    renamed: Vec<(String, String)>,
}

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn name(raw: &str) -> Result<String> {
    text(raw, "a category", 1, MAX_NAME_CHARS, false)
}

/// Where `raw` is in `list`, or `409` when it isn't anymore.
fn place(list: &[String], raw: &str) -> Result<usize> {
    let raw = raw.trim();
    list.iter()
        .position(|c| c == raw)
        .or_else(|| list.iter().position(|c| same(c, raw)))
        .ok_or_else(|| ApiError::conflict(format!("there's no category called {raw}, look again")))
}

impl Change {
    /// `old` with this change: the renamed keep their place, and the added go
    /// last. All of it is of `old`, so two can swap names.
    fn onto(&self, old: &[String]) -> Result<Changed> {
        let most = MAX_CATEGORIES * 2;
        if self.add.len() > most || self.remove.len() > most || self.rename.len() > most {
            return Err(ApiError::invalid("that's too many changes at once"));
        }
        let mut slots: Vec<Option<String>> = old.iter().cloned().map(Some).collect();
        let mut out = Changed::default();
        for r in &self.rename {
            let i = place(old, &r.from)?;
            let to = name(&r.to)?;
            if to != old[i] {
                out.renamed.push((old[i].clone(), to.clone()));
                slots[i] = Some(to);
            }
        }
        for raw in &self.remove {
            let i = place(old, raw)?;
            if out.renamed.iter().any(|(from, _)| *from == old[i]) {
                return Err(ApiError::invalid(format!(
                    "{} can't be both renamed and removed",
                    old[i]
                )));
            }
            if slots[i].take().is_some() {
                out.removed.push(old[i].clone());
            }
        }
        out.list = slots.into_iter().flatten().collect();
        for raw in &self.add {
            let new = name(raw)?;
            // sent twice
            if out.list.contains(&new) {
                continue;
            }
            out.list.push(new.clone());
            out.added.push(new);
        }
        for (i, c) in out.list.iter().enumerate() {
            if out.list[..i].iter().any(|b| same(b, c)) {
                return Err(ApiError::invalid(format!("{c} is there twice")));
            }
        }
        if out.list.is_empty() || out.list.len() > MAX_CATEGORIES {
            return Err(ApiError::invalid(format!(
                "keep 1 to {MAX_CATEGORIES} categories"
            )));
        }
        Ok(out)
    }
}

impl Changed {
    fn is_none(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty() && self.renamed.is_empty()
    }

    /// What changed, for people: `added garden; removed media; hobby is now
    /// crafts`.
    fn sentence(&self) -> String {
        let mut out = vec![];
        if !self.added.is_empty() {
            out.push(format!("added {}", self.added.join(", ")));
        }
        if !self.removed.is_empty() {
            out.push(format!("removed {}", self.removed.join(", ")));
        }
        for (from, to) in &self.renamed {
            out.push(format!("{from} is now {to}"));
        }
        out.join("; ")
    }
}

fn or_defaults(stored: Option<Vec<String>>) -> Vec<String> {
    stored.unwrap_or_else(|| DEFAULTS.map(String::from).to_vec())
}

/// The categories of `member`'s purchases.
pub async fn load(conn: &mut PgConnection, member: i64) -> Result<Vec<String>> {
    let stored = sqlx::query_scalar("SELECT categories FROM members WHERE id = $1")
        .bind(member)
        .fetch_one(&mut *conn)
        .await?;
    Ok(or_defaults(stored))
}

/// The lists of `me` and of their partner, null without one.
pub async fn both(conn: &mut PgConnection, me: &Me) -> Result<Value> {
    let partner = match &me.partner {
        Some(p) => json!(load(conn, p.id).await?),
        None => Value::Null,
    };
    Ok(json!({ "mine": load(conn, me.id()).await?, "partner": partner }))
}

/// The category of `member`'s that `raw` names, in any case. What a request
/// was in already, `was`, will do even once it's off the list.
pub async fn pick(
    conn: &mut PgConnection,
    member: i64,
    raw: &str,
    was: Option<&str>,
) -> Result<String> {
    let raw = raw.trim();
    if was == Some(raw) {
        return Ok(raw.to_string());
    }
    let list = load(conn, member).await?;
    match place(&list, raw) {
        Ok(i) => Ok(list[i].clone()),
        Err(_) => Err(ApiError::invalid(format!(
            "category must be one of: {}",
            list.join(", ")
        ))),
    }
}

/// Change the list of `member`, who is `me` or their partner. What they asked
/// for or bought in a renamed one goes along with it, and what was in a
/// removed one stays as it is. The partner is told when it's their list.
pub async fn change(db: &DbPool, me: &Me, member: i64, change: &Change) -> Result<()> {
    let mut tx = db.begin().await?;
    let stored: Option<Vec<String>> = sqlx::query_scalar(
        "SELECT categories FROM members WHERE id = $1 AND household_id = $2 AND left_at IS NULL
         FOR NO KEY UPDATE",
    )
    .bind(member)
    .bind(me.household())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("member"))?;
    let new = change.onto(&or_defaults(stored))?;
    if new.is_none() {
        return Ok(());
    }
    sqlx::query("UPDATE members SET categories = $2 WHERE id = $1")
        .bind(member)
        .bind(&new.list)
        .execute(&mut *tx)
        .await?;
    let (from, to): (Vec<&str>, Vec<&str>) = new
        .renamed
        .iter()
        .map(|(from, to)| (from.as_str(), to.as_str()))
        .unzip();
    if !from.is_empty() {
        for sql in [
            "UPDATE requests q SET category = n.new
             FROM unnest($2::text[], $3::text[]) AS n(old, new)
             WHERE q.requester_id = $1 AND q.category = n.old AND q.hidden IS NULL",
            // what a gift is really in (NOD-94)
            "UPDATE requests q SET hidden = q.hidden || jsonb_build_object('category', n.new)
             FROM unnest($2::text[], $3::text[]) AS n(old, new)
             WHERE q.requester_id = $1 AND q.hidden->>'category' = n.old",
            "UPDATE small_buys q SET category = n.new
             FROM unnest($2::text[], $3::text[]) AS n(old, new)
             WHERE q.member_id = $1 AND q.category = n.old",
        ] {
            sqlx::query(sql)
                .bind(member)
                .bind(&from)
                .bind(&to)
                .execute(&mut *tx)
                .await?;
        }
    }
    if member != me.id() {
        let what = new.sentence();
        let note = Note {
            member,
            kind: "categories",
            request: None,
            title: format!("{} changed your categories", me.member.name),
            body: what.clone(),
        };
        notify::add(&mut tx, note).await?;
        let did = "An agent changed your partner's categories for you".to_string();
        notify::agent_did(&mut tx, me, "categories", did, &what).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(of: &[&str]) -> Vec<String> {
        of.iter().map(|c| c.to_string()).collect()
    }

    fn change(add: &[&str], remove: &[&str], rename: &[(&str, &str)]) -> Change {
        Change {
            add: names(add),
            remove: names(remove),
            rename: rename
                .iter()
                .map(|(from, to)| Rename {
                    from: from.to_string(),
                    to: to.to_string(),
                })
                .collect(),
        }
    }

    #[test]
    fn a_change_adds_removes_and_renames() {
        let old = names(&["tech", "hobby", "home"]);
        let new = change(&[" Garden "], &["tech"], &[("Hobby", "crafts")])
            .onto(&old)
            .unwrap();
        assert_eq!(new.list, ["crafts", "home", "Garden"]);
        assert_eq!(
            new.sentence(),
            "added Garden; removed tech; hobby is now crafts"
        );
        let swap = change(&[], &[], &[("tech", "home"), ("home", "tech")]);
        assert_eq!(swap.onto(&old).unwrap().list, ["home", "hobby", "tech"]);
        let case = change(&[], &[], &[("tech", "Tech")]).onto(&old).unwrap();
        assert_eq!(case.list, ["Tech", "hobby", "home"]);
        // one that was taken by another before it was free
        let freed = change(&["tech"], &["tech"], &[]).onto(&old).unwrap();
        assert_eq!(freed.list, ["hobby", "home", "tech"]);
    }

    #[test]
    fn a_change_that_changes_nothing_is_none() {
        let old = names(&["tech", "home"]);
        for c in [
            change(&[], &[], &[]),
            change(&["tech"], &[], &[]),
            change(&[], &[], &[("home", " home ")]),
        ] {
            let new = c.onto(&old).unwrap();
            assert!(new.is_none(), "{c:?}");
            assert_eq!(new.list, old);
        }
    }

    #[test]
    fn a_list_has_a_few_different_names() {
        let old = names(&["tech", "home"]);
        let many: Vec<String> = (0..MAX_CATEGORIES).map(|i| i.to_string()).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        let long = "x".repeat(MAX_NAME_CHARS + 1);
        for (c, code) in [
            (change(&["Tech"], &[], &[]), "invalid"),
            (change(&[], &[], &[("tech", "home")]), "invalid"),
            (change(&[], &["tech", "home"], &[]), "invalid"),
            (change(&[], &["tech"], &[("tech", "gear")]), "invalid"),
            (change(&many, &[], &[]), "invalid"),
            (change(&[" "], &[], &[]), "invalid"),
            (change(&[&long], &[], &[]), "invalid"),
            (change(&["a\nb"], &[], &[]), "invalid"),
            (change(&[], &["books"], &[]), "conflict"),
            (change(&[], &[], &[("books", "b")]), "conflict"),
        ] {
            assert_eq!(c.onto(&old).unwrap_err().code, code, "{c:?}");
        }
        assert!(change(&many[2..], &[], &[]).onto(&old).is_ok());
    }
}
