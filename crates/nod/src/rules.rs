//! The rules a member's purchases are asked under, set only by their partner
//! (NOD-10 to NOD-12).

use crate::error::{ApiError, Result};
use crate::money::{days_text, dollars, wait_text, MAX_CENTS};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

/// The longest cooling off a tier may set: 30 days (NOD-11).
pub const MAX_WAIT_HOURS: i32 = 30 * 24;
pub const MAX_TIERS: usize = 10;
pub const MAX_APPROVAL_DAYS: i32 = 90;
pub const MAX_SLACK_PCT: i32 = 100;
pub const MAX_BUY_LIMIT: i32 = 1_000;
/// Rule changes the rules page lists (NOD-12).
pub const CHANGES_SHOWN: i64 = 20;

/// A price floor and the wait a price at or over it gets (NOD-11).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tier {
    pub floor_cents: i64,
    pub wait_hours: i32,
}

/// The calendar span a purchase limit counts over (NOD-39).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Period {
    Week,
    Month,
    Year,
}

impl Period {
    pub fn as_str(self) -> &'static str {
        match self {
            Period::Week => "week",
            Period::Month => "month",
            Period::Year => "year",
        }
    }

    /// As stored; the table allows no other text.
    fn stored(s: &str) -> Period {
        match s {
            "week" => Period::Week,
            "year" => Period::Year,
            _ => Period::Month,
        }
    }
}

/// At most `count` purchases a `period` (NOD-39).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BuyLimit {
    pub count: i32,
    pub period: Period,
}

