//! Where the sun and the moon are over a place. Low precision formulas from the
//! Astronomical Almanac and Meeus, good to a degree or so.

use libm::{asin, atan2, cos, fmod, sin};

use crate::place::Place;

fn rad(degrees: f64) -> f64 {
    fmod(degrees, 360.0).to_radians()
}

/// Days since noon on 1 January 2000.
fn days(unix: f64) -> f64 {
    unix / 86_400.0 - 10_957.5
}

/// The hour angle and the declination, for ecliptic coordinates, all in radians.
fn equatorial(place: &Place, n: f64, longitude: f64, latitude: f64) -> (f64, f64) {
    let tilt = rad(23.439);
    let ascension = atan2(
        sin(longitude) * cos(tilt) - libm::tan(latitude) * sin(tilt),
        cos(longitude),
    );
    let declination = asin(sin(latitude) * cos(tilt) + cos(latitude) * sin(tilt) * sin(longitude));
    let sidereal = rad(280.460_618_37 + 360.985_647_366_29 * n + place.longitude);
    (sidereal - ascension, declination)
}

/// Altitude above the horizon in degrees.
fn altitude(place: &Place, n: f64, longitude: f64, latitude: f64) -> f64 {
    let (hour, declination) = equatorial(place, n, longitude, latitude);
    let here = rad(place.latitude);
    asin(sin(here) * sin(declination) + cos(here) * cos(declination) * cos(hour)).to_degrees()
}

/// Which way it is in degrees: 90 is east, 180 south, 270 west.
fn azimuth(place: &Place, n: f64, longitude: f64, latitude: f64) -> f64 {
    let (hour, declination) = equatorial(place, n, longitude, latitude);
    let here = rad(place.latitude);
    let east = -cos(declination) * sin(hour);
    let north = sin(declination) * cos(here) - cos(declination) * cos(hour) * sin(here);
    fmod(atan2(east, north).to_degrees() + 360.0, 360.0)
}

fn sun_longitude(n: f64) -> f64 {
    let anomaly = rad(357.528 + 0.985_600_3 * n);
    rad(280.460 + 0.985_647_4 * n + 1.915 * sin(anomaly) + 0.020 * sin(2.0 * anomaly))
}

fn moon_place(n: f64) -> (f64, f64) {
    let anomaly = rad(134.963 + 13.064_993 * n);
    let from_sun = rad(297.850 + 12.190_749 * n);
    let longitude = rad(218.316
        + 13.176_396 * n
        + 6.289 * sin(anomaly)
        + 1.274 * sin(2.0 * from_sun - anomaly)
        + 0.658 * sin(2.0 * from_sun)
        - 0.186 * sin(rad(357.528 + 0.985_600_3 * n)));
    let latitude = rad(5.128 * sin(rad(93.272 + 13.229_350 * n)));
    (longitude, latitude)
}

pub fn sun_altitude(place: &Place, unix: f64) -> f64 {
    let n = days(unix);
    altitude(place, n, sun_longitude(n), 0.0)
}

pub fn sun_azimuth(place: &Place, unix: f64) -> f64 {
    let n = days(unix);
    azimuth(place, n, sun_longitude(n), 0.0)
}

pub fn moon_azimuth(place: &Place, unix: f64) -> f64 {
    let n = days(unix);
    let (longitude, latitude) = moon_place(n);
    azimuth(place, n, longitude, latitude)
}

pub fn moon_altitude(place: &Place, unix: f64) -> f64 {
    let n = days(unix);
    let (longitude, latitude) = moon_place(n);
    altitude(place, n, longitude, latitude)
}

/// How much of the moon is lit, from 0 to 1.
pub fn moon_lit(unix: f64) -> f64 {
    let n = days(unix);
    let (longitude, latitude) = moon_place(n);
    (1.0 - cos(longitude - sun_longitude(n)) * cos(latitude)) / 2.0
}

