//! The api of the page (DRIFT-8 to DRIFT-12). Errors are JSON with a sentence for the visitor.

use crate::{
    drops::{self, parse_place, New, Words},
    geo::{bearing, half, wrap_milli},
    land::Land,
    places::{describe, passes},
    State,
};
use axum::{
    extract::{Path, Query, State as Extract},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

/// How long a made `/api/sea` is kept, in seconds.
const SEA_KEPT: i64 = 20;
/// The tails of the bottles in `/api/sea` go back this many days.
const TAIL_DAYS: i32 = 30;
const THREE_MONTHS: i32 = 92;
/// Waves that are told, in cm.
const HIGH_WAVE: i16 = 600;

pub struct Problem {
    pub status: StatusCode,
    pub message: String,
    pub suggest: Option<(f64, f64)>,
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let mut body = json!({"error": self.message});
        if let Some((lat, lon)) = self.suggest {
            body["suggest"] = json!({"lat": lat, "lon": lon});
        }
        (self.status, Json(body)).into_response()
    }
}

/// Whole 1e-6 degrees as degrees with 4 decimals.
pub fn degrees(micro: i32) -> f64 {
    half(f64::from(micro) / 100.0) / 1e4
}

pub fn problem(status: StatusCode, message: &str) -> Problem {
    Problem {
        status,
        message: message.to_string(),
        suggest: None,
    }
}

fn down() -> Problem {
    problem(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Something went wrong. Try again in a moment.",
    )
}

fn ip(headers: &HeaderMap) -> &str {
    headers
        .get("fly-client-ip")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown")
}

fn json_bytes(bytes: Vec<u8>) -> Response {
    ([(header::CONTENT_TYPE, "application/json")], bytes).into_response()
}

/// Places in 1e-3 degrees: the first latitude and longitude, and then the steps from each to the
/// next, the short way around the earth.
fn milli_steps(places: impl Iterator<Item = (i32, i32)>) -> Vec<i32> {
    let q = |x: i32| half(f64::from(x) / 1000.0) as i32;
    let mut out = Vec::new();
    let mut last = None;
    for (lat, lon) in places {
        let (la, lo) = (q(lat), q(lon));
        let (a, o) = last.unwrap_or((0, 0));
        out.push(la - a);
        out.push(wrap_milli(lo - o));
        last = Some((la, lo));
    }
    out
}

/// What the chart needs of every bottle: those at sea, those that ended in the last 30 days, and all
/// of the fleet. `tail` is a place for each of the last 30 days, as `milli_steps` writes them.
pub async fn sea(Extract(state): Extract<State>) -> Result<Response, Problem> {
    let now = state.now().as_second();
    if let Some((at, bytes)) = state.sea.lock().unwrap().clone() {
        if now - at < SEA_KEPT {
            return Ok(json_bytes(bytes.as_ref().clone()));
        }
    }
    let today = now.div_euclid(86_400) as i32;
    let rows = sqlx::query(
        "SELECT b.id, b.name, b.glass, b.state, b.lat, b.lon, b.hour, b.meters,
            b.dropped_lat, b.dropped_lon,
            extract(epoch FROM b.dropped_at)::bigint AS dropped,
            extract(epoch FROM b.ended_at)::bigint AS ended, b.end_place,
            l.u[cardinality(l.u)] AS u, l.v[cardinality(l.v)] AS v,
            (SELECT array_agg(d.lat[1] ORDER BY d.day) FROM days d
                WHERE d.bottle = b.id AND d.day >= $1) AS tail_lat,
            (SELECT array_agg(d.lon[1] ORDER BY d.day) FROM days d
                WHERE d.bottle = b.id AND d.day >= $1) AS tail_lon
         FROM bottles b
         LEFT JOIN days l ON l.bottle = b.id AND l.day = b.hour / 24 AND b.state = 'sea'
         WHERE b.state = 'sea' OR b.fleet
            OR b.ended_at > to_timestamp($2::bigint) - interval '30 days'
         ORDER BY b.id",
    )
    .bind(today - TAIL_DAYS)
    .bind(now)
    .fetch_all(&state.db)
    .await
    .map_err(|e| {
        tracing::error!("drift sea: {e}");
        down()
    })?;
    let bottles: Vec<Value> = rows
        .iter()
        .map(|r| {
            let lat: Vec<i32> = r.get::<Option<Vec<i32>>, _>("tail_lat").unwrap_or_default();
            let lon: Vec<i32> = r.get::<Option<Vec<i32>>, _>("tail_lon").unwrap_or_default();
            let current = |name: &str| r.get::<Option<i16>, _>(name).filter(|x| *x != i16::MIN);
            json!({
                "id": r.get::<i32, _>("id"), "name": r.get::<String, _>("name"),
                "glass": r.get::<String, _>("glass"), "state": r.get::<String, _>("state"),
                "from": [degrees(r.get("dropped_lat")), degrees(r.get("dropped_lon"))],
                "lat": degrees(r.get("lat")), "lon": degrees(r.get("lon")),
                "hour": r.get::<i64, _>("hour"),
                "current": current("u").zip(current("v"))
                    .map(|(u, v)| [f64::from(u) / 1000.0, f64::from(v) / 1000.0]),
                "km": r.get::<i64, _>("meters") / 1000,
                "dropped": r.get::<i64, _>("dropped"),
                "ended": r.get::<Option<i64>, _>("ended"),
                "place": r.get::<Option<String>, _>("end_place"),
                "tail": milli_steps(lat.into_iter().zip(lon)),
            })
        })
        .collect();
    let bytes = serde_json::to_vec(&json!({"now": now, "bottles": bottles})).map_err(|_| down())?;
    let shared = std::sync::Arc::new(bytes);
    *state.sea.lock().unwrap() = Some((now, shared.clone()));
    Ok(json_bytes(shared.as_ref().clone()))
}

