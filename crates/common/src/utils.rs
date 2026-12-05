use crate::Result;
use jiff::{RoundMode, Timestamp, TimestampRound, Unit};

pub fn truncate_to_minute(ts: Timestamp) -> Result<Timestamp> {
    Ok(ts
        .round(
            TimestampRound::new()
                .smallest(Unit::Minute)
                .mode(RoundMode::Trunc),
        )
        .map_err(|e| format!("error truncating {ts} to the minute: {e}"))?)
}

pub fn now_seconds() -> Result<i64> {
    Ok(std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| format!("invalid duration {:?}", e))?
        .as_secs() as i64)
}

pub fn env_or(k: &str, default: &str) -> String {
    std::env::var(k).unwrap_or_else(|_| default.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::date;
    use jiff::tz::TimeZone;

    fn utc(y: i16, mo: i8, d: i8, h: i8, mi: i8, s: i8) -> Timestamp {
        date(y, mo, d)
            .at(h, mi, s, 0)
            .to_zoned_datetime(TimeZone::UTC)
            .unwrap()
            .timestamp()
    }

    #[test]
    fn truncate_to_minute_clears_seconds_and_nanos() {
        let ts = utc(2024, 6, 15, 10, 30, 45) + jiff::SignedDuration::from_nanos(123);
        let truncated = truncate_to_minute(ts).expect("truncate_to_minute should succeed");
        assert_eq!(truncated, utc(2024, 6, 15, 10, 30, 0));
    }

    #[test]
    fn truncate_to_minute_preserves_minute_and_above() {
        let truncated = truncate_to_minute(utc(2024, 3, 1, 23, 59, 59)).unwrap();
        assert_eq!(truncated, utc(2024, 3, 1, 23, 59, 0));
    }

    #[test]
    fn truncate_to_minute_already_at_minute_boundary() {
        let ts = utc(2024, 1, 1, 0, 0, 0);
        assert_eq!(truncate_to_minute(ts).unwrap(), ts);
    }

    #[test]
    fn now_seconds_returns_positive() {
        let secs = now_seconds().expect("now_seconds should not fail");
        // Unix epoch for 2020-01-01 is well above 0
        assert!(
            secs > 1_577_836_800,
            "now_seconds should be well past year 2020"
        );
    }

    #[test]
    fn now_seconds_is_monotonically_nondecreasing() {
        let t1 = now_seconds().unwrap();
        let t2 = now_seconds().unwrap();
        assert!(
            t2 >= t1,
            "second call to now_seconds should be >= first call"
        );
    }

    #[test]
    fn env_or_returns_default_for_missing_var() {
        // Use a key that is almost certainly not set
        let val = env_or("__COMMON_UTILS_TEST_MISSING_VAR__", "my-default");
        assert_eq!(val, "my-default");
    }

    #[test]
    fn env_or_returns_env_value_when_set() {
        let key = "__COMMON_UTILS_TEST_PRESENT_VAR__";
        std::env::set_var(key, "env-value");
        let val = env_or(key, "default-value");
        std::env::remove_var(key);
        assert_eq!(val, "env-value");
    }

    #[test]
    fn env_or_empty_default_returns_empty_string() {
        let val = env_or("__COMMON_UTILS_TEST_MISSING_VAR_2__", "");
        assert_eq!(val, "");
    }
}
