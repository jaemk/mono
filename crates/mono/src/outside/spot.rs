//! Where the weather is for: Charlestown, or the spot asked for with
//! `?at=LAT,LONG`.

use super::{fetch, kept::Kept, search::name_of};
use axum::extract::Query;
use axum::http::Uri;
use futures_util::FutureExt;
use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};
use std::{sync::LazyLock, time::Duration};

const HOME_LAT: &str = "41.351691";
const HOME_LONG: &str = "-71.718995";
const HOME_ZONE: &str = "America/New_York";

#[derive(Deserialize)]
struct Asked {
    at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Spot {
    pub lat: String,
    pub long: String,
    pub home: bool,
}

impl Spot {
    pub fn home() -> Self {
        Spot {
            lat: HOME_LAT.to_string(),
            long: HOME_LONG.to_string(),
            home: true,
        }
    }

    /// The spot an address asks for, or None when it isn't one.
    pub fn asked(uri: &Uri) -> Option<Self> {
        let Query(asked) = Query::<Asked>::try_from_uri(uri).ok()?;
        match asked.at {
            Some(at) => Self::parse(&at),
            None => Some(Self::home()),
        }
    }

    /// Two decimals, as the page sends it, are within about half a mile. The
    /// forecast is for squares of 1.5 miles.
    pub fn parse(at: &str) -> Option<Self> {
        let degrees = |text: &str, most: f64| {
            let n: f64 = text.trim().parse().ok()?;
            // adding zero makes -0 a 0
            (n.abs() <= most).then(|| ((n * 100.0).round() / 100.0 + 0.0).to_string())
        };
        let (lat, long) = at.split_once(',')?;
        Some(Spot {
            lat: degrees(lat, 90.0)?,
            long: degrees(long, 180.0)?,
            home: false,
        })
    }

    /// As it is asked for.
    pub fn at(&self) -> String {
        format!("{},{}", self.lat, self.long)
    }

    /// Where weather.gov says what it knows of it.
    pub fn lookup(&self, api: &str) -> String {
        format!("{api}/points/{}", self.at())
    }

    /// weather.gov's own page: the office's for Charlestown, else the spot's.
    pub fn link(&self) -> String {
        if self.home {
            return "https://www.weather.gov/box/".to_string();
        }
        let Spot { lat, long, .. } = self;
        format!("https://forecast.weather.gov/MapClick.php?lat={lat}&lon={long}")
    }

    /// What to call it when the visitor has no name for it: its town, if there is one (OUT-10).
    pub fn name(&self) -> String {
        if self.home {
            return "Charlestown, RI".to_string();
        }
        let town = || places::near(self.lat.parse().ok()?, self.long.parse().ok()?);
        town().map_or_else(
            || format!("{}, {}", self.lat, self.long),
            |town| name_of(&town),
        )
    }

    /// Whether the radar covers it: the lower 48 states and a bit around them.
    pub fn has_radar(&self) -> bool {
        let within = |text: &str, from: f64, to: f64| {
            text.parse::<f64>().is_ok_and(|n| (from..=to).contains(&n))
        };
        within(&self.lat, 24.0, 50.0) && within(&self.long, -125.0, -66.0)
    }

