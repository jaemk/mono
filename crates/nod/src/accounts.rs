//! Households, members, sessions, and the one-time invite and reset links
//! (NOD-5 to NOD-9, NOD-38). Password storage, lockout, and rate limits
//! follow komino's accounts (ACCT-3 to ACCT-6, ACCT-9, ACCT-22, ACCT-23).

use crate::email::{self, Kind};
use crate::error::{ApiError, Result};
use crate::households;
use crate::notify::{self, Note};
use crate::rules::{self, Rules};
use crate::split;
use crate::surprise;
use crate::Resources;
use axum::http::StatusCode;
use common::auth::{Client, HashError, Limiter};
use common::db::DbPool;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

pub const MIN_USERNAME_CHARS: usize = 3;
pub const MAX_USERNAME_CHARS: usize = 24;
pub const MIN_PASSWORD_CHARS: usize = 8;
pub const MAX_PASSWORD_BYTES: usize = 256;
pub const MAX_NAME_CHARS: usize = 40;
/// The most of someone's name in a username made from it, which leaves room for
/// digits after it (NOD-95).
const NAME_IN_USERNAME: usize = 18;
/// How many usernames are tried for someone new before giving up.
const USERNAME_TRIES: usize = 10;
/// How many passwords a failed sign in by address checks at least. Members may
/// share an address, usually the two of a household, so how long it takes
/// doesn't say how many accounts there are.
const ADDRESS_CHECKS: usize = 2;

/// How long a session lasts since it was last extended.
pub const SESSION_DAYS: i64 = 30;
/// A session is extended at most once a day: when less than this is left.
const SESSION_REFRESH_DAYS: i64 = 29;
/// Most sessions of one member, each of which may be a device to push to
/// (NOD-72).
pub const MAX_SESSIONS: i64 = 50;
/// A session's last use is written at most this often.
const LAST_USED_SECS: f64 = 3_600.0;
/// How long after signing in the password isn't asked for again (NOD-68).
const JUST_SIGNED_IN_MINUTES: i32 = 10;

/// Wrong passwords in a row from one address before the account locks for
/// that address.
pub const MAX_FAILED_LOGINS: i32 = 5;
pub const LOCK_SECS: i64 = 300;
/// How long an address's wrong password count is kept without a new one.
const LOCK_KEPT_HOURS: i32 = 24;

/// How long an invite link works (NOD-7).
pub const INVITE_DAYS: i32 = 7;
/// How long a reset link works (NOD-38).
pub const RESET_HOURS: i32 = 24;

/// Households one address may create at once, and how fast it gets more after
/// (NOD-72).
pub const SIGNUP_BURST: f64 = 5.0;
pub const SIGNUP_REFILL_SECS: f64 = 1_800.0;
/// Most households created in 24 hours, by everyone together (NOD-72).
pub const MAX_NEW_HOUSEHOLDS: i64 = 200;
/// How long a household that nobody has joined is kept without being used
/// (NOD-6).
pub const UNJOINED_DAYS: i32 = 30;

#[derive(Clone, Debug, Serialize)]
pub struct Member {
    pub id: i64,
    pub household_id: i64,
    pub name: String,
}

/// The signed in member, their partner once one has joined and until they
/// leave, and the household's time zone. Someone in several households is a
/// member of each, and this is who they are in one of them (NOD-86).
#[derive(Clone, Debug)]
pub struct Me {
    pub member: Member,
    /// The member who holds the account: the username, password, sessions,
    /// and what else signing in takes. It is this one for someone in one
    /// household.
    pub account: i64,
    pub username: String,
    pub partner: Option<Member>,
    /// The name of the last partner who left, while nobody is there in their
    /// place (NOD-76).
    pub former: Option<String>,
    pub tz: String,
    /// The connected app acting for them, by name (NOD-67); none when it's
    /// them.
    pub agent: Option<String>,
}

/// The columns [`Me::from_row`] reads, from [`ME_JOINS`].
pub const ME_COLUMNS: &str = "m.id, m.household_id, m.name, h.tz,
    coalesce(m.account_id, m.id) AS account,
    coalesce(m.username, (SELECT a.username FROM members a WHERE a.id = m.account_id)) AS username,
    p.id AS p_id, p.name AS p_name,
    CASE WHEN p.id IS NULL THEN (
        SELECT f.name FROM members f WHERE f.household_id = m.household_id
            AND f.left_at IS NOT NULL ORDER BY f.left_at DESC LIMIT 1) END AS former";
/// What joins a member `m`, unless they left, to their household and partner.
pub const ME_JOINS: &str = "JOIN households h ON h.id = m.household_id AND m.left_at IS NULL
    LEFT JOIN members p ON p.household_id = m.household_id AND p.id <> m.id
        AND p.left_at IS NULL";

impl Me {
    pub fn from_row(row: &sqlx::postgres::PgRow) -> Me {
        let household_id: i64 = row.get("household_id");
        let partner = row.get::<Option<i64>, _>("p_id").map(|id| Member {
            id,
            household_id,
            name: row.get("p_name"),
        });
        Me {
            member: Member {
                id: row.get("id"),
                household_id,
                name: row.get("name"),
            },
            account: row.get("account"),
            username: row.get("username"),
            partner,
            former: row.get("former"),
            tz: row.get("tz"),
            agent: None,
        }
    }

    pub fn id(&self) -> i64 {
        self.member.id
    }

    pub fn household(&self) -> i64 {
        self.member.household_id
    }

    /// The partner, or `409` when none has joined yet (NOD-6) or they left
    /// (NOD-76).
    pub fn partner(&self) -> Result<&Member> {
        self.partner.as_ref().ok_or_else(|| {
            ApiError::conflict(match &self.former {
                Some(name) => format!("{name} left nod; invite someone to go on"),
                None => "your partner hasn't joined yet; send them the invite link".to_string(),
            })
        })
    }

    /// The member `who` says: `me`, as it is without it, or `partner`.
    pub fn whose(&self, who: Option<&str>) -> Result<i64> {
        match who {
            None | Some("me") => Ok(self.id()),
            Some("partner") => Ok(self.partner()?.id),
            Some(_) => Err(ApiError::invalid("who must be me or partner")),
        }
    }

    pub fn time_zone(&self) -> jiff::tz::TimeZone {
        jiff::tz::TimeZone::get(&self.tz).unwrap_or(jiff::tz::TimeZone::UTC)
    }

    pub fn to_json(&self) -> Value {
        json!({
            "member": { "id": self.member.id, "name": self.member.name,
                        "username": self.username },
            "partner": self.partner.as_ref().map(|p| json!({ "id": p.id, "name": p.name })),
            "former": self.former,
            "tz": self.tz,
        })
    }
}

fn wrong_login() -> ApiError {
    // its own code: the client takes `unauthorized` for a lost session
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "wrong_login",
        "wrong username or password",
    )
}

/// The one answer to a sign in by address that fails, so that it doesn't say
/// whether the address has an account, or one that is locked (NOD-95).
fn wrong_address_login() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "wrong_login",
        "wrong email or password; after a few wrong ones, wait 5 minutes",
    )
}

fn wrong_password() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "wrong_password",
        "that isn't your current password",
    )
}

fn locked() -> ApiError {
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "locked",
        "too many wrong passwords, try again in a few minutes",
    )
}

fn hash_error(e: HashError) -> ApiError {
    match e {
        HashError::Busy => ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "busy",
            "too many sign ins right now, try again in a moment",
        ),
        HashError::Failed => ApiError::internal("password hash"),
    }
}

async fn hash_password(pw: &str) -> Result<String> {
    common::auth::hash_password(pw.to_string())
        .await
        .map_err(hash_error)
}

