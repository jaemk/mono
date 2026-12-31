pub mod auth;
pub mod crypto;
pub mod db;
pub mod email;
pub mod sql_time;
pub mod test_utils;
pub mod trace;
pub mod utils;

pub type Error = Box<dyn std::error::Error + Send + Sync>;
pub type Result<T> = std::result::Result<T, Error>;
