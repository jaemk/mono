use crate::accounts::{self, Me, NewMember, SignedIn};
use crate::error::{ApiError, Result};
use crate::groups::Settings;
use crate::letters::{Correction, Written};
use crate::profiles::Profile;
use crate::safety::Report;
use crate::{email, export, groups, invitations, letters, mails, profiles, rounds, safety, State};
use axum::{
    extract::{Path, Request, State as AxumState},
    http::{header, HeaderMap, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use common::auth::{Client, CLIENT_IP_HEADER};
use serde::Deserialize;
use serde_json::{json, Value};

pub const SESSION_COOKIE: &str = "plume_session";
const COOKIE_PATH: &str = "/plume";

fn session_cookie(token: &str) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE, token.to_string()))
        .secure(true)
        .http_only(true)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(accounts::SESSION_DAYS))
        .path(COOKIE_PATH)
        .build()
}

fn session_token(jar: &CookieJar) -> Option<String> {
    jar.get(SESSION_COOKIE).map(|c| c.value().to_string())
}

/// A signed in member with the cookies to answer with, in which a session near its end is extended,
/// and the session's token.
struct Session {
    me: Me,
    jar: CookieJar,
    token: String,
}

impl Session {
    fn answer(self, body: Value) -> Result<Response> {
        Ok((self.jar, Json(body)).into_response())
    }

    fn ok(self) -> Result<Response> {
        self.answer(json!({ "ok": true }))
    }
}

async fn signed_in(state: &State, jar: CookieJar) -> Result<Session> {
    let token = session_token(&jar).ok_or(ApiError::signed_out())?;
    let found = accounts::session_me(&state.db, &token).await?;
    let (me, extended) = found.ok_or(ApiError::signed_out())?;
    if !state
        .pace
        .take(&me.id.to_string(), std::time::Instant::now())
    {
        return Err(ApiError::slow_down("slow_down"));
    }
    let jar = match extended {
        true => jar.add(session_cookie(&token)),
        false => jar,
    };
    Ok(Session { me, jar, token })
}

fn client_addr(headers: &HeaderMap) -> Option<&str> {
    headers.get(CLIENT_IP_HEADER).and_then(|v| v.to_str().ok())
}

/// Count a password check against the client's address, and say who the client is for the lock and
/// the session's device.
fn limit(state: &State, headers: &HeaderMap) -> Result<Client> {
    accounts::check_limit(&state.limiter, client_addr(headers))?;
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    Ok(Client::new(client_addr(headers), agent))
}

/// Replace this browser's session with a new one, ending the old one.
async fn begin_session(state: &State, jar: CookieJar, signed: SignedIn) -> Result<Response> {
    if let Some(old) = session_token(&jar) {
        accounts::logout(&state.db, &old).await?;
    }
    let jar = jar.add(session_cookie(&signed.token));
    let body = json!({ "ok": true, "recovery_code": signed.recovery_code });
    Ok((jar, Json(body)).into_response())
}

/// Refuse what another site makes a browser ask of the api. `SameSite=Lax` sends the cookie along
/// when it opens an address, and getting a thread marks its letters read (PLUME-41).
pub async fn same_site(req: Request, next: Next) -> Response {
    let from = req.headers().get("sec-fetch-site");
    if from.is_some_and(|v| v.as_bytes() == b"cross-site") {
        return ApiError::forbidden("cross_site").into_response();
    }
    next.run(req).await
}

/// What a page may load, and from where: nothing but plume's own files (PLUME-41).
const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; \
    img-src 'self' data:; connect-src 'self'; manifest-src 'self'; form-action 'self'; \
    base-uri 'none'; frame-ancestors 'none'";

