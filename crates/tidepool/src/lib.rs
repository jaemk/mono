//! Tide pools in Quonochontaug Pond, at `/tidepool/`, in Monterey, at `/tidepool/monterey/`, on
//! Oahu, at `/tidepool/oahu/`, and near Bar Harbor, at `/tidepool/bar-harbor/`, what is measured
//! around them hour by hour, and the states they go on from.
//! See `spec/side-projects.md` and `spec/tidepool-checkpoints.md`.

pub mod checkpoints;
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
    /// Where the National Weather Service, NOAA's tide gauges, its buoys, those of the University of
    /// Maine, and the gauges of the Geological Survey are; changed by tests.
    pub weather_url: String,
    pub gauge_url: String,
    pub buoy_url: String,
    pub neracoos_url: String,
    pub usgs_url: String,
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
            buoy_url: env_or(
                "TIDEPOOL_BUOY_URL",
                "https://www.ndbc.noaa.gov/data/realtime2",
            ),
            neracoos_url: env_or(
                "TIDEPOOL_NERACOOS_URL",
                "https://data.neracoos.org/erddap/tabledap",
            ),
            usgs_url: env_or(
                "TIDEPOOL_USGS_URL",
                "https://api.waterdata.usgs.gov/ogcapi/v1",
            ),
        }
    }
}