impl BuyLimit {
    /// The limit for people: `3 a week`.
    pub fn text(self) -> String {
        format!("{} a {}", self.count, self.period.as_str())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rules {
    /// A purchase over this needs a request.
    pub ask_over_cents: i64,
    /// Sorted by floor, floors distinct.
    pub tiers: Vec<Tier>,
    /// A monthly amount, or none.
    pub allowance_cents: Option<i64>,
    /// How many purchases a period may have, or none.
    #[serde(default)]
    pub buy_limit: Option<BuyLimit>,
    /// How far over the approved amount the actual price may be, in percent.
    pub slack_pct: i32,
    /// How long an approval stays open to buy.
    pub approval_days: i32,
}

impl Default for Rules {
    /// The defaults in NOD-10 and NOD-11.
    fn default() -> Self {
        Rules {
            ask_over_cents: 1_000,
            tiers: vec![
                Tier {
                    floor_cents: 5_000,
                    wait_hours: 24,
                },
                Tier {
                    floor_cents: 20_000,
                    wait_hours: 72,
                },
                Tier {
                    floor_cents: 100_000,
                    wait_hours: 168,
                },
            ],
            allowance_cents: None,
            buy_limit: None,
            slack_pct: 10,
            approval_days: 14,
        }
    }
}

impl Rules {
    /// Check every rule's range, and sort the tiers. A tier with no wait is
    /// dropped: below the lowest floor there is no wait anyway.
    pub fn validated(mut self) -> Result<Rules> {
        if !(0..=MAX_CENTS).contains(&self.ask_over_cents) {
            return Err(ApiError::invalid(format!(
                "ask over must be from $0 to {}",
                dollars(MAX_CENTS)
            )));
        }
        if self.tiers.len() > MAX_TIERS {
            return Err(ApiError::invalid(format!(
                "there can be at most {MAX_TIERS} waits"
            )));
        }
        for t in &self.tiers {
            if !(1..=MAX_CENTS).contains(&t.floor_cents) {
                return Err(ApiError::invalid(format!(
                    "a wait's price must be from $0.01 to {}",
                    dollars(MAX_CENTS)
                )));
            }
            if !(0..=MAX_WAIT_HOURS).contains(&t.wait_hours) {
                return Err(ApiError::invalid("a wait must be from 0 hours to 30 days"));
            }
        }
        self.tiers.retain(|t| t.wait_hours > 0);
        self.tiers.sort_by_key(|t| t.floor_cents);
        if self
            .tiers
            .windows(2)
            .any(|w| w[0].floor_cents == w[1].floor_cents)
        {
            return Err(ApiError::invalid("two waits have the same price"));
        }
        if let Some(a) = self.allowance_cents {
            if !(1..=MAX_CENTS).contains(&a) {
                return Err(ApiError::invalid(format!(
                    "the allowance must be from $0.01 to {}, or off",
                    dollars(MAX_CENTS)
                )));
            }
        }
        if let Some(l) = self.buy_limit {
            if !(1..=MAX_BUY_LIMIT).contains(&l.count) {
                return Err(ApiError::invalid(format!(
                    "the purchase limit must be from 1 to {MAX_BUY_LIMIT}, or off"
                )));
            }
        }
        if !(0..=MAX_SLACK_PCT).contains(&self.slack_pct) {
            return Err(ApiError::invalid(
                "how far a price can go over must be from 0% to 100%",
            ));
        }
        if !(1..=MAX_APPROVAL_DAYS).contains(&self.approval_days) {
            return Err(ApiError::invalid(format!(
                "a yes must last from 1 to {MAX_APPROVAL_DAYS} days"
            )));
        }
        Ok(self)
    }

    /// The wait a request at `price_cents` gets: that of the highest tier
    /// whose floor it reaches (NOD-11).
    pub fn wait_hours(&self, price_cents: i64) -> i32 {
        self.tiers
            .iter()
            .rev()
            .find(|t| price_cents >= t.floor_cents)
            .map_or(0, |t| t.wait_hours)
    }

    /// Whether `actual_cents` is within the price slack of
    /// `approved_cents` (NOD-18).
    pub fn within_slack(&self, approved_cents: i64, actual_cents: i64) -> bool {
        i128::from(actual_cents) * 100
            <= i128::from(approved_cents) * i128::from(100 + self.slack_pct)
    }

    pub fn tiers_text(&self) -> String {
        if self.tiers.is_empty() {
            return "no wait".to_string();
        }
        self.tiers
            .iter()
            .map(|t| {
                format!(
                    "{} from {}",
                    wait_text(t.wait_hours),
                    dollars(t.floor_cents)
                )
            })
            .collect::<Vec<_>>()
            .join(", ")
    }

    /// What changed from `self` to `new`, one line per rule, for the change
    /// list (NOD-12): `ask over $20 (was $10)`.
    pub fn changes(&self, new: &Rules) -> Vec<String> {
        let mut out = vec![];
        let mut line = |rule: &str, was: String, is: String| {
            if was != is {
                out.push(format!("{rule} {is} (was {was})"));
            }
        };
        let allowance = |a: Option<i64>| a.map_or("off".to_string(), dollars);
        let limit = |l: Option<BuyLimit>| l.map_or("off".to_string(), BuyLimit::text);
        line(
            "ask over",
            dollars(self.ask_over_cents),
            dollars(new.ask_over_cents),
        );
        line("cooling off", self.tiers_text(), new.tiers_text());
        line(
            "allowance",
            allowance(self.allowance_cents),
            allowance(new.allowance_cents),
        );
        line(
            "purchase limit",
            limit(self.buy_limit),
            limit(new.buy_limit),
        );
        line(
            "can go over by",
            format!("{}%", self.slack_pct),
            format!("{}%", new.slack_pct),
        );
        line(
            "a yes lasts",
            days_text(self.approval_days),
            days_text(new.approval_days),
        );
        out
    }
}

/// The rules for `member`'s purchases.
pub async fn load(conn: &mut PgConnection, member: i64) -> Result<Rules> {
    let row = sqlx::query(
        "SELECT ask_over_cents, tiers, allowance_cents, buy_limit, buy_period, slack_pct,
             approval_days
         FROM rules WHERE member_id = $1",
    )
    .bind(member)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(Rules::default());
    };
    Ok(Rules {
        ask_over_cents: row.get("ask_over_cents"),
        tiers: serde_json::from_value(row.get("tiers"))?,
        allowance_cents: row.get("allowance_cents"),
        buy_limit: row
            .get::<Option<i32>, _>("buy_limit")
            .map(|count| BuyLimit {
                count,
                period: Period::stored(row.get("buy_period")),
            }),
        slack_pct: row.get("slack_pct"),
        approval_days: row.get("approval_days"),
    })
}

/// Store `rules` for `member`.
pub async fn save(conn: &mut PgConnection, member: i64, rules: &Rules) -> Result<()> {
    sqlx::query(
        "INSERT INTO rules (member_id, ask_over_cents, tiers, allowance_cents, slack_pct,
             approval_days, buy_limit, buy_period)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (member_id) DO UPDATE SET
             ask_over_cents = $2, tiers = $3, allowance_cents = $4, slack_pct = $5,
             approval_days = $6, buy_limit = $7, buy_period = $8, updated = now()",
    )
    .bind(member)
    .bind(rules.ask_over_cents)
    .bind(serde_json::to_value(&rules.tiers)?)
    .bind(rules.allowance_cents)
    .bind(rules.slack_pct)
    .bind(rules.approval_days)
    .bind(rules.buy_limit.map(|l| l.count))
    .bind(rules.buy_limit.map_or(Period::Month, |l| l.period).as_str())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The latest changes to `member`'s rules, newest first, with who made
/// them (NOD-12).
pub async fn changes(conn: &mut PgConnection, member: i64) -> Result<Value> {
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'what', c.what, 'at', c.at, 'by', m.name) ORDER BY c.id DESC), '[]')
         FROM (SELECT * FROM rule_changes WHERE member_id = $1
               ORDER BY id DESC LIMIT $2) c
         JOIN members m ON m.id = c.changed_by",
    )
    .bind(member)
    .bind(CHANGES_SHOWN)
    .fetch_one(&mut *conn)
    .await?;
    Ok(v)
}

