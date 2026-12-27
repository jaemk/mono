//! A tide pool in Quonochontaug Pond, at `/tidepool/`, and what is measured around it hour by hour.
//! See `spec/side-projects.md`.

pub mod readings;
pub mod service;
pub mod sources;

use common::utils::env_or;
use std::sync::Arc;

pub type State = Arc<Resources>;

pub struct Resources {
    pub config: Config,
    pub db: common::db::DbPool,
    pub http: reqwest::Client,
}

#[derive(Clone)]
pub struct Config {
    /// Whether there is a database. Without it only the page's files are served.
    pub enabled: bool,
    pub database_url: String,
    /// Where the National Weather Service's and NOAA's tide gauges' APIs are; changed by tests.
    pub weather_url: String,
    pub gauge_url: String,
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: env_or("TIDEPOOL_ENABLED", "false") == "true",
            database_url: env_or("TIDEPOOL_DATABASE_URL", "postgres://localhost/tidepool"),
            weather_url: env_or("TIDEPOOL_WEATHER_URL", "https://api.weather.gov"),
            gauge_url: env_or(
                "TIDEPOOL_GAUGE_URL",
                "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter",
            ),
        }
    }
}
