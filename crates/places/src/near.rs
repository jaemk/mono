//! The town of a spot (PLACE-10).

use crate::store::Store;
use crate::Place;

/// Kilometers in a degree of latitude.
const DEGREE: f64 = 111.2;

/// How far the nearest place can be: 50 miles. All distances here are in kilometers.
const FARTHEST: f64 = 80.0;

/// How far the edge of a town is from its middle, for the square root of its people, and at most.
/// Of the widths tried, these gave the post office's town for the most ZIP codes, other than ones
/// that make a large city of all that is around it.
const EDGE: f64 = 0.02;
const FARTHEST_EDGE: f64 = 15.0;

/// How much farther than it is a place counts as when its people aren't known. Most of these are
/// parts of a town.
const UNKNOWN: f64 = 2.0;

/// How well a place that is `far` away with so many `people` fits, less being better: below 0 in the
/// town, by how near its middle is for its size, and outside of it how far its edge is.
fn fit(far: f64, people: u32) -> f64 {
    if people == 0 {
        return far + UNKNOWN;
    }
    let edge = (EDGE * f64::from(people).sqrt()).min(FARTHEST_EDGE);
    if far < edge {
        far / edge - 1.0
    } else {
        far - edge
    }
}

impl Place {
    /// How many miles a spot is from the `lat` and `long` of the place, straight over the ground.
    pub fn miles_from(&self, lat: f64, long: f64) -> f64 {
        /// The Earth's mean radius.
        const RADIUS: f64 = 3958.76;
        let half = |from: f64, to: f64| ((to - from).to_radians() / 2.0).sin().powi(2);
        let narrowing = self.lat.to_radians().cos() * lat.to_radians().cos();
        let part = half(self.lat, lat) + narrowing * half(self.long, long);
        2.0 * RADIUS * part.sqrt().min(1.0).asin()
    }
}

