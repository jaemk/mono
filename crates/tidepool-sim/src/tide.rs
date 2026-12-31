//! The tide, from NOAA's harmonic constituents. The equilibrium arguments and node
//! factors follow Schureman's "Manual of Harmonic Analysis and Prediction of Tides"
//! (1958).

use libm::{atan, cos, fmod, sin};

use crate::place::Place;

/// How the 18.6 year cycle of the moon's orbit bends a constituent.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Node {
    None,
    M2,
    K1,
    O1,
    K2,
    Mf,
    Oo1,
    /// A power of M2's factor, for the shallow water tides.
    Times(i32),
}

use Node::*;

/// Amplitude in meters, phase in degrees, then multiples of the hour angle of
/// the mean sun, the longitudes of the moon and the sun, the moon's perigee, and
/// the sun's perigee, and a constant in degrees.
pub(crate) type Constituent = (f64, f64, [i32; 5], f64, Node);

/// The sea at Weekapaug Point, Rhode Island (station 8458022).
pub(crate) static WEEKAPAUG: [Constituent; 24] = [
    (0.378, 19.3, [2, -2, 2, 0, 0], 0.0, M2),
    (0.097, 3.6, [2, -3, 2, 1, 0], 0.0, M2),
    (0.073, 31.2, [2, 0, 0, 0, 0], 0.0, None),
    (0.072, 184.2, [1, 0, 1, 0, 0], -90.0, K1),
    (0.042, 206.7, [1, -2, 1, 0, 0], 90.0, O1),
    (0.024, 185.9, [1, 0, -1, 0, 0], 90.0, None),
    (0.020, 32.1, [2, 0, 2, 0, 0], 0.0, K2),
    (0.019, 5.7, [2, -3, 4, -1, 0], 0.0, M2),
    (0.016, 174.1, [6, -6, 6, 0, 0], 0.0, Times(3)),
    (0.013, 30.2, [4, -4, 4, 0, 0], 0.0, Times(2)),
    (0.013, 347.9, [2, -4, 2, 2, 0], 0.0, M2),
    (0.011, 34.9, [2, -1, 2, -1, 0], 180.0, M2),
    (0.009, 223.9, [2, -4, 4, 0, 0], 0.0, M2),
    (0.008, 217.9, [1, -3, 1, 1, 0], 90.0, O1),
    (0.004, 30.7, [2, 0, -1, 0, 1], 0.0, None),
    (0.003, 24.8, [2, -1, 0, 1, 0], 180.0, M2),
    (0.003, 17.1, [6, 0, 0, 0, 0], 0.0, None),
    (0.003, 195.4, [1, -1, 1, 1, 0], -90.0, O1),
    (0.003, 173.0, [1, 1, 1, -1, 0], -90.0, K1),
    (0.002, 161.7, [1, 2, 1, 0, 0], -90.0, None),
    (0.002, 216.4, [1, -3, 3, -1, 0], 90.0, O1),
    (0.002, 299.8, [8, -8, 8, 0, 0], 0.0, Times(4)),
    (0.001, 31.6, [2, 0, 1, 0, -1], 180.0, None),
    (0.001, 229.1, [1, -4, 1, 2, 0], 90.0, O1),
];

