use crate::accounts::{self, Me, NewMember, SignedIn};
use crate::agents::{self, Asked};
use crate::categories;
use crate::email;
use crate::error::{ApiError, Result};
use crate::export;
use crate::goals::{self, Goal};
use crate::hearing::{self, Hearing, Quiet};
use crate::households;
use crate::items;
use crate::no_buy;
use crate::purchases::{self, Correction, Record, SmallBuy, SmallEdit};
use crate::requests::{self, Bought, Decision, Draft, Worth};
use crate::rules::{self, Rules};
use crate::todos;
use crate::uses::{self, Used};
use crate::wants::{self, Want};
use crate::{push, returns, subs, summary, surprise, Site, State};
use axum::{
    body::Body,
    extract::{FromRequestParts, Path, Query, Request, State as AxumState},
    http::{header, request::Parts, HeaderMap, HeaderValue, StatusCode, Uri},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
    Json,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use serde::Deserialize;
use serde_json::{json, Value};

pub const SESSION_COOKIE: &str = "nod_session";
pub use common::auth::CLIENT_IP_HEADER;

/// The session cookie: http-only, secure, `SameSite=Lax`, for all of nod's
/// pages at `site` (NOD-8).
pub fn session_cookie(site: &Site, token: &str) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE, token.to_string()))
        .secure(true)
        .http_only(true)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(accounts::SESSION_DAYS))
        .path(site.home())
        .build()
}

fn expired_cookie(site: &Site) -> Cookie<'static> {
    Cookie::build(SESSION_COOKIE).path(site.home()).build()
}

fn session_token(jar: &CookieJar) -> Option<String> {
    jar.get(SESSION_COOKIE).map(|c| c.value().to_string())
}

/// Names the member that a page is of, for someone in several households: what
/// is done there is done in that household, whichever another page or device
/// went to since (NOD-86). A download, which can't have a header, has it as
/// `member` in its address.
const MEMBER_HEADER: &str = "x-nod-member";

/// The cookies of a request, and the member that the page it came from is of.
pub struct Browser {
    cookies: CookieJar,
    member: Option<i64>,
}

impl<S: Send + Sync> FromRequestParts<S> for Browser {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &S,
    ) -> std::result::Result<Self, Self::Rejection> {
        let named = parts
            .headers
            .get(MEMBER_HEADER)
            .and_then(|v| v.to_str().ok())
            .or_else(|| {
                let query = parts.uri.query()?;
                query.split('&').find_map(|q| q.strip_prefix("member="))
            });
        // one that can't be read is nobody's, rather than as if not named
        let member = named.map(|m| m.parse().unwrap_or(0));
        let cookies = CookieJar::from_request_parts(parts, state).await?;
        Ok(Browser { cookies, member })
    }
}

/// The signed in member, or `401`. A session near its end is extended and its
/// cookie sent again.
async fn signed_in(state: &State, from: Browser) -> Result<(Me, CookieJar)> {
    let Browser {
        cookies: jar,
        member,
    } = from;
    let Some(token) = session_token(&jar) else {
        return Err(ApiError::unauthorized("sign in first"));
    };
    let Some((me, extended)) = accounts::session_me(&state.db, &token, member).await? else {
        return Err(ApiError::unauthorized("sign in first"));
    };
    accounts::check_pace(state, &me)?;
    let jar = if extended {
        jar.add(session_cookie(&state.site, &token))
    } else {
        jar
    };
    Ok((me, jar))
}

pub fn client_addr(headers: &HeaderMap) -> Option<&str> {
    headers.get(CLIENT_IP_HEADER).and_then(|v| v.to_str().ok())
}

/// Count a password check against the client's address, and say who the
/// client is for the lock and the session's device.
fn limit(state: &State, headers: &HeaderMap) -> Result<common::auth::Client> {
    accounts::check_limit(&state.limiter, client_addr(headers))?;
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    Ok(common::auth::Client::new(client_addr(headers), agent))
}

/// The answer to a new password or account, with the recovery code that came
/// with it, if one did, to be shown once (NOD-75).
fn signed_in_json(signed: &SignedIn) -> Json<Value> {
    let mut body = json!({ "ok": true });
    if let Some(code) = &signed.recovery_code {
        body["recovery_code"] = json!(code);
    }
    Json(body)
}

/// Replace this browser's session with `token`'s, ending the old one.
async fn sign_in(state: &State, jar: CookieJar, token: &str) -> Result<CookieJar> {
    if let Some(old) = session_token(&jar) {
        accounts::logout(&state.db, &old).await?;
    }
    Ok(jar.add(session_cookie(&state.site, token)))
}

fn ok() -> Json<Value> {
    Json(json!({ "ok": true }))
}

/// A body that must be json, even when empty, so a cross-site form can't
/// send it.
#[derive(Deserialize)]
pub struct Empty {}

