//! Tide pools in Quonochontaug Pond, at `/tidepool/`, in Monterey, at `/tidepool/monterey/`, on
//! Oahu, at `/tidepool/oahu/`, near Bar Harbor, at `/tidepool/bar-harbor/`, and in Porthleven, at
//! `/tidepool/porthleven/`, what is measured around them hour by hour, and the states they go on
//! from. In production they are on a host of their own. See `spec/side-projects.md` and
//! `spec/tidepool-checkpoints.md`.

mod britain;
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
    pub(crate) coastal: britain::Coastal,
}

#[derive(Clone)]
pub struct Config {
    /// Whether there is a database. Without it only the page's files are served.
    pub enabled: bool,
    /// The origin of the pools' own host. Without it they are at `/tidepool/` only (SIDE-16).
    pub origin: Option<String>,
    pub database_url: String,
    /// Where the National Weather Service, NOAA's tide gauges, its buoys, those of the University of
    /// Maine, and the gauges of the Geological Survey are; changed by tests.
    pub weather_url: String,
    pub gauge_url: String,
    pub buoy_url: String,
    pub neracoos_url: String,
    pub usgs_url: String,
    /// The same for Porthleven: the Aviation Weather Center, the Environment Agency, and the coastal
    /// monitoring programmes.
    pub metar_url: String,
    pub agency_url: String,
    pub cco_url: String,
    /// What the last of them know us by: the first is used, and the next when they refuse it. Without
    /// any they are not asked.
    pub cco_keys: Vec<CcoKey>,
}

/// A key of the coastal monitoring programmes. It is never logged.
#[derive(Clone)]
pub struct CcoKey {
    pub key: String,
    /// The site of ours that it is for. They refuse it from another one.
    pub site: &'static str,
}

/// The secrets with their keys, and the site that each is for.
const CCO_KEYS: [(&str, &str); 2] = [
    ("TIDEPOOL_EARTH_CCO_KEY", "https://tidepools.earth/"),
    ("TIDEPOOL_CCO_KEY", "https://kominick.com/"),
];

/// Those of them that are set.
fn cco_keys(secret: impl Fn(&str) -> String) -> Vec<CcoKey> {
    CCO_KEYS
        .into_iter()
        .map(|(name, site)| CcoKey {
            key: secret(name).trim().to_string(),
            site,
        })
        .filter(|own| !own.key.is_empty())
        .collect()
}

impl Config {
    pub fn load() -> Self {
        Self {
            enabled: env_or("TIDEPOOL_ENABLED", "false") == "true",
            origin: Some(env_or("TIDEPOOL_ORIGIN", "")).filter(|origin| !origin.is_empty()),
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
            metar_url: env_or(
                "TIDEPOOL_METAR_URL",
                "https://aviationweather.gov/api/data/metar",
            ),
            agency_url: env_or(
                "TIDEPOOL_AGENCY_URL",
                "https://environment.data.gov.uk/flood-monitoring",
            ),
            cco_url: env_or("TIDEPOOL_CCO_URL", "https://coastalmonitoring.org"),
            cco_keys: cco_keys(|name| env_or(name, "")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SIDE-14
    #[test]
    fn each_key_is_for_its_own_site_and_the_one_for_the_pools_is_first() {
        let found = |set: &[(&str, &str)]| -> Vec<(String, &str)> {
            let secret = |name: &str| {
                let value = set.iter().find(|(known, _)| *known == name);
                value.map_or(String::new(), |(_, value)| value.to_string())
            };
            let keys = cco_keys(secret).into_iter();
            keys.map(|own| (own.key, own.site)).collect()
        };
        let old = ("TIDEPOOL_CCO_KEY", "old");
        let new = ("TIDEPOOL_EARTH_CCO_KEY", " new\n");
        let for_old = ("old".to_string(), "https://kominick.com/");
        let for_new = ("new".to_string(), "https://tidepools.earth/");
        assert_eq!(found(&[old]), std::slice::from_ref(&for_old));
        assert_eq!(found(&[new]), std::slice::from_ref(&for_new));
        assert_eq!(found(&[old, new]), [for_new, for_old]);
        assert_eq!(found(&[("TIDEPOOL_CCO_KEY", " ")]), []);
    }
}
