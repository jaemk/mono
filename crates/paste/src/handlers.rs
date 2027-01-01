use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tera::Context;
use tracing::error;

use crate::models::{self, Paste, ReadError, CONTENT_TYPES};
use crate::State as AppState;

#[derive(Debug, Deserialize)]
pub struct NewPasteQueryParams {
    #[serde(rename = "type")]
    pub type_: Option<String>,
    pub ttl_seconds: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct ViewParams {
    pub encryption_key: Option<String>,
}

#[derive(Serialize)]
struct PasteContent {
    pub key: String,
    pub content: String,
    pub content_type: String,
}

pub const WRITE_TOKEN_HEADER: &str = "x-paste-token";
pub const ENCRYPTION_KEY_HEADER: &str = "x-paste-encryption-key";

type Rejection = (StatusCode, Json<serde_json::Value>);

/// The key sent with a request. One that can't be read is refused: ignoring it
/// would save a paste that anyone with its link can open.
fn encryption_key(headers: &HeaderMap) -> Result<Option<&str>, Rejection> {
    headers
        .get(ENCRYPTION_KEY_HEADER)
        .map(|h| h.to_str())
        .transpose()
        .map_err(|_| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": "bad_encryption_key",
                    "message": "x-paste-encryption-key can only have plain ascii characters"
                })),
            )
        })
}

fn write_token_ok(state: &AppState, headers: &HeaderMap) -> bool {
    let given = headers
        .get(WRITE_TOKEN_HEADER)
        .and_then(|h| h.to_str().ok());
    state.config.write_token_matches(given)
}

fn write_token_rejected() -> Rejection {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({
            "error": "write_token_required",
            "message": "creating a paste needs the x-paste-token header"
        })),
    )
}

fn server_error() -> Rejection {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": "Internal server error" })),
    )
}

/// The api's answer when `key` can't be read. A wrong key reads the same as a
/// missing paste.
fn read_rejected(key: &str, e: ReadError) -> Rejection {
    match e {
        ReadError::Failed(e) => {
            error!("Error reading paste {key}: {e:?}");
            server_error()
        }
        ReadError::TooMany => (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "error": "too_many_keys",
                "message": "too many reads with a key, wait a minute and try again"
            })),
        ),
        ReadError::Busy => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "busy", "message": "try again in a minute" })),
        ),
        ReadError::Missing | ReadError::KeyNeeded | ReadError::WrongKey => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "Paste not found" })),
        ),
    }
}

/// Read a paste for whoever sent `headers`. Each address can only try so many
/// keys: trying one is slow, and nothing else keeps them from being guessed.
async fn read(
    state: &AppState,
    headers: &HeaderMap,
    key: &str,
    enc_key: Option<&str>,
) -> Result<Paste, ReadError> {
    let address = headers
        .get(common::auth::CLIENT_IP_HEADER)
        .and_then(|h| h.to_str().ok());
    if enc_key.is_some() && !state.key_reads.allow(address) {
        return Err(ReadError::TooMany);
    }
    Paste::touch_and_get(&state.db, &state.s3, &state.config, key, enc_key).await
}

/// 204 when the `x-paste-token` header would allow creating a paste, so the
/// page can check the phrase before anything is written.
pub async fn check_write_token(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, Rejection> {
    if write_token_ok(&state, &headers) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(write_token_rejected())
    }
}

pub async fn new_paste(
    State(state): State<AppState>,
    Query(params): Query<NewPasteQueryParams>,
    headers: HeaderMap,
    body: String,
) -> Result<impl IntoResponse, Rejection> {
    if !write_token_ok(&state, &headers) {
        return Err(write_token_rejected());
    }
    let encryption_key = encryption_key(&headers)?;

    let max = state.config.max_paste_bytes;
    if body.len() > max {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({
                "error": "Upload too large",
                "message": format!("a paste can have up to {max} bytes"),
            })),
        ));
    }

    let new_paste = models::NewPaste {
        content: body,
        content_type: params.type_.unwrap_or_else(|| "auto".to_string()),
    };

    let paste = new_paste
        .insert(
            &state.db,
            &state.s3,
            &state.config,
            params.ttl_seconds,
            encryption_key,
        )
        .await
        .map_err(|e| {
            error!("Error inserting paste: {e:?}");
            server_error()
        })?;

    Ok(Json(json!({"message": "success", "key": &paste.key})))
}

