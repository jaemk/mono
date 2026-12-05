//! US settlement (federal) holiday calendar, matching the `bdays` crate's
//! `USSettlement` rules.

use jiff::civil::{date, Date, Weekday};

/// Saturday holidays are observed the Friday before, Sunday ones the Monday after.
fn observed(d: Date) -> Date {
    match d.weekday() {
        Weekday::Saturday => d.yesterday().unwrap_or(d),
        Weekday::Sunday => d.tomorrow().unwrap_or(d),
        _ => d,
    }
}

/// The `nth` `weekday` of `month` (negative counts from the end of the month).
fn nth(year: i16, month: i8, n: i8, weekday: Weekday) -> Option<Date> {
    date(year, month, 1).nth_weekday_of_month(n, weekday).ok()
}

pub fn is_us_holiday(d: Date) -> bool {
    let y = d.year();
    let fixed = |m, day| Some(observed(date(y, m, day)));
    let floating = |m, n, wd| nth(y, m, n, wd).map(observed);
    let holidays = [
        fixed(1, 1),
        (y >= 1983)
            .then(|| floating(1, 3, Weekday::Monday))
            .flatten(),
        floating(2, 3, Weekday::Monday),
        floating(5, -1, Weekday::Monday),
        (y >= 2021).then(|| fixed(6, 19)).flatten(),
        fixed(7, 4),
        floating(9, 1, Weekday::Monday),
        floating(10, 2, Weekday::Monday),
        fixed(11, 11),
        floating(11, 4, Weekday::Thursday),
        fixed(12, 25),
    ];
    // a Saturday Jan 1 is observed on the Friday before, in the prior year
    let new_year_eve = d.month() == 12 && d.day() == 31 && d.weekday() == Weekday::Friday;
    new_year_eve || holidays.contains(&Some(d))
}

pub fn is_business_day(d: Date) -> bool {
    !matches!(d.weekday(), Weekday::Saturday | Weekday::Sunday) && !is_us_holiday(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observes_weekend_holidays_on_nearest_weekday() {
        // 2023-01-01 is a Sunday: observed Monday the 2nd
        assert!(is_us_holiday(date(2023, 1, 2)));
        // 2021-07-04 is a Sunday: observed Monday the 5th
        assert!(is_us_holiday(date(2021, 7, 5)));
        // 2022-01-01 is a Saturday: observed Friday 2021-12-31
        assert!(is_us_holiday(date(2021, 12, 31)));
        // 2020-07-04 is a Saturday: observed Friday the 3rd
        assert!(is_us_holiday(date(2020, 7, 3)));
    }

    #[test]
    fn floating_holidays() {
        assert!(is_us_holiday(date(2026, 1, 19))); // MLK, 3rd Monday
        assert!(is_us_holiday(date(2026, 2, 16))); // Washington, 3rd Monday
        assert!(is_us_holiday(date(2026, 5, 25))); // Memorial, last Monday
        assert!(is_us_holiday(date(2026, 9, 7))); // Labor, 1st Monday
        assert!(is_us_holiday(date(2026, 10, 12))); // Columbus, 2nd Monday
        assert!(is_us_holiday(date(2026, 11, 26))); // Thanksgiving, 4th Thursday
    }

    #[test]
    fn fixed_holidays_and_start_years() {
        assert!(is_us_holiday(date(2026, 6, 19))); // Juneteenth
        assert!(!is_us_holiday(date(2020, 6, 19)));
        assert!(!is_us_holiday(date(1982, 1, 18))); // before MLK day
        assert!(is_us_holiday(date(2026, 11, 11))); // Veterans
        assert!(is_us_holiday(date(2026, 12, 25))); // Christmas
    }

    #[test]
    fn ordinary_days_are_business_days() {
        assert!(is_business_day(date(2026, 12, 4))); // Friday
        assert!(!is_business_day(date(2026, 12, 5))); // Saturday
        assert!(!is_business_day(date(2026, 12, 6))); // Sunday
        assert!(!is_us_holiday(date(2026, 12, 7)));
    }
}
