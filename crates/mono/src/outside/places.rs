//! The places a visitor saved, and the one they chose last (OUT-4, OUT-5). Both are in a cookie of
//! theirs, and nowhere here.

use super::{
    api_url,
    pace::Visit,
    spot::{Spot, Trouble, POINTS},
};
use axum::{
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Form,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use base64::Engine as _;
use serde::{Deserialize, Serialize};

const B64: base64::engine::general_purpose::GeneralPurpose =
    base64::engine::general_purpose::URL_SAFE_NO_PAD;

const COOKIE: &str = "outside";
const COOKIE_DAYS: i64 = 365;

/// With names this long in any script, the cookie stays under the 4096 bytes that a browser takes.
const MOST_SAVED: usize = 8;
pub const LONGEST_NAME: usize = 60;

/// What the page's forms call Charlestown.
const HOME: &str = "home";

/// A spot and what to call it, written as `LAT,LONG NAME`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Place {
    pub at: String,
    /// Empty when it is to be called after its town ([`Spot::name`]).
    pub name: String,
}

impl Place {
    pub fn new(spot: &Spot, name: &str) -> Self {
        let name = name.trim().chars().filter(|c| !c.is_control());
        Place {
            at: spot.at(),
            name: name.take(LONGEST_NAME).collect(),
        }
    }

    fn parse(text: &str) -> Option<Self> {
        let (at, name) = text.split_once(' ').unwrap_or((text, ""));
        Some(Self::new(&Spot::parse(at)?, name))
    }

    fn text(&self) -> String {
        format!("{} {}", self.at, self.name)
    }
}

/// The cookie, whose field names are what browsers have.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Stored {
    last: Option<String>,
    located: bool,
    saved: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Places {
    /// The one chosen last, unless that is Charlestown.
    last: Option<Place>,
    /// Whether that one is where the browser was.
    located: bool,
    saved: Vec<Place>,
}

/// What the page shows of them.
#[derive(Serialize)]
pub struct View {
    saved: Vec<Place>,
    /// Whether the spot shown is one of them.
    known: bool,
    full: bool,
    /// Whether to look where the browser is now.
    follow: bool,
}

impl Places {
    /// What isn't a place in the cookie is left out.
    pub fn from_jar(jar: &CookieJar) -> Self {
        let stored: Stored = jar
            .get(COOKIE)
            .and_then(|c| B64.decode(c.value()).ok())
            .and_then(|json| serde_json::from_slice(&json).ok())
            .unwrap_or_default();
        let mut places = Places {
            last: stored.last.as_deref().and_then(Place::parse),
            located: stored.located,
            saved: Vec::new(),
        };
        for place in stored.saved.iter().filter_map(|text| Place::parse(text)) {
            places.save(place);
        }
        places
    }

    /// The cookie for a year from now, or none when there is nothing to keep.
    pub fn into_cookie(self) -> Option<Cookie<'static>> {
        if self == Self::default() {
            return None;
        }
        let stored = Stored {
            last: self.last.as_ref().map(Place::text),
            located: self.located,
            saved: self.saved.iter().map(Place::text).collect(),
        };
        let json = serde_json::to_vec(&stored).ok()?;
        let cookie = Cookie::build((COOKIE, B64.encode(json)))
            .max_age(time::Duration::days(COOKIE_DAYS))
            .secure(true)
            .http_only(true)
            .same_site(SameSite::Lax)
            .path("/");
        Some(cookie.build())
    }

    fn save(&mut self, place: Place) {
        let known = self.saved.iter().any(|p| p.at == place.at);
        if !known && self.saved.len() < MOST_SAVED {
            self.saved.push(place);
        }
    }

    /// The spot to show when none is asked for.
    pub fn last(&self) -> Option<Spot> {
        self.last.as_ref().and_then(|place| Spot::parse(&place.at))
    }

    /// What the visitor knows a spot as.
    pub fn name(&self, spot: &Spot) -> Option<String> {
        let at = spot.at();
        self.saved
            .iter()
            .chain(&self.last)
            .find(|place| place.at == at && !place.name.is_empty())
            .map(|place| place.name.clone())
    }

    /// For the page of `spot`, or of none.
    pub fn view(&self, spot: Option<&Spot>) -> View {
        let at = spot.map(Spot::at);
        let shown = |place: &Place| Some(&place.at) == at.as_ref();
        View {
            saved: self.saved.clone(),
            known: self.saved.iter().any(shown),
            full: self.saved.len() == MOST_SAVED,
            follow: self.located && self.last.as_ref().is_some_and(shown),
        }
    }
}

/// One of the page's buttons, with the place it is for.
#[derive(Deserialize)]
pub struct Change {
    go: Option<String>,
    save: Option<String>,
    remove: Option<String>,
    /// Sent with a `go` to where the browser is.
    located: Option<String>,
}

/// Whether weather.gov has no forecasts for it. It counts as having some when it can't say, or can't
/// be asked.
async fn uncovered(headers: &HeaderMap, place: &Place) -> bool {
    let Some(spot) = Spot::parse(&place.at) else {
        return true;
    };
    let visit = Visit::new(headers, &spot);
    let point = visit.get(&POINTS, &spot.lookup(&api_url())).await;
    matches!(point, Some(Err(Trouble::Uncovered)))
}