/// Set the partner's rules (NOD-10, NOD-12). What changed is listed on
/// their rules page and they are told. Returns the change lines.
pub async fn set_for_partner(
    db: &common::db::DbPool,
    me: &crate::accounts::Me,
    new: Rules,
) -> Result<Vec<String>> {
    let new = new.validated()?;
    change_for_partner(db, me, |_| Ok(new)).await
}

/// [`set_for_partner`] to what `change` makes of the rules there are, which
/// nothing else changes meanwhile.
pub async fn change_for_partner(
    db: &common::db::DbPool,
    me: &crate::accounts::Me,
    change: impl FnOnce(Rules) -> Result<Rules> + Send,
) -> Result<Vec<String>> {
    let partner = me.partner()?.id;
    let mut tx = db.begin().await?;
    sqlx::query("SELECT member_id FROM rules WHERE member_id = $1 FOR UPDATE")
        .bind(partner)
        .execute(&mut *tx)
        .await?;
    let old = load(&mut tx, partner).await?;
    let new = change(old.clone())?.validated()?;
    let lines = old.changes(&new);
    if lines.is_empty() {
        return Ok(lines);
    }
    save(&mut tx, partner, &new).await?;
    for line in &lines {
        sqlx::query("INSERT INTO rule_changes (member_id, changed_by, what) VALUES ($1, $2, $3)")
            .bind(partner)
            .bind(me.id())
            .bind(line)
            .execute(&mut *tx)
            .await?;
    }
    crate::notify::add(
        &mut tx,
        crate::notify::Note {
            member: partner,
            kind: "rules",
            request: None,
            title: format!("{} changed your rules", me.member.name),
            body: lines.join("; "),
        },
    )
    .await?;
    let did = "An agent changed your partner's rules for you".to_string();
    crate::notify::agent_did(&mut tx, me, "rules", did, &lines.join("; ")).await?;
    tx.commit().await?;
    Ok(lines)
}

