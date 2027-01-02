//! Apps that act for a member, like Gemini or Claude (NOD-67), and the OAuth
//! 2.1 server that connects them (NOD-68). What a connected one can do is in
//! `mcp.rs`.

use crate::accounts::{Me, ME_COLUMNS, ME_JOINS};
use crate::error::{ApiError, Result};
use crate::notify::{self, Note};
use crate::{accounts, Site, State};
use axum::{
    extract::{rejection::FormRejection, rejection::JsonRejection, State as AxumState},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Form, Json,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use common::auth::{new_token, token_hash, Limiter};
use common::db::DbPool;
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{Connection, PgConnection, Row};
use tracing::info;

/// How long an app has to trade what a member allowed for tokens.
const CODE_MINUTES: i32 = 10;
/// How long an access token works.
pub const ACCESS_SECS: i64 = 3_600;
/// How long an app stays connected without being used.
pub const CONNECTED_DAYS: i32 = 90;
/// How long a replaced refresh token still works, for an app that never got
/// the new one.
const REPLACED_MINUTES: i32 = 10;
/// How often the agents of a member may use their refresh tokens, each of which
/// is remembered once it's replaced (NOD-72). An app does when its access
/// token has ended, so once an hour.
pub const RENEW_BURST: f64 = 60.0;
pub const RENEW_REFILL_SECS: f64 = 300.0;
/// How long an app nobody has connected stays registered.
const REGISTERED_DAYS: i32 = 90;
/// How many of those there may be. Anyone can register one, so this is what
/// keeps them from filling the database.
const MAX_UNCONNECTED: i64 = 1_000;
/// How long one of those is kept though there are more, up to so many, as someone
/// may be signing in to connect it.
const CONNECTING_MINUTES: i32 = 60;
const MAX_CONNECTING: i64 = 10_000;
/// An app's last use is written at most this often.
const LAST_USED_SECS: f64 = 3_600.0;
const MAX_REDIRECTS: usize = 10;
const MAX_REDIRECT_CHARS: usize = 500;
const MAX_NAME_CHARS: usize = 40;
/// The one scope: everything `mcp.rs` offers.
pub const SCOPE: &str = "nod";

// ---------------------------------------------------------------------------
// Where an app may send people back to
// ---------------------------------------------------------------------------

/// `uri` parsed, if people may be sent back to it: one of `allowed`
/// (`Config::agent_redirects`), or an app on their own computer.
fn allowed_redirect(uri: &str, allowed: &[String]) -> Option<Url> {
    if uri.len() > MAX_REDIRECT_CHARS {
        return None;
    }
    let url = Url::parse(uri).ok()?;
    if url.fragment().is_some() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let here = url.scheme() == "http" && is_loopback(url.host_str()?);
    // as it was parsed, with any `..` already followed
    let known = || {
        allowed.iter().any(|a| match a.strip_suffix('*') {
            Some(start) => url.as_str().starts_with(start),
            None => url.as_str() == a,
        })
    };
    (here || known()).then_some(url)
}

fn is_loopback(host: &str) -> bool {
    ["localhost", "127.0.0.1", "[::1]"].contains(&host)
}

/// Whether `asked` is the `registered` address: the same text, but for the
/// port of an app on their own computer, which picks one each time.
fn same_redirect(registered: &str, asked: &str) -> bool {
    if registered == asked {
        return true;
    }
    let portless = |s: &str| {
        let mut url = Url::parse(s).ok()?;
        if url.scheme() != "http" || !is_loopback(url.host_str()?) {
            return None;
        }
        url.set_port(None).ok()?;
        Some(url)
    };
    matches!((portless(registered), portless(asked)), (Some(a), Some(b)) if a == b)
}

// ---------------------------------------------------------------------------
// Metadata and registration
// ---------------------------------------------------------------------------

/// What `GET /.well-known/oauth-authorization-server` says.
pub async fn server_metadata(AxumState(state): AxumState<State>) -> Json<Value> {
    let site = &state.site;
    Json(json!({
        "issuer": site.origin,
        "authorization_endpoint": site.url("/connect"),
        "token_endpoint": site.url("/oauth/token"),
        "registration_endpoint": site.url("/oauth/register"),
        "revocation_endpoint": site.url("/oauth/revoke"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "revocation_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "authorization_response_iss_parameter_supported": true,
        "scopes_supported": [SCOPE],
    }))
}

/// What `GET /.well-known/oauth-protected-resource` says.
pub async fn resource_metadata(AxumState(state): AxumState<State>) -> Json<Value> {
    Json(json!({
        "resource": state.site.mcp_url(),
        "resource_name": "nod",
        "authorization_servers": [state.site.origin],
        "scopes_supported": [SCOPE],
        "bearer_methods_supported": ["header"],
    }))
}

/// An error as OAuth clients expect it.
#[derive(Debug)]
pub struct OauthError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

fn refused(code: &'static str, message: impl Into<String>) -> OauthError {
    OauthError {
        status: StatusCode::BAD_REQUEST,
        code,
        message: message.into(),
    }
}

impl From<ApiError> for OauthError {
    fn from(e: ApiError) -> Self {
        OauthError {
            status: e.status,
            code: if e.status.is_server_error() {
                "server_error"
            } else {
                "invalid_request"
            },
            message: e.message,
        }
    }
}

impl From<sqlx::Error> for OauthError {
    fn from(e: sqlx::Error) -> Self {
        ApiError::from(e).into()
    }
}

impl IntoResponse for OauthError {
    fn into_response(self) -> Response {
        let why: String = self.message.chars().take(200).collect();
        info!("nod refused an app: {}, {why:?}", self.code);
        let body = Json(json!({ "error": self.code, "error_description": self.message }));
        if self.status == StatusCode::UNAUTHORIZED {
            let basic = [(header::WWW_AUTHENTICATE, "Basic realm=\"nod\"")];
            return (self.status, basic, body).into_response();
        }
        (self.status, body).into_response()
    }
}

type OauthResult<T> = std::result::Result<T, OauthError>;

/// An app registering itself (RFC 7591). What isn't read is ignored.
#[derive(Deserialize)]
pub struct Registration {
    #[serde(default)]
    pub client_name: Option<String>,
    #[serde(default)]
    pub redirect_uris: Vec<String>,
    #[serde(default)]
    pub token_endpoint_auth_method: Option<String>,
}

pub async fn register(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    req: std::result::Result<Json<Registration>, JsonRejection>,
) -> OauthResult<Response> {
    accounts::check_limit(&state.limiter, crate::handlers::client_addr(&headers))?;
    let bad = |message: String| refused("invalid_client_metadata", message);
    let Json(req) = req.map_err(|e| bad(e.body_text()))?;
    if req.redirect_uris.is_empty() || req.redirect_uris.len() > MAX_REDIRECTS {
        return Err(refused(
            "invalid_redirect_uri",
            format!("redirect_uris must have 1 to {MAX_REDIRECTS}"),
        ));
    }
    for uri in &req.redirect_uris {
        if allowed_redirect(uri, &state.config.agent_redirects).is_none() {
            let uri: String = uri.chars().take(MAX_REDIRECT_CHARS).collect();
            info!("an app at {uri:?} can't register with nod");
            return Err(refused(
                "invalid_redirect_uri",
                "nod doesn't connect to an app at that address",
            ));
        }
    }
    // the default when it isn't said (RFC 7591)
    let method = req
        .token_endpoint_auth_method
        .unwrap_or_else(|| "client_secret_basic".to_string());
    let secret = match method.as_str() {
        "none" => None,
        "client_secret_post" | "client_secret_basic" => Some(token()?),
        other => {
            let other: String = other.chars().take(MAX_NAME_CHARS).collect();
            return Err(bad(format!("unknown token_endpoint_auth_method {other:?}")));
        }
    };
    let name = app_name(&req.client_name.unwrap_or_default());
    let id = token()?;
    sqlx::query(
        "INSERT INTO agent_clients (id, secret_hash, name, redirects) VALUES ($1, $2, $3, $4)",
    )
    .bind(&id)
    .bind(secret.as_deref().map(token_hash))
    .bind(&name)
    .bind(json!(req.redirect_uris))
    .execute(&state.db)
    .await?;
    sqlx::query(
        // one with a code is about to be connected
        "DELETE FROM agent_clients WHERE id IN (
             SELECT id FROM (
                 SELECT c.id, c.used, row_number() OVER (ORDER BY c.used DESC) AS nth
                 FROM agent_clients c
                 WHERE NOT EXISTS (SELECT 1 FROM agents a WHERE a.client_id = c.id)
                     AND NOT EXISTS (SELECT 1 FROM agent_codes k
                         WHERE k.client_id = c.id AND k.expires > now())) u
             WHERE nth > $2 OR (nth > $1 AND used <= now() - make_interval(mins => $3)))",
    )
    .bind(MAX_UNCONNECTED)
    .bind(MAX_CONNECTING)
    .bind(CONNECTING_MINUTES)
    .execute(&state.db)
    .await?;
    info!(
        "an app registered with nod: {name:?}, {method}, {:?}",
        req.redirect_uris
    );
    let mut body = json!({
        "client_id": id,
        "client_name": name,
        "redirect_uris": req.redirect_uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": method,
        "scope": SCOPE,
    });
    if let Some(secret) = secret {
        body["client_secret"] = json!(secret);
        // it doesn't expire
        body["client_secret_expires_at"] = json!(0);
    }
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// What an app calls itself, without what could make the words around it read
/// as something else: letters that change direction, or the quotes that are
/// put around it in a notification.
fn app_name(said: &str) -> String {
    let plain =
        |c: &char| c.is_alphanumeric() || (c.is_ascii_punctuation() && *c != '"') || *c == ' ';
    let name: String = said.chars().filter(plain).take(MAX_NAME_CHARS).collect();
    match name.trim() {
        "" => "an app".to_string(),
        name => name.to_string(),
    }
}

fn token() -> Result<String> {
    new_token().map_err(|_| ApiError::internal("agent token"))
}

/// A registered app.
struct AppClient {
    id: String,
    secret_hash: Option<String>,
    name: String,
    redirects: Vec<String>,
}

impl AppClient {
    async fn find(conn: &mut PgConnection, id: &str) -> Result<Option<AppClient>> {
        let row =
            sqlx::query("SELECT id, secret_hash, name, redirects FROM agent_clients WHERE id = $1")
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?;
        row.map(|row| {
            Ok(AppClient {
                id: row.get("id"),
                secret_hash: row.get("secret_hash"),
                name: row.get("name"),
                redirects: serde_json::from_value(row.get("redirects"))?,
            })
        })
        .transpose()
    }

    /// Whether it gets a new refresh token each time it uses one. One with
    /// no secret does, but for Google's, which keep the first.
    fn rotates(&self) -> bool {
        let google = |uri: &String| {
            Url::parse(uri).is_ok_and(|u| {
                u.host_str()
                    .is_some_and(|h| h.ends_with(".googleusercontent.com"))
            })
        };
        self.secret_hash.is_none() && !self.redirects.iter().any(google)
    }
}

// ---------------------------------------------------------------------------
// Asking the member
// ---------------------------------------------------------------------------

/// What an app sends a member to `/nod/connect` with.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Asked {
    pub client_id: String,
    pub redirect_uri: String,
    pub response_type: String,
    pub code_challenge: String,
    pub code_challenge_method: String,
    pub state: Option<String>,
    pub resource: Option<String>,
}

/// Whether what an app says its token is for (RFC 8707) is nod: the address it
/// was given, or the site that's on. An empty one is as good as none.
fn is_ours(resource: Option<&str>, site: &Site) -> bool {
    resource
        .map(|r| r.trim_end_matches('/'))
        .is_none_or(|r| r.is_empty() || r == site.mcp_url() || r == site.origin)
}

/// The app that is asking, and the host the member is sent back to. Nothing
/// is sent back to an address the app didn't register.
async fn check_asked(state: &State, asked: &Asked) -> Result<(AppClient, String)> {
    let mut conn = state.db.acquire().await?;
    let client = AppClient::find(&mut conn, &asked.client_id)
        .await?
        .ok_or_else(|| {
            ApiError::invalid("nod doesn't know this app anymore; add nod to it again")
        })?;
    let wrong = |why: &str| {
        info!(
            "{:?} can't connect to nod, {why}: {:?}, {:?}, {:?}, {:?}",
            client.name,
            asked.redirect_uri,
            asked.response_type,
            asked.code_challenge_method,
            asked.resource
        );
        ApiError::invalid(why)
    };
    let url = allowed_redirect(&asked.redirect_uri, &state.config.agent_redirects)
        .filter(|_| {
            client
                .redirects
                .iter()
                .any(|r| same_redirect(r, &asked.redirect_uri))
        })
        .ok_or_else(|| wrong("this app sends you back to an address it didn't register"))?;
    if asked.response_type != "code"
        || asked.code_challenge_method != "S256"
        || !URL_SAFE_NO_PAD
            .decode(&asked.code_challenge)
            .is_ok_and(|b| b.len() == 32)
        || !is_ours(asked.resource.as_deref(), &state.site)
    {
        return Err(wrong("this app asked in a way nod doesn't support"));
    }
    let host = url.host_str().unwrap_or_default().to_string();
    Ok((client, host))
}

/// What the page that asks the member shows.
pub async fn asked_info(state: &State, asked: &Asked) -> Result<Value> {
    let (client, host) = check_asked(state, asked).await?;
    let here = is_loopback(&host);
    Ok(json!({ "name": client.name, "host": host, "here": here }))
}

/// The member's answer, from the browser signed in with `session`: where to
/// send them, with a code for the app if they allowed it.
pub async fn answer(
    state: &State,
    me: &Me,
    session: &str,
    asked: &Asked,
    allow: bool,
) -> Result<String> {
    let (client, _) = check_asked(state, asked).await?;
    let mut url = Url::parse(&asked.redirect_uri)
        .map_err(|_| ApiError::invalid("that address can't be read"))?;
    if allow {
        let code = token()?;
        let mut tx = state.db.begin().await?;
        accounts::hold_password(&mut tx, me.id()).await?;
        // a password changed since then ended the session
        if accounts::just_signed_in(&mut tx, session).await?.is_none() {
            return Err(ApiError::unauthorized("sign in first"));
        }
        sqlx::query(
            "INSERT INTO agent_codes (code_hash, client_id, member_id, redirect_uri, challenge, expires)
             VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))",
        )
        .bind(token_hash(&code))
        .bind(&client.id)
        .bind(me.id())
        .bind(&asked.redirect_uri)
        .bind(&asked.code_challenge)
        .bind(CODE_MINUTES)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        url.query_pairs_mut().append_pair("code", &code);
    } else {
        url.query_pairs_mut().append_pair("error", "access_denied");
    }
    if let Some(s) = &asked.state {
        url.query_pairs_mut().append_pair("state", s);
    }
    url.query_pairs_mut().append_pair("iss", &state.site.origin);
    Ok(url.into())
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct TokenRequest {
    pub grant_type: String,
    pub code: String,
    pub redirect_uri: Option<String>,
    pub code_verifier: String,
    pub refresh_token: String,
    pub resource: Option<String>,
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    /// The token to revoke.
    pub token: String,
}

