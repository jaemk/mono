//! Requests and their life: asking, editing, deciding, buying, asking
//! again, comments, "worth it?", and gift marks (NOD-13 to NOD-21, NOD-24,
//! NOD-25). What a subscription does once bought is in `subs.rs`, what has to
//! be done before a yes counts in `todos.rs`, and what is put right after
//! buying in `purchases.rs`.

use crate::accounts::{self, Me, Member};
use crate::categories;
use crate::error::{ApiError, Result};
use crate::items::{self, Item};
use crate::money::{check_price, days_text, dollars};
use crate::no_buy::{self, Hold};
use crate::notify::{self, Note};
use crate::offers;
use crate::purchases;
use crate::returns;
use crate::rules::{self, Rules};
use crate::split;
use crate::subs::{self, cost, per, year_cents, Every};
use crate::surprise;
use crate::todos;
use crate::uses::{use_cents, used_less};
use crate::wants;
use axum::http::StatusCode;
use common::db::DbPool;
use jiff::{civil::Date, Timestamp};
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

pub const USES: [&str; 4] = ["daily", "weekly", "monthly", "rarely"];
pub const CHECKED: [&str; 3] = ["yes", "no", "didn't check"];

pub const MAX_TITLE_CHARS: usize = 120;
pub const MAX_WHY_CHARS: usize = 500;
pub const MAX_REPLACES_CHARS: usize = 200;
pub const MAX_LINK_CHARS: usize = 2000;
pub const MAX_COMMENT_CHARS: usize = 1000;
pub const MAX_NOTE_CHARS: usize = 500;
/// The furthest out "not now" may park a request (NOD-17).
pub const MAX_PARK_DAYS: i64 = 366;
/// The "not now" choices besides a picked date, in days (NOD-17).
pub const PARK_DAYS: [i32; 3] = [7, 30, 90];

/// The most a member may have open, ask for in a day, and log in a day, and
/// the most comments and entries of any kind that each may add to one request
/// (NOD-72). Nobody shopping gets near them.
pub const MAX_OPEN: i64 = 200;
pub const MAX_ASKS_A_DAY: i64 = 100;
pub const MAX_SMALL_A_DAY: i64 = 200;
pub const MAX_COMMENTS: i64 = 500;
pub const MAX_EVENTS: i64 = 1_000;

/// The fields of a request, as asked or edited (NOD-13).
#[derive(Debug, Deserialize)]
pub struct Draft {
    /// `hidden_title` for a gift, so that a server that doesn't know of them
    /// yet refuses it rather than show it (NOD-94).
    #[serde(alias = "hidden_title")]
    pub title: String,
    pub price_cents: i64,
    /// `month` or `year` for a subscription (NOD-54); once without it.
    #[serde(default)]
    pub every: Option<String>,
    pub category: String,
    #[serde(default)]
    pub link: Option<String>,
    pub why: String,
    #[serde(default)]
    pub replaces: Option<String>,
    #[serde(rename = "use")]
    pub use_freq: String,
    pub checked: String,
    /// The things it's for when there is more than one (NOD-84). Without it
    /// an edit leaves them as they are; an empty list takes them off.
    #[serde(default)]
    pub items: Option<Vec<Item>>,
    /// The last day of a sale or offer on it, `YYYY-MM-DD` (NOD-93). Without
    /// it an edit leaves the day as it is; a blank one takes it off.
    #[serde(default)]
    pub offer_ends: Option<String>,
    /// The day from which the partner sees what it is, `YYYY-MM-DD`, for a
    /// gift to them (NOD-94). One asked again stays one without it.
    #[serde(default)]
    pub hidden_until: Option<String>,
    /// Who approves it if it costs no more than needs approval (NOD-96), which
    /// has to be said then: `auto`, which is right away, or `partner`. What
    /// costs more is the partner's to approve.
    #[serde(default)]
    pub approval: Option<String>,
    /// The percent of it that whoever asks pays when it's for both of them,
    /// who split what it costs (NOD-99): 1 to 99, or 100 for what is theirs
    /// alone. Without it an edit leaves that as it is.
    #[serde(default)]
    pub own_share: Option<i32>,
}

/// Who approves something that needs no approval (NOD-96).
#[derive(Debug, Clone, Copy, PartialEq)]
enum Approval {
    Auto,
    Partner,
}

pub const APPROVALS: [&str; 2] = ["auto", "partner"];

/// A [`Draft`] that passed its checks.
#[derive(Debug, Clone, PartialEq)]
pub struct Clean {
    pub title: String,
    pub price_cents: i64,
    pub every: Option<Every>,
    pub category: String,
    pub link: Option<String>,
    pub why: String,
    pub replaces: Option<String>,
    pub use_freq: String,
    pub checked: String,
    pub items: Vec<Item>,
    pub offer_ends: Option<Date>,
    pub hidden_until: Option<Date>,
    /// The percent of it they pay, when it's split with their partner.
    pub own_share: Option<i32>,
}

impl Clean {
    /// What the rules go by: a year of a subscription (NOD-54).
    fn year_cents(&self) -> i64 {
        year_cents(self.price_cents, self.every)
    }

    /// What a notification calls it to the requester's partner.
    pub fn said(&self) -> &str {
        match self.hidden_until {
            Some(_) => surprise::TO_PARTNER,
            None => &self.title,
        }
    }
}

/// Trimmed text of `min..=max` characters. Line breaks are kept where
/// `lines` allows them; other control characters are refused.
pub fn text(raw: &str, what: &str, min: usize, max: usize, lines: bool) -> Result<String> {
    let s = raw.trim();
    let n = s.chars().count();
    if n < min || n > max {
        return Err(ApiError::invalid(if min == 0 {
            format!("{what} must be at most {max} characters")
        } else {
            format!("{what} must be {min}-{max} characters")
        }));
    }
    if s.chars().any(|c| c.is_control() && !(lines && c == '\n')) {
        return Err(ApiError::invalid(format!(
            "{what} can't hold control characters"
        )));
    }
    Ok(s.to_string())
}

/// Optional text: blank is none.
pub fn optional(raw: Option<&str>, what: &str, max: usize, lines: bool) -> Result<Option<String>> {
    let s = text(raw.unwrap_or(""), what, 0, max, lines)?;
    Ok((!s.is_empty()).then_some(s))
}

pub fn one_of(raw: &str, options: &[&str], what: &str) -> Result<String> {
    let s = raw.trim();
    options
        .iter()
        .find(|o| **o == s)
        .map(|o| o.to_string())
        .ok_or_else(|| ApiError::invalid(format!("{what} must be one of: {}", options.join(", "))))
}

/// An http or https link, kept as text and never fetched (NOD-13).
pub fn check_link(raw: Option<&str>) -> Result<Option<String>> {
    let Some(s) = optional(raw, "link", MAX_LINK_CHARS, false)? else {
        return Ok(None);
    };
    let lower = s.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) || s.contains(' ') {
        return Err(ApiError::invalid(
            "link must be a web address starting with https://",
        ));
    }
    Ok(Some(s))
}

impl Draft {
    fn approval(&self) -> Result<Option<Approval>> {
        let Some(raw) = self.approval.as_deref().filter(|a| !a.trim().is_empty()) else {
            return Ok(None);
        };
        let auto = one_of(raw, &APPROVALS, "approval")? == APPROVALS[0];
        Ok(Some(if auto {
            Approval::Auto
        } else {
            Approval::Partner
        }))
    }

    /// Its checks, but for whether the category is one of theirs, which
    /// [`categories::pick`] knows, and whether its days are near enough, for
    /// [`offers::check`] and [`surprise::day`]. What is asked to think it over
    /// can be left blank if it's `brief`: a gift, or approved right away.
    fn clean(&self, brief: bool) -> Result<Clean> {
        let picked = |raw: &str, options: &[&str], what: &str| {
            if brief && raw.trim().is_empty() {
                return Ok(String::new());
            }
            one_of(raw, options, what)
        };
        Ok(Clean {
            title: text(&self.title, "title", 1, MAX_TITLE_CHARS, false)?,
            price_cents: check_price(self.price_cents, "price")?,
            every: Every::asked(self.every.as_deref())?,
            category: text(
                &self.category,
                "category",
                1,
                categories::MAX_NAME_CHARS,
                false,
            )?,
            link: check_link(self.link.as_deref())?,
            why: text(
                &self.why,
                "why now",
                usize::from(!brief),
                MAX_WHY_CHARS,
                true,
            )?,
            replaces: optional(
                self.replaces.as_deref(),
                "what it replaces",
                MAX_REPLACES_CHARS,
                false,
            )?,
            use_freq: picked(&self.use_freq, &USES, "use")?,
            checked: picked(&self.checked, &CHECKED, "checked")?,
            items: items::clean(self.items.as_deref().unwrap_or_default())?,
            offer_ends: offers::read(self.offer_ends.as_deref())?,
            hidden_until: None,
            own_share: split::read(self.own_share)?,
        })
    }

    /// [`Draft::clean`] for a change to `me`'s request `r`, whose category will
    /// do, and whose items, offer, and split it keeps when it doesn't say. A
    /// gift the partner doesn't know of stays one, until another day if it says
    /// so.
    async fn clean_from(&self, conn: &mut PgConnection, me: &Me, r: &Req) -> Result<Clean> {
        // one whose day came has no answers to what gifts aren't asked, but the
        // partner has them when asked for what was approved without them
        let brief = self.approval()? == Some(Approval::Auto)
            || r.hidden_until.is_some()
            || (r.use_freq.is_empty() && !r.auto_approved);
        let mut d = self.clean(brief)?;
        d.hidden_until = surprise::day(me, self.hidden_until.as_deref())?;
        if d.hidden_until.is_some() && r.hidden_until.is_none() {
            return Err(ApiError::conflict("your partner has seen what it is"));
        }
        d.hidden_until = d.hidden_until.or(r.hidden_until);
        d.category = categories::pick(conn, r.requester_id, &d.category, Some(&r.category)).await?;
        if self.items.is_none() {
            d.items = r.items.clone();
        }
        if self.offer_ends.is_none() {
            d.offer_ends = r.offer_ends;
        }
        if self.own_share.is_none() {
            d.own_share = r.own_share;
        }
        offers::check(d.offer_ends, r.offer_ends, subs::today(me))?;
        surprise::check(me, &d, None)?;
        Ok(d)
    }
}

/// The SQL for who last said yes or no to request `$r`, and whether that was
/// `$1`: not always the partner there is now, as one may have left (NOD-76).
macro_rules! decided_by {
    ($r:literal) => {
        concat!(
            "(SELECT jsonb_build_object('mine', d.member_id = $1, 'name', dm.name)
        FROM request_events d JOIN members dm ON dm.id = d.member_id
        WHERE d.request_id = ",
            $r,
            ".id AND d.kind IN ('approved', 'refused', 'todo') ORDER BY d.id DESC LIMIT 1)"
        )
    };
}
pub(crate) use decided_by;

/// The SQL for which version of request `r` there is now: the last event that
/// changed what is asked for (NOD-17).
macro_rules! version {
    () => {
        "(SELECT max(v.id) FROM request_events v WHERE v.request_id = r.id
        AND v.kind IN ('asked', 'edited', 'sent_back'))"
    };
}
pub(crate) use version;

/// The SQL for when request `r` comes back from "not now": not before the
/// no-buy it was changed in is over, if it was (NOD-74).
macro_rules! parked_until {
    () => {
        "CASE WHEN r.state = 'parked' THEN greatest(r.parked_until, r.decide_after)
            ELSE r.parked_until END"
    };
}
pub(crate) use parked_until;