/// The sea at Monterey, California (station 9413450). The first low water of a day is
/// often far lower than the second, as the tides of once a day are strong there.
#[rustfmt::skip]
pub(crate) static MONTEREY: [Constituent; 25] = [
    (0.491, 181.3, [2, -2, 2, 0, 0], 0.0, M2),
    (0.366, 219.6, [1, 0, 1, 0, 0], -90.0, K1),
    (0.229, 203.5, [1, -2, 1, 0, 0], 90.0, O1),
    (0.130, 180.1, [2, 0, 0, 0, 0], 0.0, None),
    (0.115, 215.8, [1, 0, -1, 0, 0], 90.0, None),
    (0.112, 155.0, [2, -3, 2, 1, 0], 0.0, M2),
    // Of a year and half a year: the wind and the warmth of the seasons.
    (0.062, 198.5, [0, 0, 1, 0, 0], 0.0, None),
    (0.041, 194.8, [1, -3, 1, 1, 0], 90.0, O1),
    (0.037, 170.6, [2, 0, 2, 0, 0], 0.0, K2),
    (0.022, 160.9, [2, -3, 4, -1, 0], 0.0, M2),
    (0.022, 232.3, [1, 1, 1, -1, 0], -90.0, K1),
    (0.020, 264.6, [0, 0, 2, 0, 0], 0.0, None),
    (0.014, 125.4, [2, -4, 2, 2, 0], 0.0, M2),
    (0.013, 114.7, [2, -4, 4, 0, 0], 0.0, M2),
    (0.013, 224.9, [1, -1, 1, 1, 0], -90.0, O1),
    (0.011, 213.4, [2, -1, 2, -1, 0], 180.0, M2),
    (0.011, 246.4, [1, 2, 1, 0, 0], -90.0, Oo1),
    (0.011, 138.1, [0, 2, 0, 0, 0], 0.0, Mf),
    (0.008, 317.1, [1, 0, 0, 0, 0], 0.0, None),
    (0.007, 197.0, [1, -3, 3, -1, 0], 90.0, O1),
    (0.007, 165.3, [2, 0, -1, 0, 1], 0.0, None),
    (0.005, 191.7, [1, -4, 1, 2, 0], 90.0, O1),
    (0.003, 213.6, [2, -1, 0, 1, 0], 180.0, M2),
    (0.003, 7.0, [3, -3, 3, 0, 0], 0.0, None),
    (0.001, 163.2, [2, 0, 1, 0, -1], 180.0, None),
];

/// The sea at Mokuoloe in Kaneohe Bay, Oahu (station 1612480). The tides in the middle of
/// an ocean are small.
#[rustfmt::skip]
pub(crate) static MOKUOLOE: [Constituent; 25] = [
    (0.176, 236.2, [1, 0, 1, 0, 0], -90.0, K1),
    (0.160, 13.2, [2, -2, 2, 0, 0], 0.0, M2),
    (0.098, 227.3, [1, -2, 1, 0, 0], 90.0, O1),
    (0.080, 14.0, [2, 0, 0, 0, 0], 0.0, None),
    (0.055, 234.7, [1, 0, -1, 0, 0], 90.0, None),
    (0.050, 184.6, [0, 0, 1, 0, 0], 0.0, None),
    (0.034, 7.8, [2, -3, 2, 1, 0], 0.0, M2),
    (0.024, 11.1, [2, 0, 2, 0, 0], 0.0, K2),
    (0.017, 220.0, [1, -3, 1, 1, 0], 90.0, O1),
    (0.012, 248.7, [1, 1, 1, -1, 0], -90.0, K1),
    (0.008, 260.7, [1, 2, 1, 0, 0], -90.0, Oo1),
    (0.007, 337.1, [2, -4, 4, 0, 0], 0.0, M2),
    (0.006, 10.6, [2, -3, 4, -1, 0], 0.0, M2),
    (0.006, 7.4, [2, 0, -1, 0, 1], 0.0, None),
    (0.006, 43.6, [0, 2, 0, 0, 0], 0.0, Mf),
    (0.006, 43.1, [0, 1, 0, -1, 0], 0.0, None),
    (0.005, 0.2, [2, -4, 2, 2, 0], 0.0, M2),
    (0.005, 249.5, [1, -1, 1, 1, 0], -90.0, O1),
    (0.004, 3.5, [2, -1, 2, -1, 0], 180.0, M2),
    (0.002, 224.0, [1, -3, 3, -1, 0], 90.0, O1),
    (0.002, 324.1, [2, -1, 0, 1, 0], 180.0, M2),
    (0.002, 315.5, [2, 0, 1, 0, -1], 180.0, None),
    (0.002, 178.8, [4, -4, 4, 0, 0], 0.0, Times(2)),
    (0.002, 153.1, [3, -3, 3, 0, 0], 0.0, None),
    (0.001, 220.4, [1, -4, 1, 2, 0], 90.0, O1),
];