/// Refuse what another site makes a browser ask of the api. `SameSite=Lax`
/// sends the cookie along when it opens an address, and getting notifications
/// marks them seen (NOD-80).
pub async fn same_site(req: Request, next: Next) -> Response {
    let from = req.headers().get("sec-fetch-site");
    if from.is_some_and(|v| v.as_bytes() == b"cross-site") {
        return ApiError::forbidden("open nod to do that").into_response();
    }
    next.run(req).await
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

/// A page: the shell, or, on the host nod shares, a redirect to the same page
/// on its own if it has one (NOD-73).
pub async fn page(state: AxumState<State>, uri: Uri) -> Response {
    match moved(&state, &uri) {
        Some(there) => there,
        None => index(state).await,
    }
}

/// The first page: the shell, or the public page to someone who has no
/// session (NOD-77).
pub async fn first_page(state: AxumState<State>, jar: CookieJar, uri: Uri) -> Response {
    match session_token(&jar) {
        Some(_) => page(state, uri).await,
        None => about(state, uri).await,
    }
}

/// The public page, for anyone. Search engines may list it on nod's own host,
/// and on no other (NOD-77).
pub async fn about(state: AxumState<State>, uri: Uri) -> Response {
    if let Some(there) = moved(&state, &uri) {
        return there;
    }
    let mut response = document(&state, "about.html").await;
    if state.site.base.is_empty() && response.status().is_success() {
        response
            .headers_mut()
            .insert("x-robots-tag", HeaderValue::from_static("all"));
    }
    response
}

/// The redirect to the page at `uri` on nod's own host, from the one it
/// shares.
fn moved(state: &State, uri: &Uri) -> Option<Response> {
    let own = state.moved_to()?;
    let page = uri.path_and_query().map_or("/", |p| p.as_str());
    Some(Redirect::permanent(&own.url(page)).into_response())
}

/// The app shell for every page; the api decides what it shows.
pub async fn index(AxumState(state): AxumState<State>) -> Response {
    document(&state, "index.html").await
}

/// What a page may load, and from where: nothing but nod's own files
/// (NOD-80).
const POLICY: &str = "default-src 'none'; script-src 'self'; \
    style-src 'self'; font-src 'self'; \
    img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; \
    form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/// A document in the assets, as it is where nod is served.
async fn document(state: &State, name: &str) -> Response {
    match tokio::fs::read_to_string(format!("crates/nod/assets/{name}")).await {
        Ok(html) => {
            let headers = [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CONTENT_SECURITY_POLICY, POLICY),
                // the address of an invite or a reset is a secret
                (header::REFERRER_POLICY, "same-origin"),
            ];
            let html = crate::client::with_versions(state.site.document(html));
            (headers, html).into_response()
        }
        Err(e) => {
            tracing::error!("nod {name} read error: {e:?}");
            (StatusCode::INTERNAL_SERVER_ERROR, "content error").into_response()
        }
    }
}

/// On nod's own host, a path that is no page: the shell, which shows the first
/// page (NOD-73).
pub async fn not_found(state: AxumState<State>) -> Response {
    let mut response = index(state).await;
    if response.status().is_success() {
        *response.status_mut() = StatusCode::NOT_FOUND;
    }
    response
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

pub async fn me(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let mut body = me.to_json();
    let mut conn = state.db.acquire().await?;
    body["to_decide"] = json!(requests::to_decide(&mut conn, &me).await?);
    body["households"] = households::list(&mut conn, &me).await?;
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct HouseholdRequest {
    /// Left out where they sign in with their address (NOD-95).
    pub username: Option<String>,
    pub password: String,
    pub name: String,
    pub tz: String,
    pub email: Option<String>,
    pub code: Option<String>,
}

/// The answer to someone signing up whose address was just sent a code: the
/// same is asked again with the code in it (NOD-87).
fn code_sent() -> Response {
    let body = json!({ "ok": true, "code_sent": true, "minutes": email::CODE_MINUTES });
    Json(body).into_response()
}

/// The code someone signs up with, none if they left it empty.
fn given_code(code: &Option<String>) -> Option<&str> {
    code.as_deref().map(str::trim).filter(|c| !c.is_empty())
}

/// The username someone signs up with, or none if they left it out and have an
/// `address` to sign in with instead (NOD-95). Without either it is an empty
/// one, which is refused as too short.
fn given_username<'a>(username: &'a Option<String>, address: &Option<String>) -> Option<&'a str> {
    let given = username.as_deref().filter(|u| !u.trim().is_empty());
    given.or(address.is_none().then_some(""))
}

/// Create a household and an account, once the code emailed for it is given
/// (NOD-6, NOD-87).
pub async fn create_household(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<HouseholdRequest>,
) -> Result<Response> {
    if !state.config.signup_open {
        return Err(ApiError::forbidden(
            "nod isn't taking new households right now",
        ));
    }
    let client = limit(&state, &headers)?;
    let address = email::to_sign_up(&state, req.email.as_deref())?;
    let code = given_code(&req.code);
    let new = NewMember {
        username: given_username(&req.username, &address),
        password: &req.password,
        name: &req.name,
        email: address.as_deref().zip(code),
    };
    if let (Some(address), None) = (&address, code) {
        accounts::check_create(&state.db, &req.tz, &new).await?;
        email::ask_to_sign_up(&state, address, &client).await?;
        return Ok(code_sent());
    }
    let signed =
        accounts::create_household(&state.db, &state.signups, &req.tz, new, &client).await?;
    let jar = sign_in(&state, jar, &signed.token).await?;
    Ok((jar, no_store(), signed_in_json(&signed)).into_response())
}

#[derive(Deserialize)]
pub struct LoginRequest {
    /// A username or an email address.
    pub username: String,
    pub password: String,
}

pub async fn login(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<LoginRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let token = accounts::login(&state.db, &req.username, &req.password, &client).await?;
    let jar = sign_in(&state, jar, &token).await?;
    Ok((jar, ok()).into_response())
}

pub async fn logout(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(_): Json<Empty>,
) -> Result<Response> {
    if let Some(token) = session_token(&jar) {
        accounts::logout(&state.db, &token).await?;
    }
    Ok((jar.remove(expired_cookie(&state.site)), ok()).into_response())
}