    /// The time zone, when it is known without asking.
    pub fn zone(&self) -> Option<TimeZone> {
        self.home
            .then(|| TimeZone::get(HOME_ZONE).unwrap_or(TimeZone::UTC))
    }
}

#[derive(Deserialize)]
struct Response {
    properties: Properties,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Properties {
    /// Null at sea.
    forecast: Option<String>,
    forecast_grid_data: Option<String>,
    time_zone: String,
}

/// What weather.gov knows of a spot.
#[derive(Clone, Debug)]
pub struct Point {
    /// Where its forecast is.
    pub forecast: String,
    /// Where its forecast by the hour is.
    pub grid: Option<String>,
    pub zone: TimeZone,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Trouble {
    /// There are no forecasts for the spot.
    Uncovered,
    /// weather.gov didn't answer, or not with a spot.
    Failed,
}

/// Spots don't move, so a day is only for when weather.gov changes its map, and
/// an old answer is always good to show.
pub static POINTS: LazyLock<Kept<Point, Trouble>> = LazyLock::new(|| {
    let day = Duration::from_secs(24 * 60 * 60);
    Kept::new(day, Duration::MAX, |url| point(url).boxed())
});

async fn point(url: String) -> Result<Point, Trouble> {
    match get_point(&url).await {
        Ok(Some(point)) => Ok(point),
        Ok(None) => Err(Trouble::Uncovered),
        Err(e) => {
            tracing::error!("failed to look up a spot: {e:#}");
            Err(Trouble::Failed)
        }
    }
}

async fn get_point(url: &str) -> anyhow::Result<Option<Point>> {
    let found: Response = match fetch(url).await {
        Ok(found) => found,
        Err(e) if e.status() == Some(reqwest::StatusCode::NOT_FOUND) => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let Some(forecast) = found.properties.forecast else {
        return Ok(None);
    };
    Ok(Some(Point {
        forecast,
        grid: found.properties.forecast_grid_data,
        zone: TimeZone::get(&found.properties.time_zone)?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(uri: &str) -> Option<(String, String, bool)> {
        let spot = Spot::asked(&uri.parse().unwrap())?;
        Some((spot.lat, spot.long, spot.home))
    }

    #[test]
    fn test_charlestown_unless_asked_for_another_spot() {
        let home = Some((HOME_LAT.to_string(), HOME_LONG.to_string(), true));
        assert_eq!(asked("/"), home);
        assert_eq!(asked("/?"), home);
        assert_eq!(asked("/?from=somewhere"), home);
        let denver = Some(("39.74".to_string(), "-104.99".to_string(), false));
        assert_eq!(asked("/?at=39.74,-104.99"), denver);
        assert_eq!(asked("/?at=39.74%2C%20-104.99"), denver);
    }

    #[test]
    fn test_a_spot_is_kept_to_two_decimals() {
        let at = |at: &str| {
            let spot = Spot::parse(at).unwrap();
            format!("{},{}", spot.lat, spot.long)
        };
        assert_eq!(at("39.739235,-104.990250"), "39.74,-104.99");
        assert_eq!(at("39.7,-105"), "39.7,-105");
        assert_eq!(at("-0.001,0.001"), "0,0");
        assert_eq!(at("-90,180"), "-90,180");
    }

    #[test]
    fn test_a_spot_is_called_after_its_town() {
        let name = |at: &str| Spot::parse(at).unwrap().name();
        assert_eq!(Spot::home().name(), "Charlestown, RI");
        assert_eq!(name("39.74,-104.99"), "Denver, CO");
        assert_eq!(name("13.44,144.79"), "Mangilao Village, GU");
        // London has none that we know
        assert_eq!(name("51.51,-0.13"), "51.51, -0.13");
    }

    #[test]
    fn test_the_radar_covers_the_lower_48() {
        assert!(Spot::home().has_radar());
        let covered = |at: &str| Spot::parse(at).unwrap().has_radar();
        assert!(covered("48.38,-124.72") && covered("44.81,-66.95") && covered("24.56,-81.78"));
        // Anchorage, Honolulu, San Juan, and Guam
        for at in [
            "61.22,-149.9",
            "21.31,-157.86",
            "18.47,-66.11",
            "13.44,144.79",
        ] {
            assert!(!covered(at), "{at}");
        }
    }

    #[test]
    fn test_what_is_not_a_spot() {
        for uri in [
            "/?at=",
            "/?at=Denver",
            "/?at=39.74",
            "/?at=39.74,",
            "/?at=39.74,-104.99,5",
            "/?at=90.01,0",
            "/?at=0,-180.01",
            "/?at=NaN,0",
            "/?at=0,inf",
            "/?at=1,1&at=2,2",
        ] {
            assert_eq!(asked(uri), None, "{uri}");
        }
    }
}
