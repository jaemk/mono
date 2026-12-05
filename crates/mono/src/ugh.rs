use crate::CONFIG;
use axum::{
    body::Body,
    response::{IntoResponse, Response},
};
use cached::proc_macro::cached;
use time::{Date, Duration, Month, OffsetDateTime, Weekday};

/// The `occurrence`th `weekday` of a month, counted from its start, or from its
/// end when `from_end` is set.
fn nth_weekday(weekday: Weekday, year: i32, month: Month, occurrence: u8, from_end: bool) -> Date {
    let n = i64::from(occurrence - 1) * 7;
    if from_end {
        let last = Date::from_calendar_date(year, month, month.length(year)).expect("valid date");
        let back = (7 + last.weekday().number_days_from_monday() as i64
            - weekday.number_days_from_monday() as i64)
            % 7;
        last - Duration::days(back + n)
    } else {
        let first = Date::from_calendar_date(year, month, 1).expect("valid date");
        let ahead = (7 + weekday.number_days_from_monday() as i64
            - first.weekday().number_days_from_monday() as i64)
            % 7;
        first + Duration::days(ahead + n)
    }
}

/// A holiday on a Saturday is observed the Friday before, on a Sunday the Monday after.
fn observed(date: Date) -> Date {
    match date.weekday() {
        Weekday::Saturday => date - Duration::days(1),
        Weekday::Sunday => date + Duration::days(1),
        _ => date,
    }
}

/// US federal (settlement) holidays, as observed.
fn is_us_holiday(date: Date) -> bool {
    let y = date.year();
    let fixed = |m, d| observed(Date::from_calendar_date(y, m, d).expect("valid date"));
    let nth = |wd, m, n, from_end| observed(nth_weekday(wd, y, m, n, from_end));
    // New Year's Day, and Dec 31 when the next Jan 1 is a Saturday
    date == fixed(Month::January, 1)
        || (date.month() == Month::December
            && date.day() == 31
            && date.weekday() == Weekday::Friday)
        || (y >= 1983 && date == nth(Weekday::Monday, Month::January, 3, false))
        || date == nth(Weekday::Monday, Month::February, 3, false)
        || date == nth(Weekday::Monday, Month::May, 1, true)
        || (y >= 2021 && date == fixed(Month::June, 19))
        || date == fixed(Month::July, 4)
        || date == nth(Weekday::Monday, Month::September, 1, false)
        || date == nth(Weekday::Monday, Month::October, 2, false)
        || date == fixed(Month::November, 11)
        || date == nth(Weekday::Thursday, Month::November, 4, false)
        || date == fixed(Month::December, 25)
}

fn is_business_day(date: Date) -> bool {
    !matches!(date.weekday(), Weekday::Saturday | Weekday::Sunday) && !is_us_holiday(date)
}

#[cached(ttl_secs = 60, max_size = 5)]
pub fn count_business_days(mut start: Date, end: Date) -> i64 {
    tracing::debug!("calculating business days");
    let mut count = 0;
    while start < end {
        if is_business_day(start) {
            count += 1;
        }
        start = start.next_day().unwrap_or(end);
    }
    count
}

pub fn timedelta(start: &OffsetDateTime, end: &OffsetDateTime) -> (i64, i64, i64, i64) {
    let seconds = (*end - *start).whole_seconds();

    let minutes = seconds / 60;
    let seconds = seconds % 60;

    let hours = minutes / 60;
    let minutes = minutes % 60;

    let days = hours / 24;
    let hours = hours % 24;
    (days, hours, minutes, seconds)
}

