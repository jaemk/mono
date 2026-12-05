use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

/// An api failure as `{"code", "message"}` with its status.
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

    pub fn taken(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "taken", message)
    }

    pub fn sign_in_first() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized", "sign in first")
    }

    pub fn internal(what: &str) -> Self {
        tracing::error!("tick {what} error");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "error", what.to_string())
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        tracing::error!("tick db error: {e:?}");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "error", "database error")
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

/// A unique violation as `409 taken` with `message`, any other database
/// error as itself.
pub fn taken_or(message: &'static str) -> impl Fn(sqlx::Error) -> ApiError {
    move |e| match e {
        sqlx::Error::Database(d) if d.is_unique_violation() => ApiError::taken(message),
        e => e.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_render_their_code_and_message() {
        let resp = ApiError::not_found("watch").into_response();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        assert_eq!(ApiError::invalid("x").status, StatusCode::BAD_REQUEST);
        assert_eq!(ApiError::taken("x").code, "taken");
        assert_eq!(ApiError::sign_in_first().status, StatusCode::UNAUTHORIZED);
        assert_eq!(ApiError::internal("thing").code, "error");
        assert_eq!(ApiError::from(sqlx::Error::PoolTimedOut).code, "error");
        assert_eq!(taken_or("dup")(sqlx::Error::PoolTimedOut).code, "error");
    }
}
