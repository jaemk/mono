//! The compact form that `build.rs` writes (`format.rs` has its layout), read where it is, in the
//! binary: nothing is unpacked or built, and a search takes slices of it and looks.

use crate::shared::format::{self, Sparse};
use fst::Map;

static KEYS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/keys.fst"));
static LISTS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/lists.bin"));
static PLACES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/places.bin"));
static POPS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/pops.bin"));
static OTHERS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/others.bin"));
static NAMES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/names.bin"));
static GROUPS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/groups.bin"));
static ZIPS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/zips.bin"));
static META: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/meta.bin"));

/// The size of each part and what it took to build them, as `build.rs` wrote it.
#[cfg(test)]
pub const PARTS: &str = include_str!(concat!(env!("OUT_DIR"), "/parts.txt"));

/// The places that have a key, in order of place, and whether the key is the start of a later
/// word of the name and not the name.
pub struct List {
    at: usize,
    more: bool,
    place: u64,
}

impl Iterator for List {
    type Item = (u32, bool);

    fn next(&mut self) -> Option<(u32, bool)> {
        if !self.more {
            return None;
        }
        let packed = format::read_varint(LISTS, &mut self.at);
        self.more = packed & 1 == 1;
        self.place += packed >> 2;
        Some((self.place as u32, packed & 2 == 2))
    }
}

/// Slices of the data, found where they are each time: nothing is made.
pub struct Store {
    pub keys: Map<&'static [u8]>,
    pops: Sparse<'static>,
    others: Sparse<'static>,
    pub places: u32,
    groups: u32,
    pub zips: u32,
    /// Bytes of the longest key, and the most words in one.
    pub longest: usize,
    pub most_words: usize,
}