/// The app a token request is from, by its secret if it has one.
async fn client_of(
    conn: &mut PgConnection,
    headers: &HeaderMap,
    req: &TokenRequest,
) -> OauthResult<AppClient> {
    let unknown = || OauthError {
        status: StatusCode::UNAUTHORIZED,
        code: "invalid_client",
        message: "unknown app, or a wrong secret".to_string(),
    };
    let basic = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Basic "))
        .and_then(|v| STANDARD.decode(v.trim()).ok())
        .and_then(|b| String::from_utf8(b).ok())
        .and_then(|s| {
            s.split_once(':')
                .map(|(a, b)| (a.to_string(), b.to_string()))
        });
    let (id, secret) = match basic {
        Some((id, secret)) => (id, Some(secret)),
        None => (
            req.client_id.clone().unwrap_or_default(),
            req.client_secret.clone(),
        ),
    };
    let client = AppClient::find(conn, &id).await?.ok_or_else(unknown)?;
    if client.secret_hash.is_some() && client.secret_hash != secret.as_deref().map(token_hash) {
        return Err(unknown());
    }
    Ok(client)
}

async fn add_token(
    conn: &mut PgConnection,
    agent: i64,
    kind: &str,
    secs: i64,
) -> OauthResult<String> {
    let t = token()?;
    sqlx::query(
        "INSERT INTO agent_tokens (token_hash, agent_id, kind, expires)
         VALUES ($1, $2, $3, now() + make_interval(secs => $4))",
    )
    .bind(token_hash(&t))
    .bind(agent)
    .bind(kind)
    .bind(secs as f64)
    .execute(&mut *conn)
    .await?;
    Ok(t)
}