pub fn to_json(rules: &Rules) -> Value {
    json!({
        "ask_over_cents": rules.ask_over_cents,
        "tiers": rules.tiers,
        "allowance_cents": rules.allowance_cents,
        "buy_limit": rules.buy_limit,
        "slack_pct": rules.slack_pct,
        "approval_days": rules.approval_days,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tier(floor_cents: i64, wait_hours: i32) -> Tier {
        Tier {
            floor_cents,
            wait_hours,
        }
    }

    #[test]
    fn the_wait_is_the_highest_tier_reached() {
        let r = Rules::default();
        assert_eq!(r.wait_hours(4_999), 0);
        assert_eq!(r.wait_hours(5_000), 24);
        assert_eq!(r.wait_hours(19_999), 24);
        assert_eq!(r.wait_hours(20_000), 72);
        assert_eq!(r.wait_hours(100_000), 168);
        assert_eq!(r.wait_hours(MAX_CENTS), 168);
        let none = Rules {
            tiers: vec![],
            ..Rules::default()
        };
        assert_eq!(none.wait_hours(MAX_CENTS), 0);
    }

    #[test]
    fn validation_sorts_tiers_and_drops_zero_waits() {
        let r = Rules {
            tiers: vec![tier(20_000, 48), tier(100, 0), tier(5_000, 2)],
            ..Rules::default()
        }
        .validated()
        .unwrap();
        assert_eq!(r.tiers, vec![tier(5_000, 2), tier(20_000, 48)]);
    }

    #[test]
    fn validation_checks_every_range() {
        let bad = [
            Rules {
                ask_over_cents: -1,
                ..Rules::default()
            },
            Rules {
                ask_over_cents: MAX_CENTS + 1,
                ..Rules::default()
            },
            Rules {
                tiers: vec![tier(0, 1)],
                ..Rules::default()
            },
            Rules {
                tiers: vec![tier(100, MAX_WAIT_HOURS + 1)],
                ..Rules::default()
            },
            Rules {
                tiers: vec![tier(100, -1)],
                ..Rules::default()
            },
            Rules {
                tiers: vec![tier(100, 1), tier(100, 2)],
                ..Rules::default()
            },
            Rules {
                tiers: (1..=11).map(|i| tier(i * 100, 1)).collect(),
                ..Rules::default()
            },
            Rules {
                allowance_cents: Some(0),
                ..Rules::default()
            },
            Rules {
                buy_limit: Some(BuyLimit {
                    count: 0,
                    period: Period::Week,
                }),
                ..Rules::default()
            },
            Rules {
                buy_limit: Some(BuyLimit {
                    count: MAX_BUY_LIMIT + 1,
                    period: Period::Year,
                }),
                ..Rules::default()
            },
            Rules {
                slack_pct: 101,
                ..Rules::default()
            },
            Rules {
                approval_days: 0,
                ..Rules::default()
            },
            Rules {
                approval_days: 91,
                ..Rules::default()
            },
        ];
        for r in bad {
            assert_eq!(r.clone().validated().unwrap_err().code, "invalid", "{r:?}");
        }
        assert!(Rules {
            ask_over_cents: 0,
            allowance_cents: Some(15_000),
            slack_pct: 0,
            approval_days: 90,
            ..Rules::default()
        }
        .validated()
        .is_ok());
    }

    /// The public page says what a household starts with (NOD-77).
    #[test]
    fn public_page_has_the_default_rules() {
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/assets/about.html");
        let html = std::fs::read_to_string(file).unwrap();
        let r = Rules::default();
        let [day, days, week] = &r.tiers[..] else {
            panic!("the page says how long each of three waits is");
        };
        assert_eq!(
            [day.wait_hours, days.wait_hours, week.wait_hours],
            [24, 72, 168]
        );
        for says in [
            format!("For anything over {},", dollars(r.ask_over_cents)),
            format!("From {} it waits a day", dollars(day.floor_cents)),
            format!("From {} it's 3 days", dollars(days.floor_cents)),
            format!("from {} a week", dollars(week.floor_cents)),
            format!("A yes is good for {} days", r.approval_days),
            format!("up to {}% more", r.slack_pct),
            format!(
                "The link works once, for {} days",
                crate::accounts::INVITE_DAYS
            ),
        ] {
            assert!(html.contains(&says), "the page doesn't say: {says}");
        }
    }

    #[test]
    fn slack_is_a_percent_over_the_approved_amount() {
        let r = Rules::default();
        assert!(r.within_slack(10_000, 11_000));
        assert!(!r.within_slack(10_000, 11_001));
        assert!(r.within_slack(10_000, 500));
        let none = Rules {
            slack_pct: 0,
            ..Rules::default()
        };
        assert!(none.within_slack(10_000, 10_000));
        assert!(!none.within_slack(10_000, 10_001));
        assert!(r.within_slack(MAX_CENTS, MAX_CENTS));
    }

    #[test]
    fn changes_list_one_line_per_rule() {
        let old = Rules::default();
        assert!(old.changes(&old).is_empty());
        let new = Rules {
            ask_over_cents: 2_000,
            tiers: vec![tier(5_000, 48)],
            allowance_cents: Some(20_000),
            buy_limit: Some(BuyLimit {
                count: 3,
                period: Period::Week,
            }),
            slack_pct: 5,
            approval_days: 7,
        };
        assert_eq!(
            old.changes(&new),
            vec![
                "ask over $20 (was $10)",
                "cooling off 2 days from $50 (was 1 day from $50, 3 days from $200, 7 days from $1,000)",
                "allowance $200 (was off)",
                "purchase limit 3 a week (was off)",
                "can go over by 5% (was 10%)",
                "a yes lasts 7 days (was 14 days)",
            ]
        );
    }
}