/// Changes the cookie, and leads to the place (OUT-6).
pub async fn change(headers: HeaderMap, jar: CookieJar, Form(change): Form<Change>) -> Response {
    // another site's form comes without the cookie, and the answer would replace it
    let from = headers.get("sec-fetch-site");
    if from.is_some_and(|site| site.as_bytes() == b"cross-site") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut places = Places::from_jar(&jar);
    let to = match change {
        Change { go: Some(go), .. } if go == HOME => {
            places.last = None;
            places.located = false;
            None
        }
        Change {
            go: Some(go),
            located,
            ..
        } => {
            let Some(place) = Place::parse(&go) else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            let to = place.at.clone();
            if !uncovered(&headers, &place).await {
                places.last = Some(place);
                places.located = located.is_some();
            }
            Some(to)
        }
        Change {
            save: Some(save), ..
        } => {
            let Some(place) = Place::parse(&save) else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            let to = place.at.clone();
            places.save(place);
            Some(to)
        }
        Change {
            remove: Some(remove),
            ..
        } => {
            let Some(place) = Place::parse(&remove) else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            places.saved.retain(|p| p.at != place.at);
            Some(place.at)
        }
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let to = to.map_or("/".to_string(), |at| format!("/?at={at}"));
    let jar = match places.into_cookie() {
        Some(cookie) => jar.add(cookie),
        None => jar.remove(Cookie::build(COOKIE).path("/")),
    };
    (jar, Redirect::to(&to)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(text: &str) -> Place {
        Place::parse(text).unwrap()
    }

    fn read(cookie: Cookie<'static>) -> Places {
        Places::from_jar(&CookieJar::new().add(cookie))
    }

    fn read_json(json: &str) -> Places {
        read(Cookie::new(COOKIE, B64.encode(json)))
    }

    #[test]
    fn test_a_place_is_a_spot_and_a_name() {
        let denver = place("39.739235,-104.984700 Denver, Colorado");
        assert_eq!(denver.at, "39.74,-104.98");
        assert_eq!(denver.name, "Denver, Colorado");
        assert_eq!(Place::parse(&denver.text()), Some(denver));
        assert_eq!(place("39.74,-104.98").name, "");
        assert_eq!(place("1,1  a\u{7}b\n").name, "ab");
        assert_eq!(
            place(&format!("1,1 {}", "é".repeat(99))).name,
            "é".repeat(60)
        );
        for bad in ["", "Denver", "home", "91,0 Nowhere", "1 1"] {
            assert_eq!(Place::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn test_the_cookie_keeps_them() {
        let places = Places {
            last: Some(place("39.74,-104.98 Denver, Colorado")),
            located: true,
            saved: vec![place("13.48,144.75 Hagåtña, Guam"), place("1,1 One")],
        };
        let cookie = places.clone().into_cookie().unwrap();
        assert_eq!(cookie.http_only(), Some(true));
        assert_eq!(cookie.secure(), Some(true));
        assert_eq!(cookie.max_age().unwrap().whole_days(), 365);
        assert_eq!(read(cookie), places);
        assert_eq!(Places::default().into_cookie(), None);
    }

    #[test]
    fn test_what_is_not_a_place_in_the_cookie_is_left_out() {
        assert_eq!(read(Cookie::new(COOKIE, "not base64!")), Places::default());
        assert_eq!(read_json("[1]"), Places::default());
        assert_eq!(read_json("{}"), Places::default());
        let places = read_json(
            r#"{"last": "nowhere", "saved": ["1,1 One", "x", "2,2 Two", "1,1 Again"], "more": 1}"#,
        );
        assert_eq!(places.last, None);
        assert_eq!(places.saved, [place("1,1 One"), place("2,2 Two")]);
    }

    #[test]
    fn test_a_full_cookie_is_one_a_browser_takes() {
        let mut places = Places::default();
        for i in 0..20 {
            // four bytes each
            places.save(place(&format!("-{i}.25,-104.99 {}", "🌊".repeat(99))));
        }
        assert_eq!(places.saved.len(), MOST_SAVED);
        assert!(places.view(None).full);
        places.last = Some(places.saved[0].clone());
        assert!(places.into_cookie().unwrap().to_string().len() < 4096);
    }

    #[test]
    fn test_the_page_knows_the_spot_it_shows() {
        let places = Places {
            last: Some(place("39.74,-104.98")),
            located: true,
            saved: vec![place("1,1 One")],
        };
        let one = Spot::parse("1,1").unwrap();
        let last = places.last().unwrap();
        assert_eq!(places.name(&one).as_deref(), Some("One"));
        assert_eq!(places.name(&last), None, "its town names it");
        let shown = |spot: Option<&Spot>| {
            let view = places.view(spot);
            (view.known, view.follow, view.full)
        };
        assert_eq!(shown(Some(&one)), (true, false, false));
        assert_eq!(shown(Some(&last)), (false, true, false));
        assert_eq!(shown(Some(&Spot::home())), (false, false, false));
        assert_eq!(shown(None), (false, false, false));
    }
}