impl Store {
    /// The town that a spot is in or near, if there is one.
    pub fn near(&self, lat: f64, long: f64) -> Option<Place> {
        // flat, as only what is near matters
        let narrowing = lat.to_radians().cos();
        let far = |place: u32| {
            let (its_lat, its_long) = self.spot(place);
            let apart = (its_long - long).abs();
            // the shorter way around, for the Aleutians
            let across = apart.min(360.0 - apart) * narrowing;
            let up = its_lat - lat;
            // `hypot` takes most of the time, for a care that no spot on Earth needs
            (up * up + across * across).sqrt() * DEGREE
        };

        let mut nearest = (0, f64::INFINITY);
        for place in 0..self.places {
            let far = far(place);
            if far < nearest.1 {
                nearest = (place, far);
            }
        }
        let (nearest, away) = nearest;
        if away > FARTHEST {
            return None;
        }

        let mut best = (nearest, fit(away, self.population(nearest)));
        let (from, to) = self.state_range(self.state_of(nearest));
        for place in from..to {
            let far = far(place);
            // no edge reaches from there
            if far - FARTHEST_EDGE > best.1 {
                continue;
            }
            let fit = fit(far, self.population(place));
            if fit < best.1 {
                best = (place, fit);
            }
        }
        Some(self.place(best.0, None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn near(lat: f64, long: f64) -> Option<Place> {
        Store::open()
            .expect("the compiled in data is valid")
            .near(lat, long)
    }

    #[test]
    fn test_a_spot_is_called_after_its_town() {
        for (lat, long, want) in [
            // Quonnie, and the beach towns around it
            (41.35, -71.72, "Quonochontaug, RI"),
            (41.38, -71.83, "Westerly, RI"),
            (41.82, -71.41, "Providence, RI"),
            // a town beside a much larger one, both ways
            (40.745, -74.03, "Hoboken, NJ"),
            (40.72, -74.05, "Jersey City, NJ"),
            (42.37, -71.11, "Cambridge, MA"),
            (34.02, -118.49, "Santa Monica, CA"),
            // a state's line runs between them
            (39.11, -94.63, "Kansas City, KS"),
            (38.88, -77.1, "Arlington, VA"),
            // in a city and not in the hamlet or the part of it that is nearest
            (39.74, -104.99, "Denver, CO"),
            (40.65, -73.95, "Brooklyn, NY"),
            // where nobody or hardly anybody lives
            (37.74, -119.59, "Yosemite Valley, CA"),
            (36.46, -116.87, "Furnace Creek, CA"),
            // the corners of the country
            (24.55, -81.78, "Key West, FL"),
            (71.29, -156.79, "Utqiagvik, AK"),
            (18.47, -66.12, "San Juan, PR"),
            (-14.28, -170.7, "Pago Pago, AS"),
            (15.19, 145.75, "Saipan, MP"),
        ] {
            let found = near(lat, long).expect(want);
            assert_eq!(found.to_string(), want, "{lat},{long}");
        }
    }

    #[test]
    fn test_a_town_is_all_that_is_known_of_it() {
        let found = near(41.383, -71.65).unwrap();
        assert_eq!(found, crate::search("Charlestown, RI", 1)[0]);
        assert_eq!(found.county, Some("Washington County"));
        assert_eq!(found.zip, None);
    }

    #[test]
    fn test_there_is_no_town_far_off() {
        for (lat, long) in [
            // London, the middle of the Pacific, and both poles
            (51.51, -0.13),
            (30.0, -140.0),
            (90.0, 0.0),
            (-90.0, 0.0),
            (f64::NAN, 0.0),
            (0.0, f64::INFINITY),
        ] {
            assert_eq!(near(lat, long), None, "{lat},{long}");
        }
        // 60 km out at sea is near enough
        assert!(near(40.8, -71.6).is_some());
    }

    #[test]
    fn test_the_antimeridian_is_no_edge() {
        // Atka is at 174.2 west, which is 185.8 east
        let store = Store::open().unwrap();
        let west = (0..store.places)
            .find(|p| store.name(*p) == "Atka")
            .unwrap();
        let (lat, long) = store.spot(west);
        assert!(long < -170.0);
        let same = store.near(lat, long + 360.0).unwrap();
        assert_eq!(Some(same), store.near(lat, long));
    }

    #[test]
    fn test_how_far_a_spot_is() {
        let from = |text: &str| crate::search(text, 1).remove(0);
        let far = |place: &Place, lat, long, want: f64| {
            let miles = place.miles_from(lat, long);
            assert!((miles - want).abs() < want * 0.005 + 1e-9, "{miles}");
        };
        let denver = from("Denver, CO");
        far(&denver, denver.lat, denver.long, 0.0);
        // a degree of latitude
        far(&denver, denver.lat + 1.0, denver.long, 69.1);
        // to the middle of New York, and all the way around the Earth's other side
        let york = Place {
            lat: 40.7128,
            long: -74.006,
            ..denver.clone()
        };
        far(&york, 34.0522, -118.2437, 2445.6);
        far(&york, -40.7128, 105.994, 12_436.8);
        // over the antimeridian
        let atka = from("Atka, AK");
        let there = atka.miles_from(atka.lat, 179.0);
        far(&atka, atka.lat, -181.0, there);
        assert!(there < 300.0, "{there}");
    }

    /// PLACE-10 says how many: a change of the data or the rule that makes it worse is seen here.
    #[test]
    fn test_most_zip_codes_are_in_the_town_that_the_post_office_names() {
        let store = Store::open().unwrap();
        let (mut all, mut towns, mut states) = (0, 0, 0);
        for position in (0..store.zips).step_by(80) {
            let (place, lat, long) = store.zip_place(position);
            let found = store.near(lat, long).unwrap();
            let want = store.place(place, None);
            all += 1;
            towns += u32::from((&found.name, found.state) == (&want.name, want.state));
            states += u32::from(found.state == want.state);
        }
        assert!(all > 500);
        assert!(towns * 100 >= all * 73, "{towns} towns of {all}");
        assert!(states * 100 >= all * 99, "{states} states of {all}");
    }

    #[test]
    fn test_what_fits() {
        // in the middle of a small town and not far from that of a large one
        assert!(fit(0.2, 50_000) < fit(4.5, 290_000));
        // in neither, and the larger one's edge is nearer
        assert!(fit(12.0, 250_000) < fit(8.0, 100));
        // in a town, however small, before a place whose people aren't known
        assert!(fit(0.5, 1000) < fit(0.0, 0));
        // no town is wider than the widest, which is what keeps most places from being looked at
        assert!(fit(FARTHEST_EDGE + 1.0, u32::MAX) >= 1.0);
    }
}