/// The new moon number `k`, counted from the one of 6 January 2000, in unix
/// seconds. Within a few minutes (Meeus, chapter 49, the larger terms).
pub fn new_moon(k: i64) -> f64 {
    let k = k as f64;
    let t = k / 1236.85;
    let sun = rad(2.5534 + 29.105_356_70 * k);
    let moon = rad(201.5643 + 385.816_935_28 * k);
    let node = rad(160.7108 + 390.670_502_84 * k);
    let e = 1.0 - 0.002_516 * t;
    let day = 2_451_550.097_66 + 29.530_588_861 * k + 0.000_154_37 * t * t - 0.407_20 * sin(moon)
        + 0.172_41 * e * sin(sun)
        + 0.016_08 * sin(2.0 * moon)
        + 0.010_39 * sin(2.0 * node)
        + 0.007_39 * e * sin(moon - sun)
        - 0.005_14 * e * sin(moon + sun)
        + 0.002_08 * e * e * sin(2.0 * sun)
        - 0.001_11 * sin(moon - 2.0 * node)
        - 0.000_57 * sin(moon + 2.0 * node);
    // To universal time, then to 1970.
    (day - 2_440_587.5) * 86_400.0 - 69.0
}

/// The number of the last new moon at or before a time.
pub fn moon_before(unix: f64) -> i64 {
    let mut k = ((unix / 86_400.0 - 10_962.6) / 29.530_588_861).floor() as i64 + 1;
    while new_moon(k) > unix {
        k -= 1;
    }
    k
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::place::{MONTEREY, OAHU, QUONNIE};

    fn close(a: f64, b: f64, within: f64) {
        assert!((a - b).abs() <= within, "{a} is not within {within} of {b}");
    }

    #[test]
    fn new_moons() {
        // The solar eclipses of 14 October 2023, 8 April 2024, 12 August 2026.
        for (k, unix) in [
            (294, 1_697_306_100.0),
            (300, 1_712_600_460.0),
            (329, 1_786_556_220.0),
        ] {
            close(new_moon(k), unix, 300.0);
            assert_eq!(moon_before(unix + 600.0), k);
            assert_eq!(moon_before(unix - 600.0), k - 1);
        }
    }

    #[test]
    fn sun_over_the_pond() {
        // Noon at the June and December solstices of 2026: 90 - 41.34 +- 23.44.
        close(sun_altitude(&QUONNIE, 1_782_060_520.0), 72.1, 0.5);
        close(sun_altitude(&QUONNIE, 1_797_871_510.0), 25.2, 0.5);
        // Sunset on 25 December 2026 is at 16:23, with the sun 0.83 below.
        close(sun_altitude(&QUONNIE, 1_798_233_780.0), -0.83, 0.5);
        // South at noon, and southwest at that sunset.
        close(sun_azimuth(&QUONNIE, 1_782_060_520.0), 180.0, 1.5);
        close(sun_azimuth(&QUONNIE, 1_797_871_510.0), 180.0, 1.0);
        close(sun_azimuth(&QUONNIE, 1_798_233_780.0), 238.5, 1.5);
        // Noon in Pacific Grove at the same solstices: 90 - 36.63 +- 23.44.
        close(sun_altitude(&MONTEREY, 1_782_072_570.0), 76.8, 0.5);
        close(sun_altitude(&MONTEREY, 1_797_883_560.0), 29.9, 0.5);
        close(sun_azimuth(&MONTEREY, 1_797_883_560.0), 180.0, 1.0);
        // On Oahu, at 21.31 north, the sun of June goes by in the north.
        close(sun_altitude(&OAHU, 1_782_081_146.0), 87.9, 0.5);
        close(sun_altitude(&OAHU, 1_797_892_136.0), 45.3, 0.5);
        let north = (sun_azimuth(&OAHU, 1_782_081_146.0) - 180.0).abs();
        close(north, 180.0, 20.0);
    }

    #[test]
    fn moon_light() {
        // Full on 24 December 2026 at 01:28 UTC.
        assert!(moon_lit(1_798_075_680.0) > 0.99);
        assert!(moon_lit(new_moon(333)) < 0.01);
        // A full moon is across from the sun.
        let across =
            moon_azimuth(&QUONNIE, 1_798_075_680.0) - sun_azimuth(&QUONNIE, 1_798_075_680.0);
        close(across.abs(), 180.0, 15.0);
    }
}
