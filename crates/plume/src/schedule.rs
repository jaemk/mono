//! When rounds start (PLUME-18, PLUME-22).

use jiff::{tz::TimeZone, Timestamp, ToSpan};

/// How often a group has a round, at what weekday (Monday is 1) and hour in its time zone.
#[derive(Clone, Debug)]
pub struct Schedule {
    pub cadence: String,
    pub weekday: i32,
    pub hour: i32,
    pub tz: TimeZone,
}

/// The least days from the start of a round to that of the next scheduled one.
fn least_days(cadence: &str) -> i64 {
    match cadence {
        "weekly" => 4,
        "biweekly" => 11,
        _ => 14,
    }
}

impl Schedule {
    /// The first time of the cadence after `after`, none for a manual one.
    pub fn next(&self, after: Timestamp) -> Result<Option<Timestamp>, jiff::Error> {
        if self.cadence == "manual" {
            return Ok(None);
        }
        let mut date = after.to_zoned_datetime(self.tz.clone()).date();
        loop {
            let its_day = i32::from(date.weekday().to_monday_one_offset()) == self.weekday;
            // the first such weekday of a month is in its first seven days
            if its_day && (self.cadence != "monthly" || date.day() <= 7) {
                let start = date
                    .at(self.hour as i8, 0, 0, 0)
                    .to_zoned_datetime(self.tz.clone())?
                    .timestamp();
                if start > after {
                    return Ok(Some(start));
                }
            }
            date = date.tomorrow()?;
        }
    }

    /// When the round after one that started at `started` does.
    pub fn after_round(&self, started: Timestamp) -> Result<Option<Timestamp>, jiff::Error> {
        let least = started.checked_add((24 * least_days(&self.cadence)).hours())?;
        self.next(least)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schedule(cadence: &str) -> Schedule {
        Schedule {
            cadence: cadence.to_string(),
            weekday: 1,
            hour: 18,
            tz: TimeZone::get("America/New_York").unwrap(),
        }
    }

    fn at(time: &str) -> Timestamp {
        time.parse().unwrap()
    }

    #[test]
    fn a_round_starts_at_its_weekday_and_hour() {
        let weekly = schedule("weekly");
        // Saturday to Monday, 6 pm in New York
        let monday = at("2027-01-04T23:00:00Z");
        assert_eq!(
            weekly.next(at("2027-01-02T15:00:00Z")).unwrap(),
            Some(monday)
        );
        // that very time is over, a second before isn't
        assert_eq!(
            weekly.next(monday).unwrap(),
            Some(at("2027-01-11T23:00:00Z"))
        );
        assert_eq!(
            weekly.next(at("2027-01-04T22:59:59Z")).unwrap(),
            Some(monday)
        );
        assert_eq!(schedule("manual").next(monday).unwrap(), None);
    }

    #[test]
    fn rounds_follow_at_their_cadence() {
        let monday = at("2027-01-04T23:00:00Z");
        for (cadence, next) in [
            ("weekly", "2027-01-11T23:00:00Z"),
            ("biweekly", "2027-01-18T23:00:00Z"),
            ("monthly", "2027-02-01T23:00:00Z"),
        ] {
            let after = schedule(cadence).after_round(monday).unwrap();
            assert_eq!(after, Some(at(next)), "{cadence}");
        }
        assert_eq!(schedule("manual").after_round(monday).unwrap(), None);
    }

    #[test]
    fn one_started_early_moves_the_next_only_if_it_is_too_close() {
        let weekly = schedule("weekly");
        // on Wednesday the coming Monday stays, on Friday it is the one after
        for (early, next) in [
            ("2027-01-06T12:00:00Z", "2027-01-11T23:00:00Z"),
            ("2027-01-08T12:00:00Z", "2027-01-18T23:00:00Z"),
        ] {
            let after = weekly.after_round(at(early)).unwrap();
            assert_eq!(after, Some(at(next)), "{early}");
        }
    }

    #[test]
    fn the_hour_stays_when_the_clocks_change() {
        // New York's clocks go forward on March 14, 2027
        let before = at("2027-03-08T23:00:00Z");
        assert_eq!(
            schedule("weekly").after_round(before).unwrap(),
            Some(at("2027-03-15T22:00:00Z"))
        );
        // an hour that isn't there that night is the one after
        let skipped = Schedule {
            weekday: 7,
            hour: 2,
            ..schedule("weekly")
        };
        assert_eq!(
            skipped.next(before).unwrap(),
            Some(at("2027-03-14T07:00:00Z"))
        );
    }
}
