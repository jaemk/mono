//! The surface currents of the whole sea for the page's flow field (DRIFT-12): NOAA CoastWatch's
//! blended daily currents at 1 degree, kept in the database, one row for each day.

use crate::{
    views::{problem, Problem},
    Resources, State,
};
use axum::{
    extract::State as Extract,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use common::trace;

pub const ROWS: usize = 180;
pub const COLUMNS: usize = 360;
/// Steps of the two bytes of a cell, in m/s. -128 is no current.
const STEP: f64 = 0.02;
/// What is asked of the dataset: the last day, every 4th of its 0.25 degree cells.
const QUERY: &str = "u_current[(last)][0:4:719][0:4:1439],v_current[(last)][0:4:719][0:4:1439]";
/// A day's map is fetched again when it is older than this and a newer day may be there.
const STALE_SECS: i64 = 6 * 3600;
/// After a failure nothing is asked for this long.
const RETRY_SECS: i64 = 3600;

/// Makes the cells of a CSV answer: columns time, latitude, longitude, u_current, v_current, a line
/// of names and one of units first. Returns the epoch day and the bytes.
pub fn parse(csv: &str) -> Result<(i32, Vec<u8>), String> {
    let mut data = vec![0x80u8; ROWS * COLUMNS * 2];
    let mut day = None;
    let mut seen = 0;
    for line in csv.lines().skip(2) {
        let f: Vec<&str> = line.split(',').collect();
        if f.len() != 5 {
            return Err(format!("a line has {} columns", f.len()));
        }
        let ts: jiff::Timestamp = f[0].parse().map_err(|_| format!("the time {:?}", f[0]))?;
        day.get_or_insert(ts.as_second().div_euclid(86_400) as i32);
        let lat: f64 = f[1].parse().map_err(|_| "a latitude".to_string())?;
        let lon: f64 = f[2].parse().map_err(|_| "a longitude".to_string())?;
        let (row, col) = ((lat + 90.0).floor(), (lon + 180.0).floor());
        if !(0.0..ROWS as f64).contains(&row) || !(0.0..COLUMNS as f64).contains(&col) {
            return Err(format!("{lat}, {lon} is not on the map"));
        }
        let i = (row as usize * COLUMNS + col as usize) * 2;
        let byte = |s: &str| {
            s.parse::<f64>()
                .ok()
                .filter(|x| x.is_finite() && x.abs() < 10.0)
                .map(|x| (x / STEP).round().clamp(-127.0, 127.0) as i8 as u8)
        };
        if let (Some(u), Some(v)) = (byte(f[3]), byte(f[4])) {
            data[i] = u;
            data[i + 1] = v;
        }
        seen += 1;
    }
    if seen != ROWS * COLUMNS {
        return Err(format!("{seen} cells, not {}", ROWS * COLUMNS));
    }
    Ok((day.ok_or("no day")?, data))
}

impl Resources {
    async fn newest_flow(&self) -> Option<(i32, Vec<u8>, i64)> {
        use sqlx::Row;
        let row = sqlx::query(
            "SELECT day, data, extract(epoch FROM fetched_at)::bigint AS at FROM flow
             ORDER BY day DESC LIMIT 1",
        )
        .fetch_optional(&self.db)
        .await
        .ok()??;
        Some((row.get("day"), row.get("data"), row.get("at")))
    }

    async fn fetch_flow(&self) -> Result<(), String> {
        let url = format!("{}.csv?{QUERY}", self.config.flow_url);
        let call = async {
            let answer = self.http.get(url).send().await?;
            let status = answer.status();
            Ok((status, answer.text().await?))
        };
        let (status, text) = trace::upstream(&trace::host(&self.config.flow_url), call)
            .await
            .map_err(|e: reqwest::Error| e.without_url().to_string())?;
        if !status.is_success() {
            return Err(format!("the status was {status}"));
        }
        let (day, data) = parse(&text)?;
        sqlx::query(
            "INSERT INTO flow (day, fetched_at, data) VALUES ($1, to_timestamp($2::bigint), $3)
             ON CONFLICT (day) DO UPDATE SET fetched_at = EXCLUDED.fetched_at, data = EXCLUDED.data",
        )
        .bind(day)
        .bind(self.now().as_second())
        .bind(data)
        .execute(&self.db)
        .await
        .map_err(|e| e.to_string())?;
        sqlx::query("DELETE FROM flow WHERE day < $1")
            .bind(day - 7)
            .execute(&self.db)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Whether it is time to look for a newer map than the one of `day` that was fetched at `at`.
    fn flow_is_due(&self, newest: Option<(i32, i64)>) -> bool {
        let now = self.now().as_second();
        let today = now.div_euclid(86_400) as i32;
        !self.config.flow_url.is_empty()
            && *self.flow_retry.lock().unwrap() <= now
            && newest.is_none_or(|(day, at)| day < today && now - at > STALE_SECS)
    }

    /// Fetches the map if it is still due when its turn comes, one at a time.
    async fn refresh_flow(&self) {
        let _one = self.flowing.lock().await;
        let newest = self.newest_flow().await.map(|(day, _, at)| (day, at));
        if !self.flow_is_due(newest) {
            return;
        }
        if let Err(why) = self.fetch_flow().await {
            tracing::warn!("drift: the map of currents: {why}");
            *self.flow_retry.lock().unwrap() = self.now().as_second() + RETRY_SECS;
        }
    }
}

/// The newest map and its day. One that may be out of date is given at once, and a newer one is
/// fetched for the next who asks. Only the very first has to be waited for.
async fn newest(state: &State) -> Option<(i32, Vec<u8>)> {
    let have = state.newest_flow().await;
    if state.flow_is_due(have.as_ref().map(|(day, _, at)| (*day, *at))) {
        if have.is_none() {
            state.refresh_flow().await;
            return state.newest_flow().await.map(|(d, data, _)| (d, data));
        }
        let state = state.clone();
        trace::spawn(async move { state.refresh_flow().await });
    }
    have.map(|(d, data, _)| (d, data))
}

pub async fn flow(Extract(state): Extract<State>) -> Result<Response, Problem> {
    let Some((day, data)) = newest(&state).await else {
        return Err(problem(
            StatusCode::SERVICE_UNAVAILABLE,
            "The map of currents is not available yet. Try again later.",
        ));
    };
    let mut out = b"DFLW".to_vec();
    for x in [1u32, day as u32, ROWS as u32, COLUMNS as u32] {
        out.extend_from_slice(&x.to_le_bytes());
    }
    out.extend_from_slice(&data);
    let date = jiff::Timestamp::from_second(i64::from(day) * 86_400)
        .map(|t| t.strftime("%Y-%m-%d").to_string())
        .unwrap_or_default();
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=3600"),
            ),
            (
                header::HeaderName::from_static("x-flow-date"),
                HeaderValue::from_str(&date).unwrap_or(HeaderValue::from_static("")),
            ),
        ],
        out,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn csv(cells: usize, u: &str) -> String {
        let mut s = String::from("time,latitude,longitude,u_current,v_current\nUTC,degrees_north,degrees_east,m s-1,m s-1\n");
        for i in 0..cells {
            let (r, c) = (i / COLUMNS, i % COLUMNS);
            let u = if i == 0 { u } else { "NaN" };
            s += &format!(
                "2026-12-29T12:00:00Z,{},{},{u},-0.1\n",
                -89.875 + r as f64,
                -179.875 + c as f64
            );
        }
        s
    }

    #[test]
    fn a_map_is_two_bytes_a_cell_and_the_day_of_its_time() {
        let (day, data) = parse(&csv(ROWS * COLUMNS, "0.5")).unwrap();
        assert_eq!(day, 20_816);
        assert_eq!(data.len(), ROWS * COLUMNS * 2);
        assert_eq!((data[0] as i8, data[1] as i8), (25, -5));
        assert_eq!((data[2], data[3]), (0x80, 0x80));
    }

    #[test]
    fn a_map_with_cells_missing_is_refused() {
        assert!(parse(&csv(100, "0.5")).is_err());
    }
}
