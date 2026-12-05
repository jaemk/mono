#[derive(sqlx::FromRow, Debug, serde::Serialize)]
pub struct Track {
    pub id: i64,
    pub spotify_id: String,
    pub name: String,
    pub artist_names: Vec<String>,
    pub album_id: String,
    pub album_name: String,
    pub album_images: serde_json::Value,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub created: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub modified: jiff::Timestamp,
    // exists on old records,
    // but we don't really need it for anything right now/anymore
    pub raw: Option<serde_json::Value>,
}

#[derive(sqlx::FromRow, Debug, serde::Serialize)]
pub struct Play {
    pub id: i64,
    pub user_id: i64,
    pub spotify_id: String,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub played_at: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub played_at_minute: jiff::Timestamp,
    pub name: String,
    pub artist_names: Vec<String>,
    #[sqlx(try_from = "common::sql_time::NullableTimestamp")]
    pub last_known_listen: Option<jiff::Timestamp>,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub created: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub modified: jiff::Timestamp,
}

#[derive(sqlx::FromRow, Debug, serde::Serialize)]
pub struct NewPlay {
    pub id: i64,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub created: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub modified: jiff::Timestamp,
}

#[derive(sqlx::FromRow, Debug, serde::Serialize)]
pub struct PlaySummary {
    #[sqlx(try_from = "common::sql_time::NullableDate")]
    pub date: Option<jiff::civil::Date>,
    pub count: Option<i64>,
}

#[derive(sqlx::FromRow, Debug, serde::Serialize)]
pub struct User {
    pub id: i64,
    // email reported by spotify, we're assuming this is unique
    // since it's the account email of the spotify account.
    pub email: String,
    // name reported by spotify
    pub name: String,
    // the spotify scopes available to the access_token
    pub scopes: Vec<String>,
    // a spotify access token that can be used to access
    // the spotify user's info. This value is AWS_256_GCM
    // encrypted using the application secret set in the
    // current environment and the `access_nonce` generated
    // when the value was originally encrypted.
    pub access_token: String,
    pub refresh_token: String,
    // timestamp in seconds from epoch when the current
    // spotify access_token expires
    pub access_expires: i64,
    #[sqlx(try_from = "common::sql_time::NullableTimestamp")]
    pub last_known_listen: Option<jiff::Timestamp>,
    #[sqlx(try_from = "common::sql_time::NullableTimestamp")]
    pub last_poll: Option<jiff::Timestamp>,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub created: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub modified: jiff::Timestamp,

    // This has been deprecated in favor of multiple tokens
    // saved in the auth_tokens table.
    pub auth_token: String,

    pub revoked: bool,
    pub poll_enabled: bool,
}

#[derive(sqlx::FromRow, Debug, serde::Serialize)]
pub struct OneTimeToken {
    pub token: String,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub expires: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub created: jiff::Timestamp,
}

#[derive(sqlx::FromRow, Debug, serde::Serialize)]
pub struct AuthToken {
    pub id: i64,
    // a user's (of this application) authentication token
    // that is set as cookie on a user's session. This value
    // stored is the hmac (and hex encoded) string of the
    // actual token returned to the user.
    pub hash: String,
    pub user_id: i64,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub expires: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub created: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub modified: jiff::Timestamp,
}