/// The sea at Bar Harbor, Maine (station 8413320). The Gulf of Maine swings with the moon,
/// so that its tides are among the largest there are.
#[rustfmt::skip]
pub(crate) static BAR_HARBOR: [Constituent; 28] = [
    (1.572, 91.9, [2, -2, 2, 0, 0], 0.0, M2),
    (0.346, 61.4, [2, -3, 2, 1, 0], 0.0, M2),
    (0.238, 128.1, [2, 0, 0, 0, 0], 0.0, None),
    (0.141, 193.8, [1, 0, 1, 0, 0], -90.0, K1),
    (0.110, 174.4, [1, -2, 1, 0, 0], 90.0, O1),
    (0.080, 135.4, [2, -1, 2, -1, 0], 180.0, M2),
    (0.076, 67.6, [2, -3, 4, -1, 0], 0.0, M2),
    (0.064, 128.7, [2, 0, 2, 0, 0], 0.0, K2),
    (0.048, 190.6, [1, 0, -1, 0, 0], 90.0, None),
    (0.042, 37.1, [2, -4, 2, 2, 0], 0.0, M2),
    (0.031, 135.8, [0, 0, 1, 0, 0], 0.0, None),
    (0.027, 125.3, [2, -1, 0, 1, 0], 180.0, M2),
    (0.022, 107.7, [2, 0, -1, 0, 1], 0.0, None),
    (0.020, 155.2, [1, -3, 1, 1, 0], 90.0, O1),
    (0.012, 48.3, [6, -6, 6, 0, 0], 0.0, Times(3)),
    (0.012, 133.7, [0, 0, 2, 0, 0], 0.0, None),
    (0.012, 86.4, [0, 2, -2, 0, 0], 0.0, None),
    (0.009, 196.8, [1, 1, 1, -1, 0], -90.0, K1),
    (0.008, 92.8, [4, -4, 4, 0, 0], 0.0, Times(2)),
    (0.008, 42.8, [2, -4, 4, 0, 0], 0.0, M2),
    (0.008, 160.4, [1, 0, 0, 0, 0], 0.0, None),
    (0.006, 231.5, [1, 2, 1, 0, 0], -90.0, Oo1),
    (0.006, 210.0, [1, -1, 1, 1, 0], -90.0, O1),
    (0.005, 335.2, [2, 0, 1, 0, -1], 180.0, None),
    (0.004, 143.0, [1, -3, 3, -1, 0], 90.0, O1),
    (0.004, 68.4, [2, 2, -2, 0, 0], 0.0, M2),
    (0.002, 174.5, [1, -4, 1, 2, 0], 90.0, O1),
    (0.002, 42.9, [4, -5, 4, 1, 0], 0.0, Times(2)),
];

