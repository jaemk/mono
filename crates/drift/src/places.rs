//! The names of places for a bottle that has washed ashore: the towns of GeoNames (places of more
//! than 500 people within 30 km of the coast, CC BY 4.0) and the named islands of Natural Earth,
//! from `data/towns.bin` and `data/islands.bin`, which `bin/drift-maps.mjs` writes, with the names as
//! a sentence needs them.

use crate::{
    geo::{distance_km, rad, KM_PER_DEGREE},
    land::Cursor,
};
use std::{collections::HashMap, sync::OnceLock};

static TOWNS: &[u8] = include_bytes!("../data/towns.bin");
static ISLANDS: &[u8] = include_bytes!("../data/islands.bin");

/// How far from the coast an island's name is still used, in km.
const ISLAND_KM: f64 = 5.0;

#[derive(Debug, Clone, PartialEq)]
pub struct Town {
    pub lat: f64,
    pub lon: f64,
    pub name: String,
    /// The state, for the United States, else the country.
    pub region: String,
    pub population: u64,
}

pub struct Towns {
    pub header: String,
    towns: Vec<Town>,
    cells: HashMap<(i32, i32), Vec<u32>>,
}

impl Towns {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        let mut r = Cursor::new(bytes);
        if r.take(4)? != b"DTWN" || r.u32()? != 1 {
            return Err("not a file of towns".into());
        }
        let n = r.u32()? as usize;
        let header = r.text(n)?;
        let mut labels = Vec::new();
        for _ in 0..r.varint()? {
            let n = r.varint()? as usize;
            labels.push(r.text(n)?);
        }
        let count = r.varint()?;
        let mut towns = Vec::with_capacity(count as usize);
        let mut cells: HashMap<(i32, i32), Vec<u32>> = HashMap::new();
        let (mut lat, mut lon) = (0i64, 0i64);
        for i in 0..count {
            lat += r.signed()?;
            lon += r.signed()?;
            let label = r.varint()? as usize;
            let population = r.varint()?;
            let n = r.varint()? as usize;
            let name = r.text(n)?;
            let town = Town {
                lat: lat as f64 / 1e4,
                lon: lon as f64 / 1e4,
                name,
                region: labels.get(label).cloned().ok_or("a town has no region")?,
                population,
            };
            cells
                .entry((town.lat.floor() as i32, town.lon.floor() as i32))
                .or_default()
                .push(i as u32);
            towns.push(town);
        }
        Ok(Self {
            header,
            towns,
            cells,
        })
    }

    pub fn bundled() -> &'static Towns {
        static T: OnceLock<Towns> = OnceLock::new();
        T.get_or_init(|| Towns::parse(TOWNS).expect("data/towns.bin"))
    }

    pub fn len(&self) -> usize {
        self.towns.len()
    }

    pub fn is_empty(&self) -> bool {
        self.towns.is_empty()
    }

    /// The town nearest to the place within `max_km`, and its distance in km.
    pub fn nearest(&self, lat: f64, lon: f64, max_km: f64) -> Option<(&Town, f64)> {
        let cos = rad(lat).cos().max(0.01);
        let d_lat = (max_km / KM_PER_DEGREE).ceil() as i32;
        let d_lon = ((max_km / (KM_PER_DEGREE * cos)).ceil() as i32).min(180);
        let (cy, cx) = (lat.floor() as i32, lon.floor() as i32);
        let mut best: Option<(&Town, f64)> = None;
        for y in cy - d_lat..=cy + d_lat {
            for x in cx - d_lon..=cx + d_lon {
                let wrapped = (x + 180).rem_euclid(360) - 180;
                let Some(ids) = self.cells.get(&(y, wrapped)) else {
                    continue;
                };
                for &id in ids {
                    let town = &self.towns[id as usize];
                    let km = distance_km(lat, lon, town.lat, town.lon);
                    if km <= max_km && best.is_none_or(|(_, b)| km < b) {
                        best = Some((town, km));
                    }
                }
            }
        }
        best
    }
}

struct Island {
    name: String,
    /// west, south, east, north in degrees
    bounds: (f64, f64, f64, f64),
    rings: Vec<Vec<(f64, f64)>>,
}

pub struct Islands {
    islands: Vec<Island>,
}