/// A request's json for `$1`, the viewing member. The gift mark shows only
/// to the requester's partner (NOD-25). `nudge_after` is when the requester
/// may nudge: two days since it began to wait, or since the last nudge
/// (NOD-44). `said` is the latest comment, or note with a decision
/// (NOD-45). `rated` is how the requester rated what else they bought in its
/// category, or null with none rated or once this one ended (NOD-49), and
/// `uses` how many of those they use less often than they expected (NOD-97).
/// `used` is how often they use it a while after buying it, and `use_cents`
/// about what each use has cost.
/// `can_ask_time` is whether the requester may ask for more time to buy it,
/// and `can_give_time` whether their partner may give it (NOD-52). A
/// subscription has its next payment and what was paid so far (NOD-55), and
/// `instead_of` is the one that would end if this is bought. `buyer` is the
/// requester's partner, once they bought it for them (NOD-59). `prior` is how
/// the request it was asked again from ended (NOD-16). `return_by` is the last
/// day to return it, and `return_due` whether keeping it is being asked about
/// (NOD-61). `waits_for_no_buy` is true when it waits for the requester's
/// no-buy to be over, rather than for its own cooling off (NOD-74).
/// `items` is what it's for when that's more than one thing, or null (NOD-84).
/// `unasked` is true of what was bought without asking (NOD-91), and of a
/// subscription they already had (NOD-92), and `auto_approved` of what was
/// approved as it was asked for (NOD-96). `offer_ends` is the last day of the
/// offer on it (NOD-93). `hidden_until` is the day from which the requester's
/// partner sees what a gift is (NOD-94): until then the row says only that it's
/// one, and what it is is laid over that for the requester.
/// `decided_by` is who said yes or no last. `todos` is what had to be done
/// first, or null, and `todo_check` whether the approver checks it (NOD-79).
/// `version` is another one after each edit, for a yes to say what it is to
/// (NOD-17). `own_share` is the percent of it that the requester pays when it's
/// for both, and `sharer` who pays the rest (NOD-99); every amount is of all of
/// it.
pub const REQUEST_JSON: &str = concat!(
    "(jsonb_build_object(
    'id', r.id, 'requester_id', r.requester_id,
    'requester', (SELECT name FROM members WHERE id = r.requester_id),
    'mine', r.requester_id = $1,
    'title', r.title, 'price_cents', r.price_cents, 'every', r.every, 'category', r.category,
    'version', ",
    version!(),
    ",
    'link', r.link, 'why', nullif(r.why, ''), 'replaces', r.replaces,
    'use', nullif(r.use_freq, ''), 'checked', nullif(r.checked_used, ''), 'state', r.state, 'asked_at', r.asked_at,
    'decide_after', r.decide_after, 'approved_cents', r.approved_cents,
    'approval_ends', r.approval_ends, 'parked_until', ",
    parked_until!(),
    ",
    'bought_at', r.bought_at, 'actual_cents', r.actual_cents, 'ended_at', r.ended_at,
    'worth_rating', r.worth_rating, 'worth_note', r.worth_note,
    'worth_dismissed', r.worth_dismissed, 'prior_id', r.prior_id,
    'next_id', (SELECT n.id FROM requests n WHERE n.prior_id = r.id),
    'gift', CASE WHEN r.requester_id <> $1 THEN r.gift END,
    'said', (
        SELECT jsonb_build_object('mine', e.member_id = $1, 'by', m.name,
            'text', coalesce(e.data->>'text', e.data->>'note'))
        FROM request_events e JOIN members m ON m.id = e.member_id
        WHERE e.request_id = r.id AND (e.kind = 'comment'
            OR (e.kind IN ('approved', 'parked', 'refused', 'todo', 'not_done') AND e.data->>'note' IS NOT NULL))
        ORDER BY e.id DESC LIMIT 1),
    'comments', (SELECT count(*) FROM request_events e WHERE e.request_id = r.id AND e.kind = 'comment'),
    'rated', CASE WHEN r.ended_at IS NULL AND r.hidden IS NULL THEN (
        SELECT CASE WHEN count(*) > 0 THEN
            jsonb_build_object('n', count(*), 'avg', round(avg(o.worth_rating), 1)::float8) END
        FROM requests o WHERE o.requester_id = r.requester_id AND o.category = r.category
            AND o.state = 'bought' AND o.worth_rating IS NOT NULL) END,
    'uses', CASE WHEN r.ended_at IS NULL AND r.hidden IS NULL THEN (
        SELECT CASE WHEN count(*) > 0 THEN
            jsonb_build_object('n', count(*), 'less', count(*) FILTER (WHERE ",
    used_less!("o"),
    ")) END
        FROM requests o WHERE o.requester_id = r.requester_id AND o.category = r.category
            AND o.state = 'bought' AND o.used IS NOT NULL) END,
    'time_asked', r.time_asked,
    'can_ask_time', r.requester_id = $1 AND NOT r.time_asked AND NOT r.auto_approved AND (
        (r.state = 'approved' AND r.approval_ends <= now() + interval '2 days')
        OR (r.state = 'expired' AND r.ended_at > now() - interval '7 days'
            AND NOT EXISTS (SELECT 1 FROM requests n WHERE n.prior_id = r.id))),
    'can_give_time', r.requester_id <> $1 AND NOT r.auto_approved AND (r.state = 'approved'
        OR (r.state = 'expired' AND r.ended_at > now() - interval '7 days'
            AND NOT EXISTS (SELECT 1 FROM requests n WHERE n.prior_id = r.id))),
    'nudge_after', CASE WHEN r.requester_id = $1 AND r.state = 'waiting' THEN (
        SELECT max(e.at) + interval '2 days' FROM request_events e
        WHERE e.request_id = r.id AND e.kind IN
            ('asked', 'edited', 'ready', 'back', 'skipped', 'reopened', 'sent_back', 'nudged', 'done')) END)
    || CASE WHEN r.every IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
    'renews_on', r.renews_on, 'renew_cents', r.renew_cents, 'cancelled_at', r.cancelled_at,
    'check_due', r.check_due,
    'can_resume', r.requester_id = $1
        AND coalesce(r.cancelled_at > now() - interval '24 hours', false)
        AND NOT EXISTS (SELECT 1 FROM requests q
            WHERE q.requester_id = r.requester_id AND r.cancelled_at IN (q.bought_at, q.ended_at)),
    'paid_cents', coalesce(r.actual_cents, 0) + (SELECT coalesce(sum(p.cents), 0)::bigint
        FROM renewals p WHERE p.request_id = r.id AND NOT p.voided),
    'renewed', (SELECT jsonb_build_object('at', p.at, 'cents', p.cents) FROM renewals p
        WHERE p.request_id = r.id AND NOT p.voided ORDER BY p.at DESC, p.id DESC LIMIT 1)) END
    || jsonb_build_object('buyer_id', r.buyer_id, 'items', r.items,
    'return_by', r.return_by, 'return_due', r.return_due,
    'unasked', CASE WHEN r.unasked THEN true END, 'offer_ends', r.offer_ends,
    'auto_approved', CASE WHEN r.auto_approved THEN true END,
    'waits_for_no_buy', CASE WHEN r.state = 'cooling' AND r.own_decide_after IS NOT NULL THEN true END,
    'buyer', (SELECT name FROM members WHERE id = r.buyer_id),
    'own_share', r.own_share, 'sharer_id', r.sharer_id,
    'sharer', (SELECT name FROM members WHERE id = r.sharer_id),
    'todos', (SELECT jsonb_agg(jsonb_build_object('id', t.id, 'what', t.what,
        'done', t.done_at IS NOT NULL) ORDER BY t.id) FROM todos t WHERE t.request_id = r.id),
    'todo_check', r.todo_check,
    'used', r.used, 'used_at', r.used_at, 'used_dismissed', r.used_dismissed, 'use_cents', ",
    use_cents!(),
    ",
    'decided_by', ",
    decided_by!("r"),
    ",
    'prior', (SELECT jsonb_build_object('state', p.state, 'ended_at', p.ended_at, 'decided_by', ",
    decided_by!("p"),
    ")
        FROM requests p WHERE p.id = r.prior_id),
    'instead_of', (
        SELECT jsonb_build_object('cents', o.renew_cents, 'every', o.every,
            'own_share', o.own_share) FROM requests o
        WHERE o.id = r.prior_id AND o.state = 'bought' AND o.every IS NOT NULL
            AND o.cancelled_at IS NULL))
    || CASE WHEN r.hidden IS NULL THEN '{}'::jsonb
        WHEN r.requester_id = $1 THEN r.hidden || jsonb_build_object('hidden_until', r.hidden_until)
        ELSE jsonb_build_object('hidden_until', r.hidden_until) END)"
);

/// The states a request ends in (NOD-14).
pub const FINAL_STATES: [&str; 5] = ["bought", "returned", "refused", "withdrawn", "expired"];

/// How long after marking a request bought it can be unmarked (NOD-46).
pub const UNBUY_HOURS: i32 = 24;

/// A locked request row, as an action needs it.
pub struct Req {
    pub id: i64,
    pub requester_id: i64,
    /// Who paid, when it was the requester's partner (NOD-59).
    buyer_id: Option<i64>,
    /// What a notification calls it to the requester's partner, which for a
    /// gift isn't what it is (NOD-94).
    pub title: String,
    /// What it is, for whoever asked.
    name: String,
    /// The day from which the partner sees that.
    pub hidden_until: Option<Date>,
    pub price_cents: i64,
    pub every: Option<Every>,
    /// A subscription still going (NOD-55).
    pub active: bool,
    /// Asked again from an earlier one.
    prior: bool,
    category: String,
    link: Option<String>,
    why: String,
    replaces: Option<String>,
    pub use_freq: String,
    checked: String,
    items: Vec<Item>,
    offer_ends: Option<Date>,
    pub state: String,
    pub approved_cents: Option<i64>,
    pub asked_at: Timestamp,
    worth_rating: Option<i32>,
    /// How often they said they use it (NOD-97).
    pub used: Option<String>,
    has_next: bool,
    /// Whether the approver checks that its to-dos are done (NOD-79).
    pub todo_check: bool,
    /// Recorded without asking for it (NOD-91, NOD-92).
    pub unasked: bool,
    /// Approved as it was asked for, at a price that needs no approval
    /// (NOD-96).
    pub auto_approved: bool,
    /// The percent of it that the requester pays when it's split with who is
    /// their partner now (NOD-99).
    pub own_share: Option<i32>,
}

impl Req {
    fn clean(&self) -> Clean {
        Clean {
            title: self.name.clone(),
            price_cents: self.price_cents,
            every: self.every,
            category: self.category.clone(),
            link: self.link.clone(),
            why: self.why.clone(),
            replaces: self.replaces.clone(),
            use_freq: self.use_freq.clone(),
            checked: self.checked.clone(),
            items: self.items.clone(),
            offer_ends: self.offer_ends,
            hidden_until: self.hidden_until,
            own_share: self.own_share,
        }
    }

    /// What a notification calls it to the requester.
    pub fn own_title(&self) -> &str {
        match self.hidden_until {
            Some(_) => surprise::TO_OWNER,
            None => &self.title,
        }
    }

    pub fn is(&self, states: &[&str]) -> bool {
        states.contains(&self.state.as_str())
    }

