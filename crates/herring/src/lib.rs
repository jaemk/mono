//! A stream in North Kingstown and its herring, at `/herring/`: the latest readings of two gauges
//! and of the weather, kept in a database an hour at a time before the hour begins.
//! See `spec/herring.md`.

pub mod hours;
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
    /// Where the U.S. Geological Survey's and the National Weather Service's data are; changed by
    /// tests.
    pub usgs_url: String,
    pub weather_url: String,
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: env_or("HERRING_ENABLED", "false") == "true",
            database_url: env_or("HERRING_DATABASE_URL", "postgres://localhost/herring"),
            usgs_url: env_or(
                "HERRING_USGS_URL",
                "https://api.waterdata.usgs.gov/ogcapi/v1",
            ),
            weather_url: env_or("HERRING_WEATHER_URL", "https://api.weather.gov"),
        }
    }
}