/// The answer to being in one more household, with the recovery code that
/// came with it, if one did, to be shown once (NOD-75).
fn added_json(added: &households::Added) -> Json<Value> {
    let mut body = json!({ "member": added.member });
    if let Some(code) = &added.recovery_code {
        body["recovery_code"] = json!(code);
    }
    Json(body)
}

#[derive(Deserialize)]
pub struct AnotherRequest {
    pub name: String,
    pub tz: String,
    #[serde(default)]
    pub password: Option<String>,
}

/// Start another household with the account that is signed in (NOD-86).
pub async fn start_another(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<AnotherRequest>,
) -> Result<Response> {
    if !state.config.signup_open {
        return Err(ApiError::forbidden(
            "nod isn't taking new households right now",
        ));
    }
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    confirm(&state, &headers, &me, &session, req.password.as_deref()).await?;
    let client = common::auth::Client::new(client_addr(&headers), None);
    let new = (req.name.as_str(), req.tz.as_str());
    let added = households::start(&state.db, &state.signups, &me, &session, new, &client).await?;
    Ok((jar, no_store(), added_json(&added)).into_response())
}

#[derive(Deserialize)]
pub struct JoinAsRequest {
    pub token: String,
    pub name: String,
    #[serde(default)]
    pub password: Option<String>,
}

/// Join a household with the account that is signed in (NOD-86).
pub async fn join_as(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<JoinAsRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    confirm(&state, &headers, &me, &session, req.password.as_deref()).await?;
    let added = households::join(&state.db, &me, &session, &req.token, &req.name).await?;
    state.kick();
    Ok((jar, no_store(), added_json(&added)).into_response())
}

#[derive(Deserialize)]
pub struct SwitchRequest {
    pub member: i64,
}

/// Show another of the account's households on this device (NOD-86).
pub async fn switch_household(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(req): Json<SwitchRequest>,
) -> Result<Response> {
    // from whichever is shown, as that may be one they left
    let from = Browser {
        cookies: jar,
        member: None,
    };
    let (me, jar) = signed_in(&state, from).await?;
    let session = session_token(&jar).unwrap_or_default();
    let mut tx = state.db.begin().await?;
    households::switch(&mut tx, &me, &session, req.member).await?;
    tx.commit().await?;
    Ok((jar, ok()).into_response())
}

#[derive(Deserialize)]
pub struct PartnerLinksRequest {
    pub allow: bool,
    #[serde(default)]
    pub password: Option<String>,
}

/// Say whether the partner may make links that set the member's password
/// (NOD-38). Allowing it takes the password, as it lets someone else in.
pub async fn partner_links(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<PartnerLinksRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    if req.allow {
        confirm(&state, &headers, &me, &session, req.password.as_deref()).await?;
    }
    households::allow_partner_resets(&state.db, &me, &session, req.allow).await?;
    Ok((jar, ok()).into_response())
}

fn link_url(state: &State, kind: &str, token: &str) -> String {
    state.site.url(&format!("/{kind}/{token}"))
}

