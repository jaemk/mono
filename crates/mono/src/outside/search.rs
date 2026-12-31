//! Places by name or ZIP code (OUT-3), from GeoNames by way of Open-Meteo.

use super::{fetch, places::Place, spot::Spot};
use axum::{extract::Query, http::Uri};
use cached::proc_macro::cached;
use serde::{Deserialize, Serialize};

const MOST: usize = 8;

/// How much of a search is looked at. No place has a name this long.
const LONGEST: usize = 100;

const STATES: [(&str, &str); 51] = [
    ("AL", "Alabama"),
    ("AK", "Alaska"),
    ("AZ", "Arizona"),
    ("AR", "Arkansas"),
    ("CA", "California"),
    ("CO", "Colorado"),
    ("CT", "Connecticut"),
    ("DE", "Delaware"),
    ("DC", "District of Columbia"),
    ("FL", "Florida"),
    ("GA", "Georgia"),
    ("HI", "Hawaii"),
    ("ID", "Idaho"),
    ("IL", "Illinois"),
    ("IN", "Indiana"),
    ("IA", "Iowa"),
    ("KS", "Kansas"),
    ("KY", "Kentucky"),
    ("LA", "Louisiana"),
    ("ME", "Maine"),
    ("MD", "Maryland"),
    ("MA", "Massachusetts"),
    ("MI", "Michigan"),
    ("MN", "Minnesota"),
    ("MS", "Mississippi"),
    ("MO", "Missouri"),
    ("MT", "Montana"),
    ("NE", "Nebraska"),
    ("NV", "Nevada"),
    ("NH", "New Hampshire"),
    ("NJ", "New Jersey"),
    ("NM", "New Mexico"),
    ("NY", "New York"),
    ("NC", "North Carolina"),
    ("ND", "North Dakota"),
    ("OH", "Ohio"),
    ("OK", "Oklahoma"),
    ("OR", "Oregon"),
    ("PA", "Pennsylvania"),
    ("RI", "Rhode Island"),
    ("SC", "South Carolina"),
    ("SD", "South Dakota"),
    ("TN", "Tennessee"),
    ("TX", "Texas"),
    ("UT", "Utah"),
    ("VT", "Vermont"),
    ("VA", "Virginia"),
    ("WA", "Washington"),
    ("WV", "West Virginia"),
    ("WI", "Wisconsin"),
    ("WY", "Wyoming"),
];

/// The territories that weather.gov has forecasts for. Open-Meteo has each as a country, whose
/// parts would be named where a state is.
const TERRITORIES: [(&str, &str); 5] = [
    ("PR", "Puerto Rico"),
    ("GU", "Guam"),
    ("VI", "U.S. Virgin Islands"),
    ("AS", "American Samoa"),
    ("MP", "Northern Mariana Islands"),
];

/// The state or territory with this code or name.
fn region(text: &str) -> Option<(&'static str, &'static str)> {
    let mut all = STATES.iter().chain(&TERRITORIES);
    all.find(|(code, name)| text.eq_ignore_ascii_case(code) || text.eq_ignore_ascii_case(name))
        .copied()
}

/// Where to ask, read per request so a test can point it at its own server.
pub fn api_url() -> String {
    common::utils::env_or("PLACES_API_URL", "https://geocoding-api.open-meteo.com")
}

#[derive(Deserialize)]
struct Asked {
    q: Option<String>,
}

/// What an address searches for, if it does.
pub fn asked(uri: &Uri) -> Option<String> {
    let Query(asked) = Query::<Asked>::try_from_uri(uri).ok()?;
    let text: String = asked.q?.trim().chars().take(LONGEST).collect();
    (!text.is_empty()).then_some(text)
}

#[derive(Deserialize)]
struct Response {
    /// Left out when there are none.
    #[serde(default)]
    results: Vec<Found>,
}

