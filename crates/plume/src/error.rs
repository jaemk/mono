use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

/// An api error: a status and a code. The page has the words for each code in its catalogs, as
/// `error.<code>` (PLUME-6); the English ones go along for whoever reads the answer itself.
#[derive(Debug, PartialEq, Eq)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
}

impl ApiError {
    pub const fn new(status: StatusCode, code: &'static str) -> Self {
        Self { status, code }
    }

    /// Something in the request is not as it has to be.
    pub const fn invalid(code: &'static str) -> Self {
        Self::new(StatusCode::BAD_REQUEST, code)
    }

    pub const fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found")
    }

    pub const fn forbidden(code: &'static str) -> Self {
        Self::new(StatusCode::FORBIDDEN, code)
    }

    /// Things are no longer in a state that allows this.
    pub const fn conflict(code: &'static str) -> Self {
        Self::new(StatusCode::CONFLICT, code)
    }

    /// No session: the page goes to sign in for it.
    pub const fn signed_out() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "signed_out")
    }

    pub const fn slow_down(code: &'static str) -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, code)
    }

    pub fn internal(what: &str) -> Self {
        tracing::error!("plume {what} error");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "failed")
    }
}

/// What postgres answers one of two transactions that wait for each other.
const DEADLOCK: &str = "40P01";

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        let code = e.as_database_error().and_then(|d| d.code());
        if code.as_deref() == Some(DEADLOCK) {
            tracing::warn!("plume db deadlock: {e:?}");
            return Self::conflict("try_again");
        }
        tracing::error!("plume db error: {e:?}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "failed")
    }
}

impl From<jiff::Error> for ApiError {
    fn from(e: jiff::Error) -> Self {
        tracing::error!("plume time error: {e:?}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "failed")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let message = crate::words::say("en", &format!("error.{}", self.code), &[]);
        let body = json!({ "code": self.code, "message": message });
        (self.status, Json(body)).into_response()
    }
}

pub type Result<T> = std::result::Result<T, ApiError>;