/// Count a password check against the client's address, as `429
/// slow_down` when its bucket is empty.
pub fn check_limit(limiter: &Limiter, addr: Option<&str>) -> Result<()> {
    if limiter.allow(addr) {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "slow_down",
            "too many attempts, try again in a minute",
        ))
    }
}

/// Count a request against what `me` may make at once and over a day, or what
/// their agents may for them, as `429 slow_down` when it's too many (NOD-72).
pub fn check_pace(limits: &Resources, me: &Me) -> Result<()> {
    let who = if me.agent.is_some() {
        "agents"
    } else {
        "member"
    };
    let (who, now) = (format!("{who} {}", me.account), std::time::Instant::now());
    if limits.pace.take(&who, now) && limits.long_pace.take(&who, now) {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "slow_down",
        "that's a lot at once, try again in a minute",
    ))
}

/// Usernames are case-insensitive, so they are kept lower case.
pub fn normalize_username(raw: &str) -> String {
    raw.trim().to_lowercase()
}

pub fn validate_username(raw: &str) -> Result<String> {
    let name = normalize_username(raw);
    let n = name.chars().count();
    if !(MIN_USERNAME_CHARS..=MAX_USERNAME_CHARS).contains(&n) {
        return Err(ApiError::invalid(format!(
            "username must be {MIN_USERNAME_CHARS}-{MAX_USERNAME_CHARS} characters"
        )));
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_-.".contains(c))
    {
        return Err(ApiError::invalid(
            "username may only use letters, digits, '_', '-', and '.'",
        ));
    }
    Ok(name)
}

/// A username for someone called `name` who didn't pick one: their name alone
/// at first, and with `digits` after it when that is taken or too short. A
/// partner can see it (NOD-38), so it never comes from the address, which they
/// can't.
fn username_from(name: &str, digits: Option<u32>) -> Option<String> {
    let plain: String = name
        .to_lowercase()
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(NAME_IN_USERNAME)
        .collect();
    match digits {
        None => (plain.len() >= MIN_USERNAME_CHARS).then_some(plain),
        Some(n) if plain.is_empty() => Some(format!("nod{:06}", n % 1_000_000)),
        Some(n) => Some(format!("{plain}{:04}", n % 10_000)),
    }
}

pub fn validate_password(pw: &str) -> Result<()> {
    if pw.chars().count() < MIN_PASSWORD_CHARS {
        return Err(ApiError::invalid(format!(
            "password must be at least {MIN_PASSWORD_CHARS} characters"
        )));
    }
    if pw.len() > MAX_PASSWORD_BYTES {
        return Err(ApiError::invalid(format!(
            "password must be at most {MAX_PASSWORD_BYTES} bytes"
        )));
    }
    Ok(())
}

/// A display name: 1 to [`MAX_NAME_CHARS`] characters, trimmed, without
/// control characters.
pub fn validate_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    let n = name.chars().count();
    if !(1..=MAX_NAME_CHARS).contains(&n) {
        return Err(ApiError::invalid(format!(
            "name must be 1-{MAX_NAME_CHARS} characters"
        )));
    }
    if name.chars().any(char::is_control) {
        return Err(ApiError::invalid("name can't hold control characters"));
    }
    Ok(name.to_string())
}

/// An IANA time zone name jiff knows (NOD-5).
pub fn validate_tz(raw: &str) -> Result<String> {
    let tz = raw.trim();
    if tz.is_empty() || tz.len() > 64 || jiff::tz::TimeZone::get(tz).is_err() {
        return Err(ApiError::invalid("unknown time zone"));
    }
    Ok(tz.to_string())
}

fn taken() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "taken", "that username is taken")
}

/// A session begun, and the recovery code to show once if there is a new one
/// (NOD-75).
pub struct SignedIn {
    pub member: i64,
    pub token: String,
    pub recovery_code: Option<String>,
}

/// Start a session for the account `member`, returning the cookie token. It
/// shows the household that their latest one does. Past [`MAX_SESSIONS`], the
/// one unused the longest ends.
async fn new_session(conn: &mut PgConnection, member: i64, client: &Client) -> Result<String> {
    let token = common::auth::new_token().map_err(|_| ApiError::internal("session"))?;
    sqlx::query(
        "INSERT INTO sessions (token_hash, member_id, expires, agent, acting_id)
         VALUES ($1, $2, now() + make_interval(days => $3), $4,
             (SELECT acting_id FROM sessions WHERE member_id = $2
              ORDER BY last_used DESC, id DESC LIMIT 1))",
    )
    .bind(common::auth::token_hash(&token))
    .bind(member)
    .bind(SESSION_DAYS as i32)
    .bind(&client.agent)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM sessions WHERE id IN (
             SELECT id FROM sessions WHERE member_id = $1
             ORDER BY last_used DESC, id DESC OFFSET $2)",
    )
    .bind(member)
    .bind(MAX_SESSIONS)
    .execute(&mut *conn)
    .await?;
    Ok(token)
}

/// A new member's fields, as given at household creation or joining.
pub struct NewMember<'a> {
    /// None for one made from their name, as they sign in with their address
    /// (NOD-95).
    pub username: Option<&'a str>,
    pub password: &'a str,
    pub name: &'a str,
    /// Their email address and the code sent to it, where email is on
    /// (NOD-87).
    pub email: Option<(&'a str, &'a str)>,
}

impl NewMember<'_> {
    /// Check every field, returning the username, if they picked one, and name
    /// as they're stored.
    fn validate(&self) -> Result<(Option<String>, String)> {
        let username = self.username.map(validate_username).transpose()?;
        validate_password(self.password)?;
        Ok((username, validate_name(self.name)?))
    }
}

struct CheckedMember<'a> {
    username: Option<String>,
    hash: String,
    name: String,
    email: Option<(&'a str, &'a str)>,
}

async fn check_new_member<'a>(m: &NewMember<'a>) -> Result<CheckedMember<'a>> {
    let (username, name) = m.validate()?;
    let hash = hash_password(m.password).await?;
    Ok(CheckedMember {
        username,
        hash,
        name,
        email: m.email,
    })
}

/// Refuse a username that someone has, before anything slow is done or
/// counted for whoever wants it. There is nothing to refuse without one.
async fn check_free(db: &DbPool, username: Option<&str>) -> Result<()> {
    let Some(username) = username else {
        return Ok(());
    };
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM members WHERE username = $1)")
            .bind(username)
            .fetch_one(db)
            .await?;
    if exists {
        return Err(taken());
    }
    Ok(())
}

/// Refuse what [`create_household`] would, before a code is emailed for it
/// (NOD-87).
pub async fn check_create(db: &DbPool, tz: &str, m: &NewMember<'_>) -> Result<()> {
    validate_tz(tz)?;
    let (username, _) = m.validate()?;
    check_free(db, username.as_deref()).await?;
    check_households_today(db).await
}

/// Refuse what [`join`] would, before a code is emailed for it (NOD-87).
pub async fn check_join(db: &DbPool, token: &str, m: &NewMember<'_>) -> Result<()> {
    let (username, _) = m.validate()?;
    check_link(db, "invite", token).await?;
    check_free(db, username.as_deref()).await
}

/// Insert `m` as `username`, or none if someone has it.
async fn insert_as(
    conn: &mut PgConnection,
    household: i64,
    username: &str,
    m: &CheckedMember<'_>,
) -> Result<Option<i64>> {
    Ok(sqlx::query_scalar(
        "INSERT INTO members (household_id, username, password_hash, name)
         VALUES ($1, $2, $3, $4) ON CONFLICT (username) DO NOTHING RETURNING id",
    )
    .bind(household)
    .bind(username)
    .bind(&m.hash)
    .bind(&m.name)
    .fetch_optional(&mut *conn)
    .await?)
}