pub async fn view_paste_json(
    State(state): State<AppState>,
    Path(key): Path<String>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Rejection> {
    let paste = read(&state, &headers, &key, encryption_key(&headers)?)
        .await
        .map_err(|e| read_rejected(&key, e))?;

    let content = PasteContent {
        key: paste.key,
        content: paste.content,
        content_type: paste.content_type,
    };
    Ok(Json(json!({ "paste": content })))
}

pub async fn view_paste_raw(
    State(state): State<AppState>,
    Path(key): Path<String>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Rejection> {
    match read(&state, &headers, &key, encryption_key(&headers)?).await {
        // plain text, whatever a browser would make of it
        Ok(paste) => Ok(([(header::X_CONTENT_TYPE_OPTIONS, "nosniff")], paste.content)),
        Err(ReadError::KeyNeeded) => Err((
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "decryption_key_required",
                "message": "x-paste-encryption-key header is required"
            })),
        )),
        Err(e) => Err(read_rejected(&key, e)),
    }
}

pub async fn view_paste(
    State(state): State<AppState>,
    Path(key): Path<String>,
    headers: HeaderMap,
    body: Option<Json<ViewParams>>,
) -> Response {
    let enc_key = match encryption_key(&headers) {
        Ok(Some(given)) => Some(given.to_string()),
        Ok(None) => body.and_then(|Json(params)| params.encryption_key),
        Err(rejected) => return rejected.into_response(),
    };

    let mut context = Context::new();
    match read(&state, &headers, &key, enc_key.as_deref()).await {
        Ok(paste) => {
            context.insert("paste_key", &paste.key);
            context.insert("content", &paste.content);
            context.insert("content_type", &paste.content_type);
            context.insert("expires", &paste.exp_date.map(|t| t.to_string()));
            editor(&state, context)
        }
        Err(e @ (ReadError::KeyNeeded | ReadError::WrongKey)) => {
            context.insert("paste_key", &key);
            context.insert("content_type", "text");
            context.insert("locked", &true);
            context.insert("wrong_key", &matches!(e, ReadError::WrongKey));
            editor(&state, context)
        }
        Err(ReadError::Missing) => {
            context.insert("title", "There is no paste here");
            context.insert(
                "text",
                "The link may have a typo, or the paste expired and was deleted.",
            );
            page(&state, StatusCode::NOT_FOUND, "core/message.html", &context)
        }
        Err(e @ (ReadError::TooMany | ReadError::Busy | ReadError::Failed(_))) => {
            let text = match e {
                ReadError::TooMany => "Too many keys were tried. Wait a minute and try again.",
                ReadError::Busy => "The server is busy. Try again in a minute.",
                _ => "Something failed on the server. Try again in a minute.",
            };
            let (status, _) = read_rejected(&key, e);
            context.insert("title", "This paste didn't load");
            context.insert("text", text);
            page(&state, status, "core/message.html", &context)
        }
    }
}

pub async fn home(State(state): State<AppState>) -> Response {
    editor(&state, Context::new())
}

/// The editor: on a paste when `context` has a `paste_key`, else empty.
fn editor(state: &AppState, mut context: Context) -> Response {
    context.insert("content_types", CONTENT_TYPES);
    page(state, StatusCode::OK, "core/edit.html", &context)
}

fn page(state: &AppState, status: StatusCode, template: &str, context: &Context) -> Response {
    match state.tera.render(template, context) {
        Ok(html) => (status, Html(html)).into_response(),
        Err(e) => {
            error!("Tera render error: {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response()
        }
    }
}

// the version is read at startup: the image writes commit_hash.txt after the
// build, so compiling it in would only ever report the checked-in placeholder
pub async fn status(State(state): State<AppState>) -> impl IntoResponse {
    Json(json!({
        "hash": state.config.version,
    }))
}