pub async fn page() -> Response {
    let file = format!("{}/index.html", crate::service::DIR);
    match tokio::fs::read_to_string(file).await {
        Ok(html) => {
            let headers = [
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                (header::CONTENT_SECURITY_POLICY, POLICY),
                // the address of an invitation is a secret
                (header::REFERRER_POLICY, "same-origin"),
            ];
            (headers, html).into_response()
        }
        Err(e) => {
            tracing::error!("plume page read error: {e:?}");
            (StatusCode::INTERNAL_SERVER_ERROR, "content error").into_response()
        }
    }
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

/// Who is signed in, null for nobody, with what is new for them.
pub async fn me(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let email = state.mailer.is_some();
    let session = match signed_in(&state, jar).await {
        Ok(session) => session,
        Err(e) if e == ApiError::signed_out() => {
            return Ok(Json(json!({ "member": null, "email": email })).into_response())
        }
        Err(e) => return Err(e),
    };
    let me = &session.me;
    let body = json!({
        "member": { "id": me.id, "name": me.name, "username": me.username, "locale": me.locale },
        "email": email,
        "new": letters::counts(&state.db, me).await?,
    });
    session.answer(body)
}

#[derive(Deserialize)]
pub struct LoginRequest {
    username: String,
    password: String,
}

pub async fn login(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(req): Json<LoginRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let token = accounts::login(&state.db, &req.username, &req.password, &client).await?;
    let recovery_code = None;
    let signed = SignedIn {
        token,
        recovery_code,
    };
    begin_session(&state, jar, signed).await
}

/// A body that must be json, even when empty, so a cross-site form can't send it.
#[derive(Deserialize)]
pub struct Empty {}

pub async fn logout(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    if let Some(token) = session_token(&jar) {
        accounts::logout(&state.db, &token).await?;
    }
    let gone = Cookie::build(SESSION_COOKIE).path(COOKIE_PATH).build();
    Ok((jar.remove(gone), Json(json!({ "ok": true }))).into_response())
}

#[derive(Deserialize)]
pub struct RecoverRequest {
    username: String,
    code: String,
    password: String,
}

pub async fn recover(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(req): Json<RecoverRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (username, code) = (&req.username, &req.code);
    let signed = accounts::recover(&state.db, username, code, &req.password, &client).await?;
    begin_session(&state, jar, signed).await
}

#[derive(Deserialize)]
pub struct UsernameRequest {
    username: String,
}

pub async fn email_reset(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    Json(req): Json<UsernameRequest>,
) -> Result<Json<Value>> {
    accounts::check_limit(&state.codes, client_addr(&headers))?;
    email::send_reset(&state, &req.username)?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn join_info(
    AxumState(state): AxumState<State>,
    Path(token): Path<String>,
) -> Result<Json<Value>> {
    let mut conn = state.db.acquire().await?;
    Ok(Json(invitations::live_link(&mut conn, &token).await?))
}

pub async fn sign_up(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Path(token): Path<String>,
    Json(new): Json<NewMember>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let signed = accounts::sign_up(&state.db, &token, new, &client).await?;
    begin_session(&state, jar, signed).await
}

pub async fn accept_link(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(token): Path<String>,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let group = invitations::accept_link(&state.db, &session.me, &token).await?;
    session.answer(json!({ "group": group }))
}

pub async fn account(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let shown = accounts::account(&state, &session.me, &session.token).await?;
    session.answer(shown)
}

pub async fn change_username(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(req): Json<LoginRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let client = limit(&state, &headers)?;
    let (me, new) = (&session.me, &req.username);
    let username = accounts::change_username(&state.db, me, new, &req.password, &client).await?;
    session.answer(json!({ "username": username }))
}

#[derive(Deserialize)]
pub struct PasswordsRequest {
    current: String,
    new: String,
}

pub async fn change_password(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(req): Json<PasswordsRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let client = limit(&state, &headers)?;
    let (me, current) = (&session.me, &req.current);
    let signed = accounts::change_password(&state.db, me, current, &req.new, &client).await?;
    begin_session(&state, session.jar, signed).await
}

#[derive(Deserialize)]
pub struct PasswordRequest {
    password: String,
}

pub async fn new_recovery(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(req): Json<PasswordRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let client = limit(&state, &headers)?;
    let code = accounts::new_recovery(&state.db, &session.me, &req.password, &client).await?;
    session.answer(json!({ "recovery_code": code }))
}

#[derive(Deserialize)]
pub struct LocaleRequest {
    locale: String,
}

pub async fn set_locale(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(req): Json<LocaleRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    accounts::set_locale(&state.db, &session.me, &req.locale).await?;
    session.ok()
}

#[derive(Deserialize)]
pub struct EmailRequest {
    address: String,
    password: String,
}

pub async fn ask_email(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(req): Json<EmailRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let client = limit(&state, &headers)?;
    email::ask(&state, &session.me, &req.address, &req.password, &client).await?;
    session.ok()
}

#[derive(Deserialize)]
pub struct CodeRequest {
    code: String,
}

pub async fn confirm_email(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(req): Json<CodeRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    email::confirm(&state, &session.me, &req.code).await?;
    session.ok()
}

pub async fn remove_email(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(req): Json<PasswordRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let client = limit(&state, &headers)?;
    email::remove(&state, &session.me, &req.password, &client).await?;
    session.ok()
}

pub async fn set_mail(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(wants): Json<email::Wants>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    email::set_wants(&state, &session.me, wants).await?;
    session.ok()
}

/// A mail service posts here by itself (RFC 8058), and so does the button on the page that the link
/// in an email leads to.
pub async fn unsubscribe(
    AxumState(state): AxumState<State>,
    Path(token): Path<String>,
) -> Result<Json<Value>> {
    mails::unsubscribe(&state.db, &token).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct IdRequest {
    id: i64,
}

pub async fn sign_out_device(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(req): Json<IdRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    accounts::end_session(&state.db, &session.me, req.id, &session.token).await?;
    session.ok()
}

pub async fn sign_out_others(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let ended = accounts::end_other_sessions(&state.db, &session.me, &session.token).await?;
    session.answer(json!({ "ended": ended }))
}

pub async fn delete_account(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    headers: HeaderMap,
    Json(req): Json<PasswordRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let client = limit(&state, &headers)?;
    accounts::delete(&state.db, &session.me, &req.password, &client).await?;
    let gone = Cookie::build(SESSION_COOKIE).path(COOKIE_PATH).build();
    Ok((session.jar.remove(gone), Json(json!({ "ok": true }))).into_response())
}

pub async fn export_all(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let (who, now) = (session.me.id.to_string(), std::time::Instant::now());
    if !state.copies.take(&who, now) {
        return Err(ApiError::slow_down("slow_down"));
    }
    let all = export::all(&state.db, &session.me).await?;
    let text = serde_json::to_string_pretty(&all).map_err(|_| ApiError::internal("export"))?;
    let headers = [
        (header::CONTENT_TYPE, "application/json"),
        (
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"plume.json\"",
        ),
    ];
    Ok((session.jar, headers, text).into_response())
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

pub async fn profile(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let mut conn = state.db.acquire().await?;
    let profile = profiles::of(&mut conn, session.me.id).await?;
    session.answer(profile)
}

pub async fn save_profile(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(profile): Json<Profile>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    profiles::save(&state.db, &session.me, profile).await?;
    session.ok()
}

pub async fn member(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let mut conn = state.db.acquire().await?;
    profiles::check_visible(&mut conn, session.me.id, id).await?;
    let profile = profiles::of(&mut conn, id).await?;
    session.answer(profile)
}

pub async fn block(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    safety::block(&state.db, &session.me, id).await?;
    session.ok()
}

pub async fn unblock(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    safety::unblock(&state.db, &session.me, id).await?;
    session.ok()
}

pub async fn report(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(report): Json<Report>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    safety::report(&state.db, &session.me, report).await?;
    session.ok()
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

pub async fn groups(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let list = groups::list(&state.db, &session.me).await?;
    session.answer(list)
}

pub async fn create_group(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(settings): Json<Settings>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let id = groups::create(&state.db, &session.me, settings).await?;
    session.answer(json!({ "id": id }))
}

pub async fn group(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let shown = groups::show(&state.db, &session.me, id).await?;
    session.answer(shown)
}

pub async fn edit_group(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(settings): Json<Settings>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    groups::edit(&state.db, &session.me, id, settings).await?;
    session.ok()
}

pub async fn start_round(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    rounds::start_now(&state.db, &session.me, id).await?;
    session.ok()
}

#[derive(Deserialize)]
pub struct PauseRequest {
    paused: bool,
}

pub async fn pause_group(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(req): Json<PauseRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    rounds::pause(&state.db, &session.me, id, req.paused).await?;
    session.ok()
}

#[derive(Deserialize)]
pub struct SitOutRequest {
    rounds: String,
}

pub async fn sit_out(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(req): Json<SitOutRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    groups::sit_out(&state.db, &session.me, id, &req.rounds).await?;
    session.ok()
}

pub async fn leave_group(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    groups::leave(&state.db, &session.me, id).await?;
    session.ok()
}

pub async fn delete_group(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    groups::delete(&state.db, &session.me, id).await?;
    session.ok()
}

pub async fn transfer_group(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(to): Json<IdRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    groups::transfer(&state.db, &session.me, id, to.id).await?;
    session.ok()
}

#[derive(Deserialize)]
pub struct ManagerRequest {
    id: i64,
    manager: bool,
}

pub async fn set_manager(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(req): Json<ManagerRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    groups::set_manager(&state.db, &session.me, id, req.id, req.manager).await?;
    session.ok()
}

pub async fn remove_member(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(who): Json<IdRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    groups::remove(&state.db, &session.me, id, who.id).await?;
    session.ok()
}

#[derive(Deserialize)]
pub struct LinkRequest {
    #[serde(default)]
    note: String,
}

pub async fn make_link(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(req): Json<LinkRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let token = invitations::make_link(&state.db, &session.me, id, &req.note).await?;
    session.answer(json!({ "url": state.config.url(&format!("/join/{token}")) }))
}

#[derive(Deserialize)]
pub struct InviteRequest {
    username: String,
    #[serde(default)]
    note: String,
}

pub async fn invite(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(req): Json<InviteRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    invitations::invite(&state.db, &session.me, id, &req.username, &req.note).await?;
    session.ok()
}

pub async fn revoke(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(which): Json<IdRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    invitations::revoke(&state.db, &session.me, id, which.id).await?;
    session.ok()
}

#[derive(Deserialize)]
pub struct AnswerRequest {
    accept: bool,
}

pub async fn answer_invitation(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(req): Json<AnswerRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let group = invitations::answer(&state.db, &session.me, id, req.accept).await?;
    session.answer(json!({ "group": group }))
}

// ---------------------------------------------------------------------------
// Letters
// ---------------------------------------------------------------------------

pub async fn threads(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let list = letters::list(&state.db, &session.me).await?;
    session.answer(json!({ "threads": list }))
}

pub async fn thread(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let shown = letters::show(&state.db, &session.me, id).await?;
    session.answer(shown)
}

pub async fn save_draft(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(draft): Json<Written>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    letters::save_draft(&state.db, &session.me, id, draft).await?;
    session.ok()
}

pub async fn send(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(letter): Json<Written>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    letters::send(&state.db, &session.me, id, letter).await?;
    session.ok()
}

pub async fn recall(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(Empty {}): Json<Empty>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    let draft = letters::recall(&state.db, &session.me, id).await?;
    session.answer(json!({ "draft": draft }))
}

#[derive(Deserialize)]
pub struct CorrectRequest {
    corrections: Vec<Correction>,
}

pub async fn correct(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Path(id): Path<i64>,
    Json(req): Json<CorrectRequest>,
) -> Result<Response> {
    let session = signed_in(&state, jar).await?;
    letters::correct(&state.db, &session.me, id, req.corrections).await?;
    session.ok()
}