/// Insert `m` with a username made from their name (NOD-95).
async fn insert_named(
    conn: &mut PgConnection,
    household: i64,
    m: &CheckedMember<'_>,
) -> Result<i64> {
    for i in 0..USERNAME_TRIES {
        let digits = match i {
            0 => None,
            _ => Some(random_u32()?),
        };
        let Some(username) = username_from(&m.name, digits) else {
            continue;
        };
        if let Some(id) = insert_as(conn, household, &username, m).await? {
            return Ok(id);
        }
    }
    Err(ApiError::internal("username"))
}

fn random_u32() -> Result<u32> {
    let bytes = common::crypto::rand_bytes(4).map_err(|_| ApiError::internal("random"))?;
    Ok(bytes.iter().fold(0, |n, b| n << 8 | u32::from(*b)))
}

async fn insert_member(
    conn: &mut PgConnection,
    household: i64,
    m: &CheckedMember<'_>,
) -> Result<i64> {
    let id = match &m.username {
        Some(username) => insert_as(conn, household, username, m)
            .await?
            .ok_or_else(taken)?,
        None => insert_named(conn, household, m).await?,
    };
    if let Some((address, code)) = m.email {
        email::signed_up(conn, id, address, code).await?;
    }
    rules::save(conn, id, &Rules::default()).await?;
    Ok(id)
}

/// Make `account`, which is locked, a member of another household (NOD-86).
pub async fn insert_again(
    conn: &mut PgConnection,
    household: i64,
    account: i64,
    name: &str,
) -> Result<i64> {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO members (household_id, account_id, password_hash, name)
         VALUES ($1, $2, '', $3) RETURNING id",
    )
    .bind(household)
    .bind(account)
    .bind(name)
    .fetch_one(&mut *conn)
    .await?;
    rules::save(conn, id, &Rules::default()).await?;
    Ok(id)
}

pub async fn insert_household(conn: &mut PgConnection, tz: &str) -> Result<i64> {
    Ok(
        sqlx::query_scalar("INSERT INTO households (tz) VALUES ($1) RETURNING id")
            .bind(tz)
            .fetch_one(&mut *conn)
            .await?,
    )
}

fn too_many_households(message: &str) -> ApiError {
    ApiError::new(StatusCode::TOO_MANY_REQUESTS, "slow_down", message)
}

/// Refuse a new household once everyone together made so many in a day
/// (NOD-72).
async fn check_households_today(db: &DbPool) -> Result<()> {
    let today: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM households WHERE created > now() - make_interval(days => 1)",
    )
    .fetch_one(db)
    .await?;
    if today >= MAX_NEW_HOUSEHOLDS {
        tracing::warn!("nod sign ups refused: {today} new households in a day");
        return Err(too_many_households(
            "a lot of people are starting with nod today, try again tomorrow",
        ));
    }
    Ok(())
}

/// Count a new household against its creator's address, in `signups`, and
/// against everyone's in a day (NOD-72).
pub async fn check_new_household(db: &DbPool, signups: &Limiter, client: &Client) -> Result<()> {
    check_households_today(db).await?;
    let addr = (!client.addr.is_empty()).then_some(client.addr.as_str());
    if !signups.allow(addr) {
        return Err(too_many_households(
            "too many new households from where you are, try again later",
        ));
    }
    Ok(())
}

/// Create a household with its first member (NOD-6), and sign them in, with
/// a recovery code as they have no partner to reset their password yet.
pub async fn create_household(
    db: &DbPool,
    signups: &Limiter,
    tz: &str,
    m: NewMember<'_>,
    client: &Client,
) -> Result<SignedIn> {
    let tz = validate_tz(tz)?;
    // what they can put right doesn't count against them
    let (username, _) = m.validate()?;
    check_free(db, username.as_deref()).await?;
    if let Some((address, code)) = m.email {
        email::try_signup_code(db, address, code).await?;
    }
    check_new_household(db, signups, client).await?;
    let m = check_new_member(&m).await?;
    let mut tx = db.begin().await?;
    let household = insert_household(&mut tx, &tz).await?;
    let id = insert_member(&mut tx, household, &m).await?;
    let code = set_recovery(&mut tx, id).await?;
    let token = new_session(&mut tx, id, client).await?;
    tx.commit().await?;
    Ok(SignedIn {
        member: id,
        token,
        recovery_code: Some(code),
    })
}

fn new_recovery_code() -> Result<String> {
    common::auth::new_recovery_code().map_err(|_| ApiError::internal("recovery code"))
}

/// Give `member` a new recovery code in place of any they had (NOD-75).
async fn set_recovery(conn: &mut PgConnection, member: i64) -> Result<String> {
    let code = new_recovery_code()?;
    sqlx::query("UPDATE members SET recovery_hash = $2 WHERE id = $1")
        .bind(member)
        .bind(common::auth::recovery_hash(&code))
        .execute(&mut *conn)
        .await?;
    Ok(code)
}

/// Give `account` a recovery code if they have none (NOD-75).
pub async fn first_recovery(conn: &mut PgConnection, account: i64) -> Result<Option<String>> {
    let has: bool =
        sqlx::query_scalar("SELECT recovery_hash IS NOT NULL FROM members WHERE id = $1")
            .bind(account)
            .fetch_one(&mut *conn)
            .await?;
    Ok(match has {
        true => None,
        false => Some(set_recovery(conn, account).await?),
    })
}

/// Replace the recovery code of a member who has one, as their password is
/// new: whoever made it with the old one can't use it (NOD-75).
async fn renew_recovery(conn: &mut PgConnection, member: i64) -> Result<Option<String>> {
    let code = new_recovery_code()?;
    let had = sqlx::query(
        "UPDATE members SET recovery_hash = $2 WHERE id = $1 AND recovery_hash IS NOT NULL",
    )
    .bind(member)
    .bind(common::auth::recovery_hash(&code))
    .execute(&mut *conn)
    .await?
    .rows_affected();
    Ok((had == 1).then_some(code))
}

/// A one-time link that `me` makes from `session`: a fresh token whose hash
/// replaces the household's invite, or the member's reset.
async fn make_link(
    conn: &mut PgConnection,
    kind: &str,
    me: &Me,
    session: &str,
    member: Option<i64>,
    hours: i32,
) -> Result<String> {
    let token = common::auth::new_token().map_err(|_| ApiError::internal("link"))?;
    // a link doesn't outlive the account or the password it was made with, so
    // it isn't made once either is gone (NOD-9, NOD-76)
    take_turn(conn, me).await?;
    still_signed_in(conn, session).await?;
    match member {
        Some(m) => sqlx::query("DELETE FROM links WHERE kind = $1 AND member_id = $2")
            .bind(kind)
            .bind(m),
        None => sqlx::query("DELETE FROM links WHERE kind = $1 AND household_id = $2")
            .bind(kind)
            .bind(me.household()),
    }
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "INSERT INTO links (token_hash, kind, household_id, member_id, made_by, expires)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))",
    )
    .bind(common::auth::token_hash(&token))
    .bind(kind)
    .bind(me.household())
    .bind(member)
    .bind(me.id())
    .bind(hours)
    .execute(&mut *conn)
    .await?;
    Ok(token)
}