/// A response that holds a secret link, so no cache keeps it.
fn no_store() -> [(header::HeaderName, &'static str); 1] {
    [(header::CACHE_CONTROL, "no-store")]
}

/// A link lets whoever has it into the household, so making one takes the
/// password, unless they just signed in: a session may be a phone left
/// unlocked (NOD-68).
#[derive(Deserialize)]
pub struct LinkRequest {
    #[serde(default)]
    pub password: Option<String>,
}

pub async fn make_invite(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<LinkRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    confirm(&state, &headers, &me, &session, req.password.as_deref()).await?;
    let token = accounts::make_invite(&state.db, &me, &session).await?;
    let body = json!({ "url": link_url(&state, "join", &token), "days": accounts::INVITE_DAYS });
    Ok((jar, no_store(), Json(body)).into_response())
}

/// When the invite link already out ends, so the invite page can say that a
/// new one replaces it, and whether making one takes the password.
pub async fn invite_status(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    let expires = accounts::invite_expires(&state.db, &me).await?;
    let password = needs_password(&state, &session).await?;
    Ok((
        jar,
        Json(json!({ "expires": expires, "password": password })),
    )
        .into_response())
}

pub async fn invite_info(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(token): Path<String>,
) -> Result<Json<Value>> {
    let me = match session_token(&jar) {
        Some(session) => accounts::session_me(&state.db, &session, None).await?,
        None => None,
    };
    let me = me.as_ref().map(|(me, _)| me);
    Ok(Json(accounts::invite_info(&state.db, &token, me).await?))
}

#[derive(Deserialize)]
pub struct JoinRequest {
    pub token: String,
    /// Left out where they sign in with their address (NOD-95).
    pub username: Option<String>,
    pub password: String,
    pub name: String,
    pub email: Option<String>,
    pub code: Option<String>,
}

/// Join a household with a new account, once the code emailed for it is given
/// (NOD-7, NOD-87).
pub async fn join(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<JoinRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let address = email::to_sign_up(&state, req.email.as_deref())?;
    let code = given_code(&req.code);
    let new = NewMember {
        username: given_username(&req.username, &address),
        password: &req.password,
        name: &req.name,
        email: address.as_deref().zip(code),
    };
    if let (Some(address), None) = (&address, code) {
        accounts::check_join(&state.db, &req.token, &new).await?;
        email::ask_to_sign_up(&state, address, &client).await?;
        return Ok(code_sent());
    }
    let token = accounts::join(&state.db, &req.token, new, &client).await?;
    state.kick();
    let jar = sign_in(&state, jar, &token).await?;
    Ok((jar, ok()).into_response())
}

pub async fn make_reset(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<LinkRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    confirm(&state, &headers, &me, &session, req.password.as_deref()).await?;
    let token = accounts::make_reset(&state.db, &me, &session).await?;
    state.kick();
    let body = json!({ "url": link_url(&state, "reset", &token), "hours": accounts::RESET_HOURS });
    Ok((jar, no_store(), Json(body)).into_response())
}

pub async fn reset_info(
    AxumState(state): AxumState<State>,
    Path(token): Path<String>,
) -> Result<Json<Value>> {
    Ok(Json(accounts::reset_info(&state.db, &token).await?))
}

#[derive(Deserialize)]
pub struct UseResetRequest {
    pub token: String,
    pub password: String,
}

pub async fn use_reset(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<UseResetRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let signed = accounts::use_reset(&state.db, &req.token, &req.password, &client).await?;
    email::tell_password(&state, signed.member);
    state.kick();
    let jar = sign_in(&state, jar, &signed.token).await?;
    Ok((jar, no_store(), signed_in_json(&signed)).into_response())
}

#[derive(Deserialize)]
pub struct RecoverRequest {
    /// A username or an email address.
    pub username: String,
    pub code: String,
    pub password: String,
}

/// Whether codes can be emailed, for the pages that ask for one to set a
/// password (NOD-82) or to sign up (NOD-87), and whether signing up takes a
/// username, which it doesn't where it takes an address (NOD-95).
pub async fn ways_to_recover(AxumState(state): AxumState<State>) -> Json<Value> {
    let email = state.mailer.is_some();
    Json(json!({ "email": email, "username": !email }))
}

#[derive(Deserialize)]
pub struct EmailResetRequest {
    /// A username or an email address.
    pub who: String,
}

/// Email a code to set a new password. The answer is the same whoever is
/// asked for (NOD-82).
pub async fn email_reset(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    Json(req): Json<EmailResetRequest>,
) -> Result<Response> {
    accounts::check_limit(&state.codes, client_addr(&headers))?;
    email::send_reset(&state, req.who)?;
    let body = json!({ "ok": true, "minutes": email::CODE_MINUTES });
    Ok(Json(body).into_response())
}

/// Set a new password with a recovery code or an emailed one, and sign in
/// (NOD-75, NOD-82).
pub async fn recover(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<RecoverRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (db, who, code, password) = (&state.db, &req.username, &req.code, &req.password);
    let signed = if common::auth::is_email_code(code) {
        accounts::recover_by_email(db, who, code, password, &client).await?
    } else {
        accounts::recover(db, who, code, password, &client).await?
    };
    email::tell_password(&state, signed.member);
    let jar = sign_in(&state, jar, &signed.token).await?;
    Ok((jar, no_store(), signed_in_json(&signed)).into_response())
}

#[derive(Deserialize)]
pub struct RecoveryRequest {
    pub password: String,
}

/// Make the member a recovery code (NOD-75).
pub async fn new_recovery(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<RecoveryRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    let code = accounts::new_recovery(&state.db, &me, &session, &req.password, &client).await?;
    Ok((jar, no_store(), Json(json!({ "recovery_code": code }))).into_response())
}

#[derive(Deserialize)]
pub struct EmailRequest {
    pub address: String,
    pub password: String,
}

/// Send a code to an address, to show that it's theirs (NOD-81).
pub async fn ask_email(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<EmailRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    email::ask(&state, &me, &session, &req.address, &req.password, &client).await?;
    Ok((jar, ok()).into_response())
}

#[derive(Deserialize)]
pub struct EmailCodeRequest {
    pub code: String,
}

pub async fn confirm_email(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<EmailCodeRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    email::confirm(&state, &me, &req.code).await?;
    state.kick();
    Ok((jar, ok()).into_response())
}

pub async fn remove_email(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<RecoveryRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    email::remove(&state, &me, &session, &req.password, &client).await?;
    Ok((jar, ok()).into_response())
}

#[derive(Deserialize)]
pub struct LeaveRequest {
    pub password: String,
}

/// Delete the member's account (NOD-76), or, if it is in other households too,
/// only leave this one (NOD-86).
pub async fn leave(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<LeaveRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    let elsewhere = accounts::leave(&state.db, &me, &session, &req.password, &client).await?;
    state.kick();
    if elsewhere {
        return Ok((jar, ok()).into_response());
    }
    Ok((jar.remove(expired_cookie(&state.site)), ok()).into_response())
}

pub async fn account(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let token = session_token(&jar).unwrap_or_default();
    let mut body = me.to_json();
    body["recovery"] = json!(accounts::has_recovery(&state.db, &me).await?);
    body["email"] = email::status(&state, &me).await?;
    body["devices"] = accounts::devices(&state.db, &me, &token).await?;
    body["agents"] = agents::list(&state.db, &me).await?;
    body["agent_url"] = json!(state.site.mcp_url());
    // to make a link for their partner's password, and to be in one more
    // household
    body["password"] = json!(needs_password(&state, &token).await?);
    let mut conn = state.db.acquire().await?;
    body["households"] = households::list(&mut conn, &me).await?;
    body["max_households"] = json!(households::MAX_HOUSEHOLDS);
    // whether each may make a link for the other's
    body["resets"] = json!(households::partner_resets(&mut conn, me.id()).await?);
    if let Some(p) = &me.partner {
        body["partner_resets"] = json!(households::partner_resets(&mut conn, p.id).await?);
    }
    Ok((jar, Json(body)).into_response())
}

/// A file to save rather than show, named for the day it was made.
fn file(jar: CookieJar, me: &Me, of: &str, kind: &'static str, body: Body) -> Response {
    let today = jiff::Timestamp::now()
        .to_zoned_datetime(me.time_zone())
        .date();
    let ext = if kind.starts_with("text/csv") {
        "csv"
    } else {
        "json"
    };
    let headers = [
        (header::CONTENT_TYPE, kind.to_string()),
        (
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"nod-{of}-{today}.{ext}\""),
        ),
    ];
    (jar, headers, body).into_response()
}

