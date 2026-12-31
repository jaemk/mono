//! Places by name or ZIP code (OUT-3), found by the `places` crate. While a search is typed, the page
//! asks `/places` for them itself (OUT-8).

use super::{places::LONGEST_NAME, spot::Spot};
use axum::{extract::Query, http::Uri};
use serde::{Deserialize, Serialize};

/// How many places a list has.
const MOST: usize = 8;

/// How much of a search is looked at. No place has a name this long.
const LONGEST: usize = 100;

#[derive(Deserialize)]
struct Asked {
    q: Option<String>,
}

/// The part of a search that counts, if there is any.
fn text_of(q: &str) -> Option<String> {
    let text: String = q.trim().chars().take(LONGEST).collect();
    (!text.is_empty()).then_some(text)
}

/// What an address searches for, if it does.
pub fn asked(uri: &Uri) -> Option<String> {
    let Query(asked) = Query::<Asked>::try_from_uri(uri).ok()?;
    text_of(&asked.q?)
}

/// What a place is remembered and shown as: `Newport, RI`, and `Charlestown, RI 02813` when it was
/// found by its ZIP code, as two of them can be in one town. A name that is too long to keep is cut
/// before its state. `nameOf` in `static/outside/search.js` does the same.
pub fn name_of(found: &places::Place) -> String {
    let zip = found.zip.as_ref().map(|zip| format!(" {zip}"));
    let tail = format!(", {}{}", found.state, zip.unwrap_or_default());
    let room = LONGEST_NAME.saturating_sub(tail.chars().count());
    let name: String = found.name.chars().take(room).collect();
    format!("{}{tail}", name.trim_end())
}

/// A place in a list.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Match {
    pub name: String,
    /// `LAT,LONG`.
    pub at: String,
    /// Tells places of one name apart.
    pub county: Option<String>,
}

impl Match {
    /// None when its spot isn't one that the page takes.
    fn new(found: &places::Place) -> Option<Self> {
        let spot = Spot::parse(&format!("{},{}", found.lat, found.long))?;
        Some(Match {
            name: name_of(found),
            at: spot.at(),
            county: found.county.map(str::to_string),
        })
    }
}

/// Up to 8 places for `text`.
pub fn search(text: &str) -> Vec<Match> {
    let found = places::search(text, MOST);
    found.iter().filter_map(Match::new).collect()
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
                m.name,
                county.unwrap_or_default(),
                m.at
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
        assert_eq!(asked("/?q=a%26b%23c%25").as_deref(), Some("a&b#c%"));
        for none in ["/", "/?q=", "/?q=++", "/?at=1,1"] {
            assert_eq!(asked(none), None, "{none}");
        }
        let long = asked(&format!("/?q={}", "a".repeat(500))).unwrap();
        assert_eq!(long.len(), LONGEST);
    }

    #[test]
    fn test_a_town_is_what_the_page_needs() {
        let found = search("Newport, RI");
        let newport = &found[0];
        assert_eq!(newport.name, "Newport, RI");
        assert_eq!(newport.county.as_deref(), Some("Newport County"));
        let (lat, long) = newport.at.split_once(',').unwrap();
        assert!(
            lat.starts_with("41.4") && long.starts_with("-71.3"),
            "{}",
            newport.at
        );
    }

    #[test]
    fn test_a_zip_code_is_in_the_name() {
        let found = search("02813");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "Charlestown, RI 02813");
        let text = plain_text("02813", &found);
        assert!(text.starts_with(
            "Charlestown, RI 02813 (Washington County): outside.kominick.com/?at=41."
        ));
        // two ZIP codes of one town are two names
        let names: Vec<_> = search("Providence, RI 02903")
            .into_iter()
            .chain(search("02906"))
            .map(|m| m.name)
            .collect();
        assert_eq!(names, ["Providence, RI 02903", "Providence, RI 02906"]);
    }

    #[test]
    fn test_a_long_name_loses_its_end_and_not_its_state() {
        let found = places::Place {
            name: "A".repeat(100),
            state: "RI",
            county: None,
            lat: 41.5,
            long: -71.3,
            population: 0,
            zip: Some("02813".to_string()),
        };
        let name = Match::new(&found).unwrap().name;
        assert_eq!(name.chars().count(), LONGEST_NAME);
        assert_eq!(name, format!("{}, RI 02813", "A".repeat(50)));
        let found = places::Place { zip: None, ..found };
        let name = Match::new(&found).unwrap().name;
        assert_eq!(name, format!("{}, RI", "A".repeat(56)));
    }

    #[test]
    fn test_a_list_has_8_places_at_most() {
        assert_eq!(search("Springfield").len(), 8);
        assert!(search("").is_empty());
        assert!(search("Qqqqqxz").is_empty());
    }

    #[test]
    fn test_plain_text_names_where_to_ask() {
        let found = search("Denver, CO");
        let text = plain_text("Denver, CO", &found);
        let first = text.lines().next().unwrap();
        assert!(
            first.starts_with("Denver, CO (Denver County): outside.kominick.com/?at=39.7"),
            "{first}"
        );
        assert_eq!(plain_text("Nowhere", &[]), "No place found for Nowhere.\n");
    }

    #[test]
    fn test_plain_text_of_a_place_with_no_county_has_no_brackets() {
        let found = search("Pago Pago, AS");
        assert_eq!(found[0].name, "Pago Pago, AS");
        assert_eq!(found[0].county, None);
        let text = plain_text("Pago Pago, AS", &found);
        let first = text.lines().next().unwrap();
        assert!(
            first.starts_with("Pago Pago, AS: outside.kominick.com/?at=-14."),
            "{first}"
        );
        assert!(!first.contains('(') && !first.contains(", :"), "{first}");
    }
}