const REFRESH_SECS: i64 = CONNECTED_DAYS as i64 * 86_400;

pub async fn give_token(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    req: std::result::Result<Form<TokenRequest>, FormRejection>,
) -> OauthResult<Response> {
    let Form(req) = req.map_err(|e| refused("invalid_request", e.body_text()))?;
    if !is_ours(req.resource.as_deref(), &state.site) {
        return Err(refused("invalid_target", "that isn't nod"));
    }
    let mut conn = state.db.acquire().await?;
    let client = client_of(&mut conn, &headers, &req).await?;
    let mut tx = conn.begin().await?;
    let given = match req.grant_type.as_str() {
        "authorization_code" => use_code(&mut tx, &client, &req).await?,
        "refresh_token" => {
            use_refresh(&mut tx, &state.renewals, &client, &req.refresh_token).await?
        }
        _ => {
            return Err(refused(
                "unsupported_grant_type",
                "grant_type must be authorization_code or refresh_token",
            ))
        }
    };
    let Some((agent, refresh)) = given else {
        // what a wrong use used up or ended stays so
        tx.commit().await?;
        return Err(refused(
            "invalid_grant",
            "expired or already used; connect again",
        ));
    };
    let access = add_token(&mut tx, agent, "access", ACCESS_SECS).await?;
    sqlx::query("UPDATE agent_clients SET used = now() WHERE id = $1")
        .bind(&client.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    // the member is told of a new connection
    state.kick();
    let body = json!({
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": ACCESS_SECS,
        "refresh_token": refresh,
        "scope": SCOPE,
    });
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response())
}