impl Islands {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        let mut r = Cursor::new(bytes);
        if r.take(4)? != b"DMAP" || r.u32()? != 1 {
            return Err("not a map file".into());
        }
        let scale = f64::from(r.u32()?);
        let n = r.u32()? as usize;
        r.take(n)?;
        let mut names = Vec::new();
        for _ in 0..r.varint()? {
            let n = r.varint()? as usize;
            names.push(r.text(n)?);
            for _ in 0..3 {
                r.varint()?;
            }
        }
        let mut islands: Vec<Island> = names
            .into_iter()
            .map(|name| Island {
                name,
                bounds: (f64::MAX, f64::MAX, f64::MIN, f64::MIN),
                rings: Vec::new(),
            })
            .collect();
        for _ in 0..r.varint()? {
            let label = r.varint()? as usize;
            let count = r.varint()?;
            let (mut x, mut y) = (0i64, 0i64);
            let mut ring = Vec::with_capacity(count as usize);
            for _ in 0..count {
                x += r.signed()?;
                y += r.signed()?;
                ring.push((x as f64 / scale, y as f64 / scale));
            }
            let island = islands
                .get_mut(label.checked_sub(1).ok_or("a ring has no island")?)
                .ok_or("a ring has no island")?;
            for &(x, y) in &ring {
                let (w, s, e, n) = island.bounds;
                island.bounds = (w.min(x), s.min(y), e.max(x), n.max(y));
            }
            island.rings.push(ring);
        }
        Ok(Self { islands })
    }

    pub fn bundled() -> &'static Islands {
        static I: OnceLock<Islands> = OnceLock::new();
        I.get_or_init(|| Islands::parse(ISLANDS).expect("data/islands.bin"))
    }

    pub fn len(&self) -> usize {
        self.islands.len()
    }

    pub fn is_empty(&self) -> bool {
        self.islands.is_empty()
    }

    /// The name of the island that the place is on or within 5 km of.
    pub fn named(&self, lat: f64, lon: f64) -> Option<&str> {
        let cos = rad(lat).cos().max(0.01);
        let (pad_y, pad_x) = (ISLAND_KM / KM_PER_DEGREE, ISLAND_KM / (KM_PER_DEGREE * cos));
        let mut best: Option<(&str, f64)> = None;
        for island in &self.islands {
            let (w, s, e, n) = island.bounds;
            if lon < w - pad_x || lon > e + pad_x || lat < s - pad_y || lat > n + pad_y {
                continue;
            }
            let km = island
                .rings
                .iter()
                .map(|ring| ring_km(ring, lat, lon, cos))
                .fold(f64::INFINITY, f64::min);
            if km <= ISLAND_KM && best.is_none_or(|(_, b)| km < b) {
                best = Some((&island.name, km));
            }
        }
        best.map(|(name, _)| name)
    }
}

/// 0 inside the ring, else the distance to its edge in km.
fn ring_km(ring: &[(f64, f64)], lat: f64, lon: f64, cos: f64) -> f64 {
    let mut inside = false;
    let mut near = f64::INFINITY;
    for i in 0..ring.len() {
        let (ax, ay) = ring[i];
        let (bx, by) = ring[(i + 1) % ring.len()];
        if (ay > lat) != (by > lat) && lon < (bx - ax) * (lat - ay) / (by - ay) + ax {
            inside = !inside;
        }
        let (px, py) = ((ax - lon) * cos * KM_PER_DEGREE, (ay - lat) * KM_PER_DEGREE);
        let (qx, qy) = ((bx - lon) * cos * KM_PER_DEGREE, (by - lat) * KM_PER_DEGREE);
        let (sx, sy) = (qx - px, qy - py);
        let length = sx * sx + sy * sy;
        let t = if length == 0.0 {
            0.0
        } else {
            (-(px * sx + py * sy) / length).clamp(0.0, 1.0)
        };
        near = near.min(((px + t * sx).powi(2) + (py + t * sy).powi(2)).sqrt());
    }
    if inside {
        0.0
    } else {
        near
    }
}

/// Whether the town says already which island it is on: `Nuevitas, Cuba`, and `Padstow, United Kingdom`
/// too.
fn says_island(town: &Town, island: &str) -> bool {
    let bare = island.trim_end_matches(" Island");
    town.name == island
        || town.region.starts_with(bare)
        || (island == "Great Britain" && town.region == "United Kingdom")
}

/// Where a bottle that ended at (lat, lon) is, in words: `on Crete, 3 km from Rethymno, Greece`. An
/// island that has the name of its country is left out: `27 km from Nuevitas, Cuba`. None when there is
/// neither a named island nor a town within 300 km.
pub fn describe(lat: f64, lon: f64) -> Option<String> {
    let town = Towns::bundled().nearest(lat, lon, 300.0);
    let island = Islands::bundled()
        .named(lat, lon)
        .filter(|island| town.is_none_or(|(town, _)| !says_island(town, island)));
    let near = town.map(|(town, km)| {
        let km = km.round().max(1.0) as u64;
        format!("{km} km from {}, {}", town.name, town.region)
    });
    match (island, near) {
        (Some(island), Some(near)) => Some(format!("on {island}, {near}")),
        (Some(island), None) => Some(format!("on {island}")),
        (None, near) => near,
    }
}

/// A town that a bottle came by.
#[derive(Debug, Clone, PartialEq)]
pub struct Pass {
    pub hour: i64,
    pub km: f64,
    /// `Horta, Portugal`
    pub town: String,
}

/// A bottle came by a town when it was within this many km of it.
const PASS_KM: f64 = 60.0;
/// How many of them are told, the closest ones.
const PASSES: usize = 40;