/// Make the household's invite link token, replacing an earlier one
/// (NOD-7). A household that already has two members makes none.
pub async fn make_invite(db: &DbPool, me: &Me, session: &str) -> Result<String> {
    if me.partner.is_some() {
        return Err(ApiError::conflict("your household already has two members"));
    }
    let mut tx = db.begin().await?;
    let token = make_link(&mut tx, "invite", me, session, None, INVITE_DAYS * 24).await?;
    tx.commit().await?;
    Ok(token)
}

/// Make a reset link token for the partner's password, and tell them, in case
/// it isn't their partner who made it or they didn't ask for it (NOD-38).
pub async fn make_reset(db: &DbPool, me: &Me, session: &str) -> Result<String> {
    let (partner, name) = (me.partner()?.id, &me.partner()?.name);
    let mut tx = db.begin().await?;
    if !households::partner_resets(&mut tx, partner).await? {
        return Err(ApiError::conflict(format!(
            "{name} turned these links off; their recovery code or an emailed code sets a new password"
        )));
    }
    let token = make_link(&mut tx, "reset", me, session, Some(partner), RESET_HOURS).await?;
    let note = Note {
        member: partner,
        kind: "reset",
        request: None,
        title: format!("{} made a link to set your password", me.member.name),
        body: format!(
            "It works for {RESET_HOURS} hours. If you didn't ask for it, change your password, which ends it."
        ),
    };
    notify::add(&mut tx, note).await?;
    tx.commit().await?;
    Ok(token)
}

/// A link that still works.
struct Link {
    household: i64,
    /// Whose password a reset sets.
    member: Option<i64>,
    /// Who made it, and their name.
    maker: i64,
    from: String,
}

/// The live link behind `token`, `404` without one. Whoever made it, and
/// whoever a reset is for, is still here, and takes resets from a partner.
async fn live_link(conn: &mut PgConnection, kind: &str, token: &str, lock: bool) -> Result<Link> {
    let sql = format!(
        "SELECT l.household_id, l.member_id, l.made_by, m.name
         FROM links l JOIN members m ON m.id = l.made_by AND m.left_at IS NULL
         WHERE l.token_hash = $1 AND l.kind = $2 AND l.expires > now()
             AND NOT EXISTS (SELECT 1 FROM members t
                 JOIN members a ON a.id = coalesce(t.account_id, t.id)
                 WHERE t.id = l.member_id AND (t.left_at IS NOT NULL OR NOT a.partner_resets)) {}",
        if lock { "FOR UPDATE OF l" } else { "" }
    );
    let row = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(common::auth::token_hash(token))
        .bind(kind)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| dead_link(kind))?;
    Ok(Link {
        household: row.get("household_id"),
        member: row.get("member_id"),
        maker: row.get("made_by"),
        from: row.get("name"),
    })
}

/// The live link behind `token`, before a password is hashed for it: that is
/// slow, and anyone can make up a token (NOD-72). It is looked up again to use
/// it, after its household and member are locked, as whatever else ends links
/// locks those first.
async fn check_link(db: &DbPool, kind: &str, token: &str) -> Result<Link> {
    let mut conn = db.acquire().await?;
    live_link(&mut conn, kind, token, false).await
}

fn dead_link(kind: &str) -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "not_found",
        format!("this {kind} link has expired or was already used; ask for a new one"),
    )
}

/// What the join page shows: who sent the invite, and whether `me`, whoever
/// is signed in where it was opened, is who made it (NOD-7) or can join with
/// the account they have (NOD-86), and if it replaces their own household then.
pub async fn invite_info(db: &DbPool, token: &str, me: Option<&Me>) -> Result<Value> {
    let mut conn = db.acquire().await?;
    let link = live_link(&mut conn, "invite", token, false).await?;
    let mine = match me {
        Some(me) => households::all(&mut conn, me).await?,
        None => Vec::new(),
    };
    // a household makes invites only while there is one of them
    let own = mine.iter().any(|me| me.household() == link.household);
    let replaces = match me {
        Some(me) if !own => households::unused(&mut conn, me).await?,
        _ => false,
    };
    Ok(
        json!({ "from": link.from, "own": own, "account": me.is_some() && !own,
               "replaces": replaces }),
    )
}

/// When the household's live invite link ends, or null without one (NOD-7).
/// The link itself can't be shown again: only its hash is stored.
pub async fn invite_expires(db: &DbPool, me: &Me) -> Result<Value> {
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(expires) FROM links
         WHERE kind = 'invite' AND household_id = $1 AND expires > now()",
    )
    .bind(me.household())
    .fetch_optional(db)
    .await?;
    Ok(v.unwrap_or(Value::Null))
}

/// Join the household behind an invite as its second member, and sign in
/// (NOD-7). The link is used up, and the first member is told (NOD-27).
pub async fn join(db: &DbPool, token: &str, m: NewMember<'_>, client: &Client) -> Result<String> {
    let (username, _) = m.validate()?;
    check_link(db, "invite", token).await?;
    check_free(db, username.as_deref()).await?;
    if let Some((address, code)) = m.email {
        email::try_signup_code(db, address, code).await?;
    }
    let m = check_new_member(&m).await?;
    let mut tx = db.begin().await?;
    let household = hold_invite(&mut tx, token).await?;
    let id = insert_member(&mut tx, household, &m).await?;
    joined(&mut tx, household, id, &m.name).await?;
    let token = new_session(&mut tx, id, client).await?;
    tx.commit().await?;
    Ok(token)
}

/// The household that the invite `token` is to, locked, with room for one
/// more.
pub async fn hold_invite(conn: &mut PgConnection, token: &str) -> Result<i64> {
    let household = live_link(conn, "invite", token, false).await?.household;
    sqlx::query("SELECT id FROM households WHERE id = $1 FOR UPDATE")
        .bind(household)
        .execute(&mut *conn)
        .await?;
    live_link(conn, "invite", token, true).await?;
    let members: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM members WHERE household_id = $1 AND left_at IS NULL",
    )
    .bind(household)
    .fetch_one(&mut *conn)
    .await?;
    if members >= 2 {
        return Err(ApiError::conflict("this household already has two members"));
    }
    Ok(household)
}

/// Use up the invite to `household` that member `id`, called `name`, just
/// joined with, and tell the first member.
pub async fn joined(conn: &mut PgConnection, household: i64, id: i64, name: &str) -> Result<()> {
    sqlx::query("DELETE FROM links WHERE kind = 'invite' AND household_id = $1")
        .bind(household)
        .execute(&mut *conn)
        .await?;
    if let Some(member) = other_member(conn, household, id).await? {
        notify::add(
            conn,
            Note {
                member,
                kind: "joined",
                request: None,
                title: format!("{name} joined nod"),
                body: "You can set when they ask you.".to_string(),
            },
        )
        .await?;
    }
    Ok(())
}

/// Who else is in `household` with `member`, leaving out who left.
async fn other_member(conn: &mut PgConnection, household: i64, member: i64) -> Result<Option<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM members WHERE household_id = $1 AND id <> $2 AND left_at IS NULL",
    )
    .bind(household)
    .bind(member)
    .fetch_optional(&mut *conn)
    .await?)
}

/// See that `me`'s partner is still here, and can't leave until this is done:
/// leaving ends what the two of them share (NOD-98, NOD-99), so nothing more
/// may be shared while they do. First, before any other lock, as in [`leave`].
pub async fn both_stay(conn: &mut PgConnection, me: &Me) -> Result<()> {
    let partner = me.partner()?;
    sqlx::query("SELECT 1 FROM households WHERE id = $1 FOR SHARE")
        .bind(me.household())
        .execute(&mut *conn)
        .await?;
    if other_member(conn, me.household(), me.id()).await? != Some(partner.id) {
        return Err(ApiError::conflict(format!("{} left nod", partner.name)));
    }
    Ok(())
}