    /// What the requester does with it once it's approved.
    pub fn verb(&self) -> &'static str {
        if self.every.is_some() {
            "start"
        } else {
            "buy"
        }
    }

    /// `me`'s partner, if they hear what `me` does with it: not of what they
    /// weren't asked to approve (NOD-96), as with a small buy.
    pub fn told<'a>(&self, me: &'a Me) -> Option<&'a Member> {
        let quiet = self.auto_approved && self.requester_id == me.id();
        me.partner.as_ref().filter(|_| !quiet)
    }

    /// Whether `cents`, what it or one payment of it costs, is more than it may
    /// be bought for: over what the partner approved by more than the price
    /// slack (NOD-18). What was approved without them can cost whatever needs
    /// no approval, or what it was asked for at (NOD-96).
    pub fn costs_too_much(&self, rules: &Rules, cents: i64) -> bool {
        let approved = self.approved_cents.unwrap_or(self.price_cents);
        if self.auto_approved {
            cents > approved && year_cents(cents, self.every) > rules.ask_over_cents
        } else {
            !rules.within_slack(approved, cents)
        }
    }
}

/// Lock request `id` of `me`'s household for an action.
pub async fn lock(conn: &mut PgConnection, me: &Me, id: i64) -> Result<Req> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT r.*, EXISTS (SELECT 1 FROM requests n WHERE n.prior_id = r.id) AS has_next,
             {} AS active
         FROM requests r WHERE r.id = $1 AND r.household_id = $2 FOR UPDATE OF r",
        subs::ACTIVE
    )))
    .bind(id)
    .bind(me.household())
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| ApiError::not_found("request"))?;
    let day = |column: &str| {
        row.get::<Option<jiff_sqlx::Date>, _>(column)
            .map(|d| d.to_jiff())
    };
    let sharer: Option<i64> = row.get("sharer_id");
    let partner = me.partner.as_ref().map(|p| p.id);
    let shown = Clean {
        title: row.get("title"),
        price_cents: row.get("price_cents"),
        every: row
            .get::<Option<String>, _>("every")
            .map(|e| Every::stored(&e)),
        category: row.get("category"),
        link: row.get("link"),
        why: row.get("why"),
        replaces: row.get("replaces"),
        use_freq: row.get("use_freq"),
        checked: row.get("checked_used"),
        items: items::from_stored(row.get("items"))?,
        offer_ends: day("offer_ends"),
        hidden_until: day("hidden_until"),
        own_share: row
            .get::<Option<i32>, _>("own_share")
            .filter(|_| sharer == Some(me.id()) || (sharer.is_some() && sharer == partner)),
    };
    let d = surprise::whole(shown, row.get("hidden"))?;
    Ok(Req {
        id: row.get("id"),
        requester_id: row.get("requester_id"),
        buyer_id: row.get("buyer_id"),
        title: d.said().to_string(),
        name: d.title,
        hidden_until: d.hidden_until,
        price_cents: d.price_cents,
        every: d.every,
        active: row.get("active"),
        prior: row.get::<Option<i64>, _>("prior_id").is_some(),
        category: d.category,
        link: d.link,
        why: d.why,
        replaces: d.replaces,
        use_freq: d.use_freq,
        checked: d.checked,
        items: d.items,
        offer_ends: d.offer_ends,
        state: row.get("state"),
        approved_cents: row.get("approved_cents"),
        asked_at: row.get::<jiff_sqlx::Timestamp, _>("asked_at").to_jiff(),
        worth_rating: row.get("worth_rating"),
        used: row.get("used"),
        has_next: row.get("has_next"),
        todo_check: row.get("todo_check"),
        unasked: row.get("unasked"),
        auto_approved: row.get("auto_approved"),
        own_share: d.own_share,
    })
}

fn state_words(state: &str) -> &'static str {
    match state {
        "cooling" => "still sleeping on it",
        "waiting" => "waiting for a decision",
        "todo" => "waiting for something to be done first",
        "parked" => "parked for later",
        "approved" => "approved",
        "bought" => "bought",
        "returned" => "returned",
        "refused" => "refused",
        "withdrawn" => "withdrawn",
        "expired" => "expired",
        _ => "in another state",
    }
}

/// `409` for an action the request's state doesn't allow.
pub fn not_now(r: &Req) -> ApiError {
    ApiError::conflict(format!("this request is {}", state_words(&r.state)))
}

pub fn own_only(r: &Req, me: &Me) -> Result<()> {
    if r.requester_id != me.id() {
        return Err(ApiError::forbidden("only the person who asked can do that"));
    }
    Ok(())
}

pub fn partner_only(r: &Req, me: &Me) -> Result<()> {
    if r.requester_id == me.id() {
        return Err(ApiError::forbidden(
            "only your partner can decide on your requests",
        ));
    }
    Ok(())
}

/// Undoing or returning a purchase is up to whoever paid for it (NOD-46).
pub fn buyer_only(r: &Req, me: &Me) -> Result<()> {
    if r.is(&["bought"]) && r.buyer_id.unwrap_or(r.requester_id) != me.id() {
        return Err(ApiError::forbidden(
            "only the person who bought it can do that",
        ));
    }
    Ok(())
}

/// Whether `d` is approved right away, which whoever asks for it picks if it
/// costs no more than needs approval (NOD-96): `400 small` if they don't say, and
/// `400 over` for what their partner has to approve. What the partner pays a
/// part of is theirs to approve whatever it costs (NOD-99).
fn approved_at_once(d: &Clean, rules: &Rules, approval: Option<Approval>) -> Result<bool> {
    if d.own_share.is_some() {
        if approval == Some(Approval::Auto) {
            return Err(ApiError::invalid(
                "your partner pays a part of it, so they have to approve it",
            ));
        }
        return Ok(false);
    }
    let over = dollars(rules.ask_over_cents);
    let refuse = |code, message| Err(ApiError::new(StatusCode::BAD_REQUEST, code, message));
    match (d.year_cents() <= rules.ask_over_cents, approval) {
        (true, None) => {
            // what is logged can be seen (NOD-94)
            let log = match d.hidden_until {
                Some(_) => "",
                None => ", or log it as a small buy once it's bought",
            };
            refuse("small", format!("{over} or under needs no approval: have it approved right away or ask your partner all the same{log}"))
        }
        (false, Some(Approval::Auto)) => refuse(
            "over",
            format!("over {over}, so your partner has to approve it"),
        ),
        (_, approval) => Ok(approval == Some(Approval::Auto)),
    }
}

/// What tells `me` that their agent acted on what their partner asked for, in
/// case it misread them or was tricked into it (NOD-67). The app and the
/// partner chose the names in it, so those are in quotes under a title that is
/// all nod's.
fn agent_note(
    me: &Me,
    request: i64,
    title: &str,
    every: Option<Every>,
    kind: &str,
    data: &Value,
) -> Option<Note<'static>> {
    let agent = me.agent.as_deref()?;
    let did = match kind {
        "approved" => "An agent said yes for you",
        "parked" => "An agent said not now for you",
        "refused" => "An agent said no for you",
        "todo" => "An agent said yes for you, once something is done",
        "not_done" => "An agent said for you that something isn't done yet",
        "reopened" => "An agent took back your answer",
        "skipped" => "An agent skipped a wait for you",
        "give_time" => "An agent gave your partner more time",
        "bought_for" => "An agent marked something as bought by you",
        _ => return None,
    };
    // the most that was approved, or what was paid
    let price = ["amount_cents", "actual_cents"]
        .iter()
        .find_map(|k| data[*k].as_i64())
        .map(|cents| format!(" for {}", cost(cents, every)))
        .unwrap_or_default();
    Some(Note {
        member: me.id(),
        kind: "agent",
        request: Some(request),
        title: did.to_string(),
        body: format!(
            "\"{title}\"{price}, through \"{agent}\". If that isn't what you wanted, tap to change it."
        ),
    })
}

/// `409 full` for one more of what there is already the most of (NOD-72).
pub fn full(message: &str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "full", message)
}

/// Add to a request's history: what `by` did, and with which agent if one
/// did it for them (NOD-67), or what the sweep did without `by`.
pub async fn event(
    conn: &mut PgConnection,
    request: i64,
    by: Option<&Me>,
    kind: &str,
    data: Value,
) -> Result<()> {
    if let Some(me) = by {
        // each has their own, so neither can use up the other's
        let (all, comments): (i64, i64) = sqlx::query_as(
            "SELECT count(*), count(*) FILTER (WHERE kind = 'comment')
             FROM request_events WHERE request_id = $1 AND member_id = $2",
        )
        .bind(request)
        .bind(me.id())
        .fetch_one(&mut *conn)
        .await?;
        if kind == "comment" && comments >= MAX_COMMENTS {
            return Err(full(
                "there's no room for more comments from you on this one",
            ));
        }
        if all >= MAX_EVENTS {
            return Err(full(
                "you've changed this one too many times to change it again",
            ));
        }
    }
    let agent = by.and_then(|me| me.agent.as_deref());
    event_as(conn, request, by.map(Me::id), agent, kind, &data).await?;
    let row =
        sqlx::query("UPDATE requests SET updated = now() WHERE id = $1 RETURNING title, every")
            .bind(request)
            .fetch_one(&mut *conn)
            .await?;
    let every: Option<String> = row.get("every");
    let every = every.as_deref().map(Every::stored);
    if let Some(note) =
        by.and_then(|me| agent_note(me, request, row.get("title"), every, kind, &data))
    {
        notify::add(conn, note).await?;
    }
    Ok(())
}

/// The row [`event`] adds, for one that comes of something else: it is always
/// recorded, and told to nobody.
pub async fn event_as(
    conn: &mut PgConnection,
    request: i64,
    member: Option<i64>,
    agent: Option<&str>,
    kind: &str,
    data: &Value,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO request_events (request_id, member_id, kind, data, agent)
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(request)
    .bind(member)
    .bind(kind)
    .bind(data)
    .bind(agent)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// What tells `to` that a request of `requester` can be decided on
/// (NOD-27).
pub fn waiting_note(
    to: i64,
    requester: &str,
    request: i64,
    title: &str,
    body: String,
) -> Note<'static> {
    Note {
        member: to,
        kind: "waiting",
        request: Some(request),
        title: format!("{requester} asked for {title}"),
        body,
    }
}

/// `409 full` for one who asked for, or recorded, as much since yesterday as
/// one may (NOD-72).
pub async fn room_today(conn: &mut PgConnection, me: &Me) -> Result<()> {
    let today: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM requests
         WHERE requester_id = $1 AND asked_at > now() - interval '1 day'",
    )
    .bind(me.id())
    .fetch_one(&mut *conn)
    .await?;
    if today >= MAX_ASKS_A_DAY {
        return Err(full(
            "you've asked for a lot since yesterday; try again tomorrow",
        ));
    }
    Ok(())
}

/// The id of who pays the rest of `d`, which `me` asks for.
fn sharer(me: &Me, d: &Clean) -> Option<i64> {
    d.own_share.and(me.partner.as_ref()).map(|p| p.id)
}