/// The sea at Newlyn in Cornwall, a few miles west of Porthleven. These are our own, fitted by
/// least squares to the levels that the gauge there measured in 2015 and 2016, because the
/// official constituents and predictions are not free to use. The zero is chart datum, about the
/// lowest that the tide gets. The range of the springs is more than 5 m.
#[rustfmt::skip]
pub(crate) static NEWLYN: [Constituent; 39] = [
    (1.706, 133.7, [2, -2, 2, 0, 0], 0.0, M2),
    (0.566, 178.3, [2, 0, 0, 0, 0], 0.0, None),
    (0.330, 113.7, [2, -3, 2, 1, 0], 0.0, M2),
    (0.163, 176.3, [2, 0, 2, 0, 0], 0.0, K2),
    (0.113, 166.6, [4, -4, 4, 0, 0], 0.0, Times(2)),
    (0.076, 139.3, [2, -1, 2, -1, 0], 180.0, M2),
    (0.074, 107.5, [2, -3, 4, -1, 0], 0.0, M2),
    (0.073, 219.6, [4, -2, 2, 0, 0], 0.0, M2),
    (0.065, 222.2, [0, 0, 1, 0, 0], 0.0, None),
    (0.064, 110.7, [1, 0, 1, 0, 0], -90.0, K1),
    (0.054, 342.4, [1, -2, 1, 0, 0], 90.0, O1),
    (0.052, 168.1, [2, -4, 4, 0, 0], 0.0, M2),
    (0.042, 137.6, [4, -5, 4, 1, 0], 0.0, Times(2)),
    (0.034, 99.0, [2, -4, 2, 2, 0], 0.0, M2),
    (0.033, 170.8, [2, 0, -1, 0, 1], 0.0, None),
    (0.032, 122.7, [2, -1, 0, 1, 0], 180.0, M2),
    (0.024, 127.8, [0, 0, 2, 0, 0], 0.0, None),
    (0.021, 101.4, [1, 0, -1, 0, 0], 90.0, None),
    (0.018, 25.3, [2, 2, -2, 0, 0], 0.0, M2),
    (0.015, 220.7, [4, -2, 4, 0, 0], 0.0, M2),
    (0.015, 211.4, [0, 2, 0, 0, 0], 0.0, Mf),
    (0.013, 305.3, [1, -3, 1, 1, 0], 90.0, O1),
    (0.011, 258.4, [0, 1, 0, -1, 0], 0.0, None),
    (0.011, 23.3, [3, -3, 3, 0, 0], 0.0, None),
    (0.009, 29.3, [6, -4, 4, 0, 0], 0.0, Times(2)),
    (0.009, 326.1, [6, -6, 6, 0, 0], 0.0, Times(3)),
    (0.008, 279.7, [4, 0, 0, 0, 0], 0.0, None),
    (0.007, 206.1, [4, -3, 2, 1, 0], 0.0, M2),
    (0.006, 303.8, [6, -7, 6, 1, 0], 0.0, Times(3)),
    (0.005, 2.1, [1, 0, 0, 0, 0], 0.0, None),
    (0.004, 269.7, [3, -2, 3, 0, 0], -90.0, M2),
    (0.004, 283.3, [1, 2, 1, 0, 0], -90.0, Oo1),
    (0.004, 281.0, [8, -8, 8, 0, 0], 0.0, Times(4)),
    (0.004, 286.3, [1, -3, 3, -1, 0], 90.0, O1),
    (0.003, 205.5, [1, -1, 1, 1, 0], -90.0, O1),
    (0.003, 168.3, [2, 0, 1, 0, -1], 180.0, None),
    (0.003, 252.2, [1, -4, 1, 2, 0], 90.0, O1),
    (0.003, 112.6, [6, -2, 2, 0, 0], 0.0, M2),
    (0.003, 63.8, [0, 2, -2, 0, 0], 0.0, None),
];

/// The tide around some moment, ready to be read at any time. The node factors
/// are the ones of that moment, which is fine for months around it.
#[derive(Clone, Debug)]
pub struct Tide {
    /// Amplitude, then radians per second and radians at `about`.
    waves: Vec<(f64, f64, f64)>,
    mean: f64,
    about: f64,
}

impl Tide {
    /// The tide around the pool.
    pub fn around(place: &Place, unix: f64) -> Self {
        let mut tide = Self::outside(place, unix);
        for (amplitude, rate, phase) in &mut tide.waves {
            let slow = *rate * place.filling;
            *amplitude /= (1.0 + slow * slow).sqrt();
            *phase -= atan(slow);
        }
        tide
    }