/// Everything nod has about the member, as json (NOD-78).
pub async fn export_everything(
    AxumState(state): AxumState<State>,
    jar: Browser,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    export::check(&state.copies, &me)?;
    let body = export::everything(state.db.clone(), me.clone());
    Ok(file(jar, &me, "everything", "application/json", body))
}

/// What the member paid, as a csv (NOD-78).
pub async fn export_payments(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    export::check(&state.copies, &me)?;
    let body = export::payments(state.db.clone(), me.clone());
    Ok(file(jar, &me, "payments", "text/csv; charset=utf-8", body))
}

/// Whether connecting an app, or making a link, takes the member's password:
/// not right after signing in, which took it.
async fn needs_password(state: &State, session: &str) -> Result<bool> {
    let mut conn = state.db.acquire().await?;
    Ok(accounts::just_signed_in(&mut conn, session).await? != Some(true))
}

/// Check the password if it's needed for what `me` does from `session`.
async fn confirm(
    state: &State,
    headers: &HeaderMap,
    me: &Me,
    session: &str,
    password: Option<&str>,
) -> Result<()> {
    if needs_password(state, session).await? {
        let client = limit(state, headers)?;
        accounts::confirm_password(&state.db, me, password, &client).await?;
    }
    Ok(())
}

/// What the page that asks whether to connect an app shows (NOD-68).
pub async fn connect_info(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Query(asked): Query<Asked>,
) -> Result<Response> {
    let (_, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    let mut body = agents::asked_info(&state, &asked).await?;
    body["password"] = json!(needs_password(&state, &session).await?);
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct ConnectAnswer {
    pub allow: bool,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(flatten)]
    pub asked: Asked,
}

pub async fn connect(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<ConnectAnswer>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let session = session_token(&jar).unwrap_or_default();
    if req.allow {
        confirm(&state, &headers, &me, &session, req.password.as_deref()).await?;
    }
    let to = agents::answer(&state, &me, &session, &req.asked, req.allow).await?;
    Ok((jar, no_store(), Json(json!({ "to": to }))).into_response())
}

pub async fn disconnect_agent(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<DeviceRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    agents::disconnect(&state.db, &me, req.id).await?;
    Ok((jar, ok()).into_response())
}

#[derive(Deserialize)]
pub struct PasswordRequest {
    pub current: String,
    pub new: String,
}

pub async fn change_password(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: Browser,
    Json(req): Json<PasswordRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (me, jar) = signed_in(&state, jar).await?;
    let signed = accounts::change_password(&state.db, &me, &req.current, &req.new, &client).await?;
    email::tell_password(&state, signed.member);
    let jar = jar.add(session_cookie(&state.site, &signed.token));
    Ok((jar, no_store(), signed_in_json(&signed)).into_response())
}

#[derive(Deserialize)]
pub struct NameRequest {
    pub name: String,
}

pub async fn rename(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<NameRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let name = accounts::rename(&state.db, &me, &req.name).await?;
    Ok((jar, Json(json!({ "name": name }))).into_response())
}

#[derive(Deserialize)]
pub struct TzRequest {
    pub tz: String,
}

pub async fn set_tz(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<TzRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let tz = accounts::set_tz(&state.db, &me, &req.tz).await?;
    Ok((jar, Json(json!({ "tz": tz }))).into_response())
}

#[derive(Deserialize)]
pub struct DeviceRequest {
    pub id: i64,
}

pub async fn sign_out_device(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<DeviceRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let token = session_token(&jar).unwrap_or_default();
    accounts::end_session(&state.db, &me, req.id, &token).await?;
    Ok((jar, ok()).into_response())
}

pub async fn sign_out_others(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let token = session_token(&jar).unwrap_or_default();
    let ended = accounts::end_other_sessions(&state.db, &me, &token).await?;
    Ok((jar, Json(json!({ "ended": ended }))).into_response())
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

pub async fn get_rules(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let mut conn = state.db.acquire().await?;
    let mine = rules::load(&mut conn, me.id()).await?;
    let partner = match &me.partner {
        Some(p) => rules::to_json(&rules::load(&mut conn, p.id).await?),
        None => Value::Null,
    };
    let body = json!({
        "mine": rules::to_json(&mine),
        "mine_text": { "tiers": mine.tiers_text() },
        "changes": rules::changes(&mut conn, me.id()).await?,
        "partner": partner,
        "allowance": summary::allowance(&mut conn, me.id(), &me).await?,
        "buys": summary::buys(&mut conn, me.id(), &me).await?,
        "rated": summary::rated(&mut conn, me.id()).await?,
        "uses": uses::by_category(&mut conn, me.id()).await?,
        "earlier": summary::earlier(&mut conn, me.id()).await?,
        "often": summary::often(&mut conn, me.id()).await?,
        "no_buy": no_buy::load(&mut conn, &me, me.id()).await?,
        "categories": categories::both(&mut conn, &me).await?,
        "max_items": items::MAX_ITEMS,
        "can_split": me.partner.is_some(),
    });
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct CategoriesRequest {
    #[serde(default)]
    pub who: Option<String>,
    #[serde(flatten)]
    pub change: categories::Change,
}

/// Change the member's categories or their partner's (NOD-85).
pub async fn change_categories(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<CategoriesRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let member = me.whose(req.who.as_deref())?;
    categories::change(&state.db, &me, member, &req.change).await?;
    state.kick();
    let mut conn = state.db.acquire().await?;
    let body = json!({ "categories": categories::both(&mut conn, &me).await? });
    Ok((jar, Json(body)).into_response())
}

pub async fn set_partner_rules(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<Rules>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let changes = rules::set_for_partner(&state.db, &me, req).await?;
    state.kick();
    Ok((jar, Json(json!({ "changes": changes }))).into_response())
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

pub async fn home(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let body = summary::home(&state.db, &me).await?;
    Ok((jar, Json(body)).into_response())
}

async fn request_response(state: &State, me: &Me, jar: CookieJar, id: i64) -> Result<Response> {
    let body = requests::view(&state.db, me, id).await?;
    Ok((jar, Json(body)).into_response())
}

/// Something asked for or logged, and the want it's from, if any (NOD-65).
#[derive(Deserialize)]
pub struct FromWant<T> {
    #[serde(default)]
    pub want: Option<i64>,
    #[serde(flatten)]
    pub it: T,
}

pub async fn create_request(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<FromWant<Draft>>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let id = requests::create(&state.db, &me, &req.it, req.want).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

/// Record something bought without asking, or a subscription they already had
/// (NOD-91, NOD-92).
pub async fn record(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<FromWant<Record>>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let id = purchases::record(&state.db, &me, &req.it, req.want).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn get_request(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    request_response(&state, &me, jar, id).await
}

pub async fn edit_request(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<Draft>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::edit(&state.db, &me, id, &req).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn withdraw(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::withdraw(&state.db, &me, id).await?;
    request_response(&state, &me, jar, id).await
}

pub async fn decide(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<Decision>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::decide(&state.db, &me, id, &req).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn skip_wait(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::skip_wait(&state.db, &me, id).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

/// Mark something to do first as done, or not after all (NOD-79).
pub async fn mark_todo(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<todos::Mark>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    todos::mark(&state.db, &me, id, &req).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

/// Say that some of what was marked done isn't (NOD-79).
pub async fn not_done(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<todos::NotDone>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    todos::not_done(&state.db, &me, id, &req).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn bought(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<Bought>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::bought(&state.db, &me, id, &req).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

/// The day from which the partner sees what a gift is, or a blank one for now
/// (NOD-94).
#[derive(Deserialize)]
pub struct HiddenUntil {
    pub until: String,
}

pub async fn keep_hidden(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<HiddenUntil>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    surprise::keep(&state.db, &me, id, Some(&req.until)).await?;
    request_response(&state, &me, jar, id).await
}

/// Put right what a purchase cost or the day it was bought (NOD-89).
pub async fn correct(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<Correction>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    purchases::correct(&state.db, &me, id, &req).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

#[derive(Deserialize)]
pub struct ReturnByRequest {
    /// `YYYY-MM-DD`, or none to keep it.
    #[serde(default)]
    pub return_by: Option<String>,
}

pub async fn return_by(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<ReturnByRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    returns::change(&state.db, &me, id, req.return_by.as_deref()).await?;
    request_response(&state, &me, jar, id).await
}

#[derive(Deserialize)]
pub struct BuyForRequest {
    #[serde(default)]
    pub actual_cents: Option<i64>,
    /// `YYYY-MM-DD`, when it wasn't today.
    #[serde(default)]
    pub bought_on: Option<String>,
}

pub async fn buy_for(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<BuyForRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let day = req.bought_on.as_deref();
    requests::buy_for(&state.db, &me, id, req.actual_cents, day).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn not_bought(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let there = requests::not_bought(&state.db, &me, id).await?;
    state.kick();
    if !there {
        return Ok((jar, Json(json!({ "removed": true }))).into_response());
    }
    request_response(&state, &me, jar, id).await
}

pub async fn returned(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::returned(&state.db, &me, id).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn change_subscription(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<subs::Change>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    subs::change(&state.db, &me, id, &req).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn keep_subscription(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    subs::keep(&state.db, &me, id).await?;
    request_response(&state, &me, jar, id).await
}

#[derive(Deserialize)]
pub struct CancelRequest {
    /// The latest renewal wasn't charged (NOD-56).
    #[serde(default)]
    pub not_charged: bool,
}

pub async fn cancel_subscription(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<CancelRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    subs::cancel(&state.db, &me, id, req.not_charged).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn resume_subscription(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    subs::resume(&state.db, &me, id).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn ask_time(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::ask_time(&state.db, &me, id).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn give_time(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::give_time(&state.db, &me, id).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn nudge(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::nudge(&state.db, &me, id).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

#[derive(Deserialize)]
pub struct PriceRequest {
    pub price_cents: i64,
}

pub async fn send_back(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<PriceRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::send_back(&state.db, &me, id, req.price_cents).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn reopen(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::reopen(&state.db, &me, id).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

#[derive(Deserialize)]
pub struct AgainRequest {
    /// The new request's fields; the earlier one's without it.
    #[serde(default)]
    pub draft: Option<Draft>,
}

pub async fn again(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<AgainRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let new = requests::again(&state.db, &me, id, req.draft.as_ref()).await?;
    state.kick();
    request_response(&state, &me, jar, new).await
}

#[derive(Deserialize)]
pub struct CommentRequest {
    pub text: String,
}

pub async fn comment(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<CommentRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::comment(&state.db, &me, id, &req.text).await?;
    state.kick();
    request_response(&state, &me, jar, id).await
}

pub async fn worth(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<Worth>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::worth(&state.db, &me, id, &req).await?;
    request_response(&state, &me, jar, id).await
}

/// Say how often something bought a while ago is used (NOD-97).
pub async fn say_use(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<Used>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    uses::say(&state.db, &me, id, &req).await?;
    request_response(&state, &me, jar, id).await
}

#[derive(Deserialize)]
pub struct GiftRequest {
    pub gift: bool,
}

pub async fn gift(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<GiftRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    requests::gift(&state.db, &me, id, req.gift).await?;
    request_response(&state, &me, jar, id).await
}

pub async fn log_small(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<FromWant<SmallBuy>>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let id = purchases::log_small(&state.db, &me, &req.it, req.want).await?;
    Ok((jar, Json(json!({ "id": id }))).into_response())
}

pub async fn remove_small(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    purchases::remove_small(&state.db, &me, id).await?;
    Ok((jar, ok()).into_response())
}

pub async fn edit_small(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<SmallEdit>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    purchases::edit_small(&state.db, &me, id, &req).await?;
    Ok((jar, ok()).into_response())
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    #[serde(default)]
    pub who: Option<String>,
    /// Words to find in titles.
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub rows: Option<i64>,
    /// How it ended, or `small_buys`.
    #[serde(default)]
    pub outcome: Option<String>,
}

pub async fn history(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Query(q): Query<HistoryQuery>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let member = me.whose(q.who.as_deref())?;
    let find = summary::Find::new(q.q.as_deref(), q.rows, q.outcome.as_deref())?;
    let body = summary::history(&state.db, &me, member, &find).await?;
    Ok((jar, Json(body)).into_response())
}

/// The member's goal (NOD-62) and the shared one (NOD-98), for their page.
async fn goal_response(state: &State, me: &Me, jar: CookieJar) -> Result<Response> {
    let mut conn = state.db.acquire().await?;
    let body = json!({
        "goal": goals::load(&mut conn, me).await?,
        "shared_goal": goals::load_shared(&mut conn, me).await?,
    });
    Ok((jar, Json(body)).into_response())
}

pub async fn goal(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    goal_response(&state, &me, jar).await
}

pub async fn set_goal(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<Goal>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    goals::set(&state.db, &me, &req).await?;
    goal_response(&state, &me, jar).await
}

pub async fn remove_goal(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    goals::remove(&state.db, &me).await?;
    goal_response(&state, &me, jar).await
}

pub async fn set_shared_goal(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<Goal>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    goals::set_shared(&state.db, &me, &req).await?;
    state.kick();
    goal_response(&state, &me, jar).await
}

pub async fn remove_shared_goal(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    goals::remove_shared(&state.db, &me).await?;
    state.kick();
    goal_response(&state, &me, jar).await
}

/// The page of no-buys (NOD-74).
pub async fn no_buy(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let body = no_buy::page(&state.db, &me).await?;
    Ok((jar, Json(body)).into_response())
}

pub async fn set_no_buy(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<no_buy::Span>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let set = no_buy::set(&state.db, &me, &req).await?;
    state.kick();
    let mut body = no_buy::page(&state.db, &me).await?;
    // for taking them back
    body["set"] = json!(set);
    Ok((jar, Json(body)).into_response())
}

pub async fn end_no_buy(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    no_buy::end(&state.db, &me, id).await?;
    state.kick();
    let body = no_buy::page(&state.db, &me).await?;
    Ok((jar, Json(body)).into_response())
}

/// What the member wants, for its page (NOD-65).
async fn wants_response(state: &State, me: &Me, jar: CookieJar) -> Result<Response> {
    let mut conn = state.db.acquire().await?;
    let list = wants::list(&mut conn, me, me.id()).await?;
    Ok((jar, Json(json!({ "wants": list }))).into_response())
}

pub async fn wants(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    wants_response(&state, &me, jar).await
}

pub async fn add_want(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<Want>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let id = wants::add(&state.db, &me, &req).await?;
    Ok((jar, Json(json!({ "id": id }))).into_response())
}

pub async fn edit_want(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<Want>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    wants::edit(&state.db, &me, id, &req).await?;
    wants_response(&state, &me, jar).await
}

pub async fn remove_want(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    wants::set_ended(&state.db, &me, id, true).await?;
    wants_response(&state, &me, jar).await
}

pub async fn restore_want(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(_): Json<Empty>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    wants::set_ended(&state.db, &me, id, false).await?;
    wants_response(&state, &me, jar).await
}

pub async fn gift_want(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Path(id): Path<i64>,
    Json(req): Json<GiftRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    wants::gift(&state.db, &me, id, req.gift).await?;
    Ok((jar, ok()).into_response())
}

pub async fn stats(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let body = summary::stats(&state.db, &me).await?;
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct SpentQuery {
    #[serde(default)]
    pub who: Option<String>,
    /// `YYYY-MM`; this one without a category either.
    #[serde(default)]
    pub month: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub rows: Option<i64>,
}

/// The payments behind a number of the stats (NOD-90).
pub async fn spent(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Query(q): Query<SpentQuery>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let member = me.whose(q.who.as_deref())?;
    let of = summary::Payments::new(&me, q.month.as_deref(), q.category.as_deref(), q.rows)?;
    let body = summary::payments(&state.db, me.id(), member, &of).await?;
    Ok((jar, Json(body)).into_response())
}

pub async fn gifts(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    let body = summary::gifts(&state.db, &me).await?;
    Ok((jar, Json(body)).into_response())
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

/// The signed in member and the id of this browser's session.
async fn signed_in_session(state: &State, jar: Browser) -> Result<(Me, i64, CookieJar)> {
    let (me, jar) = signed_in(state, jar).await?;
    let token = session_token(&jar).unwrap_or_default();
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM sessions WHERE token_hash = $1")
        .bind(common::auth::token_hash(&token))
        .fetch_optional(&state.db)
        .await?;
    let id = id.ok_or_else(|| ApiError::unauthorized("sign in first"))?;
    Ok((me, id, jar))
}

/// What this device hasn't shown yet, marked seen as it is handed over
/// (NOD-28).
pub async fn notifications(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, session, jar) = signed_in_session(&state, jar).await?;
    let mut body = push::take_for_session(&state, &me, session).await?;
    for note in body.as_array_mut().into_iter().flatten() {
        let url = note["url"].as_str().map(|url| state.site.local(url));
        note["url"] = json!(url);
    }
    Ok((jar, Json(json!({ "notifications": body }))).into_response())
}

/// How the member wants to be notified, for the settings page.
async fn hearing_response(state: &State, me: &Me, jar: CookieJar) -> Result<Response> {
    let mut conn = state.db.acquire().await?;
    let hearing = Hearing::of(&mut conn, me.id()).await?;
    Ok((jar, Json(hearing.to_json())).into_response())
}

pub async fn hearing(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    hearing_response(&state, &me, jar).await
}

/// Quiet hours, or none without either time. The time zone is the
/// household's unless it's given.
#[derive(Deserialize)]
pub struct QuietRequest {
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    #[serde(default)]
    pub tz: Option<String>,
}

impl QuietRequest {
    pub fn read(&self, me: &Me) -> Result<Option<Quiet>> {
        match (&self.from, &self.to) {
            (Some(from), Some(to)) => {
                Quiet::new(from, to, self.tz.as_deref().unwrap_or(&me.tz)).map(Some)
            }
            (None, None) => Ok(None),
            _ => Err(ApiError::invalid("quiet hours need a start and an end")),
        }
    }
}

pub async fn set_quiet_hours(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<QuietRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    hearing::set_quiet(&state.db, &me, req.read(&me)?).await?;
    // what waited for them to end may be due now
    state.kick();
    hearing_response(&state, &me, jar).await
}

#[derive(Deserialize)]
pub struct TopicRequest {
    pub topic: String,
    pub on: bool,
}

pub async fn set_topic(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<TopicRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    hearing::set_topic(&state.db, &me, &req.topic, req.on).await?;
    hearing_response(&state, &me, jar).await
}

pub async fn push_key(AxumState(state): AxumState<State>, jar: Browser) -> Result<Response> {
    let (_, jar) = signed_in(&state, jar).await?;
    let key = state.push.public_key()?;
    Ok((jar, Json(json!({ "key": key }))).into_response())
}

#[derive(Deserialize)]
pub struct EndpointRequest {
    pub endpoint: String,
}

pub async fn push_subscribe(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<EndpointRequest>,
) -> Result<Response> {
    let (me, session, jar) = signed_in_session(&state, jar).await?;
    push::subscribe(&state, &me, session, &req.endpoint).await?;
    Ok((jar, ok()).into_response())
}

pub async fn push_unsubscribe(
    AxumState(state): AxumState<State>,
    jar: Browser,
    Json(req): Json<EndpointRequest>,
) -> Result<Response> {
    let (me, jar) = signed_in(&state, jar).await?;
    push::unsubscribe(&state, &me, &req.endpoint).await?;
    Ok((jar, ok()).into_response())
}

/// The service worker, at `/nod/sw.js` and allowed to control all of `/nod`
/// (NOD-1), or `/sw.js` and everything on nod's own host.
pub async fn service_worker(AxumState(state): AxumState<State>) -> Response {
    match tokio::fs::read_to_string("crates/nod/assets/sw.js").await {
        Ok(js) => (
            [
                (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
                (
                    header::HeaderName::from_static("service-worker-allowed"),
                    state.site.home(),
                ),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            js,
        )
            .into_response(),
        Err(e) => {
            tracing::error!("nod service worker read error: {e:?}");
            (StatusCode::INTERNAL_SERVER_ERROR, "content error").into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_cookie_attributes() {
        let config = crate::Config {
            own_origin: "https://own.test".to_string(),
            ..crate::Config::load()
        };
        let own = session_cookie(&Site::own(&config).unwrap(), "t");
        assert_eq!(own.path(), Some("/"));
        let c = session_cookie(&Site::shared(&config), "t");
        assert_eq!(c.name(), SESSION_COOKIE);
        assert_eq!(c.path(), Some("/nod"));
        assert_eq!(c.http_only(), Some(true));
        assert_eq!(c.secure(), Some(true));
        assert_eq!(c.same_site(), Some(SameSite::Lax));
        assert_eq!(
            c.max_age(),
            Some(time::Duration::days(accounts::SESSION_DAYS))
        );
    }
}