/// Delete the member's account and what is theirs, given their password
/// (NOD-76). `token` is the session they ask from. Their partner keeps what
/// they asked for themselves, and so the row of who left, by name only, as it
/// says who decided on it. Without a partner the whole household goes. Someone
/// in other households leaves this one alone and keeps their account (NOD-86).
/// Whether they did.
pub async fn leave(
    db: &DbPool,
    me: &Me,
    token: &str,
    password: &str,
    client: &Client,
) -> Result<bool> {
    confirm_password(db, me, Some(password), client).await?;
    let mut tx = db.begin().await?;
    // one at a time, so the second of two who leave at once is the last; what
    // is being asked for, which refers to the household, goes on
    sqlx::query("SELECT 1 FROM households WHERE id = $1 FOR NO KEY UPDATE")
        .bind(me.household())
        .execute(&mut *tx)
        .await?;
    // a password changed since the check ended this session
    still_signed_in(&mut tx, token).await?;
    let elsewhere = households::stay_elsewhere(&mut tx, me).await?;
    let Some(partner) = other_member(&mut tx, me.household(), me.id()).await? else {
        sqlx::query("DELETE FROM households WHERE id = $1")
            .bind(me.household())
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        tracing::info!("nod household deleted by its last member");
        return Ok(elsewhere);
    };
    // first, as what they do at the same time waits for this row
    sqlx::query(
        "UPDATE members SET left_at = now(), username = NULL, password_hash = '',
             recovery_hash = NULL, email = NULL, categories = NULL, account_id = NULL,
             quiet_from = NULL, quiet_to = NULL, quiet_tz = NULL, muted = '{}'
         WHERE id = $1",
    )
    .bind(me.id())
    .execute(&mut *tx)
    .await?;
    // the partner's spending stays what it was
    sqlx::query(
        "INSERT INTO small_buys (member_id, title, price_cents, category, at, logged)
         SELECT buyer_id, title, actual_cents, category, bought_at, bought_at FROM requests
         WHERE requester_id = $1 AND buyer_id = $2 AND state = 'bought'",
    )
    .bind(me.id())
    .bind(partner)
    .execute(&mut *tx)
    .await?;
    split::leave(&mut tx, me, partner).await?;
    for sql in [
        "DELETE FROM sessions WHERE member_id = $1",
        "DELETE FROM login_locks WHERE member_id = $1",
        "DELETE FROM links WHERE member_id = $1 OR made_by = $1",
        "DELETE FROM email_codes WHERE member_id = $1",
        "DELETE FROM agent_codes WHERE member_id = $1",
        "DELETE FROM agents WHERE member_id = $1",
        "DELETE FROM notifications WHERE member_id = $1",
        "DELETE FROM requests WHERE requester_id = $1",
        "DELETE FROM small_buys WHERE member_id = $1",
        "DELETE FROM wants WHERE member_id = $1",
        "DELETE FROM goals WHERE member_id = $1",
        "DELETE FROM no_buys WHERE member_id = $1",
        "DELETE FROM rule_changes WHERE member_id = $1",
        "DELETE FROM rules WHERE member_id = $1",
    ] {
        sqlx::query(sql).bind(me.id()).execute(&mut *tx).await?;
    }
    // what they saved for together was theirs, not the next partner's (NOD-98)
    sqlx::query("DELETE FROM shared_goals WHERE household_id = $1")
        .bind(me.household())
        .execute(&mut *tx)
        .await?;
    // a surprise of theirs isn't the next partner's to see (NOD-25)
    for sql in [
        "UPDATE requests SET gift = false WHERE requester_id = $1 AND gift",
        "UPDATE wants SET gift = false WHERE member_id = $1 AND gift",
    ] {
        sqlx::query(sql).bind(partner).execute(&mut *tx).await?;
    }
    // nor was a gift for them meant for the next one (NOD-94)
    surprise::show_all(&mut tx, partner).await?;
    // whoever paid is who is asked about returning it (NOD-61)
    sqlx::query("UPDATE requests SET return_ask_on = NULL, return_due = false WHERE buyer_id = $1")
        .bind(me.id())
        .execute(&mut *tx)
        .await?;
    notify::add(
        &mut tx,
        Note {
            member: partner,
            kind: "left",
            request: None,
            title: format!("{} left nod", me.member.name),
            body: "What you asked for is still here, and you can invite someone else.".to_string(),
        },
    )
    .await?;
    tx.commit().await?;
    Ok(elsewhere)
}

/// What the reset page shows: whose password it sets, and who made the
/// link (NOD-38).
pub async fn reset_info(db: &DbPool, token: &str) -> Result<Value> {
    let mut conn = db.acquire().await?;
    let link = live_link(&mut conn, "reset", token, false).await?;
    let (name, username): (String, String) =
        sqlx::query_as("SELECT name, username FROM members WHERE id = $1")
            .bind(link.member)
            .fetch_one(&mut *conn)
            .await?;
    Ok(json!({ "name": name, "username": username, "from": link.from }))
}

/// What ends with an account's old password: its sessions, agents, emailed
/// codes, and the links that were made with it or that would set it, in all of
/// its households. Whoever knew it or had one of their devices keeps no way
/// back in (NOD-9).
async fn end_access(conn: &mut PgConnection, account: i64) -> Result<()> {
    for sql in [
        "DELETE FROM email_codes WHERE member_id = $1",
        "DELETE FROM sessions WHERE member_id = $1",
        "DELETE FROM links l USING members m
         WHERE (m.id = $1 OR m.account_id = $1) AND m.id IN (l.member_id, l.made_by)",
        "DELETE FROM agent_codes c USING members m
         WHERE (m.id = $1 OR m.account_id = $1) AND c.member_id = m.id",
        "DELETE FROM agents a USING members m
         WHERE (m.id = $1 OR m.account_id = $1) AND a.member_id = m.id",
    ] {
        sqlx::query(sql).bind(account).execute(&mut *conn).await?;
    }
    Ok(())
}

/// Give `member` a password they set without knowing the old one: what the
/// old one gave access to ends, every lock lifts, a reset link is used up, and
/// this browser signs in.
async fn replace_password(
    conn: &mut PgConnection,
    member: i64,
    hash: &str,
    client: &Client,
) -> Result<SignedIn> {
    sqlx::query("UPDATE members SET password_hash = $2, last_seen = now() WHERE id = $1")
        .bind(member)
        .bind(hash)
        .execute(&mut *conn)
        .await?;
    end_access(conn, member).await?;
    sqlx::query("DELETE FROM login_locks WHERE member_id = $1")
        .bind(member)
        .execute(&mut *conn)
        .await?;
    Ok(SignedIn {
        member,
        recovery_code: renew_recovery(conn, member).await?,
        token: new_session(conn, member, client).await?,
    })
}

/// Set a new password with a reset link (NOD-38). Whoever made it is told, in
/// case it was made from a device of theirs by someone else.
pub async fn use_reset(
    db: &DbPool,
    token: &str,
    password: &str,
    client: &Client,
) -> Result<SignedIn> {
    validate_password(password)?;
    let link = check_link(db, "reset", token).await?;
    let member = link
        .member
        .ok_or_else(|| ApiError::internal("reset link"))?;
    let hash = hash_password(password).await?;
    let mut tx = db.begin().await?;
    sqlx::query("SELECT 1 FROM households WHERE id = $1 FOR NO KEY UPDATE")
        .bind(link.household)
        .execute(&mut *tx)
        .await?;
    let name: Option<String> =
        sqlx::query_scalar("SELECT name FROM members WHERE id = $1 FOR NO KEY UPDATE")
            .bind(member)
            .fetch_optional(&mut *tx)
            .await?;
    let name = name.ok_or_else(|| dead_link("reset"))?;
    live_link(&mut tx, "reset", token, true).await?;
    let signed = replace_password(&mut tx, member, &hash, client).await?;
    let note = Note {
        member: link.maker,
        kind: "reset",
        request: None,
        title: format!("{name} set a new password with your link"),
        body: "If you didn't make one, change your password too.".to_string(),
    };
    notify::add(&mut tx, note).await?;
    tx.commit().await?;
    Ok(signed)
}