pub async fn bottle(
    Extract(state): Extract<State>,
    Path(id): Path<i32>,
) -> Result<Response, Problem> {
    let row = sqlx::query(
        "SELECT id, name, glass, state, lat, lon, hour, meters, crest, dropped_lat, dropped_lon,
            extract(epoch FROM dropped_at)::bigint AS dropped,
            extract(epoch FROM ended_at)::bigint AS ended, end_place
         FROM bottles WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await
    .map_err(|_| down())?
    .ok_or_else(|| {
        problem(
            StatusCode::NOT_FOUND,
            "There is no bottle with that number.",
        )
    })?;
    let at_sea = row.get::<String, _>("state") == "sea";
    let today = state.now().as_second().div_euclid(86_400) as i32;
    let days = sqlx::query(
        "SELECT day, first_hour, spacing, lat, lon, u, v, wave FROM days
         WHERE bottle = $1 ORDER BY day",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await
    .map_err(|_| down())?;
    let mut track: Vec<(i64, i32, i32)> = Vec::new();
    let mut here = Value::Null;
    let mut waves: Vec<(i32, i64, i16)> = Vec::new();
    for d in &days {
        let (day, first, spacing): (i32, i64, i16) =
            (d.get("day"), d.get("first_hour"), d.get("spacing"));
        let (lat, lon): (Vec<i32>, Vec<i32>) = (d.get("lat"), d.get("lon"));
        let (u, v, w): (Vec<i16>, Vec<i16>, Vec<i16>) = (d.get("u"), d.get("v"), d.get("wave"));
        for i in 0..lat.len() {
            let hour = first + i as i64 * i64::from(spacing);
            let keep = if day >= today - 2 {
                true
            } else if day >= today - THREE_MONTHS {
                hour % 6 == 0
            } else {
                hour % 24 == 0
            };
            if keep {
                track.push((hour, lat[i], lon[i]));
            }
            if w[i] >= HIGH_WAVE {
                match waves.last_mut() {
                    // the same storm: this day or the one before had such waves too
                    Some(last) if day - last.0 <= 1 => {
                        *last = if w[i] > last.2 {
                            (day, hour, w[i])
                        } else {
                            (day, last.1, last.2)
                        };
                    }
                    _ => waves.push((day, hour, w[i])),
                }
            }
        }
        let last = lat.len() - 1;
        here = if u[last] == i16::MIN || v[last] == i16::MIN {
            Value::Null
        } else {
            json!({"u": f64::from(u[last]) / 1000.0, "v": f64::from(v[last]) / 1000.0,
                "wave": (w[last] != i16::MIN).then(|| f64::from(w[last]) / 100.0)})
        };
    }
    if let Some(ended) = row.get::<Option<i64>, _>("ended") {
        // the place where it ended, which is up to a day after the last point that was kept
        let hour = (ended + 3599).div_euclid(3600);
        while track.last().is_some_and(|p| p.0 >= hour) {
            track.pop();
        }
        track.push((hour, row.get("lat"), row.get("lon")));
    }
    let waves: Vec<Value> = waves
        .iter()
        .map(|w| json!([w.1, f64::from(w.2) / 100.0]))
        .collect();
    let forecast = if at_sea {
        stored_forecast(&state, id).await?
    } else {
        None
    };
    let (lat, lon) = (
        f64::from(row.get::<i32, _>("lat")) / 1e6,
        f64::from(row.get::<i32, _>("lon")) / 1e6,
    );
    let land = Land::bundled().nearest(lat, lon, 300.0).map(|n| {
        json!({"km": half(n.km * 10.0) / 10.0, "bearing": half(bearing(lat, lon, n.lat, n.lon))})
    });
    let near = |lat: i32, lon: i32| describe(f64::from(lat) / 1e6, f64::from(lon) / 1e6);
    let (from_lat, from_lon): (i32, i32) = (row.get("dropped_lat"), row.get("dropped_lon"));
    let passed: Vec<Value> = passes(
        &track
            .iter()
            .map(|p| (p.0, f64::from(p.1) / 1e6, f64::from(p.2) / 1e6))
            .collect::<Vec<_>>(),
    )
    .into_iter()
    .map(|p| json!([p.hour, p.km.round().max(1.0), p.town]))
    .collect();
    let track: Vec<Value> = track
        .iter()
        .map(|p| json!([p.0, degrees(p.1), degrees(p.2)]))
        .collect();
    let body = json!({
        "id": id, "name": row.get::<String, _>("name"), "glass": row.get::<String, _>("glass"),
        "state": row.get::<String, _>("state"),
        "dropped": row.get::<i64, _>("dropped"),
        "from": [degrees(from_lat), degrees(from_lon)],
        "from_place": near(from_lat, from_lon),
        "lat": degrees(row.get("lat")), "lon": degrees(row.get("lon")),
        "hour": row.get::<i64, _>("hour"),
        "km": row.get::<i64, _>("meters") / 1000,
        "crest": row.get::<Option<i32>, _>("crest").map(|c| f64::from(c) / 100.0),
        "ended": row.get::<Option<i64>, _>("ended"),
        "place": row.get::<Option<String>, _>("end_place")
            .or_else(|| near(row.get("lat"), row.get("lon"))),
        "current": here, "track": track, "passed": passed, "waves": waves, "forecast": forecast, "land": land,
    });
    Ok(json_bytes(serde_json::to_vec(&body).map_err(|_| down())?))
}

/// The forecast that is in the database, whatever its age.
async fn stored_forecast(state: &State, id: i32) -> Result<Option<Value>, Problem> {
    let row = sqlx::query(
        "SELECT extract(epoch FROM made_at)::bigint AS made, first_hour, ashore, lat, lon
         FROM forecasts WHERE bottle = $1",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await
    .map_err(|_| down())?;
    Ok(row.map(|f| {
        let (lat, lon): (Vec<i32>, Vec<i32>) = (f.get("lat"), f.get("lon"));
        let points: Vec<Value> = lat
            .iter()
            .zip(&lon)
            .map(|(a, o)| json!([degrees(*a), degrees(*o)]))
            .collect();
        json!({"made": f.get::<i64, _>("made"), "hour": f.get::<i64, _>("first_hour"),
            "ashore": f.get::<bool, _>("ashore"), "points": points})
    }))
}

/// Where a bottle at sea is expected to go, worked out again when it is a day old. This can take some
/// seconds, so the page asks for it after it has shown the rest. The last one is given when there is
/// no water for a new one, and null when there was none.
pub async fn forecast(
    Extract(state): Extract<State>,
    Path(id): Path<i32>,
) -> Result<Json<Value>, Problem> {
    let at_sea: bool =
        sqlx::query_scalar("SELECT count(*) > 0 FROM bottles WHERE id = $1 AND state = 'sea'")
            .bind(id)
            .fetch_one(&state.db)
            .await
            .map_err(|_| down())?;
    if !at_sea {
        return Err(problem(
            StatusCode::NOT_FOUND,
            "There is no bottle at sea with that number.",
        ));
    }
    state.forecast(id).await;
    let forecast = stored_forecast(&state, id).await?;
    Ok(Json(json!({"forecast": forecast})))
}

#[derive(Deserialize)]
pub struct Where {
    lat: Option<f64>,
    lon: Option<f64>,
}

pub async fn preview(
    Extract(state): Extract<State>,
    headers: HeaderMap,
    Query(q): Query<Where>,
) -> Result<Json<Value>, Problem> {
    let (lat, lon) = parse_place(q.lat, q.lon)?;
    Ok(Json(state.preview(lat, lon, ip(&headers)).await?))
}

pub async fn drop_bottle(
    Extract(state): Extract<State>,
    headers: HeaderMap,
    body: Result<Json<New>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<Value>, Problem> {
    let Json(new) = body.map_err(|_| {
        problem(
            StatusCode::BAD_REQUEST,
            "A bottle needs a place, a glass, and a name.",
        )
    })?;
    Ok(Json(state.drop_bottle(&new, ip(&headers)).await?))
}

pub async fn words() -> Json<&'static Words> {
    Json(drops::words())
}

fn put(out: &mut Vec<u8>, x: u32) {
    out.extend_from_slice(&x.to_le_bytes());
}

/// One point a day for every bottle: "DTRK", version 1, the epoch day, and the number of bottles;
/// then for each the id, its first day, the number of points, the first point in 1e-3 degrees, and
/// the others as two signed 16 bit steps from the one before. Days before today only. The last point
/// of a bottle that ended is where that was.
pub async fn tracks(
    Extract(state): Extract<State>,
    headers: HeaderMap,
) -> Result<Response, Problem> {
    let failed = |e: sqlx::Error| {
        tracing::error!("drift tracks: {e}");
        down()
    };
    let today = state.now().as_second().div_euclid(86_400) as i32;
    // changes with every day that a bottle finishes, also when it catches up, and when one ends
    let tag: String = sqlx::query_scalar(
        "SELECT format('\"%s-%s-%s-%s\"', $1::int, count(*), count(*) FILTER (WHERE state <> 'sea'),
            COALESCE(sum(LEAST(hour / 24, $1)), 0))
         FROM bottles WHERE dropped_at < to_timestamp($1::bigint * 86400)",
    )
    .bind(today)
    .fetch_one(&state.db)
    .await
    .map_err(failed)?;
    let mut out_headers = HeaderMap::new();
    out_headers.insert(
        header::ETAG,
        HeaderValue::from_str(&tag).map_err(|_| down())?,
    );
    out_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim_start_matches("W/") == tag)
    {
        return Ok((StatusCode::NOT_MODIFIED, out_headers).into_response());
    }
    let mut made = state.tracks.lock().await;
    let bytes = match made.as_ref().filter(|(t, _)| *t == tag) {
        Some((_, bytes)) => bytes.clone(),
        None => {
            let bytes = std::sync::Arc::new(all_tracks(&state, today).await.map_err(failed)?);
            *made = Some((tag, bytes.clone()));
            bytes
        }
    };
    drop(made);
    out_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    Ok((out_headers, bytes.as_ref().clone()).into_response())
}

async fn all_tracks(state: &State, today: i32) -> Result<Vec<u8>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT b.id, b.state, b.lat, b.lon, t.first_day, t.lats, t.lons
         FROM bottles b
         JOIN (SELECT bottle, min(day) AS first_day, array_agg(lat[1] ORDER BY day) AS lats,
                array_agg(lon[1] ORDER BY day) AS lons
             FROM days WHERE day < $1 GROUP BY bottle) t ON t.bottle = b.id
         ORDER BY b.id",
    )
    .bind(today)
    .fetch_all(&state.db)
    .await?;
    let mut out = b"DTRK".to_vec();
    put(&mut out, 1);
    put(&mut out, today as u32);
    put(&mut out, rows.len() as u32);
    for r in &rows {
        let (lats, lons): (Vec<i32>, Vec<i32>) = (r.get("lats"), r.get("lons"));
        let last = (r.get::<String, _>("state") != "sea").then(|| (r.get("lat"), r.get("lon")));
        let steps = milli_steps(lats.into_iter().zip(lons).chain(last));
        put(&mut out, r.get::<i32, _>("id") as u32);
        put(&mut out, r.get::<i32, _>("first_day") as u32);
        put(&mut out, steps.len() as u32 / 2);
        put(&mut out, steps[0] as u32);
        put(&mut out, steps[1] as u32);
        for s in &steps[2..] {
            let s = (*s).clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16;
            out.extend_from_slice(&s.to_le_bytes());
        }
    }
    Ok(out)
}
