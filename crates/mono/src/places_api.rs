//! `GET /places?q=TEXT` and `GET /places?at=LAT,LONG`: the search of the `places` crate, for any page
//! or program to ask (PLACE-9). Its documentation is the page at `/places/` (PLACE-11).

use crate::handlers::wants_html;
use axum::{
    extract::Query,
    http::{
        header::{ACCEPT, CACHE_CONTROL, RETRY_AFTER, VARY},
        HeaderMap, Method, StatusCode, Uri,
    },
    response::{IntoResponse, Redirect, Response},
    routing::get,
    Json, Router,
};
use common::auth::{Limiter, CLIENT_IP_HEADER};
use places::Place;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;
use tower::Layer;
use tower_http::{
    compression::CompressionLayer,
    cors::{Any, CorsLayer},
    services::ServeDir,
};

/// How many places an answer has, unless `limit` says so, and at most.
const USUAL: usize = 8;
const MOST: usize = 50;

/// How many searches an address has at once, and in how many seconds it gets another. That is
/// enough for one at every key press, and a small part of the one shared CPU.
const BURST: f64 = 60.0;
const REFILL_SECS: f64 = 0.25;

static ASKING: LazyLock<Limiter> = LazyLock::new(|| Limiter::new(BURST, REFILL_SECS));

/// Said in every answer, as the license asks for it wherever a place is shown.
const CREDIT: &str = "Place names are from GeoNames (https://www.geonames.org), CC BY 4.0.";

const HOW: &str = "Ask with ?q=TEXT: a town, a town and its state, a state, or a ZIP code. \
                   &limit=N gives up to that many places, from 1 to 50. \
                   Or ask with ?at=LAT,LONG for the town at those coordinates, like ?at=41.49,-71.31. \
                   More is at https://kominick.com/places/.";

pub fn router<S: Clone + Send + Sync + 'static>() -> Router<S> {
    let anyone = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET])
        .expose_headers([RETRY_AFTER]);
    let page = CompressionLayer::new().layer(ServeDir::new("static/places"));
    Router::new()
        .route("/places", get(find))
        .layer(anyone)
        .nest_service("/places/", page)
}

#[derive(Deserialize)]
struct Asked {
    q: Option<String>,
    at: Option<String>,
    limit: Option<usize>,
}

impl Asked {
    /// The places asked for, or None when it isn't said well which.
    fn places(self) -> Option<Vec<Town>> {
        let limit = self.limit.unwrap_or(USUAL);
        if !(1..=MOST).contains(&limit) {
            return None;
        }
        match (self.q, self.at) {
            // bytes that aren't UTF-8 are decoded as U+FFFD
            (Some(q), None) if !q.contains('\u{FFFD}') => {
                let found = places::search(&q, limit);
                Some(found.into_iter().map(Town::from).collect())
            }
            (None, Some(at)) => {
                let (lat, long) = spot(&at)?;
                let near = places::near(lat, long).map(|place| {
                    let miles = place.miles_from(lat, long);
                    Town {
                        // more would say that the middle of a town is known to a few yards
                        distance_miles: Some((miles * 10.0).round() / 10.0),
                        ..Town::from(place)
                    }
                });
                Some(near.into_iter().collect())
            }
            _ => None,
        }
    }
}

/// The latitude and longitude in `LAT,LONG`.
fn spot(at: &str) -> Option<(f64, f64)> {
    let degrees = |text: &str, most: f64| {
        let n: f64 = text.trim().parse().ok()?;
        (n.abs() <= most).then_some(n)
    };
    let (lat, long) = at.split_once(',')?;
    Some((degrees(lat, 90.0)?, degrees(long, 180.0)?))
}

#[derive(Serialize)]
struct Found {
    places: Vec<Town>,
    credit: &'static str,
}

#[derive(Serialize)]
struct Town {
    name: String,
    state: &'static str,
    county: Option<&'static str>,
    /// Only when it was searched for. The spot is then where the ZIP code is.
    zip: Option<String>,
    lat: f64,
    long: f64,
    population: Option<u32>,
    /// From the spot that was asked with, to `lat` and `long`.
    distance_miles: Option<f64>,
}

impl From<Place> for Town {
    fn from(place: Place) -> Self {
        Town {
            name: place.name,
            state: place.state,
            county: place.county,
            zip: place.zip,
            lat: place.lat,
            long: place.long,
            population: Some(place.population).filter(|people| *people > 0),
            distance_miles: None,
        }
    }
}

fn refuse(status: StatusCode, why: &str) -> Response {
    (status, Json(serde_json::json!({ "error": why }))).into_response()
}

