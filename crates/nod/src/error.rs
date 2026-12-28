use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

/// An api error: a status, a short machine code, and a message to show.
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid", message)
    }

    pub fn not_found(what: &str) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "not_found",
            format!("no such {what}"),
        )
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden", message)
    }

    /// The request is no longer in a state that allows this.
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "conflict", message)
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized", message)
    }

    pub fn internal(what: &str) -> Self {
        tracing::error!("nod {what} error");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "error", FAILED)
    }
}

/// What postgres answers one of two transactions that wait for each other.
const DEADLOCK: &str = "40P01";

/// What someone reads when it's nod that failed; the log has what it was.
const FAILED: &str = "something went wrong in nod";

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        let code = e.as_database_error().and_then(|d| d.code());
        if code.as_deref() == Some(DEADLOCK) {
            tracing::warn!("nod db deadlock: {e:?}");
            return Self::conflict("something else changed at the same time, try again");
        }
        tracing::error!("nod db error: {e:?}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "error", FAILED)
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(e: serde_json::Error) -> Self {
        tracing::error!("nod json error: {e:?}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "error", FAILED)
    }
}

impl From<jiff::Error> for ApiError {
    fn from(e: jiff::Error) -> Self {
        tracing::error!("nod time error: {e:?}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "error", FAILED)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(json!({ "code": self.code, "message": self.message })),
        )
            .into_response()
    }
}

pub type Result<T> = std::result::Result<T, ApiError>;
