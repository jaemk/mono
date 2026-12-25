use crate::holidays::is_business_day;
use crate::CONFIG;
use axum::{
    body::Body,
    response::{IntoResponse, Response},
};
use cached::proc_macro::cached;
use jiff::civil::Date;
use jiff::Timestamp;

/// Business days from `start` up to `end`, which isn't counted.
#[cached(ttl_secs = 60, max_size = 5)]
pub fn count_business_days(start: Date, end: Date) -> i64 {
    tracing::debug!("calculating business days");
    let mut count = 0;
    let mut day = start;
    while day < end {
        if is_business_day(day) {
            count += 1;
        }
        match day.tomorrow() {
            Ok(next) => day = next,
            Err(_) => break,
        }
    }
    count
}

/// Business days from `today` through December 31.
pub fn business_days_left(today: Date) -> i64 {
    let last = today.last_of_year();
    count_business_days(today, last) + i64::from(is_business_day(last))
}

pub fn timedelta(start: &Timestamp, end: &Timestamp) -> (i64, i64, i64, i64) {
    let seconds = end.duration_since(*start).as_secs();

    let minutes = seconds / 60;
    let seconds = seconds % 60;

    let hours = minutes / 60;
    let minutes = minutes % 60;

    let days = hours / 24;
    let hours = hours % 24;
    (days, hours, minutes, seconds)
}

pub async fn index() -> impl IntoResponse {
    let now = Timestamp::now();
    let (days, hours, minutes, seconds) = timedelta(&CONFIG.start_date, &now);
    // calendar days follow the configured zone, not UTC
    let today = now.to_zoned_datetime(CONFIG.ugh_tz.clone()).date();
    let start_day = CONFIG
        .start_date
        .to_zoned_datetime(CONFIG.ugh_tz.clone())
        .date();
    let bdays_left = business_days_left(today);
    let bdays_done = count_business_days(start_day, today);
    Response::new(Body::from(format!(
        "business days left in year: {bdays_left}\nbusiness days done: {bdays_done}\ntenure: {days}d {hours}h {minutes}m {seconds}s\n"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::date;

    fn utc(s: &str) -> Timestamp {
        s.parse().unwrap()
    }

    #[test]
    fn test_timedelta_logic() {
        let start = utc("2023-01-01T00:00:00Z");
        let end = utc("2023-01-02T01:01:01Z");
        let (d, h, m, s) = timedelta(&start, &end);
        assert_eq!(d, 1);
        assert_eq!(h, 1);
        assert_eq!(m, 1);
        assert_eq!(s, 1);
    }

    #[test]
    fn test_business_days_logic() {
        // Jan 2 (Monday) is New Year's observed, so Sunday..Tuesday has none
        let start = date(2023, 1, 1); // Sunday
        let end = date(2023, 1, 3); // Tuesday
        assert_eq!(count_business_days(start, end), 0);

        let start2 = date(2023, 1, 3); // Tuesday
        let end2 = date(2023, 1, 4); // Wednesday
        assert_eq!(count_business_days(start2, end2), 1);
    }

    #[test]
    fn test_timedelta_same_instant_returns_zeros() {
        let t = utc("2024-06-01T12:00:00Z");
        assert_eq!(timedelta(&t, &t), (0, 0, 0, 0));
    }

    #[test]
    fn test_timedelta_exactly_one_hour() {
        let start = utc("2024-01-01T10:00:00Z");
        let end = utc("2024-01-01T11:00:00Z");
        assert_eq!(timedelta(&start, &end), (0, 1, 0, 0));
    }

    #[test]
    fn test_timedelta_exactly_one_day() {
        let start = utc("2024-01-01T00:00:00Z");
        let end = utc("2024-01-02T00:00:00Z");
        assert_eq!(timedelta(&start, &end), (1, 0, 0, 0));
    }

    #[test]
    fn test_timedelta_complex_duration() {
        // 2 days, 3 hours, 4 minutes, 5 seconds
        let start = utc("2024-01-01T00:00:00Z");
        let end = utc("2024-01-03T03:04:05Z");
        assert_eq!(timedelta(&start, &end), (2, 3, 4, 5));
    }

    #[test]
    fn test_business_days_same_date_is_zero() {
        let d = date(2023, 6, 12); // Monday
        assert_eq!(count_business_days(d, d), 0, "same start and end = 0 days");
    }

    #[test]
    fn test_business_days_full_week() {
        // Mon-Fri of a non-holiday week
        let start = date(2023, 6, 12); // Monday
        let end = date(2023, 6, 17); // Saturday
        assert_eq!(count_business_days(start, end), 5);
    }

    #[test]
    fn test_business_days_weekend_only() {
        let start = date(2023, 6, 10); // Saturday
        let end = date(2023, 6, 12); // Monday
        assert_eq!(count_business_days(start, end), 0);
    }

    #[test]
    fn test_the_last_day_of_the_year_counts() {
        // Dec 31, 2026 is a Thursday
        assert_eq!(business_days_left(date(2026, 12, 28)), 4);
        assert_eq!(business_days_left(date(2026, 12, 31)), 1);
        // Dec 31, 2027 is New Year's observed
        assert_eq!(business_days_left(date(2027, 12, 30)), 1);
        // Dec 31, 2023 is a Sunday
        assert_eq!(business_days_left(date(2023, 12, 30)), 0);
    }

    #[test]
    fn test_day_boundary_follows_zone() {
        // 03:00 UTC on a Saturday is still Friday evening in New York
        let ts = utc("2026-12-05T03:00:00Z");
        let tz = jiff::tz::TimeZone::get("America/New_York").unwrap();
        assert_eq!(ts.to_zoned_datetime(tz).date(), date(2026, 12, 4));
    }
}
