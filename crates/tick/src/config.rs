#[derive(Clone)]
pub struct Config {
    // gate for accounts (TACCT-1): when false the mono binary serves only the
    // static page, with no db pool, no s3 client, and no /tick/api routes
    pub accounts_enabled: bool,

    pub database_url: String,

    // S3 / Tigris storage for uploaded recordings (TACCT-21)
    pub s3_bucket: String,
    pub s3_endpoint: String,
    pub s3_region: String,
}

impl Config {
    pub fn load() -> Self {
        Self {
            accounts_enabled: common::utils::env_or("TICK_ACCOUNTS_ENABLED", "false") == "true",
            database_url: common::utils::env_or("TICK_DATABASE_URL", "postgres://localhost/tick"),
            s3_bucket: common::utils::env_or("TICK_S3_BUCKET", "kom-tick"),
            s3_endpoint: common::utils::env_or("AWS_ENDPOINT_URL_S3", "https://t3.storage.dev"),
            s3_region: common::utils::env_or("AWS_REGION", "auto"),
        }
    }
}
