//! The sphere and the grid of the currents. The same arithmetic as `bin/drift-geo.mjs`, operation
//! for operation, so that both give the same positions.

pub const RADIUS_KM: f64 = 6371.0;
pub const KM_PER_DEGREE: f64 = (RADIUS_KM * std::f64::consts::PI) / 180.0;
pub const ROWS: i32 = 2041;
pub const COLUMNS: i32 = 4320;

pub fn rad(degrees: f64) -> f64 {
    (degrees * std::f64::consts::PI) / 180.0
}

pub fn deg(radians: f64) -> f64 {
    (radians * 180.0) / std::f64::consts::PI
}

/// Longitude in [-180, 180).
pub fn norm_lon(lon: f64) -> f64 {
    let mut r = (lon + 180.0) % 360.0;
    if r < 0.0 {
        r += 360.0;
    }
    r - 180.0
}

/// Rounds half up, as `Math.floor(x + 0.5)` does.
pub fn half(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// The nearest cell of the 1/12 degree grid: latitude from -80, longitude from -180.
pub fn cell_of(lat: f64, lon: f64) -> (i32, i32) {
    let row = half((lat + 80.0) * 12.0) as i32;
    let col = half((norm_lon(lon) + 180.0) * 12.0) as i32;
    (row.clamp(0, ROWS - 1), col.rem_euclid(COLUMNS))
}

/// The latitude and longitude of the middle of a cell.
pub fn center_of(row: i32, col: i32) -> (f64, f64) {
    (f64::from(row) / 12.0 - 80.0, f64::from(col) / 12.0 - 180.0)
}

/// The difference of two longitudes, which is at most 180 either way.
pub fn wrap(d: f64) -> f64 {
    ((d + 540.0) % 360.0 + 360.0) % 360.0 - 180.0
}

/// Whole 1e-6 degrees.
pub fn micro(x: f64) -> i32 {
    half(x * 1e6) as i32
}

/// A longitude of whole 1e-6 degrees, brought into [-180, 180).
pub fn wrap_micro(x: i32) -> i32 {
    if x >= 180_000_000 {
        x - 360_000_000
    } else if x < -180_000_000 {
        x + 360_000_000
    } else {
        x
    }
}

/// The same for a difference of two longitudes in whole 1e-3 degrees.
pub fn wrap_milli(d: i32) -> i32 {
    if d > 180_000 {
        d - 360_000
    } else if d < -180_000 {
        d + 360_000
    } else {
        d
    }
}

/// The distance in km between two places, on the sphere.
pub fn distance_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (rad(lat1), rad(lat2));
    let dp = p2 - p1;
    let dl = rad(wrap(lon2 - lon1));
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * RADIUS_KM * a.sqrt().min(1.0).asin()
}

/// The bearing from the first place to the second in degrees from north, clockwise.
pub fn bearing(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (rad(lat1), rad(lat2));
    let dl = rad(wrap(lon2 - lon1));
    let y = dl.sin() * p2.cos();
    let x = p1.cos() * p2.sin() - p1.sin() * p2.cos() * dl.cos();
    (deg(y.atan2(x)) + 360.0) % 360.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn longitudes_go_around() {
        assert_eq!(norm_lon(180.0), -180.0);
        assert_eq!(norm_lon(-180.0), -180.0);
        assert_eq!(norm_lon(190.0), -170.0);
        assert_eq!(norm_lon(-190.0), 170.0);
        assert_eq!(norm_lon(540.0), -180.0);
        assert_eq!(wrap_micro(180_000_000), -180_000_000);
        assert_eq!(wrap_micro(-180_000_001), 179_999_999);
        assert!((wrap(-358.0) - 2.0).abs() < 1e-9);
    }

    #[test]
    fn cells_are_a_twelfth_of_a_degree_from_80_south_and_180_west() {
        assert_eq!(cell_of(-80.0, -180.0), (0, 0));
        assert_eq!(cell_of(90.0, 179.99), (2040, 0));
        assert_eq!(cell_of(41.25, -71.75), (1455, 1299));
        assert_eq!(cell_of(0.0, 180.0), (960, 0));
        assert_eq!(center_of(1455, 1299), (41.25, -71.75));
    }

    #[test]
    fn a_quarter_of_the_way_around_is_about_10000_km() {
        let d = distance_km(0.0, 0.0, 0.0, 90.0);
        assert!((d - 10007.5).abs() < 1.0, "{d}");
        assert!((distance_km(0.0, 179.0, 0.0, -179.0) - 222.4).abs() < 0.5);
        assert!((bearing(0.0, 0.0, 1.0, 0.0) - 0.0).abs() < 1e-9);
        assert!((bearing(0.0, 0.0, 0.0, 1.0) - 90.0).abs() < 1e-9);
        assert!((bearing(0.0, 0.0, -1.0, 0.0) - 180.0).abs() < 1e-9);
        assert!((bearing(0.0, 0.0, 0.0, -1.0) - 270.0).abs() < 1e-9);
    }
}