async fn find(headers: HeaderMap, uri: Uri) -> Response {
    // someone who opens the address without a search is after the documentation
    if uri.query().is_none() && wants_html(&headers) {
        return ([(VARY, ACCEPT)], Redirect::temporary("/places/")).into_response();
    }
    let address = headers.get(CLIENT_IP_HEADER).and_then(|a| a.to_str().ok());
    if !ASKING.allow(address) {
        let why = "Too many searches. Try again in a few seconds.";
        let refused = refuse(StatusCode::TOO_MANY_REQUESTS, why);
        return ([(RETRY_AFTER, "5")], refused).into_response();
    }
    let asked = Query::<Asked>::try_from_uri(&uri).ok();
    let Some(places) = asked.and_then(|Query(asked)| asked.places()) else {
        return refuse(StatusCode::BAD_REQUEST, HOW);
    };
    let found = Found {
        places,
        credit: CREDIT,
    };
    // the same has the same answer until a release has newer places
    ([(CACHE_CONTROL, "public, max-age=86400")], Json(found)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use serde_json::{json, Value};
    use tower::ServiceExt;

    async fn ask(query: &str, address: &str) -> (StatusCode, HeaderMap, Value) {
        let request = Request::builder()
            .uri(format!("/places{query}"))
            .header(CLIENT_IP_HEADER, address)
            .header("origin", "https://example.com")
            .body(Body::empty())
            .unwrap();
        let answer = router::<()>().oneshot(request).await.unwrap();
        let (head, body) = answer.into_parts();
        let body = axum::body::to_bytes(body, 100_000).await.unwrap();
        let body = serde_json::from_slice(&body).unwrap();
        (head.status, head.headers, body)
    }

    fn is_for_anyone(headers: &HeaderMap) {
        assert_eq!(headers["access-control-allow-origin"], "*");
        assert_eq!(headers["access-control-expose-headers"], "retry-after");
    }

    #[tokio::test]
    async fn test_a_place_has_a_field_for_each_thing() {
        let (status, headers, found) = ask("?q=02813", "192.0.2.1").await;
        assert_eq!(status, StatusCode::OK);
        is_for_anyone(&headers);
        assert_eq!(headers[CACHE_CONTROL], "public, max-age=86400");
        assert_eq!(found["credit"], CREDIT);
        let places = found["places"].as_array().unwrap();
        assert_eq!(places.len(), 1);
        let place = &places[0];
        assert_eq!(place["name"], "Charlestown");
        assert_eq!(place["state"], "RI");
        assert_eq!(place["county"], "Washington County");
        assert_eq!(place["zip"], "02813");
        assert!((place["lat"].as_f64().unwrap() - 41.4).abs() < 0.05);
        assert!((place["long"].as_f64().unwrap() + 71.66).abs() < 0.05);
        assert!(place["population"].as_u64().unwrap() > 1000);

        // what isn't known is null, and not left out
        let town = Town::from(Place {
            name: "Nowhere".to_string(),
            state: "GU",
            county: None,
            lat: 13.4,
            long: 144.75,
            population: 0,
            zip: None,
        });
        assert_eq!(
            serde_json::to_value(town).unwrap(),
            json!({
                "name": "Nowhere", "state": "GU", "county": null, "zip": null,
                "lat": 13.4, "long": 144.75, "population": null, "distance_miles": null,
            })
        );
    }

    #[tokio::test]
    async fn test_a_list_is_as_long_as_was_asked_for() {
        let count = |query: &'static str| async move {
            let (status, _, found) = ask(query, "192.0.2.2").await;
            assert_eq!(status, StatusCode::OK, "{query}");
            found["places"].as_array().unwrap().len()
        };
        assert_eq!(count("?q=Springfield").await, USUAL);
        assert_eq!(count("?q=Springfield&limit=1").await, 1);
        assert_eq!(count("?q=San&limit=50").await, MOST);
        assert_eq!(count("?q=").await, 0);
        assert_eq!(count("?q=Qqqqqxz").await, 0);
    }

    #[tokio::test]
    async fn test_a_spot_has_its_town() {
        for query in ["?at=41.49,-71.31", "?at=41.4901%2C%20-71.3128&limit=3"] {
            let (status, headers, found) = ask(query, "192.0.2.5").await;
            assert_eq!(status, StatusCode::OK, "{query}");
            is_for_anyone(&headers);
            assert_eq!(found["credit"], CREDIT);
            let places = found["places"].as_array().unwrap();
            assert_eq!(places.len(), 1);
            assert_eq!(places[0]["name"], "Newport");
            assert_eq!(places[0]["state"], "RI");
            assert_eq!(places[0]["zip"], Value::Null);
            assert!(places[0]["distance_miles"].as_f64().unwrap() < 1.0);
        }
        // a third of a degree of latitude south of Block Island, to one decimal
        let (_, _, found) = ask("?at=40.84,-71.558", "192.0.2.5").await;
        let place = &found["places"][0];
        assert_eq!(place["name"], "New Shoreham");
        let south = place["lat"].as_f64().unwrap() - 40.84;
        let miles = place["distance_miles"].as_f64().unwrap();
        assert!((miles - south * 69.1).abs() < 0.2, "{miles}");
        assert_eq!((miles * 10.0).round() / 10.0, miles);
        // London has none, which is no mistake
        let (status, _, found) = ask("?at=51.51,-0.13", "192.0.2.5").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(found["places"], json!([]));
    }

    #[tokio::test]
    async fn test_what_is_no_search_is_told_how() {
        for query in [
            "",
            "?x=1",
            "?q=%FF",
            "?q=Newport&limit=0",
            "?q=Newport&limit=51",
            "?q=Newport&limit=few",
            "?q=Newport&at=41.49,-71.31",
            "?at=",
            "?at=Newport",
            "?at=41.49",
            "?at=90.1,0",
            "?at=0,-180.1",
            "?at=NaN,0",
            "?at=0,inf",
            "?at=41.49,-71.31&limit=0",
        ] {
            let (status, headers, said) = ask(query, "192.0.2.3").await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
            is_for_anyone(&headers);
            assert_eq!(said, json!({ "error": HOW }));
        }
    }

    /// PLACE-11: what the page says is what there is.
    #[tokio::test]
    async fn test_the_documentation_is_true() {
        let page = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../static/places/index.html"
        );
        let page = std::fs::read_to_string(page).unwrap();
        let ask = |query: String| async move {
            let (status, _, found) = ask(&query, "192.0.2.6").await;
            assert_eq!(status, StatusCode::OK, "{query}");
            found
        };

        let (_, example) = page.split_once("<pre><code>{").unwrap();
        let (example, _) = example.split_once("</code>").unwrap();
        let example: Value = serde_json::from_str(&format!("{{{example}")).unwrap();
        assert_eq!(example, ask("?q=02813".to_string()).await);
        // and it says of each field what it is
        for field in example["places"][0].as_object().unwrap().keys() {
            assert!(page.contains(&format!("<code>{field}</code>")), "{field}");
        }

        let said = page.split_whitespace().collect::<Vec<_>>().join(" ");
        for claim in [
            format!("An answer has up to {USUAL} places."),
            format!("from 1 to {MOST}."),
            format!(
                "Each address can send {BURST} requests at once, and gets {} more each second.",
                1.0 / REFILL_SECS
            ),
            CREDIT.to_string(),
        ] {
            assert!(said.contains(&claim), "{claim}");
        }

        // the table of searches
        for (text, name, state, zip) in [
            ("Newport", "Newport", "RI", None),
            ("newport ri", "Newport", "RI", None),
            ("Provedence", "Providence", "RI", None),
            ("02813", "Charlestown", "RI", Some("02813")),
            ("Rhode Island", "Providence", "RI", None),
        ] {
            assert!(page.contains(&format!("<td><code>{text}</code></td>")));
            let found = ask(format!("?q={}", text.replace(' ', "+"))).await;
            let first = &found["places"][0];
            assert_eq!(first["name"], name, "{text}");
            assert_eq!(first["state"], state, "{text}");
            assert_eq!(first["zip"].as_str(), zip, "{text}");
        }
        assert!(page.contains("<td><code>028</code></td>"));
        let found = ask("?q=028".to_string()).await;
        let places = found["places"].as_array().unwrap();
        assert_eq!(places.len(), USUAL);
        for place in places {
            assert!(place["zip"].as_str().unwrap().starts_with("028"));
        }
    }

    #[tokio::test]
    async fn test_a_browser_without_a_search_gets_the_documentation() {
        let open = |uri: &'static str, accept: &'static str| async move {
            let request = Request::builder()
                .uri(uri)
                .header(ACCEPT, accept)
                .body(Body::empty())
                .unwrap();
            router::<()>().oneshot(request).await.unwrap()
        };
        let there = open("/places", "text/html,*/*;q=0.8").await;
        assert_eq!(there.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(there.headers()["location"], "/places/");
        assert!(there.headers().get_all(VARY).iter().any(|v| v == "accept"));
        // a program is told how to ask, and a search is a search in a browser too
        let told = open("/places", "*/*").await;
        assert_eq!(told.status(), StatusCode::BAD_REQUEST);
        let found = open("/places?q=Newport", "text/html").await;
        assert_eq!(found.status(), StatusCode::OK);
        assert_eq!(found.headers()["content-type"], "application/json");
    }

    #[tokio::test]
    async fn test_an_address_has_only_so_many_searches() {
        let hurried = "198.51.100.7";
        let mut refused = None;
        for _ in 0..300 {
            let (status, headers, said) = ask("?q=", hurried).await;
            if status != StatusCode::OK {
                refused = Some((status, headers, said));
                break;
            }
        }
        let (status, headers, said) = refused.expect("it isn't refused");
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
        is_for_anyone(&headers);
        assert_eq!(headers[RETRY_AFTER], "5");
        assert!(said["error"].as_str().unwrap().starts_with("Too many"));
        // and another isn't held back by it
        assert_eq!(ask("?q=", "192.0.2.4").await.0, StatusCode::OK);
    }
}