    /// The tide in the sea there.
    pub fn outside(place: &Place, unix: f64) -> Self {
        let centuries = (unix / 86_400.0 - 10_957.5) / 36_525.0;
        // Each as degrees now, and degrees in a century.
        let at = |start: f64, rate: f64| (fmod(start + rate * centuries, 360.0), rate);
        let sun_hour = (fmod(unix, 86_400.0) / 240.0 + 180.0, 36_525.0 * 360.0);
        let angles = [
            sun_hour,
            at(218.316_447_7, 481_267.881_234_21),
            at(280.466_46, 36_000.769_83),
            at(83.353_246_5, 4_069.013_728_7),
            at(282.937_34, 1.719_53),
        ];
        let n = at(125.044_52, -1_934.136_261).0.to_radians();
        let m2 = (1.0 - 0.037 * cos(n), -2.1 * sin(n));
        let bend = |node: Node| match node {
            None => (1.0, 0.0),
            M2 => m2,
            K1 => (1.006 + 0.115 * cos(n), -8.9 * sin(n)),
            O1 => (1.009 + 0.187 * cos(n), 10.8 * sin(n)),
            K2 => (1.024 + 0.286 * cos(n), -17.7 * sin(n)),
            Mf => (1.043 + 0.414 * cos(n), -23.7 * sin(n)),
            Oo1 => (1.129 + 0.649 * cos(n), -36.7 * sin(n)),
            Times(times) => (
                (0..times).fold(1.0, |f, _| f * m2.0),
                f64::from(times) * m2.1,
            ),
        };
        let waves = place
            .constituents
            .iter()
            .map(|&(amplitude, phase, multiples, constant, node)| {
                let (factor, shift) = bend(node);
                let mut degrees = constant + shift - phase;
                let mut rate = 0.0;
                for (multiple, (angle, speed)) in multiples.iter().zip(angles) {
                    degrees += f64::from(*multiple) * angle;
                    rate += f64::from(*multiple) * speed;
                }
                (
                    amplitude * factor,
                    (rate / (36_525.0 * 86_400.0)).to_radians(),
                    fmod(degrees, 360.0).to_radians(),
                )
            })
            .collect();
        Self {
            waves,
            mean: place.mean,
            about: unix,
        }
    }

    /// Meters above mean lower low water.
    pub fn at(&self, unix: f64) -> f64 {
        let t = unix - self.about;
        self.waves
            .iter()
            .fold(self.mean, |sum, &(amplitude, rate, phase)| {
                sum + amplitude * cos(rate * t + phase)
            })
    }

