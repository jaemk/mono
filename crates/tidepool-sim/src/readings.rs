//! What was measured near a pool, an hour at a time.
//!
//! A reading counts from its own time on and never for the time before it, so
//! what has happened in the pool stays as it is when the next one comes.

const HOUR: f64 = 3600.0;
/// Without a new reading, the sea is back at the predicted tide after this long.
const FADING: f64 = 24.0 * HOUR;

/// What is missing was not measured, and the one before it goes on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Reading {
    /// Unix seconds.
    pub from: i64,
    /// Tenths of a degree Celsius.
    pub water: Option<i32>,
    /// Tenths of a kilometer per hour.
    pub wind: Option<i32>,
    /// How much of the sky is covered, in percent.
    pub cloud: Option<i32>,
    /// How far the sea is above the predicted tide, in millimeters.
    pub surge: Option<i32>,
    /// How high the waves are out at sea, in centimeters.
    pub waves: Option<i32>,
}

/// In the order of their times.
#[derive(Clone, Debug, Default)]
pub struct Readings(Vec<Reading>);

impl Readings {
    /// Adds a reading, or replaces the one of the same time. False when it was
    /// known already.
    pub fn put(&mut self, reading: Reading) -> bool {
        match self.0.binary_search_by_key(&reading.from, |r| r.from) {
            Ok(i) if self.0[i] == reading => false,
            Ok(i) => {
                self.0[i] = reading;
                true
            }
            Err(i) => {
                self.0.insert(i, reading);
                true
            }
        }
    }

    /// What there is to say about a time when a value counts for so many seconds.
    pub fn within(&self, seconds: f64) -> Recent<'_> {
        Recent {
            all: &self.0,
            seconds,
        }
    }
}

/// The readings without those that are too old.
pub struct Recent<'a> {
    all: &'a [Reading],
    seconds: f64,
}