/// Insert a request from `me` with the cooling off that `rules` have for it, or
/// until the no-buy that holds it is over (NOD-74), returning its id. One
/// that is approved `at_once` has neither (NOD-96). A gift mark on `prior`
/// carries over (NOD-25).
async fn insert(
    conn: &mut PgConnection,
    me: &Me,
    d: &Clean,
    rules: &Rules,
    hold: Option<Hold>,
    at_once: bool,
    prior: Option<i64>,
) -> Result<i64> {
    let (wait_hours, hold) = if at_once {
        (0, None)
    } else {
        (rules.wait_hours(d.year_cents()), hold)
    };
    let open: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM requests
         WHERE requester_id = $1 AND state IN ('cooling', 'waiting', 'todo', 'parked', 'approved')",
    )
    .bind(me.id())
    .fetch_one(&mut *conn)
    .await?;
    if open >= MAX_OPEN {
        return Err(full(
            "you have too many open requests; withdraw some you don't need",
        ));
    }
    room_today(conn, me).await?;
    let (shown, hidden) = surprise::split(d);
    let told = match d.hidden_until {
        Some(until) => surprise::near(me, until)?,
        None => false,
    };
    // whether a gift was worth it, or is used, isn't for who gave it to say
    let row = sqlx::query(
        "INSERT INTO requests (household_id, requester_id, title, price_cents, category, link,
             why, replaces, use_freq, checked_used, state, decide_after, own_decide_after,
             prior_id, every, items, offer_ends, hidden, hidden_until, hidden_told,
             worth_dismissed, worth_notified, used_dismissed, used_notified, auto_approved, gift,
             own_share, sharer_id)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             CASE WHEN greatest(w.own, $14) > now() THEN 'cooling' ELSE 'waiting' END,
             greatest(w.own, $14), CASE WHEN $14 > w.own THEN w.own END, $12, $13, $15, $16,
             $17, $18, $19, $17 IS NOT NULL, $17 IS NOT NULL, $17 IS NOT NULL, $17 IS NOT NULL, $20,
             coalesce((SELECT p.gift FROM requests p WHERE p.id = $12), false), $21, $22
         FROM (SELECT now() + make_interval(hours => $11) AS own) w
         RETURNING id, state, own_decide_after IS NOT NULL AS held",
    )
    .bind(me.household())
    .bind(me.id())
    .bind(&shown.title)
    .bind(d.price_cents)
    .bind(&shown.category)
    .bind(&shown.link)
    .bind(&shown.why)
    .bind(&shown.replaces)
    .bind(&shown.use_freq)
    .bind(&shown.checked)
    .bind(wait_hours)
    .bind(prior)
    .bind(d.every.map(Every::as_str))
    .bind(hold.as_ref().map(|h| h.until.to_sqlx()))
    .bind(items::stored(&shown.items))
    .bind(d.offer_ends.map(|d| d.to_sqlx()))
    .bind(hidden)
    .bind(d.hidden_until.map(|d| d.to_sqlx()))
    .bind(told)
    .bind(at_once)
    .bind(d.own_share)
    .bind(sharer(me, d))
    .fetch_one(&mut *conn)
    .await
    .map_err(|e| match e {
        sqlx::Error::Database(e) if e.is_unique_violation() => {
            ApiError::conflict("that request was already asked again")
        }
        e => e.into(),
    })?;
    let id: i64 = row.get("id");
    let held = row.get("held");
    event(
        conn,
        id,
        Some(me),
        "asked",
        json!({ "price_cents": d.price_cents, "every": d.every, "wait_hours": wait_hours,
                "no_buy_until": hold.filter(|_| held).map(|h| h.last_on), "again_from": prior,
                "hidden_until": d.hidden_until, "own_share": d.own_share }),
    )
    .await?;
    if at_once {
        let r = lock(conn, me, id).await?;
        let (days, _) = approve(conn, me, &r, d.price_cents).await?;
        let data = json!({ "amount_cents": d.price_cents, "days": days,
                           "ask_over_cents": rules.ask_over_cents });
        event(conn, id, Some(me), "auto_approved", data).await?;
    } else if row.get::<String, _>("state") == "waiting" {
        let partner = me.partner()?;
        let price = split::cost(d.price_cents, d.every, d.own_share);
        let body = offers::with_end(conn, id, &me.time_zone(), price).await?;
        let note = waiting_note(partner.id, &me.member.name, id, d.said(), body);
        notify::add(conn, note).await?;
    }
    Ok(id)
}

/// Minutes in which the very same ask is the same one, sent again by a phone
/// that never heard the first was saved.
pub const SAME_ASK_MINUTES: i32 = 5;

/// The open request `me` just made with exactly `d`'s answers, if any, approved
/// `at_once` or not.
async fn just_asked(
    conn: &mut PgConnection,
    me: &Me,
    d: &Clean,
    at_once: bool,
) -> Result<Option<i64>> {
    let (shown, hidden) = surprise::split(d);
    Ok(sqlx::query_scalar(
        "SELECT id FROM requests
         WHERE requester_id = $1 AND prior_id IS NULL AND auto_approved = $16
             AND (state IN ('cooling', 'waiting') OR (auto_approved AND state = 'approved'))
             AND asked_at > now() - make_interval(mins => $2)
             AND title = $3 AND price_cents = $4 AND category = $5
             AND link IS NOT DISTINCT FROM $6 AND why = $7
             AND replaces IS NOT DISTINCT FROM $8 AND use_freq = $9 AND checked_used = $10
             AND every IS NOT DISTINCT FROM $11 AND items IS NOT DISTINCT FROM $12
             AND offer_ends IS NOT DISTINCT FROM $13
             AND hidden IS NOT DISTINCT FROM $14 AND hidden_until IS NOT DISTINCT FROM $15
             AND own_share IS NOT DISTINCT FROM $17
         ORDER BY id DESC LIMIT 1",
    )
    .bind(me.id())
    .bind(SAME_ASK_MINUTES)
    .bind(&shown.title)
    .bind(d.price_cents)
    .bind(&shown.category)
    .bind(&shown.link)
    .bind(&shown.why)
    .bind(&shown.replaces)
    .bind(&shown.use_freq)
    .bind(&shown.checked)
    .bind(d.every.map(Every::as_str))
    .bind(items::stored(&shown.items))
    .bind(d.offer_ends.map(|d| d.to_sqlx()))
    .bind(hidden)
    .bind(d.hidden_until.map(|d| d.to_sqlx()))
    .bind(at_once)
    .bind(d.own_share)
    .fetch_optional(&mut *conn)
    .await?)
}