/// Set a new password with a code that was emailed to whoever `who` names, by
/// username or address (NOD-82).
pub async fn recover_by_email(
    db: &DbPool,
    who: &str,
    code: &str,
    password: &str,
    client: &Client,
) -> Result<SignedIn> {
    let wrong = || {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            "wrong_login",
            "that code is wrong or has ended",
        )
    };
    validate_password(password)?;
    let mut member = None;
    // two may share an address, and each has a code of their own
    for id in email::named(db, who).await? {
        if email::try_code(db, id, Kind::Reset, code).await? {
            member = Some(id);
            break;
        }
    }
    let member = member.ok_or_else(wrong)?;
    let hash = hash_password(password).await?;
    let mut tx = db.begin().await?;
    let here: Option<i64> =
        sqlx::query_scalar("SELECT id FROM members WHERE id = $1 AND left_at IS NULL FOR UPDATE")
            .bind(member)
            .fetch_optional(&mut *tx)
            .await?;
    here.ok_or_else(wrong)?;
    // it must still be their code, so it works once
    let used = email::use_code(&mut tx, member, Kind::Reset, code).await?;
    used.ok_or_else(wrong)?;
    let signed = replace_password(&mut tx, member, &hash, client).await?;
    tx.commit().await?;
    Ok(signed)
}

/// Set a new password with the recovery code of whoever `who` names, by
/// username or address (NOD-75).
pub async fn recover(
    db: &DbPool,
    who: &str,
    code: &str,
    password: &str,
    client: &Client,
) -> Result<SignedIn> {
    // like a wrong password, not a lost session
    let wrong = || {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            "wrong_login",
            "wrong email, username, or recovery code",
        )
    };
    validate_password(password)?;
    let given = common::auth::recovery_hash(code);
    let member: i64 = sqlx::query_scalar(
        "SELECT id FROM members
         WHERE (username = $1 OR lower(email) = $1) AND recovery_hash = $2",
    )
    .bind(normalize_username(who))
    .bind(&given)
    .fetch_optional(db)
    .await?
    .ok_or_else(wrong)?;
    let hash = hash_password(password).await?;
    let mut tx = db.begin().await?;
    // it must still be their code, so it works once
    let theirs: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM members WHERE id = $1 AND recovery_hash = $2 FOR UPDATE",
    )
    .bind(member)
    .bind(&given)
    .fetch_optional(&mut *tx)
    .await?;
    theirs.ok_or_else(wrong)?;
    let signed = replace_password(&mut tx, member, &hash, client).await?;
    tx.commit().await?;
    Ok(signed)
}

/// Make the member a recovery code, given their password, in place of any
/// they had (NOD-75). `token` is the session they ask from.
pub async fn new_recovery(
    db: &DbPool,
    me: &Me,
    token: &str,
    password: &str,
    client: &Client,
) -> Result<String> {
    confirm_password(db, me, Some(password), client).await?;
    let mut tx = db.begin().await?;
    let code = set_recovery(&mut tx, me.account).await?;
    // a password changed since the check ended this session, and a code made
    // with the old one must not outlive it
    still_signed_in(&mut tx, token).await?;
    tx.commit().await?;
    Ok(code)
}

/// Whether the member has a recovery code (NOD-75).
pub async fn has_recovery(db: &DbPool, me: &Me) -> Result<bool> {
    Ok(
        sqlx::query_scalar("SELECT recovery_hash IS NOT NULL FROM members WHERE id = $1")
            .bind(me.account)
            .fetch_one(db)
            .await?,
    )
}

/// Count a wrong password for member `id` from `addr`, which locks the account
/// for that address at [`MAX_FAILED_LOGINS`] in a row. False if it is locked.
async fn count_wrong(db: &DbPool, id: i64, addr: &str) -> Result<bool> {
    let counted = sqlx::query(
        "INSERT INTO login_locks (member_id, addr, failures) VALUES ($1, $2, 1)
         ON CONFLICT (member_id, addr) DO UPDATE SET
             failures = CASE WHEN login_locks.failures + 1 >= $3
                 THEN 0 ELSE login_locks.failures + 1 END,
             locked_until = CASE WHEN login_locks.failures + 1 >= $3
                 THEN now() + make_interval(secs => $4) END,
             updated = now()
         WHERE login_locks.locked_until IS NULL OR login_locks.locked_until <= now()",
    )
    .bind(id)
    .bind(addr)
    .bind(MAX_FAILED_LOGINS)
    .bind(LOCK_SECS as f64)
    .execute(db)
    .await?
    .rows_affected();
    Ok(counted == 1)
}

/// Take back one [`count_wrong`], and the lock if that began it.
async fn uncount_wrong(db: &DbPool, id: i64, addr: &str) -> Result<()> {
    sqlx::query(
        "UPDATE login_locks SET locked_until = NULL,
             failures = CASE WHEN failures = 0 THEN $3 ELSE failures END - 1
         WHERE member_id = $1 AND addr = $2",
    )
    .bind(id)
    .bind(addr)
    .bind(MAX_FAILED_LOGINS)
    .execute(db)
    .await?;
    Ok(())
}

/// Check `password` against member `id` from `client`, giving the stored hash
/// that it matches, or none for a wrong one. It counts as wrong until it's
/// known to be right, so that guesses made at the same time count too. A right
/// one resets that address's count and moves a stale hash to today's rounds.
///
/// The password may be changed while this runs: what it lets someone do has to
/// see that the hash is the same ([`still_theirs`]) or their session is still
/// there ([`just_signed_in`]), in the transaction that does it.
async fn check_password(
    db: &DbPool,
    id: i64,
    password: &str,
    client: &Client,
) -> Result<Option<String>> {
    let hash: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM members WHERE id = $1")
            .bind(id)
            .fetch_optional(db)
            .await?;
    // none too when the account moved to another member meanwhile (NOD-86)
    let Some(hash) = hash.filter(|h| !h.is_empty()) else {
        return Ok(None);
    };
    if !count_wrong(db, id, &client.addr).await? {
        return Err(locked());
    }
    match common::auth::verify_password(password.to_string(), hash.clone()).await {
        Ok(true) => {}
        Ok(false) => return Ok(None),
        // it wasn't looked at
        Err(e) => {
            uncount_wrong(db, id, &client.addr).await?;
            return Err(hash_error(e));
        }
    }
    sqlx::query("DELETE FROM login_locks WHERE member_id = $1 AND addr = $2")
        .bind(id)
        .bind(&client.addr)
        .execute(db)
        .await?;
    sqlx::query("UPDATE members SET last_seen = now() WHERE id = $1")
        .bind(id)
        .execute(db)
        .await?;
    if common::crypto::password_needs_rehash(&hash) {
        let new = hash_password(password).await?;
        let moved = sqlx::query(
            "UPDATE members SET password_hash = $2 WHERE id = $1 AND password_hash = $3",
        )
        .bind(id)
        .bind(&new)
        .bind(&hash)
        .execute(db)
        .await?
        .rows_affected();
        if moved == 1 {
            return Ok(Some(new));
        }
    }
    Ok(Some(hash))
}