    /// The next high (`true`) or low water after a time, to the minute.
    pub fn next(&self, unix: f64, high: bool) -> f64 {
        let sign = if high { 1.0 } else { -1.0 };
        let mut t = unix;
        let mut last = self.at(t) * sign;
        let mut climbing = false;
        loop {
            t += 60.0;
            let now = self.at(t) * sign;
            if now > last {
                climbing = true;
            } else if climbing {
                return t - 60.0;
            }
            last = now;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::place::{BAR_HARBOR, MONTEREY, OAHU, PORTHLEVEN, QUONNIE};

    /// 1 December 2026 at 00:00 UTC.
    const DECEMBER: f64 = 1_796_083_200.0;

    /// NOAA's own predictions for each place, hourly from then on.
    /// Monterey may be off by a little more: L2 and M1 are larger there, and how the
    /// moon's perigee bends those two is left out.
    #[test]
    fn agrees_with_noaa() {
        for (place, limit, theirs) in [
            (&QUONNIE, 0.03, include_str!("../tests/noaa-2026-12.txt")),
            (
                &MONTEREY,
                0.035,
                include_str!("../tests/noaa-monterey-2026-12.txt"),
            ),
            (&OAHU, 0.02, include_str!("../tests/noaa-oahu-2026-12.txt")),
            // Of a range of up to 4.5 m, and L2 is larger still.
            (
                &BAR_HARBOR,
                0.055,
                include_str!("../tests/noaa-bar-harbor-2026-12.txt"),
            ),
        ] {
            let tide = Tide::outside(place, DECEMBER);
            let mut worst: f64 = 0.0;
            for (hour, line) in theirs.lines().enumerate() {
                let theirs: f64 = line.parse().unwrap();
                worst = worst.max((tide.at(DECEMBER + 3600.0 * hour as f64) - theirs).abs());
            }
            assert!(worst < limit, "{} is off by {worst} m", place.key);
        }
    }

    /// What the gauge in Newlyn measured each hour from 17:00 UTC on 1 December 2026, in meters
    /// above chart datum, and `-` for an hour without a value. Wind and air pressure are in it
    /// too, which can move the sea by some decimeters, so it can't agree as closely as NOAA's
    /// predictions do above.
    #[test]
    fn agrees_with_the_gauge_in_newlyn() {
        const FIRST: f64 = 1_796_144_400.0;
        let measured: Vec<Option<f64>> = include_str!("../tests/newlyn-2026-12.txt")
            .lines()
            .map(|line| line.parse().ok())
            .collect();
        assert_eq!(measured.len(), 662);
        let tide = Tide::outside(&PORTHLEVEN, FIRST);
        let (mut total, mut count) = (0.0, 0);
        for (hour, level) in measured.iter().enumerate() {
            if let Some(level) = level {
                total += (tide.at(FIRST + 3600.0 * hour as f64) - level).abs();
                count += 1;
            }
        }
        assert!(count > 650);
        let off = total / f64::from(count);
        assert!(off < 0.2, "off by {off} m on average");

        // High water is the top of a parabola through the highest hour and the two around it.
        let (mut late, mut highs) = (0.0, 0);
        for hour in 1..measured.len() - 1 {
            let [Some(before), Some(top), Some(after)] = measured[hour - 1..=hour + 1] else {
                continue;
            };
            if top <= before || top < after {
                continue;
            }
            let at = FIRST
                + 3600.0 * hour as f64
                + 1800.0 * (before - after) / (before - 2.0 * top + after);
            let predicted = tide.next(at - 3.0 * 3600.0, true);
            late += (predicted - at).abs();
            highs += 1;
        }
        assert!(highs > 50, "{highs} high waters");
        let minutes = late / f64::from(highs) / 60.0;
        assert!(
            minutes < 15.0,
            "high water is {minutes} minutes off on average"
        );
    }

    /// Two low waters a day in Monterey, and one of them far lower than the other.
    #[test]
    fn low_waters_differ_in_monterey() {
        let uneven = |place| {
            let tide = Tide::around(place, DECEMBER);
            let lows = std::iter::successors(Some(tide.next(DECEMBER, false)), |low| {
                Some(tide.next(low + 600.0, false))
            });
            let lows: Vec<f64> = lows.take(56).map(|low| tide.at(low)).collect();
            let apart = lows.windows(2).map(|two| (two[0] - two[1]).abs());
            apart.sum::<f64>() / 55.0
        };
        let (pond, bay) = (uneven(&QUONNIE), uneven(&MONTEREY));
        assert!(pond < 0.12 && bay > 0.5, "{pond} and {bay} m");
    }

    /// Smaller in the pond than in the sea, and later.
    #[test]
    fn the_breachway_holds_it_back() {
        let (sea, pond) = (
            Tide::outside(&QUONNIE, DECEMBER),
            Tide::around(&QUONNIE, DECEMBER),
        );
        let mut time = DECEMBER;
        let (mut range, mut late) = (0.0, 0.0);
        // Two months of them.
        let tides = 114;
        for _ in 0..tides {
            let high = sea.next(time, true);
            let inside = pond.next(high, true);
            time = pond.next(inside, false);
            range += (pond.at(inside) - pond.at(time)) / f64::from(tides);
            late += (inside - high) / 3600.0 / f64::from(tides);
        }
        assert!((0.5..0.6).contains(&range), "{range} m");
        assert!((1.2..2.0).contains(&late), "{late} h");
    }

    #[test]
    fn finds_high_and_low_water() {
        let tide = Tide::around(&QUONNIE, DECEMBER);
        let high = tide.next(DECEMBER, true);
        let low = tide.next(high, false);
        assert!(tide.at(high) > tide.at(high - 600.0) && tide.at(high) > tide.at(high + 600.0));
        assert!((4.5..8.0).contains(&((low - high) / 3600.0)));
    }
}
