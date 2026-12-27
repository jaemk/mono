//! The tide in Quonochontaug Pond. It starts from NOAA's harmonic constituents
//! for the sea outside, at Weekapaug Point (station 8458022). The equilibrium
//! arguments and node factors follow Schureman's "Manual of Harmonic Analysis
//! and Prediction of Tides" (1958).

use libm::{atan, cos, fmod, sin};

/// Mean sea level above mean lower low water, in meters.
const MEAN: f64 = 0.418;

/// How long the pond takes to follow the sea, in seconds. The breachway lets
/// through only so much, so the pond's tide is smaller than the sea's, and
/// later. This makes the mean range 1.8 of the sea's 2.5 feet, as Rhode Island's
/// South Coast feasibility study has it. High water is then about an hour and a
/// half late. That is worked out, not measured.
const FILLING: f64 = 7_000.0;

/// How the 18.6 year cycle of the moon's orbit bends a constituent.
#[derive(Clone, Copy)]
enum Node {
    None,
    M2,
    K1,
    O1,
    K2,
    /// A power of M2's factor, for the shallow water tides.
    Times(i32),
}

use Node::*;

/// Amplitude in meters, phase in degrees, then multiples of the hour angle of
/// the mean sun, the longitudes of the moon and the sun, the moon's perigee, and
/// the sun's perigee, and a constant in degrees.
type Constituent = (f64, f64, [i32; 5], f64, Node);

const CONSTITUENTS: [Constituent; 24] = [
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

/// The tide around some moment, ready to be read at any time. The node factors
/// are the ones of that moment, which is fine for months around it.
#[derive(Clone, Debug)]
pub struct Tide {
    /// Amplitude, then radians per second and radians at `about`.
    waves: Vec<(f64, f64, f64)>,
    about: f64,
}

impl Tide {
    /// The tide in the pond.
    pub fn around(unix: f64) -> Self {
        let mut tide = Self::outside(unix);
        for (amplitude, rate, phase) in &mut tide.waves {
            let slow = *rate * FILLING;
            *amplitude /= (1.0 + slow * slow).sqrt();
            *phase -= atan(slow);
        }
        tide
    }

    /// The tide in the sea outside the breachway.
    pub fn outside(unix: f64) -> Self {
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
            Times(times) => (
                (0..times).fold(1.0, |f, _| f * m2.0),
                f64::from(times) * m2.1,
            ),
        };
        let waves = CONSTITUENTS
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
        Self { waves, about: unix }
    }

    /// Meters above mean lower low water in the sea outside.
    pub fn at(&self, unix: f64) -> f64 {
        let t = unix - self.about;
        self.waves
            .iter()
            .fold(MEAN, |sum, &(amplitude, rate, phase)| {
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

    /// 1 December 2026 at 00:00 UTC.
    const DECEMBER: f64 = 1_796_083_200.0;

    /// NOAA's own predictions for Weekapaug Point, hourly from then on.
    #[test]
    fn agrees_with_noaa() {
        let tide = Tide::outside(DECEMBER);
        let mut worst: f64 = 0.0;
        for (hour, line) in include_str!("../tests/noaa-2026-12.txt")
            .lines()
            .enumerate()
        {
            let theirs: f64 = line.parse().unwrap();
            worst = worst.max((tide.at(DECEMBER + 3600.0 * hour as f64) - theirs).abs());
        }
        assert!(worst < 0.03, "off by {worst} m");
    }

    /// Smaller in the pond than in the sea, and later.
    #[test]
    fn the_breachway_holds_it_back() {
        let (sea, pond) = (Tide::outside(DECEMBER), Tide::around(DECEMBER));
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
        let tide = Tide::around(DECEMBER);
        let high = tide.next(DECEMBER, true);
        let low = tide.next(high, false);
        assert!(tide.at(high) > tide.at(high - 600.0) && tide.at(high) > tide.at(high + 600.0));
        assert!((4.5..8.0).contains(&((low - high) / 3600.0)));
    }
}