/// The towns that a trip came by, in order: for each time that it was near towns, the place where it
/// was closest to one. The coast that it was dropped off is not told, as that is where it began.
pub fn passes(track: &[(i64, f64, f64)]) -> Vec<Pass> {
    let mut found: Vec<Pass> = Vec::new();
    let mut here: Option<Pass> = None;
    let mut leaving = true;
    for (hour, lat, lon) in track {
        match Towns::bundled().nearest(*lat, *lon, PASS_KM) {
            Some((town, km)) => {
                if !leaving && here.as_ref().is_none_or(|p| km < p.km) {
                    here = Some(Pass {
                        hour: *hour,
                        km,
                        town: format!("{}, {}", town.name, town.region),
                    });
                }
            }
            None => {
                leaving = false;
                found.extend(here.take());
            }
        }
    }
    found.extend(here);
    if found.len() > PASSES {
        found.sort_by(|a, b| a.km.total_cmp(&b.km));
        found.truncate(PASSES);
        found.sort_by_key(|p| p.hour);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_trip_tells_the_towns_it_came_by_but_not_the_one_it_left() {
        // from Rhode Island to the Azores, past Horta, and on into open water
        let mut track = vec![(0, 41.3, -71.7), (6, 41.2, -71.6), (12, 39.0, -65.0)];
        track.extend([(18, 38.4, -29.2), (24, 38.45, -28.8), (30, 38.2, -29.5)]);
        track.extend([(36, 35.0, -45.0), (42, 35.0, -45.1)]);
        let found = passes(&track);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].hour, 24);
        assert!(found[0].town.ends_with(", Portugal"), "{found:?}");
        assert!(found[0].km < 25.0, "{found:?}");
        // still near a town at the end
        assert_eq!(passes(&track[..5]).len(), 1);
        assert_eq!(passes(&track[..2]), []);
    }

    #[test]
    fn the_towns_say_where_they_are_from_and_are_many() {
        let towns = Towns::bundled();
        assert!(towns.header.contains("GeoNames cities500 (CC BY 4.0"));
        assert!(towns.len() > 100_000, "{}", towns.len());
    }

    #[test]
    fn a_town_of_the_united_states_has_its_state_and_another_its_country() {
        let towns = Towns::bundled();
        let (town, km) = towns.nearest(41.38, -71.65, 20.0).expect("Charlestown");
        assert_eq!(town.region, "Rhode Island", "{}", town.name);
        assert!(km < 20.0);
        let (town, _) = towns.nearest(38.53, -28.63, 30.0).expect("Horta");
        assert_eq!(town.region, "Portugal", "{}", town.name);
        assert!(towns.nearest(35.0, -45.0, 300.0).is_none(), "mid Atlantic");
    }

    #[test]
    fn towns_are_found_across_the_date_line() {
        let towns = Towns::bundled();
        let (town, _) = towns.nearest(-16.8, 179.9, 100.0).expect("Fiji");
        assert_eq!(town.region, "Fiji", "{}", town.name);
        let (town, _) = towns
            .nearest(-16.8, -179.9, 100.0)
            .expect("Fiji, the other side");
        assert_eq!(town.region, "Fiji", "{}", town.name);
    }

    #[test]
    fn an_island_has_a_name_within_5_km_of_it_and_the_sea_has_none() {
        let islands = Islands::bundled();
        assert!(islands.len() > 100, "{}", islands.len());
        assert!(islands.named(35.0, -45.0).is_none());
        let found = islands.named(35.2, 24.9).expect("Crete");
        assert_eq!(found, "Crete");
        // 4 km off its coast
        assert_eq!(islands.named(35.45, 24.9), Some("Crete"));
        // the file of Natural Earth names the large islands only: the islands of Hawaii are not in it
        assert!(islands.named(20.8, -156.3).is_none());
    }

    #[test]
    fn a_place_is_described_by_its_island_and_its_nearest_town() {
        let text = describe(35.2, 24.9).expect("Crete");
        assert!(text.starts_with("on Crete, "), "{text}");
        assert!(text.contains(" km from "), "{text}");
        assert!(text.ends_with("Greece"), "{text}");
        // a place with no island is a town only
        let text = describe(20.8, -156.3).expect("Maui");
        assert!(
            text.ends_with("Hawaii") && !text.starts_with("on "),
            "{text}"
        );
        // Cuba, Great Britain, and Pitcairn are said by the town's country
        for (lat, lon, end) in [
            (21.6, -77.1, ", Cuba"),
            (50.6, -2.0, ", United Kingdom"),
            (-25.07, -130.1, ", Pitcairn"),
        ] {
            let text = describe(lat, lon).expect(end);
            assert!(text.ends_with(end) && !text.starts_with("on "), "{text}");
        }
        let text = describe(-37.2, 175.88).expect("Whangamata");
        assert!(text.starts_with("on the North Island, "), "{text}");
        assert!(text.ends_with(", New Zealand"), "{text}");
        let text = describe(41.33, -71.66).expect("near Charlestown");
        assert!(text.contains("Rhode Island"), "{text}");
        assert!(describe(35.0, -45.0).is_none());
    }
}