impl Recent<'_> {
    /// The last two readings of something before a time, the later one first. One
    /// of that very time is left out: it changes nothing yet, and a page may not
    /// have it, so not even the rounding may differ.
    fn last(&self, unix: f64, of: fn(&Reading) -> Option<i32>) -> [Option<(f64, f64)>; 2] {
        let known = self.all.partition_point(|r| (r.from as f64) < unix);
        let mut found = self.all[..known]
            .iter()
            .rev()
            .take_while(|r| r.from as f64 >= unix - self.seconds)
            .filter_map(|r| Some((r.from as f64, f64::from(of(r)?))));
        [found.next(), found.next()]
    }

    /// Goes from the value before to the latest one in the hour after it came.
    fn at(&self, unix: f64, before: f64, of: fn(&Reading) -> Option<i32>) -> f64 {
        let [Some((from, value)), earlier] = self.last(unix, of) else {
            return before;
        };
        let before = earlier.map_or(before, |(_, value)| value);
        before + (value - before) * ((unix - from) / HOUR).min(1.0)
    }

    /// Degrees Celsius.
    pub fn water(&self, unix: f64) -> Option<f64> {
        let first = self.last(unix, |r| r.water)[0]?.1;
        Some(self.at(unix, first, |r| r.water) / 10.0)
    }

    /// Kilometers per hour, going over from what is given to the first reading.
    pub fn wind(&self, unix: f64, before: f64) -> Option<f64> {
        self.last(unix, |r| r.wind)[0]?;
        Some(self.at(unix, before * 10.0, |r| r.wind) / 10.0)
    }

    /// Decimeters, as `wind`.
    pub fn waves(&self, unix: f64, before: f64) -> Option<f64> {
        self.last(unix, |r| r.waves)[0]?;
        Some(self.at(unix, before * 10.0, |r| r.waves) / 10.0)
    }

    /// From 0 for a clear sky to 1.
    pub fn cloud(&self, unix: f64) -> f64 {
        (self.at(unix, 0.0, |r| r.cloud) / 100.0).clamp(0.0, 1.0)
    }

    /// Meters. It fades when no more readings come, as nobody knows how long
    /// the sea stays that way.
    pub fn surge(&self, unix: f64) -> f64 {
        let [Some((from, value)), earlier] = self.last(unix, |r| r.surge) else {
            return 0.0;
        };
        let left = |from: f64, value: f64, at: f64| {
            value * (1.0 - (at - from - HOUR) / FADING).clamp(0.0, 1.0)
        };
        let before = earlier.map_or(0.0, |(since, value)| left(since, value, from));
        let now = before + (value - before) * ((unix - from) / HOUR).min(1.0);
        (left(from, now, unix) / 1000.0).clamp(-0.6, 0.9)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EVER: f64 = f64::INFINITY;

    fn surges(all: &[(i64, Option<i32>)]) -> Readings {
        let mut readings = Readings::default();
        for (hour, surge) in all {
            assert!(readings.put(Reading {
                from: hour * 3600,
                surge: *surge,
                water: *surge,
                ..Reading::default()
            }));
        }
        readings
    }

    #[test]
    fn a_reading_counts_from_its_time_on() {
        let one = surges(&[(10, Some(100))]);
        let two = surges(&[(11, Some(300)), (10, Some(100))]);
        for minute in 0..=660 {
            let unix = f64::from(minute * 60);
            assert_eq!(
                one.within(EVER).surge(unix),
                two.within(EVER).surge(unix),
                "{minute}"
            );
        }
        assert_eq!(one.within(EVER).surge(9.9 * HOUR), 0.0);
        assert_eq!(one.within(EVER).surge(10.5 * HOUR), 0.05);
        assert_eq!(two.within(EVER).surge(11.5 * HOUR), 0.2);
        assert_eq!(two.within(EVER).surge(12.0 * HOUR), 0.3);
    }

    #[test]
    fn what_is_missing_goes_on_as_before() {
        let gap = surges(&[(10, Some(120)), (11, None), (14, Some(240))]);
        assert_eq!(gap.within(EVER).water(9.0 * HOUR), None);
        assert_eq!(gap.within(EVER).water(10.0 * HOUR), None);
        assert_eq!(gap.within(EVER).water(10.1 * HOUR), Some(12.0));
        assert_eq!(gap.within(EVER).water(13.9 * HOUR), Some(12.0));
        assert_eq!(gap.within(EVER).water(14.5 * HOUR), Some(18.0));
        // Half of it after half a day, and none after a day.
        assert_eq!(
            surges(&[(10, Some(100))]).within(EVER).surge(23.0 * HOUR),
            0.05
        );
        assert_eq!(
            surges(&[(10, Some(100))]).within(EVER).surge(35.0 * HOUR),
            0.0
        );
        assert_eq!(gap.within(EVER).wind(20.0 * HOUR, 7.0), None);
    }

    /// So a page that has none from before that comes to the same.
    #[test]
    fn a_reading_that_is_too_old_does_not_count() {
        let all = surges(&[
            (10, Some(100)),
            (40, Some(200)),
            (41, None),
            (99, Some(300)),
        ]);
        let late = surges(&[(40, Some(200)), (41, None), (99, Some(300))]);
        let last = 48.0 * HOUR;
        for minute in 88 * 60..=200 * 60 {
            let unix = f64::from(minute * 60);
            let [all, late] = [&all, &late].map(|r| r.within(last));
            assert_eq!(all.water(unix), late.water(unix), "{minute}");
            assert_eq!(all.surge(unix), late.surge(unix), "{minute}");
            let there = minute == 88 * 60 || (99 * 60 + 1..=147 * 60).contains(&minute);
            assert_eq!(all.water(unix).is_some(), there, "{minute}");
        }
    }

    #[test]
    fn the_same_reading_is_no_news() {
        let mut readings = surges(&[(10, Some(100))]);
        let known = readings.0[0];
        assert!(!readings.put(known));
        assert!(readings.put(Reading {
            surge: None,
            ..known
        }));
        assert_eq!(readings.0.len(), 1);
    }
}