fn text(bytes: &'static [u8]) -> &'static str {
    std::str::from_utf8(bytes).unwrap_or("")
}

impl Store {
    pub fn open() -> Option<Store> {
        Some(Store {
            keys: Map::new(KEYS).ok()?,
            pops: Sparse(POPS),
            others: Sparse(OTHERS),
            places: format::u32_at(META, 0),
            groups: format::u32_at(META, 4),
            zips: format::u32_at(META, 8),
            longest: format::u32_at(META, 12) as usize,
            most_words: format::u32_at(META, 16) as usize,
        })
    }

    // Places

    /// The thousandths of latitude and longitude, and the key of a place.
    fn word(&self, place: u32) -> (u32, u32, u32) {
        format::unpack(format::place_at(
            PLACES,
            place as usize * format::PLACE_SIZE,
        ))
    }

    /// The latitude and longitude of a place.
    pub fn spot(&self, place: u32) -> (f64, f64) {
        let (lat, long, _) = self.word(place);
        (
            format::degrees(lat, format::LAT_ZERO),
            format::degrees(long, format::LONG_ZERO),
        )
    }

    pub fn lat(&self, place: u32) -> f64 {
        format::degrees(self.word(place).0, format::LAT_ZERO)
    }

    pub fn long(&self, place: u32) -> f64 {
        format::degrees(self.word(place).1, format::LONG_ZERO)
    }

    /// The offset of the list of the key that the name of a place is written as.
    pub fn key_of(&self, place: u32) -> u32 {
        self.word(place).2
    }

    pub fn population(&self, place: u32) -> u32 {
        self.pops.get(place as usize).unwrap_or(0)
    }

    /// The places from `from` to `to` that have people, and how many.
    pub fn each_population(&self, from: u32, to: u32, f: impl FnMut(usize, u32)) {
        self.pops.each(from as usize, to as usize, f);
    }

    /// The name of a place as it is written: made of its key, or kept as it is.
    pub fn name(&self, place: u32) -> String {
        if let Some(at) = self.others.get(place as usize) {
            let at = at as usize;
            let len = NAMES.get(at).map_or(0, |&l| usize::from(l));
            return text(NAMES.get(at + 1..at + 1 + len).unwrap_or(&[])).to_string();
        }
        let key = self.key_of(place);
        if key == format::NO_KEY {
            return String::new();
        }
        match self.keys.as_fst().get_key(u64::from(key)) {
            Some(bytes) => format::derive_name(&String::from_utf8_lossy(&bytes)),
            None => String::new(),
        }
    }

    /// The places of a key.
    pub fn list(&self, offset: u64) -> List {
        List {
            at: offset as usize,
            more: true,
            place: 0,
        }
    }

    // Groups

    fn group_first(&self, group: u32) -> u32 {
        format::u32_at(GROUPS, 4 + group as usize * format::GROUP_SIZE)
    }

    fn group_state_and_county(&self, group: u32) -> (u8, u32) {
        let packed = format::u32_at(GROUPS, 8 + group as usize * format::GROUP_SIZE);
        ((packed >> 24) as u8, packed & 0xff_ffff)
    }

    /// The group of a place.
    pub fn group_of(&self, place: u32) -> u32 {
        let (mut low, mut high) = (0, self.groups);
        while low < high {
            let middle = low + (high - low) / 2;
            if self.group_first(middle) <= place {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        low.saturating_sub(1)
    }

    pub fn state_of(&self, place: u32) -> u8 {
        self.group_state_and_county(self.group_of(place)).0
    }

    /// The county of a group: empty when not known.
    pub fn county_of_group(&self, group: u32) -> &'static str {
        let (_, at) = self.group_state_and_county(group);
        self.county_text(at)
    }

    /// The county text at an offset in the texts after the groups.
    fn county_text(&self, at: u32) -> &'static str {
        let texts = GROUPS
            .get(4 + self.groups as usize * format::GROUP_SIZE..)
            .unwrap_or(&[]);
        let at = at as usize;
        let len = texts.get(at).map_or(0, |&l| usize::from(l));
        text(texts.get(at + 1..at + 1 + len).unwrap_or(&[]))
    }

    pub fn county_of(&self, place: u32) -> &'static str {
        self.county_of_group(self.group_of(place))
    }

    /// The first place of a state, and the first after it.
    pub fn state_range(&self, state: u8) -> (u32, u32) {
        let first_group = |wanted: u32| {
            let (mut low, mut high) = (0, self.groups);
            while low < high {
                let middle = low + (high - low) / 2;
                if u32::from(self.group_state_and_county(middle).0) < wanted {
                    low = middle + 1;
                } else {
                    high = middle;
                }
            }
            low
        };
        let place = |group: u32| {
            if group >= self.groups {
                self.places
            } else {
                self.group_first(group)
            }
        };
        let state = u32::from(state);
        (place(first_group(state)), place(first_group(state + 1)))
    }

    // ZIP codes

    pub fn zip_code(&self, position: u32) -> u32 {
        format::u24(ZIPS, position as usize * format::ZIP_SIZE)
    }

    /// The place that a ZIP code is for, and where the code is.
    pub fn zip_place(&self, position: u32) -> (u32, f64, f64) {
        let at = position as usize * format::ZIP_SIZE;
        let place = format::u24(ZIPS, at + 3);
        let (lat, long, _) = self.word(place);
        let lat = lat.saturating_add_signed(format::i16_at(ZIPS, at + 6));
        let long = long.saturating_add_signed(format::i16_at(ZIPS, at + 8));
        (
            place,
            format::degrees(lat, format::LAT_ZERO),
            format::degrees(long, format::LONG_ZERO),
        )
    }

    /// The county that the ZIP code itself is in, which is not always that of its place.
    pub fn zip_county(&self, position: u32) -> &'static str {
        let at = position as usize * format::ZIP_SIZE + 10;
        self.county_text(format::u16_at(ZIPS, at))
    }

    /// The position of the first ZIP code that is `code` or after it.
    pub fn zip_search(&self, code: u32) -> u32 {
        let (mut low, mut high) = (0, self.zips);
        while low < high {
            let middle = low + (high - low) / 2;
            if self.zip_code(middle) < code {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        low
    }

    pub fn zip_find(&self, code: u32) -> Option<u32> {
        let at = self.zip_search(code);
        (at < self.zips && self.zip_code(at) == code).then_some(at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::states::{self, STATES};
    use crate::shared::text;
    use fst::Streamer;
    use std::collections::HashSet;

    static PLACES_TSV: &str = include_str!("../data/places.tsv");
    static ZIPS_TSV: &str = include_str!("../data/zips.tsv");

    fn store() -> Store {
        Store::open().expect("the compiled in data is valid")
    }

    /// The bytes that each part takes, as `(name, bytes)`, the time `build.rs` took and so on.
    fn parts() -> Vec<(&'static str, usize)> {
        PARTS
            .lines()
            .filter_map(|l| {
                let (name, value) = l.split_once('\t')?;
                let number = value.trim_end_matches(" ms").parse().ok()?;
                Some((name, number))
            })
            .collect()
    }

    /// The places of the text file: state, county, name, people, latitude, longitude, other names.
    type Line = (
        u8,
        &'static str,
        &'static str,
        u32,
        &'static str,
        &'static str,
        &'static str,
    );

    fn tsv_places() -> Vec<Line> {
        let mut out = Vec::new();
        let (mut state, mut county) = (0u8, "");
        for line in PLACES_TSV.lines() {
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some(header) = line.strip_prefix('@') {
                let (code, c) = header.split_once('\t').unwrap_or((header, ""));
                state = states::position(code).expect("a state") as u8;
                county = c;
                continue;
            }
            let f: Vec<&str> = line.split('\t').collect();
            out.push((
                state,
                county,
                f[0],
                f[1].parse().unwrap_or(0),
                f[2],
                f[3],
                f.get(4).copied().unwrap_or(""),
            ));
        }
        out
    }

    #[test]
    fn test_the_data_has_about_what_geonames_has() {
        let store = store();
        assert!(
            (170_000..220_000).contains(&(store.places as usize)),
            "{} places",
            store.places
        );
        assert!(
            (38_000..45_000).contains(&(store.zips as usize)),
            "{} ZIP codes",
            store.zips
        );
        assert!(store.groups > 3000);
        assert!(store.keys.len() > store.places as usize / 2);
    }

    #[test]
    fn test_every_place_is_as_the_text_file_has_it() {
        let store = store();
        let want = tsv_places();
        assert_eq!(want.len(), store.places as usize);
        let mut wrong = Vec::new();
        for (id, (state, county, name, population, lat, long, _)) in want.iter().enumerate() {
            let id = id as u32;
            let got = store.name(id);
            if got != *name
                || store.state_of(id) != *state
                || store.county_of(id) != *county
                || store.population(id) != *population
                || store.lat(id) != lat.parse::<f64>().unwrap()
                || store.long(id) != long.parse::<f64>().unwrap()
            {
                wrong.push(format!(
                    "{id}: {name} {} {county:?} {population} {lat} {long}, got {got} {} {:?} {} {} {}",
                    STATES[*state as usize].0,
                    STATES[store.state_of(id) as usize].0,
                    store.county_of(id),
                    store.population(id),
                    store.lat(id),
                    store.long(id),
                ));
            }
        }
        assert!(
            wrong.is_empty(),
            "{} wrong:\n{}",
            wrong.len(),
            wrong[..wrong.len().min(10)].join("\n")
        );
    }

    #[test]
    fn test_every_name_and_other_name_finds_its_place() {
        let store = store();
        let mut normalizer = text::Normalizer::default();
        let mut key = String::new();
        let mut missing = Vec::new();
        for (id, (_, _, name, _, _, _, others)) in tsv_places().iter().enumerate() {
            let names = std::iter::once(*name).chain(others.split('|').filter(|o| !o.is_empty()));
            for raw in names {
                normalizer.normalize(raw, text::Options::DATA, &mut key);
                if key.is_empty() {
                    continue;
                }
                let found = store
                    .keys
                    .get(&key)
                    .is_some_and(|at| store.list(at).any(|(p, word)| p == id as u32 && !word));
                if !found {
                    missing.push(format!("{id} {raw:?} {key:?}"));
                }
            }
        }
        assert!(
            missing.is_empty(),
            "{} missing:\n{}",
            missing.len(),
            missing[..missing.len().min(10)].join("\n")
        );
    }

    #[test]
    fn test_a_key_is_found_by_the_start_of_each_word_in_it() {
        let store = store();
        let at = store.keys.get("las vegas").expect("las vegas");
        assert!(store.list(at).count() >= 1);
        let at = store.keys.get("vegas").expect("the later word");
        assert!(store.list(at).any(|(_, word)| word));
    }

    #[test]
    fn test_the_offsets_of_the_keys_lead_back_to_them() {
        let store = store();
        let mut stream = store.keys.stream();
        let mut last = None;
        let mut n = 0;
        while let Some((key, offset)) = stream.next() {
            n += 1;
            assert!(last.is_none_or(|l| l < offset), "offsets rise with keys");
            last = Some(offset);
            if n % 97 == 0 {
                assert_eq!(store.keys.as_fst().get_key(offset).as_deref(), Some(key));
            }
            assert!(key.len() <= store.longest);
            assert!(key.iter().filter(|&&b| b == b' ').count() < store.most_words);
        }
        assert_eq!(n, store.keys.len());
    }

    #[test]
    fn test_keys_are_ascii_so_that_letters_are_bytes() {
        let store = store();
        let mut stream = store.keys.stream();
        while let Some((key, _)) = stream.next() {
            assert!(key.is_ascii(), "{}", String::from_utf8_lossy(key));
        }
    }

    #[test]
    fn test_no_two_places_have_the_same_name_state_and_county() {
        let mut seen = HashSet::new();
        for (state, county, name, ..) in tsv_places() {
            assert!(
                seen.insert((state, county, name)),
                "{name} {county} is in the data twice"
            );
        }
    }

    #[test]
    fn test_groups_are_in_order_and_each_state_has_its_places_together() {
        let store = store();
        let mut last = (0, "");
        for g in 0..store.groups {
            let key = (store.group_state_and_county(g).0, store.county_of_group(g));
            assert!(g == 0 || last < key, "{last:?} {key:?}");
            last = key;
        }
        let mut end = 0;
        for (s, (code, _)) in STATES.iter().enumerate() {
            let (from, to) = store.state_range(s as u8);
            assert!(from < to, "{code} has no places");
            assert_eq!(from, end, "{code} does not follow the state before");
            end = to;
            for place in [from, to - 1] {
                assert_eq!(store.state_of(place) as usize, s, "{code}");
            }
        }
        assert_eq!(end, store.places);
        assert_eq!(store.state_range(56), (store.places, store.places));
    }

    #[test]
    fn test_coordinates_are_on_earth() {
        let store = store();
        for place in 0..store.places {
            let (lat, long) = (store.lat(place), store.long(place));
            assert!((-90.0..=90.0).contains(&lat), "{place}");
            assert!((-180.0..=180.0).contains(&long), "{place}");
            assert!(lat != 0.0 || long != 0.0, "{place} is at 0, 0");
        }
    }

    #[test]
    fn test_no_line_of_the_data_ends_in_a_space_or_a_tab() {
        for (file, text) in [("places.tsv", PLACES_TSV), ("zips.tsv", ZIPS_TSV)] {
            for (n, line) in text.lines().enumerate() {
                assert!(
                    !line.ends_with([' ', '\t']),
                    "{file} line {} ends in a space or a tab",
                    n + 1
                );
            }
        }
    }

    #[test]
    fn test_a_zip_code_without_a_county_of_its_own_has_the_place_county() {
        let store = store();
        let position = store.zip_find(601).expect("00601");
        let place = store.zip_place(position).0;
        assert_eq!(store.zip_county(position), store.county_of(place));
        assert!(store.county_of(place).starts_with("Adjuntas"));
    }

    #[test]
    fn test_every_zip_code_is_as_the_text_file_has_it() {
        let store = store();
        let mut n = 0;
        let mut state = 0u8;
        for line in ZIPS_TSV.lines() {
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some(code) = line.strip_prefix('@') {
                state = states::position(code).expect("a state") as u8;
                continue;
            }
            let f: Vec<&str> = line.split('\t').collect();
            let position = store.zip_find(f[0].parse().unwrap()).expect(f[0]);
            let (place, lat, long) = store.zip_place(position);
            assert_eq!(store.name(place), f[1], "{line}");
            assert_eq!(store.state_of(place), state, "{line}");
            let county = f.get(4).copied().unwrap_or("");
            assert_eq!(store.county_of(place), county, "{line}");
            // the county of the code is that of the place unless the file says
            assert_eq!(
                store.zip_county(position),
                f.get(5).copied().unwrap_or(county),
                "{line}"
            );
            assert_eq!(lat, f[2].parse::<f64>().unwrap(), "{line}");
            assert_eq!(long, f[3].parse::<f64>().unwrap(), "{line}");
            n += 1;
        }
        assert_eq!(n, store.zips);
        let codes: Vec<u32> = (0..store.zips).map(|p| store.zip_code(p)).collect();
        assert!(codes.windows(2).all(|w| w[0] < w[1]), "in order, once each");
        assert_eq!(store.zip_find(1), None);
        assert_eq!(store.zip_find(u32::MAX), None);
    }

    #[test]
    fn test_what_is_compiled_in_is_about_four_megabytes() {
        let total: usize = parts()
            .iter()
            .filter(|(name, _)| name.contains('.'))
            .filter(|(name, _)| !name.starts_with("build"))
            .map(|p| p.1)
            .sum();
        assert!(total < 4_500_000, "{total} bytes");
    }
}