/// Whether `hash` is still member `id`'s, which it then stays until the
/// transaction `conn` is in ends.
async fn still_theirs(conn: &mut PgConnection, id: i64, hash: &str) -> Result<bool> {
    let row: Option<i32> = sqlx::query_scalar(
        "SELECT 1 FROM members WHERE id = $1 AND password_hash = $2 FOR NO KEY UPDATE",
    )
    .bind(id)
    .bind(hash)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.is_some())
}

/// Whether the session began so lately that whoever holds it just gave the
/// password, or none if it has ended.
pub async fn just_signed_in(conn: &mut PgConnection, token: &str) -> Result<Option<bool>> {
    Ok(sqlx::query_scalar(
        "SELECT created > now() - make_interval(mins => $2)
         FROM sessions WHERE token_hash = $1 AND expires > now()",
    )
    .bind(common::auth::token_hash(token))
    .bind(JUST_SIGNED_IN_MINUTES)
    .fetch_optional(&mut *conn)
    .await?)
}

/// A password changed since it was checked ended this session, and what the
/// old one was used for must not outlive it (NOD-9).
pub async fn still_signed_in(conn: &mut PgConnection, token: &str) -> Result<()> {
    match just_signed_in(conn, token).await? {
        Some(_) => Ok(()),
        None => Err(ApiError::unauthorized("sign in first")),
    }
}

/// Check that whoever answers for the member knows their password, as a
/// session may just be a phone left unlocked (NOD-68).
pub async fn confirm_password(
    db: &DbPool,
    me: &Me,
    password: Option<&str>,
    client: &Client,
) -> Result<()> {
    let password = password.filter(|p| !p.is_empty()).ok_or_else(|| {
        ApiError::new(
            StatusCode::FORBIDDEN,
            "password",
            "enter your nod password to allow this",
        )
    })?;
    if check_password(db, me.account, password, client)
        .await?
        .is_none()
    {
        return Err(wrong_password());
    }
    Ok(())
}

/// Hold off a change of the password that `member` signs in with, which ends
/// their sessions and disconnects their agents, until the transaction `conn`
/// is in ends.
pub async fn hold_password(conn: &mut PgConnection, member: i64) -> Result<()> {
    sqlx::query(
        "SELECT 1 FROM members WHERE id = (
             SELECT coalesce(account_id, id) FROM members WHERE id = $1) FOR SHARE",
    )
    .bind(member)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Take turns with whatever else `me` does, and with changes to their account,
/// until the transaction `conn` is in ends, or `401` if they just left
/// (NOD-76).
pub async fn take_turn(conn: &mut PgConnection, me: &Me) -> Result<()> {
    let here: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM members WHERE id IN ($1, $2) AND left_at IS NULL
             AND coalesce(account_id, id) = $2
         ORDER BY id FOR NO KEY UPDATE",
    )
    .bind(me.id())
    .bind(me.account)
    .fetch_all(&mut *conn)
    .await?;
    if here.contains(&me.id()) && here.contains(&me.account) {
        return Ok(());
    }
    Err(ApiError::unauthorized("sign in first"))
}

/// Spend what checking `password` costs, with no account to check it against.
async fn check_nothing(password: &str) -> Result<()> {
    common::auth::verify_nothing(password.to_string())
        .await
        .map_err(hash_error)
}

/// Check a password and start a session for whoever `who` names, by username or
/// address (NOD-95). An unknown one costs a hash too, so the failures look
/// alike.
pub async fn login(db: &DbPool, who: &str, password: &str, client: &Client) -> Result<String> {
    // a username has no @
    let by_address = who.contains('@');
    let wrong = || match by_address {
        true => wrong_address_login(),
        false => wrong_login(),
    };
    let found = if by_address {
        find_by_address(db, who, password, client).await?
    } else {
        find_by_username(db, who, password, client).await?
    };
    let (id, hash) = found.ok_or_else(wrong)?;
    let mut tx = db.begin().await?;
    if !still_theirs(&mut tx, id, &hash).await? {
        return Err(wrong());
    }
    let token = new_session(&mut tx, id, client).await?;
    tx.commit().await?;
    Ok(token)
}

/// The account of that username, with the stored hash that `password` matches,
/// or none.
async fn find_by_username(
    db: &DbPool,
    username: &str,
    password: &str,
    client: &Client,
) -> Result<Option<(i64, String)>> {
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM members WHERE username = $1")
        .bind(normalize_username(username))
        .fetch_optional(db)
        .await?;
    let Some(id) = id else {
        check_nothing(password).await?;
        return Ok(None);
    };
    let hash = check_password(db, id, password, client).await?;
    Ok(hash.map(|hash| (id, hash)))
}

/// The first of the accounts with that address whose stored hash `password`
/// matches, or none. One that is locked is passed over, as saying so would say
/// that it's there.
async fn find_by_address(
    db: &DbPool,
    address: &str,
    password: &str,
    client: &Client,
) -> Result<Option<(i64, String)>> {
    let mut wrong_for = Vec::new();
    for id in email::named(db, address).await? {
        match check_password(db, id, password, client).await {
            Ok(Some(hash)) => {
                // it wasn't a guess at the others
                for other in wrong_for {
                    uncount_wrong(db, other, &client.addr).await?;
                }
                return Ok(Some((id, hash)));
            }
            Ok(None) => wrong_for.push(id),
            Err(e) if e.code == "locked" => {}
            Err(e) => return Err(e),
        }
    }
    for _ in wrong_for.len()..ADDRESS_CHECKS {
        check_nothing(password).await?;
    }
    Ok(None)
}

/// End one session.
pub async fn logout(db: &DbPool, token: &str) -> Result<()> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(common::auth::token_hash(token))
        .execute(db)
        .await?;
    Ok(())
}

/// Change the password given the current one. What the old one gave access to
/// ends (NOD-9), and the session returned replaces this browser's.
pub async fn change_password(
    db: &DbPool,
    me: &Me,
    current: &str,
    new: &str,
    client: &Client,
) -> Result<SignedIn> {
    validate_password(new)?;
    let Some(was) = check_password(db, me.account, current, client).await? else {
        return Err(wrong_password());
    };
    let hash = hash_password(new).await?;
    let mut tx = db.begin().await?;
    if !still_theirs(&mut tx, me.account, &was).await? {
        return Err(wrong_password());
    }
    sqlx::query("UPDATE members SET password_hash = $2 WHERE id = $1")
        .bind(me.account)
        .bind(&hash)
        .execute(&mut *tx)
        .await?;
    end_access(&mut tx, me.account).await?;
    let signed = SignedIn {
        member: me.account,
        recovery_code: renew_recovery(&mut tx, me.account).await?,
        token: new_session(&mut tx, me.account, client).await?,
    };
    // they go on in the household they are looking at
    households::switch(&mut tx, me, &signed.token, me.id()).await?;
    tx.commit().await?;
    Ok(signed)
}

pub async fn rename(db: &DbPool, me: &Me, name: &str) -> Result<String> {
    let name = validate_name(name)?;
    sqlx::query("UPDATE members SET name = $2 WHERE id = $1")
        .bind(me.id())
        .bind(&name)
        .execute(db)
        .await?;
    Ok(name)
}

pub async fn set_tz(db: &DbPool, me: &Me, tz: &str) -> Result<String> {
    let tz = validate_tz(tz)?;
    sqlx::query("UPDATE households SET tz = $2 WHERE id = $1")
        .bind(me.household())
        .bind(&tz)
        .execute(db)
        .await?;
    Ok(tz)
}