/// Ask for something (NOD-13, NOD-14), which takes `want` off the list of
/// what they want if it was asked for from there (NOD-65). Returns the new
/// request's id, or that of the same one asked moments ago.
pub async fn create(db: &DbPool, me: &Me, draft: &Draft, want: Option<i64>) -> Result<i64> {
    me.partner()?;
    let approval = draft.approval()?;
    let auto = approval == Some(Approval::Auto);
    let hidden_until = surprise::day(me, draft.hidden_until.as_deref())?;
    let mut d = draft.clean(hidden_until.is_some() || auto)?;
    d.hidden_until = hidden_until;
    surprise::check(me, &d, want)?;
    offers::check(d.offer_ends, None, subs::today(me))?;
    let mut tx = db.begin().await?;
    accounts::both_stay(&mut tx, me).await?;
    // one at a time, so a second try waits to see the first
    accounts::take_turn(&mut tx, me).await?;
    d.category = categories::pick(&mut tx, me.id(), &d.category, None).await?;
    if let Some(id) = just_asked(&mut tx, me, &d, auto).await? {
        return Ok(id);
    }
    let rules = rules::load(&mut tx, me.id()).await?;
    let at_once = approved_at_once(&d, &rules, approval)?;
    let hold = no_buy::hold(&mut tx, me).await?;
    let id = insert(&mut tx, me, &d, &rules, hold, at_once, None).await?;
    if let Some(want) = want {
        // already got as a gift, which the partner sees on the request too
        // (NOD-25)
        if wants::take(&mut tx, me, want).await? {
            sqlx::query("UPDATE requests SET gift = true WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(id)
}

/// The fields that differ between `old` and `new`, for the history. Of a gift
/// that the partner doesn't know of, it says only that something else did.
fn diff(old: &Clean, new: &Clean) -> Vec<Value> {
    let mut out = vec![];
    let mut field = |name: &str, a: Value, b: Value| {
        if a != b {
            out.push(json!({ "field": name, "from": a, "to": b }));
        }
    };
    field("title", json!(old.title), json!(new.title));
    field(
        "price_cents",
        json!(old.price_cents),
        json!(new.price_cents),
    );
    field("every", json!(old.every), json!(new.every));
    field("category", json!(old.category), json!(new.category));
    field("link", json!(old.link), json!(new.link));
    field("why", json!(old.why), json!(new.why));
    field("replaces", json!(old.replaces), json!(new.replaces));
    field("use", json!(old.use_freq), json!(new.use_freq));
    field("checked", json!(old.checked), json!(new.checked));
    field("offer_ends", json!(old.offer_ends), json!(new.offer_ends));
    field("own_share", json!(old.own_share), json!(new.own_share));
    if old.items != new.items {
        // the request has what they are now
        out.push(json!({ "field": "items", "from": items::were(&old.items) }));
    }
    if new.hidden_until.is_some() {
        let all = out.len();
        out.retain(|c| c["field"] == "price_cents" || c["field"] == "offer_ends");
        if out.len() < all {
            out.push(json!({ "field": "gift" }));
        }
    }
    out
}

/// Edit a request that has no yes or no yet (NOD-15). A new price, or how
/// often it's paid (NOD-54), sets the wait again from when it was asked,
/// under the current rules, or until the no-buy it was asked in is over
/// (NOD-74). Any other edit leaves the wait alone, so rules changed since
/// (NOD-12) or a wait already skipped don't put it back to sleep. One parked
/// stays so, for at least the new wait or that no-buy. A yes that waits for to-dos was to
/// what it was, so it goes back to be decided (NOD-79).
pub async fn edit(db: &DbPool, me: &Me, id: i64, draft: &Draft) -> Result<()> {
    let mut tx = db.begin().await?;
    if split::read(draft.own_share)?.is_some() {
        accounts::both_stay(&mut tx, me).await?;
    }
    let hold = no_buy::hold(&mut tx, me).await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    if !r.is(&["cooling", "waiting", "todo", "parked"]) {
        return Err(not_now(&r));
    }
    if draft.approval()?.is_some() {
        return Err(ApiError::invalid(
            "who approves it can't be changed in an edit; withdraw it and ask again",
        ));
    }
    let d = draft.clean_from(&mut tx, me, &r).await?;
    if d.hidden_until != r.hidden_until {
        return Err(ApiError::invalid(
            "the day your partner sees what it is can't be changed in an edit",
        ));
    }
    let changes = diff(&r.clean(), &d);
    if changes.is_empty() {
        return Ok(());
    }
    // hours from asking to the end of the wait, when the price sets it again
    let wait = if d.price_cents == r.price_cents && d.every == r.every {
        None
    } else {
        // one that needs no approval now was asked for, so the partner decides
        let rules = rules::load(&mut tx, me.id()).await?;
        Some(rules.wait_hours(d.year_cents()))
    };
    let hold = hold.filter(|h| r.asked_at >= h.from);
    let (shown, hidden) = surprise::split(&d);
    let state: String = sqlx::query_scalar(
        "UPDATE requests SET title = $2, price_cents = $3, category = $4, link = $5, why = $6,
             replaces = $7, use_freq = $8, checked_used = $9, every = $11, items = $13,
             offer_ends = $14, hidden = $15, own_share = $16, sharer_id = $17,
             offer_told = offer_told AND offer_ends IS NOT DISTINCT FROM $14,
             decide_after = CASE WHEN $10::int IS NULL THEN decide_after
                 ELSE greatest(w.own, $12) END,
             own_decide_after = CASE WHEN $10::int IS NULL THEN own_decide_after
                 WHEN $12 > w.own THEN w.own END,
             parked_until = CASE WHEN state = 'parked' AND $10::int IS NOT NULL
                 THEN greatest(parked_until, w.own) ELSE parked_until END,
             state = CASE WHEN state = 'parked' THEN state
                 WHEN $10::int IS NULL AND state <> 'todo' THEN state
                 WHEN CASE WHEN $10::int IS NULL THEN decide_after
                     ELSE greatest(w.own, $12) END > now() THEN 'cooling'
                 ELSE 'waiting' END
         FROM (SELECT asked_at + make_interval(hours => $10::int) AS own
               FROM requests WHERE id = $1) w
         WHERE id = $1 RETURNING state",
    )
    .bind(id)
    .bind(&shown.title)
    .bind(d.price_cents)
    .bind(&shown.category)
    .bind(&shown.link)
    .bind(&shown.why)
    .bind(&shown.replaces)
    .bind(&shown.use_freq)
    .bind(&shown.checked)
    .bind(wait)
    .bind(d.every.map(Every::as_str))
    .bind(hold.map(|h| h.until.to_sqlx()))
    .bind(items::stored(&shown.items))
    .bind(d.offer_ends.map(|d| d.to_sqlx()))
    .bind(hidden)
    .bind(d.own_share)
    .bind(sharer(me, &d))
    .fetch_one(&mut *tx)
    .await?;
    if r.is(&["todo"]) {
        todos::settle(&mut tx, id).await?;
    }
    event(
        &mut tx,
        id,
        Some(me),
        "edited",
        json!({ "changes": changes, "state": state, "was": r.state }),
    )
    .await?;
    // it waits all the same for whoever joins after a partner left (NOD-76)
    if let Some(partner) = &me.partner {
        let price = split::cost(d.price_cents, d.every, d.own_share);
        let name = &me.member.name;
        let tz = me.time_zone();
        let note = match (r.state.as_str(), state.as_str()) {
            ("cooling", "waiting") => {
                let body = offers::with_end(&mut tx, id, &tz, price).await?;
                Some(waiting_note(partner.id, name, id, d.said(), body))
            }
            ("todo", now) => Some(Note {
                member: partner.id,
                // one to decide on has buttons to (NOD-43)
                kind: if now == "waiting" { now } else { "edited" },
                request: Some(id),
                title: format!("{name} changed {}", d.said()),
                body: if now == "waiting" {
                    let body = format!("{price}. Your yes was to what it was, so decide again.");
                    offers::with_end(&mut tx, id, &tz, body).await?
                } else {
                    format!("{price}. Your yes was to what it was. It waits before you decide.")
                },
            }),
            _ => None,
        };
        if let Some(note) = note {
            notify::add(&mut tx, note).await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

/// Take a request back, from any state before bought (NOD-15).
pub async fn withdraw(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    if !r.is(&["cooling", "waiting", "todo", "parked", "approved"]) {
        return Err(not_now(&r));
    }
    sqlx::query("UPDATE requests SET state = 'withdrawn', ended_at = now() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    event(&mut tx, id, Some(me), "withdrawn", json!({})).await?;
    tx.commit().await?;
    Ok(())
}

/// A decision on a partner's request (NOD-17).
#[derive(Debug, Deserialize)]
pub struct Decision {
    /// `yes`, `up_to`, `todo`, `later`, or `no`.
    pub decision: String,
    /// For `up_to`: the most that is approved.
    #[serde(default)]
    pub amount_cents: Option<i64>,
    /// For `later`: 7, 30, or 90 days.
    #[serde(default)]
    pub days: Option<i32>,
    /// For `later`: a date (`YYYY-MM-DD`) instead of `days`.
    #[serde(default)]
    pub until: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    /// For `yes`, `up_to`, and `todo`: the price the approver was looking at.
    /// Saying yes to a price edited since is refused (`409 changed`).
    #[serde(default)]
    pub price_cents: Option<i64>,
    /// With `price_cents`: how often the approver saw it's paid, `month` or
    /// `year`, and once without it (NOD-54).
    #[serde(default)]
    pub every: Option<String>,
    /// For `yes`, `up_to`, and `todo`: the `version` the approver was looking
    /// at. One edited since, in any way, is refused like another price.
    #[serde(default)]
    pub version: Option<i64>,
    /// For `todo`: what the requester has to do first (NOD-79).
    #[serde(default)]
    pub todos: Vec<String>,
    /// For `todo`: whether the approver checks it, rather than it getting
    /// their yes once all is marked done. They do without it.
    #[serde(default)]
    pub check: Option<bool>,
    /// For `yes` and `up_to`: it is one even though some of what they asked
    /// for isn't done, which is refused otherwise (`409 changed`).
    #[serde(default)]
    pub anyway: bool,
}

impl Decision {
    /// Refuse a yes of `me` to a price or a version other than the one `r`, which
    /// is locked, has now (NOD-17). One through an agent, which shows them no page,
    /// has to say the version of what they pay a part of (NOD-69).
    async fn check_seen(&self, conn: &mut PgConnection, me: &Me, r: &Req) -> Result<()> {
        let every = Every::asked(self.every.as_deref())?;
        if self
            .price_cents
            .is_some_and(|p| p != r.price_cents || every != r.every)
        {
            return Err(changed(format!(
                "the price is {} now, look again",
                per(r.price_cents, r.every)
            )));
        }
        if self.version.is_none() && me.agent.is_some() && r.own_share.is_some() {
            return Err(ApiError::invalid(
                "it's split between you, so give its version as well, as it was when the member \
                 heard about it",
            ));
        }
        if self.version.is_some() {
            let now: Option<i64> = sqlx::query_scalar(concat!(
                "SELECT ",
                version!(),
                " FROM requests r WHERE r.id = $1"
            ))
            .bind(r.id)
            .fetch_one(&mut *conn)
            .await?;
            if now != self.version {
                return Err(changed("it was edited since, look again"));
            }
        }
        Ok(())
    }
}

/// `409 changed`: what the approver decided on isn't what it is now.
fn changed(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "changed", message)
}

/// When a "not now" ends: `days` from now, or the start of `until` in the
/// household's time zone, which must be after now and within
/// [`MAX_PARK_DAYS`].
pub fn park_until(
    days: Option<i32>,
    until: Option<&str>,
    tz: &jiff::tz::TimeZone,
    now: jiff::Timestamp,
) -> Result<jiff::Timestamp> {
    let at = match (days, until) {
        (Some(d), None) if PARK_DAYS.contains(&d) => {
            now + jiff::SignedDuration::from_hours(24 * i64::from(d))
        }
        (None, Some(date)) => {
            let date: jiff::civil::Date = date
                .trim()
                .parse()
                .map_err(|_| ApiError::invalid("until must be a date like 2027-01-31"))?;
            date.to_zoned_datetime(tz.clone())?.timestamp()
        }
        _ => {
            return Err(ApiError::invalid(
                "not now needs days (7, 30, or 90) or a date",
            ))
        }
    };
    if at <= now || at > now + jiff::SignedDuration::from_hours(24 * MAX_PARK_DAYS) {
        return Err(ApiError::invalid(
            "pick a date after today and within a year",
        ));
    }
    Ok(at)
}

/// A day for people, in the household's time zone: `Jan 16`.
pub fn day_text(at: jiff::Timestamp, tz: &jiff::tz::TimeZone) -> String {
    at.to_zoned_datetime(tz.clone())
        .strftime("%b %-d")
        .to_string()
}

/// Approve `r` for `amount`, for as long as the requester's rule says or
/// their no-buy makes it (NOD-19, NOD-74). Returns the days of the rule, and
/// how long that is for people: `14 days`, or `Until Jan 16`.
pub async fn approve(
    conn: &mut PgConnection,
    me: &Me,
    r: &Req,
    amount: i64,
) -> Result<(i32, String)> {
    let days = rules::load(conn, r.requester_id).await?.approval_days;
    sqlx::query(
        "UPDATE requests SET state = 'approved', approved_cents = $2, time_asked = false,
             approval_ends = now() + make_interval(days => $3), own_approval_ends = NULL,
             ending_notified = make_interval(days => $3) <= make_interval(hours => $4)
         WHERE id = $1",
    )
    .bind(r.id)
    .bind(amount)
    .bind(days)
    // one this short would be "ending soon" as soon as it is given
    .bind(crate::sweep::ENDING_NOTICE_HOURS)
    .execute(&mut *conn)
    .await?;
    let tz = me.time_zone();
    let time = match no_buy::stretch(conn, r.requester_id, &tz, Some(r.id)).await? {
        Some(ends) => format!("Until {}", day_text(ends, &tz)),
        None => days_text(days),
    };
    Ok((days, time))
}

/// A notification's body with the note that came with it.
pub fn with_note(body: String, note: Option<&str>) -> String {
    match note {
        Some(note) if body.is_empty() => note.to_string(),
        Some(note) => format!("{body} {note}"),
        None => body,
    }
}

pub async fn decide(db: &DbPool, me: &Me, id: i64, d: &Decision) -> Result<()> {
    let note = optional(d.note.as_deref(), "note", MAX_NOTE_CHARS, true)?;
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    partner_only(&r, me)?;
    let (kind, title, body) = match d.decision.as_str() {
        "yes" | "up_to" => {
            if !r.is(&["waiting", "todo"]) {
                return Err(not_now(&r));
            }
            d.check_seen(&mut tx, me, &r).await?;
            if r.is(&["todo"]) && !d.anyway {
                return Err(changed("not all of it is done, look again"));
            }
            let amount = if d.decision == "up_to" {
                check_price(
                    d.amount_cents
                        .ok_or_else(|| ApiError::invalid("yes, up to needs an amount"))?,
                    "amount",
                )?
            } else {
                r.price_cents
            };
            let (days, time) = approve(&mut tx, me, &r, amount).await?;
            let mut data = json!({ "amount_cents": amount, "up_to": d.decision == "up_to",
                                   "days": days, "note": note });
            if r.is(&["todo"]) {
                data["anyway"] = json!(true);
            }
            event(&mut tx, id, Some(me), "approved", data).await?;
            let yes = if d.decision == "up_to" {
                format!("yes, up to {},", per(amount, r.every))
            } else {
                "yes".to_string()
            };
            (
                "approved",
                format!("{} said {yes} to {}", me.member.name, r.own_title()),
                format!("{time} to {} it.", r.verb()),
            )
        }
        "todo" => {
            if !r.is(&["waiting", "todo"]) {
                return Err(not_now(&r));
            }
            d.check_seen(&mut tx, me, &r).await?;
            let check = d.check.unwrap_or(true);
            let Some(list) = todos::set(&mut tx, &r, &d.todos, check).await? else {
                return Ok(());
            };
            let changed = r.is(&["todo"]);
            event(
                &mut tx,
                id,
                Some(me),
                "todo",
                json!({ "items": list, "check": check, "amount_cents": r.price_cents,
                        "changed": changed, "note": note }),
            )
            .await?;
            let these = if list.len() == 1 {
                "this is done"
            } else {
                "these are done"
            };
            let then = if check {
                format!("Then {} checks.", me.member.name)
            } else {
                "Then it's approved.".to_string()
            };
            (
                "todo",
                if changed {
                    format!(
                        "{} changed what to do before {}",
                        me.member.name,
                        r.own_title()
                    )
                } else {
                    format!(
                        "{} says yes to {} once {these}",
                        me.member.name,
                        r.own_title()
                    )
                },
                format!("{} {then}", todos::sentence(&list)),
            )
        }
        "later" => {
            if !r.is(&["waiting", "todo"]) {
                return Err(not_now(&r));
            }
            let tz = me.time_zone();
            let until = park_until(d.days, d.until.as_deref(), &tz, jiff::Timestamp::now())?;
            sqlx::query("UPDATE requests SET state = 'parked', parked_until = $2 WHERE id = $1")
                .bind(id)
                .bind(jiff_sqlx::Timestamp::from(until))
                .execute(&mut *tx)
                .await?;
            event(
                &mut tx,
                id,
                Some(me),
                "parked",
                json!({ "until": until, "note": note }),
            )
            .await?;
            (
                "parked",
                format!("{} said not now to {}", me.member.name, r.own_title()),
                format!("It comes back {}.", day_text(until, &tz)),
            )
        }
        "no" => {
            if !r.is(&["waiting", "cooling", "todo"]) {
                return Err(not_now(&r));
            }
            sqlx::query("UPDATE requests SET state = 'refused', ended_at = now() WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            event(&mut tx, id, Some(me), "refused", json!({ "note": note })).await?;
            (
                "refused",
                format!("{} said no to {}", me.member.name, r.own_title()),
                String::new(),
            )
        }
        _ => {
            return Err(ApiError::invalid(
                "decision must be yes, up_to, todo, later, or no",
            ))
        }
    };
    if kind != "todo" {
        todos::settle(&mut tx, id).await?;
    }
    // when to have bought it by, or done what it waits for
    let body = if ["approved", "todo"].contains(&kind) {
        offers::with_end(&mut tx, id, &me.time_zone(), body).await?
    } else {
        body
    };
    let body = with_note(body, note.as_deref());
    notify::add(
        &mut tx,
        Note {
            member: r.requester_id,
            kind,
            request: Some(id),
            title,
            body,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Take back a decision (NOD-40): an approval not bought yet, or one with
/// something left to do for it (NOD-79), a "not now", or a no that wasn't
/// asked again goes back to be decided, or to the rest of its cooling off if
/// it was refused during it. The requester is told.
pub async fn reopen(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    partner_only(&r, me)?;
    if !r.is(&["approved", "todo", "parked", "refused"]) {
        return Err(not_now(&r));
    }
    if r.auto_approved {
        return Err(no_yes());
    }
    if r.has_next {
        return Err(ApiError::conflict("that request was already asked again"));
    }
    sqlx::query(
        "UPDATE requests SET
             state = CASE WHEN decide_after > now() THEN 'cooling' ELSE 'waiting' END,
             approved_cents = NULL, approval_ends = NULL, own_approval_ends = NULL,
             ending_notified = false, time_asked = false, parked_until = NULL, ended_at = NULL
         WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    todos::settle(&mut tx, id).await?;
    event(
        &mut tx,
        id,
        Some(me),
        "reopened",
        json!({ "from": r.state }),
    )
    .await?;
    split::end_if_left(&mut tx, id).await?;
    let took_back = || format!("{} took back the yes to {}", me.member.name, r.own_title());
    let (title, body) = match r.state.as_str() {
        "approved" => (took_back(), "Hold off on buying it for now."),
        "todo" => (took_back(), "There's nothing to do for it for now."),
        _ => (
            format!(
                "{} is thinking again about {}",
                me.member.name,
                r.own_title()
            ),
            "",
        ),
    };
    notify::add(
        &mut tx,
        Note {
            member: r.requester_id,
            kind: "reopened",
            request: Some(id),
            title,
            body: body.to_string(),
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Move a partner's cooling request to waiting at once (NOD-17).
pub async fn skip_wait(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    partner_only(&r, me)?;
    if !r.is(&["cooling"]) {
        return Err(not_now(&r));
    }
    sqlx::query(
        "UPDATE requests SET state = 'waiting', decide_after = now(), own_decide_after = NULL
         WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    event(&mut tx, id, Some(me), "skipped", json!({})).await?;
    notify::add(
        &mut tx,
        Note {
            member: r.requester_id,
            kind: "skipped",
            request: Some(id),
            title: format!("{} skipped the wait on {}", me.member.name, r.own_title()),
            body: cost(r.price_cents, r.every),
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// What someone says of a purchase as they mark it bought (NOD-18), which is
/// all optional.
#[derive(Debug, Default, Deserialize)]
pub struct Bought {
    #[serde(default)]
    pub actual_cents: Option<i64>,
    /// The day it was bought, `YYYY-MM-DD`, when that isn't today.
    #[serde(default)]
    pub bought_on: Option<String>,
    /// A subscription's first payment, `YYYY-MM-DD`, when it isn't now
    /// (NOD-55).
    #[serde(default)]
    pub first_on: Option<String>,
    /// The last day to return it, `YYYY-MM-DD` (NOD-61).
    #[serde(default)]
    pub return_by: Option<String>,
}

/// Mark an approved request bought (NOD-18). The actual price defaults to
/// the approved amount and must be within the price slack of it. A
/// subscription starts, with its first payment now or on a day (NOD-55);
/// anything else can have been bought on an earlier day, and have a last day to
/// return it (NOD-61). `ended_at` is when it was marked.
pub async fn bought(db: &DbPool, me: &Me, id: i64, b: &Bought) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    if !r.is(&["approved"]) {
        return Err(not_now(&r));
    }
    let approved = r.approved_cents.unwrap_or(r.price_cents);
    let actual = check_price(b.actual_cents.unwrap_or(approved), "actual price")?;
    let at = purchases::bought_at(me, &r, b.bought_on.as_deref())?;
    let rules = rules::load(&mut tx, me.id()).await?;
    if r.costs_too_much(&rules, actual) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "over_slack",
            if r.auto_approved {
                format!(
                    "{} is over {}, so your partner has to approve it; ask for it at that price",
                    cost(actual, r.every),
                    dollars(rules.ask_over_cents)
                )
            } else {
                format!(
                    "{} is more than {}% over the approved {}; send it back with the new price",
                    dollars(actual),
                    rules.slack_pct,
                    dollars(approved)
                )
            },
        ));
    }
    sqlx::query(
        "UPDATE requests SET state = 'bought', bought_at = $3, ended_at = now(),
             actual_cents = $2
         WHERE id = $1",
    )
    .bind(id)
    .bind(actual)
    .bind(at.to_sqlx())
    .execute(&mut *tx)
    .await?;
    let first = match r.every {
        Some(every) => subs::start(&mut tx, me, &r, every, actual, b.first_on.as_deref()).await?,
        None => None,
    };
    let return_by = returns::start(&mut tx, me, &r, b.return_by.as_deref()).await?;
    subs::replace_earlier(&mut tx, me, id).await?;
    let on = purchases::earlier_day(me, at);
    event(
        &mut tx,
        id,
        Some(me),
        "bought",
        json!({ "actual_cents": actual, "every": r.every, "on": on, "first_on": first,
            "return_by": return_by }),
    )
    .await?;
    if let Some(partner) = r.told(me) {
        let price = split::cost(actual, r.every, r.own_share);
        let mut body = if actual == approved {
            price
        } else {
            format!("{price}, approved at {}.", dollars(approved))
        };
        if let Some(day) = first {
            let end = if body.ends_with('.') { "" } else { "." };
            body = format!(
                "{body}{end} The first payment is {}.",
                day.strftime("%b %-d")
            );
        }
        notify::add(
            &mut tx,
            Note {
                member: partner.id,
                kind: "bought",
                request: Some(id),
                title: format!(
                    "{} {} {}",
                    me.member.name,
                    if r.every.is_some() {
                        "started"
                    } else {
                        "bought"
                    },
                    r.title
                ),
                body,
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Buy a partner's open request for them (NOD-59). It is `me` who paid, so
/// it counts toward `me`'s allowance and purchase limit, and the price slack
/// of the requester's rules doesn't apply.
pub async fn buy_for(
    db: &DbPool,
    me: &Me,
    id: i64,
    actual_cents: Option<i64>,
    bought_on: Option<&str>,
) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    if r.requester_id == me.id() {
        return Err(ApiError::forbidden(
            "only your partner can buy your request for you",
        ));
    }
    if !r.is(&["cooling", "waiting", "todo", "parked", "approved"]) {
        return Err(not_now(&r));
    }
    if r.every.is_some() {
        return Err(ApiError::conflict(
            "a subscription can't be bought for someone; they start it themselves",
        ));
    }
    if r.hidden_until.is_some() {
        return Err(ApiError::conflict("it's a gift for you, so they buy it"));
    }
    if r.own_share.is_some() {
        return Err(ApiError::conflict(
            "it's split between you, so they mark it bought whoever pays at the shop",
        ));
    }
    let actual = check_price(actual_cents.unwrap_or(r.price_cents), "actual price")?;
    let at = purchases::bought_at(me, &r, bought_on)?;
    sqlx::query(
        "UPDATE requests SET state = 'bought', bought_at = $4, ended_at = now(),
             actual_cents = $2, buyer_id = $3
         WHERE id = $1",
    )
    .bind(id)
    .bind(actual)
    .bind(me.id())
    .bind(at.to_sqlx())
    .execute(&mut *tx)
    .await?;
    subs::replace_earlier(&mut tx, me, id).await?;
    event(
        &mut tx,
        id,
        Some(me),
        "bought_for",
        json!({ "actual_cents": actual, "on": purchases::earlier_day(me, at) }),
    )
    .await?;
    notify::add(
        &mut tx,
        Note {
            member: r.requester_id,
            kind: "bought_for",
            request: Some(id),
            title: format!("{} bought {} for you", me.member.name, r.title),
            body: format!("{}. It doesn't count as your spending.", dollars(actual)),
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// `409` for undoing a purchase once [`UNBUY_HOURS`] have passed.
pub fn too_late(r: &Req) -> ApiError {
    ApiError::conflict(match (r.every, r.unasked) {
        (Some(_), true) => "that was added over a day ago; mark it cancelled instead",
        (Some(_), false) => "that was marked started over a day ago; mark it cancelled instead",
        (None, _) => "that was marked bought over a day ago; mark it returned instead",
    })
}

/// Unmark a request marked bought by mistake within the last
/// [`UNBUY_HOURS`] (NOD-46): it is approved again, for at least a day more.
/// One bought for the requester before it was approved goes back to where it
/// was (NOD-59), and one that was never asked for is removed: whether there is
/// still a request.
pub async fn not_bought(db: &DbPool, me: &Me, id: i64) -> Result<bool> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    buyer_only(&r, me)?;
    if !r.is(&["bought"]) {
        return Err(not_now(&r));
    }
    if r.unasked {
        purchases::unrecord(&mut tx, me, &r).await?;
        tx.commit().await?;
        return Ok(false);
    }
    if r.every.is_some() || r.prior {
        subs::restore_replaced(&mut tx, me, id).await?;
    }
    let done = sqlx::query(
        "UPDATE requests SET state = CASE WHEN approved_cents IS NOT NULL THEN 'approved'
                 WHEN EXISTS (SELECT 1 FROM todos t
                     WHERE t.request_id = requests.id AND t.done_at IS NULL) THEN 'todo'
                 WHEN parked_until > now() THEN 'parked'
                 WHEN decide_after > now() THEN 'cooling' ELSE 'waiting' END,
             bought_at = NULL, actual_cents = NULL, buyer_id = NULL, ended_at = NULL,
             return_by = NULL, return_ask_on = NULL, return_due = false,
             used = NULL, used_at = NULL, approval_ends = CASE WHEN approved_cents IS NOT NULL
                 THEN greatest(approval_ends, now() + interval '1 day') END
         WHERE id = $1 AND ended_at > now() - make_interval(hours => $2)",
    )
    .bind(id)
    .bind(UNBUY_HOURS)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if done == 0 {
        return Err(too_late(&r));
    }
    event(&mut tx, id, Some(me), "not_bought", json!({})).await?;
    split::end_if_left(&mut tx, id).await?;
    if let Some(partner) = r.told(me) {
        notify::add(
            &mut tx,
            Note {
                member: partner.id,
                kind: "not_bought",
                request: Some(id),
                title: format!("{} hasn't bought {} after all", me.member.name, r.title),
                body: String::new(),
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(true)
}

/// Whether `me` may do what `flag` of [`REQUEST_JSON`] says, so an action
/// is allowed exactly when the page offers it.
pub async fn offered(conn: &mut PgConnection, me: &Me, id: i64, flag: &str) -> Result<bool> {
    let sql = format!(
        "SELECT coalesce(({REQUEST_JSON}->>$3::text)::boolean, false) FROM requests r WHERE r.id = $2"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id())
        .bind(id)
        .bind(flag)
        .fetch_one(&mut *conn)
        .await?)
}

/// `409` for changing a yes that the partner didn't have to give (NOD-96).
fn no_yes() -> ApiError {
    ApiError::conflict("it needed no approval, so there's no yes of yours to change")
}

/// The same for the requester, who can ask for it again.
fn ask_again_instead() -> ApiError {
    ApiError::conflict("your partner didn't have to approve it, so ask for it again instead")
}

/// Ask the partner for more time on an approval that is about to end, or
/// ended lately (NOD-52).
pub async fn ask_time(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    if !r.is(&["approved", "expired"]) {
        return Err(not_now(&r));
    }
    if r.auto_approved {
        return Err(ask_again_instead());
    }
    if !offered(&mut tx, me, id, "can_ask_time").await? {
        return Err(ApiError::conflict(
            "more time can be asked for once, from two days before the approval ends to a week after",
        ));
    }
    sqlx::query("UPDATE requests SET time_asked = true WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    event(&mut tx, id, Some(me), "ask_time", json!({})).await?;
    let partner = me.partner()?;
    let price = split::cost(
        r.approved_cents.unwrap_or(r.price_cents),
        r.every,
        r.own_share,
    );
    notify::add(
        &mut tx,
        Note {
            member: partner.id,
            kind: "ask_time",
            request: Some(id),
            title: format!("{} wants more time to buy {}", me.member.name, r.title),
            body: if r.state == "expired" {
                format!("{price}. Your yes has ended.")
            } else {
                format!("{price}. Your yes is about to end.")
            },
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Let a partner's approval last its full time again from now, one that
/// ended lately included (NOD-52).
pub async fn give_time(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    partner_only(&r, me)?;
    if !r.is(&["approved", "expired"]) {
        return Err(not_now(&r));
    }
    if r.auto_approved {
        return Err(no_yes());
    }
    if r.has_next {
        return Err(ApiError::conflict("that request was already asked again"));
    }
    if !offered(&mut tx, me, id, "can_give_time").await? {
        return Err(ApiError::conflict("that approval ended over a week ago"));
    }
    let days = rules::load(&mut tx, r.requester_id).await?.approval_days;
    // an approval given under a longer rule keeps what it has
    sqlx::query(
        "UPDATE requests SET state = 'approved', ended_at = NULL, time_asked = false,
             approval_ends = greatest(coalesce(own_approval_ends, approval_ends),
                                      now() + make_interval(days => $2)),
             own_approval_ends = NULL,
             ending_notified = make_interval(days => $2) <= make_interval(hours => $3)
         WHERE id = $1",
    )
    .bind(id)
    .bind(days)
    .bind(crate::sweep::ENDING_NOTICE_HOURS)
    .execute(&mut *tx)
    .await?;
    event(&mut tx, id, Some(me), "give_time", json!({ "days": days })).await?;
    split::end_if_left(&mut tx, id).await?;
    let tz = me.time_zone();
    let body = match no_buy::stretch(&mut tx, r.requester_id, &tz, Some(id)).await? {
        Some(ends) => format!("Until {}.", day_text(ends, &tz)),
        None => format!("{} from now.", days_text(days)),
    };
    notify::add(
        &mut tx,
        Note {
            member: r.requester_id,
            kind: "give_time",
            request: Some(id),
            title: format!(
                "{} gave you more time to buy {}",
                me.member.name,
                r.own_title()
            ),
            body,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Mark a purchase returned for its money (NOD-46). It no longer counts as
/// spent or as a purchase.
pub async fn returned(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    buyer_only(&r, me)?;
    if !r.is(&["bought"]) {
        return Err(not_now(&r));
    }
    if r.every.is_some() {
        return Err(ApiError::conflict(
            "a subscription can't be returned; mark it cancelled",
        ));
    }
    let actual: i64 = sqlx::query_scalar(
        "UPDATE requests SET state = 'returned', ended_at = now(),
             return_by = NULL, return_ask_on = NULL, return_due = false
         WHERE id = $1 RETURNING coalesce(actual_cents, price_cents)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    event(
        &mut tx,
        id,
        Some(me),
        "returned",
        json!({ "actual_cents": actual }),
    )
    .await?;
    if let Some(partner) = r.told(me) {
        notify::add(
            &mut tx,
            Note {
                member: partner.id,
                kind: "returned",
                request: Some(id),
                title: format!("{} returned {}", me.member.name, r.title),
                body: format!(
                    "{} back{}.",
                    dollars(actual),
                    split::yours(actual, None, r.own_share)
                ),
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Remind the partner of a request that has waited for them a while
/// (NOD-44).
pub async fn nudge(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    if !r.is(&["waiting"]) {
        return Err(not_now(&r));
    }
    // the same moment the page shows the button from
    let sql = format!(
        "SELECT coalesce(({REQUEST_JSON}->>'nudge_after')::timestamptz <= now(), false)
         FROM requests r WHERE r.id = $2"
    );
    let due: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id())
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if !due {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "too_soon",
            "give them a couple of days first",
        ));
    }
    event(&mut tx, id, Some(me), "nudged", json!({})).await?;
    let partner = me.partner()?;
    let price = split::cost(r.price_cents, r.every, r.own_share);
    let body = offers::with_end(&mut tx, id, &me.time_zone(), price).await?;
    notify::add(
        &mut tx,
        Note {
            member: partner.id,
            kind: "nudge",
            request: Some(id),
            title: format!("{} is still waiting on {}", me.member.name, r.title),
            body,
        },
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Send an approved request back at a new price, to be decided again with
/// no new wait (NOD-18). One that was approved without the partner has no
/// wait behind it, so it is asked for again (NOD-96).
pub async fn send_back(db: &DbPool, me: &Me, id: i64, price_cents: i64) -> Result<()> {
    let price = check_price(price_cents, "price")?;
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    if !r.is(&["approved"]) {
        return Err(not_now(&r));
    }
    if r.auto_approved {
        return Err(ask_again_instead());
    }
    sqlx::query(
        "UPDATE requests SET state = 'waiting', price_cents = $2, approved_cents = NULL,
             approval_ends = NULL, own_approval_ends = NULL, ending_notified = false,
             time_asked = false
         WHERE id = $1",
    )
    .bind(id)
    .bind(price)
    .execute(&mut *tx)
    .await?;
    event(
        &mut tx,
        id,
        Some(me),
        "sent_back",
        json!({ "from_cents": r.price_cents, "approved_cents": r.approved_cents,
                "price_cents": price }),
    )
    .await?;
    let partner = me.partner()?;
    let body = format!("Sent back at {}.", split::cost(price, r.every, r.own_share));
    let body = offers::with_end(&mut tx, id, &me.time_zone(), body).await?;
    let note = waiting_note(partner.id, &me.member.name, id, &r.title, body);
    notify::add(&mut tx, note).await?;
    tx.commit().await?;
    Ok(())
}

/// Ask again from an ended or parked request (NOD-16): the new request
/// takes `draft`'s fields, or copies the old one's without it, but for an
/// offer that is over. The partner sees what a gift is on the same day of both
/// (NOD-94). It links to the old one and gets a fresh wait. A parked
/// one is withdrawn, as is one approved without the partner (NOD-96), and a
/// subscription goes on until the new one is bought (NOD-55). Returns the new
/// request's id.
pub async fn again(db: &DbPool, me: &Me, id: i64, draft: Option<&Draft>) -> Result<i64> {
    let mut tx = db.begin().await?;
    accounts::both_stay(&mut tx, me).await?;
    let hold = no_buy::hold(&mut tx, me).await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    let mut d = match draft {
        Some(draft) => draft.clean_from(&mut tx, me, &r).await?,
        None => r.clean(),
    };
    let today = subs::today(me);
    d.offer_ends = d.offer_ends.filter(|day| *day >= today);
    d.hidden_until = d.hidden_until.filter(|day| *day > today);
    // what the partner hasn't approved can be changed by asking again
    let open = r.is(&["parked"]) || (r.auto_approved && r.is(&["approved"]));
    if !r.active && !open && !r.is(&["refused", "withdrawn", "expired"]) {
        return Err(not_now(&r));
    }
    if r.has_next {
        return Err(ApiError::conflict("that request was already asked again"));
    }
    let rules = rules::load(&mut tx, me.id()).await?;
    let approval = draft.map(Draft::approval).transpose()?.flatten();
    let at_once = approved_at_once(&d, &rules, approval)?;
    if at_once && r.is(&["refused", "parked"]) {
        return Err(ApiError::conflict(
            "your partner said no or not now to it, so it's theirs to approve",
        ));
    }
    if open {
        sqlx::query("UPDATE requests SET state = 'withdrawn', ended_at = now() WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        event(
            &mut tx,
            id,
            Some(me),
            "withdrawn",
            json!({ "asked_again": true }),
        )
        .await?;
    }
    let new = insert(&mut tx, me, &d, &rules, hold, at_once, Some(r.id)).await?;
    if let Some(until) = d.hidden_until {
        surprise::move_to(&mut tx, me, new, until).await?;
    }
    tx.commit().await?;
    Ok(new)
}

/// Comment on any request of the household (NOD-21).
pub async fn comment(db: &DbPool, me: &Me, id: i64, raw: &str) -> Result<()> {
    let body = text(raw, "comment", 1, MAX_COMMENT_CHARS, true)?;
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    event(&mut tx, id, Some(me), "comment", json!({ "text": body })).await?;
    let (to, title) = if r.requester_id == me.id() {
        (me.partner.as_ref().map(|p| p.id), r.title.as_str())
    } else {
        (Some(r.requester_id), r.own_title())
    };
    if let Some(to) = to {
        let preview: String = body.chars().take(140).collect();
        notify::add(
            &mut tx,
            Note {
                member: to,
                kind: "comment",
                request: Some(id),
                title: format!("{} on {title}", me.member.name),
                body: preview,
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// A "worth it?" answer, dismissing the prompt, or taking either back so it's
/// asked again (NOD-24).
#[derive(Debug, Deserialize)]
pub struct Worth {
    #[serde(default)]
    pub rating: Option<i32>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub dismiss: bool,
    #[serde(default)]
    pub undo: bool,
}

pub async fn worth(db: &DbPool, me: &Me, id: i64, w: &Worth) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    if !r.is(&["bought"]) {
        return Err(not_now(&r));
    }
    if r.hidden_until.is_some() {
        return Err(ApiError::conflict(
            "it's a gift your partner can't see yet, so it isn't rated",
        ));
    }
    if w.undo {
        sqlx::query(
            "UPDATE requests SET worth_rating = NULL, worth_note = NULL, worth_dismissed = false
             WHERE id = $1",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        if r.worth_rating.is_some() {
            event(&mut tx, id, Some(me), "unrated", json!({})).await?;
        }
    } else if w.dismiss {
        if r.worth_rating.is_some() {
            return Err(ApiError::conflict("this was already answered"));
        }
        sqlx::query("UPDATE requests SET worth_dismissed = true WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    } else {
        let rating = w
            .rating
            .filter(|r| (1..=5).contains(r))
            .ok_or_else(|| ApiError::invalid("rating must be 1 to 5"))?;
        let note = optional(w.note.as_deref(), "note", MAX_NOTE_CHARS, true)?;
        sqlx::query(
            "UPDATE requests SET worth_rating = $2, worth_note = $3, worth_dismissed = false
             WHERE id = $1",
        )
        .bind(id)
        .bind(rating)
        .bind(&note)
        .execute(&mut *tx)
        .await?;
        event(
            &mut tx,
            id,
            Some(me),
            "worth",
            json!({ "rating": rating, "note": note }),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Mark a partner's ended or parked request as given as a gift, or unmark
/// one in any state (NOD-25). No history entry: the requester never sees it.
pub async fn gift(db: &DbPool, me: &Me, id: i64, gift: bool) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    partner_only(&r, me)?;
    if gift && !r.is(&["refused", "withdrawn", "expired", "parked"]) {
        return Err(not_now(&r));
    }
    if gift && r.hidden_until.is_some() {
        return Err(ApiError::conflict("it was to be a gift for you"));
    }
    sqlx::query("UPDATE requests SET gift = $2 WHERE id = $1")
        .bind(id)
        .bind(gift)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// A request with its history, for its page (NOD-34), with the requester's
/// allowance (NOD-22), purchase limit (NOD-39), and no-buy (NOD-74), and how
/// many requests `me` has to decide on, for the tab's count.
pub async fn view(db: &DbPool, me: &Me, id: i64) -> Result<Value> {
    let sql = format!(
        "SELECT {REQUEST_JSON} || jsonb_build_object('events', (
             SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'id', e.id, 'kind', e.kind, 'by', m.name, 'by_id', e.member_id,
                 'data', e.data, 'at', e.at, 'agent', e.agent) ORDER BY e.id), '[]')
             FROM request_events e LEFT JOIN members m ON m.id = e.member_id
             WHERE e.request_id = r.id))
         FROM requests r WHERE r.id = $2 AND r.household_id = $3"
    );
    let mut conn = db.acquire().await?;
    let v: Option<Value> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id())
        .bind(id)
        .bind(me.household())
        .fetch_optional(&mut *conn)
        .await?;
    let mut v = v.ok_or_else(|| ApiError::not_found("request"))?;
    let requester = v["requester_id"].as_i64().unwrap_or_else(|| me.id());
    v["allowance"] = crate::summary::allowance(&mut conn, requester, me).await?;
    v["buys"] = crate::summary::buys(&mut conn, requester, me).await?;
    v["no_buy"] = no_buy::load(&mut conn, me, requester).await?;
    // what buying it for them would count toward (NOD-59)
    if requester != me.id() {
        v["my_allowance"] = crate::summary::allowance(&mut conn, me.id(), me).await?;
        v["my_buys"] = crate::summary::buys(&mut conn, me.id(), me).await?;
    }
    // what letting it go would count toward (NOD-62), for whoever pays for it
    if requester == me.id() || v["sharer_id"] == json!(me.id()) {
        v["goal"] = crate::goals::load(&mut conn, me).await?;
    }
    v["shared_goal"] = crate::goals::load_shared(&mut conn, me).await?;
    v["to_decide"] = json!(to_decide(&mut conn, me).await?);
    Ok(v)
}

/// How many of the partner's requests wait for `me` to decide, for the tab's
/// count (NOD-30).
pub async fn to_decide(conn: &mut PgConnection, me: &Me) -> Result<i64> {
    Ok(sqlx::query_scalar(
        "SELECT count(*) FROM requests
         WHERE household_id = $1 AND requester_id <> $2 AND state = 'waiting'",
    )
    .bind(me.household())
    .bind(me.id())
    .fetch_one(&mut *conn)
    .await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item() -> Item {
        Item {
            title: "keys".into(),
            price_cents: None,
            link: None,
        }
    }

    fn draft() -> Draft {
        Draft {
            title: " Mechanical keyboard ".into(),
            price_cents: 18_000,
            every: None,
            category: "tech".into(),
            link: Some("https://keychron.com/k2".into()),
            why: "Spacebar sticks.\nEvery few words.".into(),
            replaces: Some("  ".into()),
            use_freq: "daily".into(),
            checked: "didn't check".into(),
            items: None,
            offer_ends: None,
            hidden_until: None,
            approval: None,
            own_share: None,
        }
    }

    #[test]
    fn a_draft_is_trimmed_and_blank_optionals_are_none() {
        let c = draft().clean(false).unwrap();
        assert_eq!(c.title, "Mechanical keyboard");
        assert_eq!(c.why, "Spacebar sticks.\nEvery few words.");
        assert_eq!(c.replaces, None);
        assert_eq!(c.link.as_deref(), Some("https://keychron.com/k2"));
    }

    #[test]
    fn a_draft_checks_each_field() {
        let bad: &[fn(&mut Draft)] = &[
            |d| d.title = " ".into(),
            |d| d.title = "x".repeat(MAX_TITLE_CHARS + 1),
            |d| d.title = "a\nb".into(),
            |d| d.price_cents = 0,
            |d| d.every = Some("week".into()),
            |d| d.category = " ".into(),
            |d| d.items = Some(vec![item()]),
            |d| d.link = Some("javascript:alert(1)".into()),
            |d| d.link = Some("https://a b".into()),
            |d| d.link = Some(format!("https://{}", "a".repeat(MAX_LINK_CHARS))),
            |d| d.why = "".into(),
            |d| d.why = "x".repeat(MAX_WHY_CHARS + 1),
            |d| d.replaces = Some("x".repeat(MAX_REPLACES_CHARS + 1)),
            |d| d.use_freq = "hourly".into(),
            |d| d.checked = "maybe".into(),
            |d| d.offer_ends = Some("friday".into()),
            |d| d.own_share = Some(0),
        ];
        for (i, f) in bad.iter().enumerate() {
            let mut d = draft();
            f(&mut d);
            assert_eq!(d.clean(false).unwrap_err().code, "invalid", "case {i}");
        }
        let mut d = draft();
        d.link = Some("HTTP://example.com".into());
        assert!(d.clean(false).is_ok());
    }

    #[test]
    fn a_gift_can_leave_out_what_is_asked_to_think_it_over() {
        let mut d = draft();
        d.why = " ".into();
        d.use_freq = "".into();
        d.checked = "".into();
        assert_eq!(d.clean(false).unwrap_err().code, "invalid");
        let c = d.clean(true).unwrap();
        assert_eq!((c.why, c.use_freq, c.checked), Default::default());
        // but not make it up
        d.use_freq = "hourly".into();
        assert_eq!(d.clean(true).unwrap_err().code, "invalid");
    }

    #[test]
    fn who_approves_it_is_said_of_what_needs_no_approval() {
        let rules = Rules::default();
        let at_once = |cents: i64, every: Option<&str>, approval: Option<&str>| {
            let d = Draft {
                price_cents: cents,
                every: every.map(Into::into),
                approval: approval.map(Into::into),
                ..draft()
            };
            let picked = d.approval().map_err(|e| e.code)?;
            approved_at_once(&d.clean(false).unwrap(), &rules, picked).map_err(|e| e.code)
        };
        for (cents, every, approval, is) in [
            (1_000, None, Some("auto"), Ok(true)),
            (1_000, None, Some("partner"), Ok(false)),
            (1_000, None, None, Err("small")),
            (1_000, None, Some(" "), Err("small")),
            (1_000, None, Some("me"), Err("invalid")),
            (1_001, None, Some("auto"), Err("over")),
            (1_001, None, Some("partner"), Ok(false)),
            (1_001, None, None, Ok(false)),
            // a subscription goes by what it costs a year
            (1_000, Some("year"), Some("auto"), Ok(true)),
            (1_000, Some("month"), Some("auto"), Err("over")),
            (100, Some("month"), None, Ok(false)),
        ] {
            assert_eq!(at_once(cents, every, approval), is, "{cents} {approval:?}");
        }
    }

    #[test]
    fn what_is_split_is_the_partners_to_approve_whatever_it_costs() {
        let split = |cents: i64, approval: Option<Approval>| {
            let d = Draft {
                price_cents: cents,
                own_share: Some(50),
                ..draft()
            };
            approved_at_once(&d.clean(false).unwrap(), &Rules::default(), approval)
                .map_err(|e| e.code)
        };
        for cents in [500, 5_000] {
            assert_eq!(split(cents, None), Ok(false));
            assert_eq!(split(cents, Some(Approval::Partner)), Ok(false));
            assert_eq!(split(cents, Some(Approval::Auto)), Err("invalid"));
        }
    }

    #[test]
    fn a_gift_is_sent_under_a_name_that_older_servers_refuse() {
        let sent = |name: &str| {
            serde_json::from_value::<Draft>(json!({ name: "Shears", "price_cents": 6000,
                "category": "home", "why": "", "use": "", "checked": "",
                "hidden_until": "2027-02-14" }))
        };
        assert_eq!(sent("hidden_title").unwrap().title, "Shears");
        assert_eq!(sent("title").unwrap().title, "Shears");
        assert!(sent("name").is_err());
    }

    #[test]
    fn diffs_name_each_changed_field() {
        let a = draft().clean(false).unwrap();
        let mut d = draft();
        d.price_cents = 15_000;
        d.every = Some("month".into());
        d.replaces = Some("old one".into());
        d.offer_ends = Some("2027-01-02".into());
        d.own_share = Some(30);
        let changes = diff(&a, &d.clean(false).unwrap());
        assert_eq!(
            changes,
            vec![
                json!({ "field": "price_cents", "from": 18000, "to": 15000 }),
                json!({ "field": "every", "from": null, "to": "month" }),
                json!({ "field": "replaces", "from": null, "to": "old one" }),
                json!({ "field": "offer_ends", "from": null, "to": "2027-01-02" }),
                json!({ "field": "own_share", "from": null, "to": 30 }),
            ]
        );
        assert!(diff(&a, &a).is_empty());

        // of a gift, only what the partner decides by
        let hidden = |d: &Draft| Clean {
            hidden_until: "2027-02-14".parse().ok(),
            ..d.clean(true).unwrap()
        };
        let was = hidden(&draft());
        let mut d = draft();
        d.title = "Garden shears".into();
        d.link = None;
        assert_eq!(diff(&was, &hidden(&d)), [json!({ "field": "gift" })]);
        d.price_cents = 15_000;
        assert_eq!(
            diff(&was, &hidden(&d)),
            [
                json!({ "field": "price_cents", "from": 18000, "to": 15000 }),
                json!({ "field": "gift" })
            ]
        );
        assert!(diff(&was, &was).is_empty());
    }

    #[test]
    fn not_now_takes_set_days_or_a_date_within_a_year() {
        let tz = jiff::tz::TimeZone::get("America/New_York").unwrap();
        let now: jiff::Timestamp = "2026-12-16T15:00:00Z".parse().unwrap();
        let week = park_until(Some(7), None, &tz, now).unwrap();
        assert_eq!(week, "2026-12-23T15:00:00Z".parse().unwrap());
        assert!(park_until(Some(8), None, &tz, now).is_err());
        assert!(park_until(None, None, &tz, now).is_err());
        assert!(park_until(Some(7), Some("2027-01-01"), &tz, now).is_err());
        // a date starts at midnight where the household is
        let jan = park_until(None, Some("2027-01-16"), &tz, now).unwrap();
        assert_eq!(jan, "2027-01-16T05:00:00Z".parse().unwrap());
        assert_eq!(day_text(jan, &tz), "Jan 16");
        assert!(park_until(None, Some("2026-12-16"), &tz, now).is_err());
        assert!(park_until(None, Some("2028-01-01"), &tz, now).is_err());
        assert!(park_until(None, Some("soon"), &tz, now).is_err());
    }
}