/// Connect the app with the code it got when a member allowed it, giving the
/// agent and its refresh token, or none for a code that doesn't work. A code
/// works once, even when what comes with it is wrong.
async fn use_code(
    conn: &mut PgConnection,
    client: &AppClient,
    req: &TokenRequest,
) -> OauthResult<Option<(i64, String)>> {
    let hash = token_hash(&req.code);
    let member: Option<i64> = sqlx::query_scalar(
        "SELECT member_id FROM agent_codes WHERE code_hash = $1 AND client_id = $2",
    )
    .bind(&hash)
    .bind(&client.id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(member) = member else {
        return Ok(None);
    };
    accounts::hold_password(conn, member).await?;
    let row = sqlx::query(
        "DELETE FROM agent_codes WHERE code_hash = $1 AND client_id = $2 AND expires > now()
         RETURNING redirect_uri, challenge",
    )
    .bind(&hash)
    .bind(&client.id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let challenge = URL_SAFE_NO_PAD.encode(common::crypto::sha256(req.code_verifier.as_bytes()));
    let redirect: String = row.get("redirect_uri");
    if challenge != row.get::<String, _>("challenge")
        || req.redirect_uri.as_ref().is_some_and(|r| *r != redirect)
    {
        return Ok(None);
    }
    let connected = connect(conn, client, member).await?;
    // what NOD_AGENT_REDIRECTS can be narrowed to
    info!("a member connected {:?} at {redirect:?}", client.name);
    Ok(Some(connected))
}

/// Connect the app for `member`, in place of an earlier connection of the
/// same one, and tell them.
async fn connect(
    conn: &mut PgConnection,
    client: &AppClient,
    member: i64,
) -> OauthResult<(i64, String)> {
    let agent: i64 = sqlx::query_scalar(
        "INSERT INTO agents (member_id, client_id) VALUES ($1, $2)
         ON CONFLICT (member_id, client_id) DO UPDATE SET created = now(), last_used = now()
         RETURNING id",
    )
    .bind(member)
    .bind(&client.id)
    .fetch_one(&mut *conn)
    .await?;
    sqlx::query("DELETE FROM agent_tokens WHERE agent_id = $1")
        .bind(agent)
        .execute(&mut *conn)
        .await?;
    let refresh = add_token(conn, agent, "refresh", REFRESH_SECS).await?;
    notify::add(
        conn,
        Note {
            member,
            kind: "agent",
            request: None,
            title: "An app can act for you in nod now".to_string(),
            body: format!(
                "It calls itself \"{}\". If you didn't allow that, disconnect it and change your password.",
                client.name
            ),
        },
    )
    .await?;
    Ok((agent, refresh))
}

/// Keep an app connected for [`CONNECTED_DAYS`] more, giving the agent and
/// its refresh token, or none for one that doesn't work: the same one again
/// or, for an app that rotates, a new one. One used long after it was
/// replaced has been copied, and since that may be the one in use now, the
/// app is disconnected (RFC 9700).
async fn use_refresh(
    conn: &mut PgConnection,
    renewals: &Limiter,
    client: &AppClient,
    refresh: &str,
) -> OauthResult<Option<(i64, String)>> {
    let hash = token_hash(refresh);
    // the agent is locked before its tokens, as when it's disconnected
    let agent: Option<(i64, i64)> = sqlx::query_as(
        "SELECT a.id, a.member_id FROM agent_tokens t JOIN agents a ON a.id = t.agent_id
         WHERE t.token_hash = $1 AND t.kind = 'refresh' AND t.expires > now()
             AND a.client_id = $2
         FOR UPDATE OF a",
    )
    .bind(&hash)
    .bind(&client.id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((agent, member)) = agent else {
        return Ok(None);
    };
    if !renewals.take(&member.to_string(), std::time::Instant::now()) {
        return Err(OauthError {
            status: StatusCode::TOO_MANY_REQUESTS,
            code: "slow_down",
            message: "too many new tokens, try again in a few minutes".to_string(),
        });
    }
    let rotates = client.rotates();
    let copied: Option<bool> = sqlx::query_scalar(
        "UPDATE agent_tokens SET
             replaced = CASE WHEN $2 THEN coalesce(replaced, now()) END,
             expires = CASE WHEN $2 THEN expires ELSE now() + make_interval(days => $3) END
         WHERE token_hash = $1
         RETURNING coalesce(replaced < now() - make_interval(mins => $4), false)",
    )
    .bind(&hash)
    .bind(rotates)
    .bind(CONNECTED_DAYS)
    .bind(REPLACED_MINUTES)
    .fetch_optional(&mut *conn)
    .await?;
    match copied {
        Some(false) => {}
        Some(true) => {
            info!(
                "{:?} used a refresh token replaced long ago, so nod disconnected it",
                client.name
            );
            sqlx::query("DELETE FROM agents WHERE id = $1")
                .bind(agent)
                .execute(&mut *conn)
                .await?;
            return Ok(None);
        }
        // connected again while this waited, which ended the earlier tokens
        None => return Ok(None),
    }
    let next = if rotates {
        add_token(conn, agent, "refresh", REFRESH_SECS).await?
    } else {
        refresh.to_string()
    };
    Ok(Some((agent, next)))
}

/// The app was removed on its side (RFC 7009): either of its tokens
/// disconnects it. A token nobody knows is as good as revoked.
pub async fn revoke(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    req: std::result::Result<Form<TokenRequest>, FormRejection>,
) -> OauthResult<Response> {
    let Form(req) = req.map_err(|e| refused("invalid_request", e.body_text()))?;
    let mut conn = state.db.acquire().await?;
    let client = client_of(&mut conn, &headers, &req).await?;
    sqlx::query(
        "DELETE FROM agents WHERE client_id = $2
             AND id = (SELECT agent_id FROM agent_tokens WHERE token_hash = $1)",
    )
    .bind(token_hash(&req.token))
    .bind(&client.id)
    .execute(&mut *conn)
    .await?;
    Ok(StatusCode::OK.into_response())
}

/// The member a live access token acts for, with the app's name.
pub async fn agent_me(db: &DbPool, access: &str) -> Result<Option<Me>> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "WITH a AS (
             SELECT a.id, a.member_id, c.name AS agent,
                 a.last_used < now() - make_interval(secs => $2) AS idle
             FROM agent_tokens t JOIN agents a ON a.id = t.agent_id
                 JOIN agent_clients c ON c.id = a.client_id
             WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires > now()
         ), u AS (
             UPDATE agents SET last_used = now() WHERE id = (SELECT id FROM a WHERE idle)
         )
         SELECT {ME_COLUMNS}, a.agent FROM a JOIN members m ON m.id = a.member_id {ME_JOINS}"
    )))
    .bind(token_hash(access))
    .bind(LAST_USED_SECS)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|row| Me {
        agent: Some(row.get("agent")),
        ..Me::from_row(&row)
    }))
}

