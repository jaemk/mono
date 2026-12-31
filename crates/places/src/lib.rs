//! A search for towns in the United States and its territories by name, state, and ZIP code, or by a
//! spot (`spec/places.md`). It asks nobody, has no database, and never fails.
//!
//! The places are GeoNames' (CC BY 4.0, https://www.geonames.org/): a page that shows one credits
//! it, with a link. They are in `data/places.tsv` and `data/zips.tsv`, written by
//! `bin/places-data.mjs`. `build.rs` turns them into a compact form, with an FST of the names, that
//! is compiled in and searched as it is: nothing is built at the first search, and nothing is kept
//! between searches.
//!
//! ```
//! let found = places::search("Newport, RI", 3);
//! assert_eq!(found[0].to_string(), "Newport, RI");
//! assert_eq!(found[0].county, Some("Newport County"));
//! ```

mod distance;
mod near;
mod search;
#[path = "shared.rs"]
mod shared;
mod store;

mod state_keys {
    include!(concat!(env!("OUT_DIR"), "/state_keys.rs"));
}

use shared::states;
use std::fmt;
use store::Store;

/// A place found.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub name: String,
    /// The code of the state or territory: `RI`, `DC`, `PR`.
    pub state: &'static str,
    /// Tells places of one name in a state apart. Not known for all of the territories. In Puerto
    /// Rico it is a barrio or a municipality.
    pub county: Option<&'static str>,
    pub lat: f64,
    pub long: f64,
    /// 0 when not known.
    pub population: u32,
    /// The ZIP code that was searched for, and then `lat` and `long` are where it is.
    pub zip: Option<String>,
}

/// `Newport, RI`.
impl fmt::Display for Place {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}, {}", self.name, self.state)
    }
}

/// Up to `most` (at most 1000) places for `text`: a name, a name and a state, a state, or a ZIP
/// code. Only the first 100 letters of the text count. Never fails, and gives the same places in the same
/// order for the same text.
pub fn search(text: &str, most: usize) -> Vec<Place> {
    match Store::open() {
        Some(store) => store.search(text, most),
        None => Vec::new(),
    }
}

/// The town that a spot is in or near, or None when there is none within 50 miles. `lat` and `long`
/// of the place are the town's, and [`Place::miles_from`] says how far the spot is from there.
///
/// ```
/// let town = places::near(41.45, -71.31).unwrap();
/// assert_eq!(town.to_string(), "Newport, RI");
/// assert!(town.miles_from(41.45, -71.31) < 5.0);
/// ```
pub fn near(lat: f64, long: f64) -> Option<Place> {
    Store::open()?.near(lat, long)
}

/// The code and name of each state and territory that places are in.
pub fn states() -> &'static [(&'static str, &'static str)] {
    &states::STATES
}
