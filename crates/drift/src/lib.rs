//! Bottles at sea, carried by the real currents, at `/drift/`: the water of Open-Meteo's marine
//! API, the steps that a bottle takes in it, the hour's work that moves every bottle, and the api
//! of the page. See `spec/drift.md`.

pub mod cells;
pub mod drops;
pub mod fleet;
pub mod flow;
pub mod geo;
pub mod land;
pub mod limits;
pub mod marine;
pub mod places;
pub mod service;
pub mod steps;
pub mod views;
pub mod water;
pub mod work;

use common::utils::env_or;
use jiff::Timestamp;
use limits::Rates;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

pub type State = Arc<Resources>;

/// What time it is. The program uses the real one; tests move their own.
pub type Clock = Arc<dyn Fn() -> Timestamp + Send + Sync>;

pub struct Resources {
    pub config: Config,
    pub db: common::db::DbPool,
    pub http: reqwest::Client,
    pub clock: Clock,
    pub(crate) store: cells::Store,
    /// The answer of `/api/sea` and when it was made, as seconds.
    pub(crate) sea: Mutex<Option<(i64, Arc<Vec<u8>>)>>,
    /// The bottles whose forecast is being worked out.
    pub(crate) forecasting: Mutex<HashMap<i32, Arc<tokio::sync::Mutex<()>>>>,
    /// The answer of `/api/tracks` and its tag. Held while it is made, so that it is made once.
    pub(crate) tracks: tokio::sync::Mutex<Option<(String, Arc<Vec<u8>>)>>,
    /// One fetch of NOAA's map at a time, and when the next may be tried after a failure.
    pub(crate) flowing: tokio::sync::Mutex<()>,
    pub(crate) flow_retry: Mutex<i64>,
}

impl Resources {
    pub fn now(&self) -> Timestamp {
        (self.clock)()
    }
}

#[derive(Clone)]
pub struct Config {
    /// Whether there is a database. Without it only the page's files are served.
    pub enabled: bool,
    pub database_url: String,
    /// Where Open-Meteo's marine API is; changed by tests. Empty asks nothing: it is so in a debug
    /// build, so that no developer's machine and no test calls it by accident.
    pub marine_url: String,
    /// Where NOAA CoastWatch's currents are; changed by tests, and empty in a debug build too.
    pub flow_url: String,
    /// What the server stops at, in all and for forecasts and previews. Only lowered.
    pub all: Rates,
    pub forecasts: Rates,
    /// The folder with the fleet's trips, which the first start puts in the database.
    pub fleet_dir: String,
}

const MARINE_URL: &str = "https://marine-api.open-meteo.com/v1/marine";
const FLOW_URL: &str = "https://coastwatch.noaa.gov/erddap/griddap/noaacwBLENDEDNRTcurrentsDaily";

fn source(name: &str, live: &str) -> String {
    env_or(name, if cfg!(debug_assertions) { "" } else { live })
}

fn limit(name: &str, ceiling: i64) -> i64 {
    env_or(name, &ceiling.to_string())
        .parse::<i64>()
        .map_or(ceiling, |n| n.clamp(0, ceiling))
}

impl Config {
    pub fn load() -> Self {
        let rates = |prefix: &str, ceiling: Rates| Rates {
            minute: limit(&format!("{prefix}_MINUTE"), ceiling.minute),
            hour: limit(&format!("{prefix}_HOUR"), ceiling.hour),
            day: limit(&format!("{prefix}_DAY"), ceiling.day),
            month: limit(&format!("{prefix}_MONTH"), ceiling.month),
        };
        Self {
            enabled: env_or("DRIFT_ENABLED", "false") == "true",
            database_url: env_or("DRIFT_DATABASE_URL", "postgres://localhost/drift"),
            marine_url: source("DRIFT_MARINE_URL", MARINE_URL),
            flow_url: source("DRIFT_FLOW_URL", FLOW_URL),
            all: rates("DRIFT_LIMIT", limits::ALL_MAX),
            forecasts: rates("DRIFT_LIMIT_FORECASTS", limits::FORECASTS_MAX),
            fleet_dir: env_or("DRIFT_FLEET_DIR", "crates/drift/fleet"),
        }
    }

    /// The same, with lower limits. A limit above the one of the terms stays at it.
    pub fn lowered(mut self, all: Rates, forecasts: Rates) -> Self {
        self.all = self.all.lowered(all);
        self.forecasts = self.forecasts.lowered(forecasts);
        self
    }
}