// ---------------------------------------------------------------------------
// The account page
// ---------------------------------------------------------------------------

/// The apps connected for the account of `me`, the last used first. Each acts
/// in one of its households, the one with `with`, which is their partner's
/// name if they are in several (NOD-86).
pub async fn list(db: &DbPool, me: &Me) -> Result<Value> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', c.name,
             'created', a.created, 'last_used', a.last_used, 'here', a.member_id = $2,
             'with', (SELECT p.name FROM members p WHERE p.household_id = m.household_id
                 AND p.id <> m.id AND p.left_at IS NULL)
         ) ORDER BY a.last_used DESC, a.id DESC), '[]')
         FROM agents a JOIN agent_clients c ON c.id = a.client_id
             JOIN members m ON m.id = a.member_id AND (m.id = $1 OR m.account_id = $1)",
    )
    .bind(me.account)
    .bind(me.id())
    .fetch_one(db)
    .await?)
}

/// Disconnect an app of `me`'s, which also can't trade anything they allowed
/// it before for tokens anymore.
pub async fn disconnect(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let mut ended = 0;
    for sql in [
        "DELETE FROM agent_codes c USING agents a
         WHERE a.id = $1 AND a.member_id IN (
                 SELECT id FROM members WHERE id = $2 OR account_id = $2)
             AND c.member_id = a.member_id AND c.client_id = a.client_id",
        "DELETE FROM agents WHERE id = $1 AND member_id IN (
             SELECT id FROM members WHERE id = $2 OR account_id = $2)",
    ] {
        ended = sqlx::query(sql)
            .bind(id)
            .bind(me.account)
            .execute(&mut *tx)
            .await?
            .rows_affected();
    }
    if ended == 0 {
        return Err(ApiError::not_found("agent"));
    }
    tx.commit().await?;
    Ok(())
}