/// The live sessions of the member, `token`'s first, then by last use.
pub async fn devices(db: &DbPool, me: &Me, token: &str) -> Result<Value> {
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', s.id, 'agent', s.agent, 'created', s.created,
             'last_used', s.last_used, 'current', s.token_hash = $2
         ) ORDER BY s.token_hash = $2 DESC, s.last_used DESC), '[]')
         FROM sessions s WHERE s.member_id = $1 AND s.expires > now()",
    )
    .bind(me.account)
    .bind(common::auth::token_hash(token))
    .fetch_one(db)
    .await?;
    Ok(v)
}

/// End one other session of the member; this browser's own ends by
/// signing out.
pub async fn end_session(db: &DbPool, me: &Me, id: i64, token: &str) -> Result<()> {
    let ended =
        sqlx::query("DELETE FROM sessions WHERE member_id = $1 AND id = $2 AND token_hash <> $3")
            .bind(me.account)
            .bind(id)
            .bind(common::auth::token_hash(token))
            .execute(db)
            .await?
            .rows_affected();
    if ended == 0 {
        return Err(ApiError::not_found("device"));
    }
    Ok(())
}

/// End every session of the member but `token`'s, returning how many.
pub async fn end_other_sessions(db: &DbPool, me: &Me, token: &str) -> Result<u64> {
    Ok(
        sqlx::query("DELETE FROM sessions WHERE member_id = $1 AND token_hash <> $2")
            .bind(me.account)
            .bind(common::auth::token_hash(token))
            .execute(db)
            .await?
            .rows_affected(),
    )
}

/// The member behind a live session token, with their partner and time
/// zone, and whether the session was just extended so its cookie should be
/// sent again. Someone in several households is who they are as `member`, if
/// one is asked for, or in the one this session shows (NOD-86), or as they sign
/// in if they aren't in that one anymore.
pub async fn session_me(
    db: &DbPool,
    token: &str,
    member: Option<i64>,
) -> Result<Option<(Me, bool)>> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "WITH s AS (
             SELECT member_id, acting_id, expires < now() + make_interval(days => $2) AS stale,
                 last_used < now() - make_interval(secs => $4) AS idle
             FROM sessions WHERE token_hash = $1 AND expires > now()
         ), u AS (
             UPDATE sessions SET last_used = now(),
                 expires = CASE WHEN (SELECT stale FROM s)
                     THEN now() + make_interval(days => $3) ELSE expires END
             WHERE token_hash = $1 AND ((SELECT stale FROM s) OR (SELECT idle FROM s))
         )
         SELECT {ME_COLUMNS}, s.stale
         FROM s JOIN members m ON m.id = coalesce($5,
                 (SELECT o.id FROM members o WHERE o.id = s.acting_id
                      AND o.account_id = s.member_id AND o.left_at IS NULL), s.member_id)
             AND coalesce(m.account_id, m.id) = s.member_id {ME_JOINS}"
    )))
    .bind(common::auth::token_hash(token))
    .bind(SESSION_REFRESH_DAYS as i32)
    .bind(SESSION_DAYS as i32)
    .bind(LAST_USED_SECS)
    .bind(member)
    .fetch_optional(db)
    .await?;
    if row.is_none() && member.is_some() && Box::pin(session_me(db, token, None)).await?.is_some() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "household",
            "you aren't in that household anymore",
        ));
    }
    Ok(row.map(|row| (Me::from_row(&row), row.get("stale"))))
}

/// Delete households nobody has joined, once they go [`UNJOINED_DAYS`]
/// without being used and have no invite out (NOD-6). One that somebody left
/// still has their row, and stays (NOD-76), as does one whose member signs in
/// to others with the account they have there (NOD-86).
async fn sweep_unjoined(db: &DbPool) -> Result<u64> {
    let n = sqlx::query(
        "DELETE FROM households h
         WHERE h.created < now() - make_interval(days => $1)
             AND (SELECT count(*) FROM members m WHERE m.household_id = h.id) < 2
             AND NOT EXISTS (
                 SELECT 1 FROM links l WHERE l.household_id = h.id AND l.expires > now())
             AND NOT EXISTS (
                 SELECT 1 FROM members m JOIN members a ON a.id = coalesce(m.account_id, m.id)
                     LEFT JOIN sessions s ON s.member_id = a.id
                 WHERE m.household_id = h.id
                     AND greatest(a.last_seen, s.last_used) > now() - make_interval(days => $1))
             AND NOT EXISTS (
                 SELECT 1 FROM members m JOIN members o ON o.account_id = m.id
                 WHERE m.household_id = h.id)",
    )
    .bind(UNJOINED_DAYS)
    .execute(db)
    .await?
    .rows_affected();
    if n > 0 {
        tracing::info!("nod deleted {n} households that nobody joined");
    }
    Ok(n)
}

/// Delete expired sessions and links, wrong password counts gone quiet, and
/// households nobody joined or uses, with the hourly cleanup (NOD-37).
pub async fn sweep(db: &DbPool) -> Result<u64> {
    // while the sessions that say when they were used are there
    let mut n = sweep_unjoined(db).await?;
    for sql in [
        "DELETE FROM sessions WHERE expires <= now()",
        "DELETE FROM links WHERE expires <= now()",
    ] {
        n += sqlx::query(sql).execute(db).await?.rows_affected();
    }
    n += sqlx::query(
        "DELETE FROM login_locks
         WHERE updated < now() - make_interval(hours => $1)
             AND (locked_until IS NULL OR locked_until <= now())",
    )
    .bind(LOCK_KEPT_HOURS)
    .execute(db)
    .await?
    .rows_affected();
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_are_lower_case_and_plain() {
        assert_eq!(validate_username("  Ada_L ").unwrap(), "ada_l");
        for bad in ["ab", &"a".repeat(25), "a b", "ädä", "a!", ""] {
            assert_eq!(validate_username(bad).unwrap_err().code, "invalid");
        }
    }

    #[test]
    fn a_username_made_from_a_name_can_be_one() {
        assert_eq!(username_from("Mary Ann", None).unwrap(), "maryann");
        assert_eq!(username_from("Mary Ann", Some(42)).unwrap(), "maryann0042");
        // too little of it is left without digits
        for (name, with) in [("Al", "al2345"), ("\u{674e}", "nod012345")] {
            assert_eq!(username_from(name, None), None);
            assert_eq!(username_from(name, Some(12_345)).unwrap(), with);
        }
        let long = "x".repeat(MAX_NAME_CHARS);
        for name in ["Al", "O'Brien-Smith", "\u{674e}", "...", &long] {
            let made = username_from(name, Some(u32::MAX)).unwrap();
            assert_eq!(validate_username(&made).unwrap(), made);
        }
    }

    #[test]
    fn random_numbers_differ() {
        let some: std::collections::HashSet<u32> = (0..8).map(|_| random_u32().unwrap()).collect();
        assert!(some.len() > 1);
    }

    #[test]
    fn names_are_trimmed_plain_and_short() {
        assert_eq!(validate_name("  James ").unwrap(), "James");
        assert!(validate_name("").is_err());
        assert!(validate_name("   ").is_err());
        assert!(validate_name("a\u{7}b").is_err());
        assert!(validate_name(&"x".repeat(MAX_NAME_CHARS)).is_ok());
        assert!(validate_name(&"x".repeat(MAX_NAME_CHARS + 1)).is_err());
    }

    #[test]
    fn time_zones_must_be_known() {
        assert_eq!(
            validate_tz(" America/New_York ").unwrap(),
            "America/New_York"
        );
        assert_eq!(validate_tz("UTC").unwrap(), "UTC");
        assert!(validate_tz("Mars/Olympus").is_err());
        assert!(validate_tz("").is_err());
    }
}