pub async fn index() -> impl IntoResponse {
    let now = OffsetDateTime::now_utc();
    let (days, hours, minutes, seconds) = timedelta(&CONFIG.start_date, &now);
    let end_of_year = Date::from_calendar_date(now.year(), Month::December, 31).unwrap();
    let bdays_left = count_business_days(now.date(), end_of_year);
    let bdays_done = count_business_days(CONFIG.start_date.date(), now.date());
    Response::new(Body::from(format!(
        "business days left in year: {bdays_left}\nbusiness days done: {bdays_done}\ntenure: {days}d {hours}h {minutes}m {seconds}s\n"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::{date, datetime};

    #[test]
    fn test_timedelta_logic() {
        let start = datetime!(2023-01-01 00:00:00 UTC);
        let end = datetime!(2023-01-02 01:01:01 UTC);
        let (d, h, m, s) = timedelta(&start, &end);
        assert_eq!(d, 1);
        assert_eq!(h, 1);
        assert_eq!(m, 1);
        assert_eq!(s, 1);
    }

    #[test]
    fn test_business_days_logic() {
        // Jan 1 2023 is a Sunday; Jan 2 (Monday) is New Year's observed
        assert_eq!(
            count_business_days(date!(2023 - 01 - 01), date!(2023 - 01 - 03)),
            0
        );
        assert_eq!(
            count_business_days(date!(2023 - 01 - 03), date!(2023 - 01 - 04)),
            1
        );
    }

    #[test]
    fn test_timedelta_same_instant_returns_zeros() {
        let t = datetime!(2024-06-01 12:00:00 UTC);
        assert_eq!(timedelta(&t, &t), (0, 0, 0, 0));
    }

    #[test]
    fn test_timedelta_exactly_one_hour() {
        let start = datetime!(2024-01-01 10:00:00 UTC);
        let end = datetime!(2024-01-01 11:00:00 UTC);
        assert_eq!(timedelta(&start, &end), (0, 1, 0, 0));
    }

    #[test]
    fn test_timedelta_exactly_one_day() {
        let start = datetime!(2024-01-01 00:00:00 UTC);
        let end = datetime!(2024-01-02 00:00:00 UTC);
        assert_eq!(timedelta(&start, &end), (1, 0, 0, 0));
    }

    #[test]
    fn test_timedelta_complex_duration() {
        let start = datetime!(2024-01-01 00:00:00 UTC);
        let end = datetime!(2024-01-03 03:04:05 UTC);
        assert_eq!(timedelta(&start, &end), (2, 3, 4, 5));
    }

    #[test]
    fn test_business_days_same_date_is_zero() {
        let d = date!(2023 - 06 - 12); // Monday
        assert_eq!(count_business_days(d, d), 0, "same start and end = 0 days");
    }

    #[test]
    fn test_business_days_full_week() {
        // Mon-Fri of a non-holiday week
        assert_eq!(
            count_business_days(date!(2023 - 06 - 12), date!(2023 - 06 - 17)),
            5
        );
    }

    #[test]
    fn test_business_days_weekend_only() {
        assert_eq!(
            count_business_days(date!(2023 - 06 - 10), date!(2023 - 06 - 12)),
            0
        );
    }

    #[test]
    fn test_us_holidays_2024_as_observed() {
        let holidays = [
            date!(2024 - 01 - 01),
            date!(2024 - 01 - 15),
            date!(2024 - 02 - 19),
            date!(2024 - 05 - 27),
            date!(2024 - 06 - 19),
            date!(2024 - 07 - 04),
            date!(2024 - 09 - 02),
            date!(2024 - 10 - 14),
            date!(2024 - 11 - 11),
            date!(2024 - 11 - 28),
            date!(2024 - 12 - 25),
        ];
        let mut d = date!(2024 - 01 - 01);
        while d.year() == 2024 {
            assert_eq!(is_us_holiday(d), holidays.contains(&d), "{d}");
            d = d.next_day().unwrap();
        }
    }

    #[test]
    fn test_us_holidays_on_weekends_move() {
        // 2021-12-31 Fri: New Year's 2022 falls on a Saturday
        assert!(is_us_holiday(date!(2021 - 12 - 31)));
        // 2026-07-03 Fri: Independence Day on a Saturday
        assert!(is_us_holiday(date!(2026 - 07 - 03)));
        // 2022-12-26 Mon: Christmas on a Sunday
        assert!(is_us_holiday(date!(2022 - 12 - 26)));
        assert!(!is_us_holiday(date!(2022 - 12 - 23)));
    }

    #[test]
    fn test_nth_weekday() {
        assert_eq!(
            nth_weekday(Weekday::Monday, 2015, Month::July, 1, false),
            date!(2015 - 07 - 06)
        );
        assert_eq!(
            nth_weekday(Weekday::Monday, 2015, Month::July, 5, false),
            date!(2015 - 08 - 03)
        );
        assert_eq!(
            nth_weekday(Weekday::Monday, 2015, Month::July, 1, true),
            date!(2015 - 07 - 27)
        );
        assert_eq!(
            nth_weekday(Weekday::Friday, 2015, Month::July, 1, true),
            date!(2015 - 07 - 31)
        );
        assert_eq!(
            nth_weekday(Weekday::Wednesday, 2015, Month::July, 1, false),
            date!(2015 - 07 - 01)
        );
    }
}