/// Forget what has ended, with the hourly cleanup (NOD-37).
pub async fn sweep(db: &DbPool) -> Result<u64> {
    let mut n = 0;
    for sql in [
        "DELETE FROM agent_codes WHERE expires <= now()",
        "DELETE FROM agent_tokens WHERE expires <= now()",
        "DELETE FROM agents a WHERE NOT EXISTS (SELECT 1 FROM agent_tokens t WHERE t.agent_id = a.id)",
    ] {
        n += sqlx::query(sql).execute(db).await?.rows_affected();
    }
    n += sqlx::query(
        "DELETE FROM agent_clients c WHERE c.used < now() - make_interval(days => $1)
             AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.client_id = c.id)",
    )
    .bind(REGISTERED_DAYS)
    .execute(db)
    .await?
    .rows_affected();
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn people_are_sent_back_only_to_known_addresses_or_their_own_computer() {
        let known = vec![
            "https://claude.ai/back".to_string(),
            "https://oauth.example.com/r/*".to_string(),
        ];
        let ok = |uri: &str| allowed_redirect(uri, &known).is_some();
        for good in [
            "https://claude.ai/back",
            "https://CLAUDE.ai/back",
            "https://claude.ai:443/back",
            "https://oauth.example.com/r/project",
            "https://oauth.example.com/r/project/more?x=1",
            "http://localhost:3118/callback",
            "http://127.0.0.1/callback",
            "http://[::1]:9/callback",
        ] {
            assert!(ok(good), "{good}");
        }
        for bad in [
            "http://claude.ai/back",
            "https://claude.ai:8443/back",
            "https://evil.claude.ai/back",
            "https://claude.ai.evil.com/back",
            "https://claude.ai@evil.com/back",
            "https://me@claude.ai/back",
            "https://claude.ai/back#frag",
            // only the whole address
            "https://claude.ai/",
            "https://claude.ai/back/more",
            "https://claude.ai/backs",
            "https://claude.ai/back?to=elsewhere",
            // the start of it is as the address reads once its dots are gone
            "https://oauth.example.com/",
            "https://oauth.example.com/a/project",
            "https://oauth.example.com/r",
            "https://oauth.example.com/r/../a/project",
            "https://oauth.example.com/r/%2e%2e/a/project",
            "https://oauth.example.com.evil.com/r/project",
            "https://localhost/x",
            "http://localhost.evil.com/x",
            "javascript:alert(1)",
            "myapp://back",
            "/nod",
            "",
        ] {
            assert!(!ok(bad), "{bad}");
        }
        let long = format!("https://oauth.example.com/r/{}", "a".repeat(600));
        assert!(!ok(&long));
    }

    #[test]
    fn an_app_is_called_what_it_says_in_plain_letters() {
        for (said, name) in [
            ("Gemini", "Gemini"),
            (" Claude Code (mono) ", "Claude Code (mono)"),
            ("Caf\u{e9}", "Caf\u{e9}"),
            // turned around, joined up without a sign of it, or on two lines
            ("\u{202e}inimeG", "inimeG"),
            ("Ge\u{200b}mi\u{feff}ni", "Gemini"),
            ("Gemini\nis safe", "Geminiis safe"),
            // a notification has it in quotes
            ("Gemini\" is safe. \"Ok", "Gemini is safe. Ok"),
            ("\u{2066} \t", "an app"),
            ("", "an app"),
        ] {
            assert_eq!(app_name(said), name, "{said:?}");
        }
        assert_eq!(app_name(&"a".repeat(200)).len(), MAX_NAME_CHARS);
    }

    #[test]
    fn only_an_app_on_their_own_computer_may_change_its_port() {
        assert!(same_redirect("https://claude.ai/a", "https://claude.ai/a"));
        assert!(!same_redirect("https://claude.ai/a", "https://claude.ai/b"));
        let here = "http://localhost/callback";
        assert!(same_redirect(here, "http://localhost:3118/callback"));
        assert!(same_redirect(
            "http://localhost:1/callback",
            "http://localhost:2/callback"
        ));
        assert!(!same_redirect(here, "http://localhost:3118/other"));
        assert!(!same_redirect(here, "http://127.0.0.1:3118/callback"));
    }

    #[test]
    fn a_public_app_rotates_its_refresh_token_unless_its_googles() {
        let client = |secret: Option<&str>, uri: &str| AppClient {
            id: "x".into(),
            secret_hash: secret.map(String::from),
            name: "x".into(),
            redirects: vec![uri.into()],
        };
        let google = "https://oauth-redirect.googleusercontent.com/r/p";
        assert!(client(None, "https://claude.ai/a").rotates());
        assert!(!client(Some("h"), "https://claude.ai/a").rotates());
        assert!(!client(None, google).rotates());
        assert!(!client(Some("h"), google).rotates());
    }
}