#[derive(Deserialize)]
struct Found {
    name: String,
    latitude: f64,
    longitude: f64,
    country_code: Option<String>,
    /// The state.
    admin1: Option<String>,
    /// The county.
    admin2: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Match {
    #[serde(flatten)]
    pub place: Place,
    /// The county, to tell places of one name apart.
    pub county: Option<String>,
}

impl Found {
    /// None when it is somewhere without forecasts.
    fn into_match(self) -> Option<Match> {
        let code = self.country_code?;
        let state = if code == "US" {
            self.admin1
        } else {
            let (territory, _) = TERRITORIES.iter().find(|(known, _)| *known == code)?;
            Some((*territory).to_string())
        };
        let state = state.map(|s| region(&s).map_or(s.clone(), |(code, _)| code.to_string()));
        let spot = Spot::parse(&format!("{},{}", self.latitude, self.longitude))?;
        // "Washington D.C.", which has its state after it like the others
        let name = self.name.trim_end_matches(" D.C.");
        let name = match state {
            Some(state) => format!("{name}, {state}"),
            None => name.to_string(),
        };
        Some(Match {
            place: Place::new(&spot, &name),
            county: self.admin2,
        })
    }
}

/// The places called `name`, or that a ZIP code is for, in a state or territory or anywhere.
async fn ask(api: &str, name: &str, region: Option<(&str, &str)>) -> anyhow::Result<Vec<Match>> {
    // All there are, as most of them can be in other countries.
    let mut params = vec![("count", "100"), ("language", "en"), ("format", "json")];
    let with_state;
    match region {
        Some((code, _)) if TERRITORIES.iter().any(|(known, _)| *known == code) => {
            params.extend([("name", name), ("countryCode", code)]);
        }
        Some((_, state)) => {
            // in full, as it doesn't know DC
            with_state = format!("{name}, {state}");
            params.push(("name", &with_state));
        }
        None => params.push(("name", name)),
    }
    let url = reqwest::Url::parse_with_params(&format!("{api}/v1/search"), params)?;
    let found: Response = fetch(url.as_str()).await?;
    let mut matches: Vec<Match> = Vec::new();
    for found in found.results.into_iter().filter_map(Found::into_match) {
        // an island and its town, say
        let known = matches
            .iter()
            .any(|m| m.place.name == found.place.name && m.county == found.county);
        if !known {
            matches.push(found);
        }
    }
    matches.truncate(MOST);
    Ok(matches)
}

/// `text` as a name and the state or territory after it, with a comma between them or without one.
fn with_region(text: &str) -> Option<(String, (&'static str, &'static str))> {
    if let Some((name, after)) = text.split_once(',') {
        return Some((name.trim().to_string(), region(after.trim())?));
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    // "West Virginia" before "Virginia"
    (0..words.len()).find_map(|at| {
        let (name, after) = words.split_at(at);
        Some((name.join(" "), region(&after.join(" "))?))
    })
}

async fn search(api: &str, text: &str) -> anyhow::Result<Vec<Match>> {
    let with_region = with_region(text).filter(|(name, _)| !name.is_empty());
    if text.contains(',') {
        return match with_region {
            Some((name, region)) => ask(api, &name, Some(region)).await,
            None => ask(api, text, None).await,
        };
    }
    let found = ask(api, text, None).await?;
    // It finds names that begin with the text too: Newport River Park for "Newport RI". But the
    // state is part of some, like Port Washington.
    let named = |m: &Match| {
        let (name, _) = m.place.name.rsplit_once(',').unwrap_or((&m.place.name, ""));
        name.eq_ignore_ascii_case(text)
    };
    if let Some((name, region)) = with_region.filter(|_| !found.iter().any(named)) {
        let there = ask(api, &name, Some(region)).await?;
        if !there.is_empty() {
            return Ok(there);
        }
    }
    Ok(found)
}

/// The last answer that worked, when the next one can't be fetched.
#[cached(
    ttl_secs = 86400,
    max_size = 500,
    result_fallback = true,
    key = "String",
    convert = r#"{ format!("{api} {}", text.to_lowercase()) }"#
)]
pub async fn search_cached(api: &str, text: &str) -> Result<Vec<Match>, String> {
    search(api, text).await.map_err(|e| {
        tracing::error!("failed to search for a place: {e:#}");
        e.to_string()
    })
}

/// The list as plain text, with where to ask for the weather of each.
pub fn plain_text(text: &str, found: &[Match]) -> String {
    if found.is_empty() {
        return format!("No place found for {text}.\n");
    }
    found
        .iter()
        .map(|m| {
            let county = m.county.as_ref().map(|c| format!(" ({c})"));
            format!(
                "{}{}: outside.kominick.com/?at={}\n",
                m.place.name,
                county.unwrap_or_default(),
                m.place.at
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_what_is_searched_for() {
        let asked = |uri: &str| asked(&uri.parse().unwrap());
        assert_eq!(asked("/?q=Denver%2C+CO").as_deref(), Some("Denver, CO"));
        assert_eq!(asked("/?q=+02813+").as_deref(), Some("02813"));
        for none in ["/", "/?q=", "/?q=++", "/?at=1,1"] {
            assert_eq!(asked(none), None, "{none}");
        }
        let long = asked(&format!("/?q={}", "a".repeat(500))).unwrap();
        assert_eq!(long.len(), LONGEST);
    }

    #[test]
    fn test_a_state_needs_no_comma() {
        let read = |text: &str| with_region(text).map(|(name, (code, _))| format!("{name}|{code}"));
        for (text, name) in [
            ("Newport, RI", "Newport|RI"),
            ("newport ri", "newport|RI"),
            ("santa fe  new mexico", "santa fe|NM"),
            ("Charleston West Virginia", "Charleston|WV"),
            ("Washington , dc", "Washington|DC"),
            ("San Juan Puerto Rico", "San Juan|PR"),
            ("Rhode Island", "|RI"),
        ] {
            assert_eq!(read(text).as_deref(), Some(name), "{text}");
        }
        for text in ["Denver", "New York City", "Paris, France", "02813"] {
            assert_eq!(read(text), None, "{text}");
        }
    }

    #[test]
    fn test_only_places_with_forecasts_match() {
        let found = |code: &str, state: Option<&str>| {
            let found = Found {
                name: "San Juan".to_string(),
                latitude: 18.46633,
                longitude: -66.10572,
                country_code: Some(code.to_string()),
                admin1: state.map(str::to_string),
                admin2: None,
            };
            found.into_match().map(|m| (m.place.at, m.place.name))
        };
        let at = "18.47,-66.11".to_string();
        assert_eq!(
            found("PR", Some("San Juan")),
            Some((at.clone(), "San Juan, PR".to_string()))
        );
        assert_eq!(
            found("US", Some("Texas")),
            Some((at.clone(), "San Juan, TX".to_string()))
        );
        assert_eq!(found("US", None), Some((at, "San Juan".to_string())));
        assert_eq!(found("PH", Some("Ilocos")), None);
    }
}
