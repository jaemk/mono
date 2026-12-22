//! Dollar amounts, kept as integer cents (NOD-4).

use crate::error::{ApiError, Result};

/// The most a price, allowance, or ask-over amount may be: $100,000.00.
pub const MAX_CENTS: i64 = 10_000_000;

/// `cents` as dollars for people: `$32`, `$1,234.50`.
pub fn dollars(cents: i64) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let cents = cents.unsigned_abs();
    let whole = (cents / 100).to_string();
    let mut grouped = String::new();
    for (i, c) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(c);
    }
    match cents % 100 {
        0 => format!("{sign}${grouped}"),
        frac => format!("{sign}${grouped}.{frac:02}"),
    }
}

/// A price as given: from $0.01 to [`MAX_CENTS`].
pub fn check_price(cents: i64, what: &str) -> Result<i64> {
    if !(1..=MAX_CENTS).contains(&cents) {
        return Err(ApiError::invalid(format!(
            "{what} must be from $0.01 to {}",
            dollars(MAX_CENTS)
        )));
    }
    Ok(cents)
}

/// A wait in hours for people: `24 h`, `3 days`, `1 day`.
pub fn wait_text(hours: i32) -> String {
    match hours {
        0 => "no wait".to_string(),
        24 => "1 day".to_string(),
        h if h % 24 == 0 => format!("{} days", h / 24),
        h => format!("{h} h"),
    }
}

/// A number of days for people: `1 day`, `14 days`.
pub fn days_text(days: i32) -> String {
    match days {
        1 => "1 day".to_string(),
        d => format!("{d} days"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dollars_group_thousands_and_drop_zero_cents() {
        assert_eq!(dollars(0), "$0");
        assert_eq!(dollars(5), "$0.05");
        assert_eq!(dollars(3200), "$32");
        assert_eq!(dollars(123_450), "$1,234.50");
        assert_eq!(dollars(MAX_CENTS), "$100,000");
        assert_eq!(dollars(100_000_000), "$1,000,000");
        assert_eq!(dollars(-1050), "-$10.50");
    }

    #[test]
    fn prices_have_a_range() {
        assert!(check_price(0, "price").is_err());
        assert!(check_price(-5, "price").is_err());
        assert_eq!(check_price(1, "price").unwrap(), 1);
        assert!(check_price(MAX_CENTS, "price").is_ok());
        assert!(check_price(MAX_CENTS + 1, "price").is_err());
    }

    #[test]
    fn waits_read_in_days_when_whole() {
        assert_eq!(wait_text(0), "no wait");
        assert_eq!(wait_text(5), "5 h");
        assert_eq!(wait_text(24), "1 day");
        assert_eq!(wait_text(72), "3 days");
        assert_eq!(wait_text(36), "36 h");
        assert_eq!(days_text(1), "1 day");
        assert_eq!(days_text(14), "14 days");
    }
}
