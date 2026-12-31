//! Turns `data/places.tsv` and `data/zips.tsv` into the compact form that the crate includes (the
//! layout is in `src/format.rs`), in `OUT_DIR`. The files are text, so that what a refresh of them
//! changes can be read; they are not in the binary, only what is made of them.

#[path = "src/shared.rs"]
mod shared;

use shared::format::{self, Sparse};
use shared::states::{self, STATES};
use shared::text::{self, Normalizer, Options};
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::fs;
use std::path::PathBuf;
use std::time::Instant;

/// Longest key that is kept, as bytes.
const MAX_KEY: usize = 200;

struct Place {
    name: String,
    population: u32,
    lat: u32,
    long: u32,
    /// The key that the name is written as.
    key: Option<String>,
}

struct Group {
    first: u32,
    state: u8,
    county: String,
}

fn units(text: &str, zero: f64) -> u32 {
    let value: f64 = text
        .parse()
        .unwrap_or_else(|_| panic!("{text:?} is not a number"));
    let units = ((value + zero) * 1000.0).round();
    assert!((0.0..1e7).contains(&units), "{text} is not a coordinate");
    units as u32
}

/// The normalized texts that a name is searched for by: with an apostrophe joining, and with one
/// splitting.
fn keys_of(raw: &str, normalizer: &mut Normalizer, scratch: &mut String) -> Vec<String> {
    let mut keys: Vec<String> = Vec::new();
    for joins in [true, false] {
        if !joins && !raw.contains(text::is_apostrophe) {
            break;
        }
        let options = Options {
            apostrophe_joins: joins,
            ..Options::DATA
        };
        normalizer.normalize(raw, options, scratch);
        assert!(scratch.len() <= MAX_KEY, "{raw:?} is too long for a key");
        // the walk for misspellings compares bytes as letters
        assert!(scratch.is_ascii(), "{raw:?} has a letter that is not ASCII");
        if !scratch.is_empty() && !keys.contains(scratch) {
            keys.push(scratch.clone());
        }
    }
    keys
}

fn main() {
    let begun = Instant::now();
    let dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=data/places.tsv");
    println!("cargo:rerun-if-changed=data/zips.tsv");
    println!("cargo:rerun-if-changed=src/shared.rs");
    println!("cargo:rerun-if-changed=src/format.rs");
    println!("cargo:rerun-if-changed=src/states.rs");
    println!("cargo:rerun-if-changed=src/text.rs");

    let places_text = fs::read_to_string(dir.join("data/places.tsv")).expect("data/places.tsv");
    let zips_text = fs::read_to_string(dir.join("data/zips.tsv")).expect("data/zips.tsv");

    let mut normalizer = Normalizer::default();
    let mut scratch = String::new();
    let mut places: Vec<Place> = Vec::new();
    let mut groups: Vec<Group> = Vec::new();
    // the keys, each with the places that have it: `place << 1 | later word`
    let mut lists: BTreeMap<String, Vec<u64>> = BTreeMap::new();
    let mut longest = 0;
    let mut most_words = 0;

    for line in places_text.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(header) = line.strip_prefix('@') {
            let (code, county) = header.split_once('\t').unwrap_or((header, ""));
            let state = states::position(code).unwrap_or_else(|| panic!("no state {code}"));
            // a place is told from another by its number, which has to be in the order of its
            // state and county (`Store::order` relies on it)
            if let Some(last) = groups.last() {
                assert!(
                    (last.state, last.county.as_str()) < (state as u8, county),
                    "the groups of data/places.tsv must rise by state and county: \
                     {code} {county:?} comes after {} {:?}",
                    STATES[usize::from(last.state)].0,
                    last.county
                );
            }
            assert!(
                county.len() < 256,
                "the county {county:?} is too long (at most 255 bytes)"
            );
            groups.push(Group {
                first: places.len() as u32,
                state: state as u8,
                county: county.to_string(),
            });
            continue;
        }
        assert!(!groups.is_empty(), "a place before a group: {line}");
        let mut fields = line.split('\t');
        let name = fields.next().unwrap_or("");
        let population: u32 = fields
            .next()
            .filter(|p| !p.is_empty())
            .map_or(0, |p| p.parse().expect("a population"));
        let lat = units(fields.next().expect("a latitude"), format::LAT_ZERO);
        let long = units(fields.next().expect("a longitude"), format::LONG_ZERO);
        let others = fields.next().unwrap_or("");
        assert!(name.len() < 256, "{name} is too long");

        let id = places.len() as u64;
        let mut seen: Vec<String> = Vec::new();
        let mut primary = None;
        for (n, raw) in std::iter::once(name)
            .chain(others.split('|').filter(|o| !o.is_empty()))
            .enumerate()
        {
            for key in keys_of(raw, &mut normalizer, &mut scratch) {
                if n == 0 && primary.is_none() {
                    primary = Some(key.clone());
                }
                if seen.contains(&key) {
                    continue;
                }
                lists.entry(key.clone()).or_default().push(id << 1);
                longest = longest.max(key.len());
                most_words = most_words.max(key.split(' ').count());
                for (at, _) in key.match_indices(' ') {
                    lists
                        .entry(key[at + 1..].to_string())
                        .or_default()
                        .push(id << 1 | 1);
                }
                seen.push(key);
            }
        }
        places.push(Place {
            name: name.to_string(),
            population,
            lat,
            long,
            key: primary,
        });
    }
    assert!(places.len() < 1 << 23, "too many places");

    // the lists, in order of key, and the FST that leads to them
    let mut list_bytes: Vec<u8> = Vec::new();
    let mut builder = fst::MapBuilder::memory();
    let mut key_offset: HashMap<&str, u32> = HashMap::new();
    for (key, entries) in &mut lists {
        entries.sort_unstable();
        entries.dedup();
        let offset = list_bytes.len();
        let mut last = 0;
        for (i, &e) in entries.iter().enumerate() {
            let (place, word) = (e >> 1, e & 1);
            let more = u64::from(i + 1 < entries.len());
            format::push_varint(&mut list_bytes, (place - last) << 2 | word << 1 | more);
            last = place;
        }
        builder.insert(key, offset as u64).expect("keys in order");
        key_offset.insert(key, offset as u32);
    }
    assert!(
        list_bytes.len() < format::NO_KEY as usize,
        "the lists are too long for a key to be an offset"
    );
    let fst_bytes = builder.into_inner().expect("the FST");

    // the places
    let mut place_bytes: Vec<u8> = Vec::with_capacity(places.len() * format::PLACE_SIZE);
    let mut populations: Vec<(usize, u32)> = Vec::new();
    let mut others: Vec<(usize, u32)> = Vec::new();
    let mut name_bytes: Vec<u8> = Vec::new();
    let mut name_at: HashMap<&str, u32> = HashMap::new();
    for (i, p) in places.iter().enumerate() {
        let key = p
            .key
            .as_deref()
            .and_then(|k| key_offset.get(k).copied())
            .unwrap_or(format::NO_KEY);
        assert!(
            p.lat < 1 << format::LAT_BITS && p.long < 1 << format::LONG_BITS,
            "{} is somewhere that places do not fit",
            p.name
        );
        let word = format::pack(p.lat, p.long, key);
        place_bytes.extend_from_slice(&word.to_le_bytes()[..format::PLACE_SIZE]);
        if p.population > 0 {
            assert!(p.population < 1 << 24, "{} has too many people", p.name);
            populations.push((i, p.population));
        }
        let derived = p.key.as_deref().map(format::derive_name);
        if derived.as_deref() != Some(p.name.as_str()) {
            let at = *name_at.entry(&p.name).or_insert_with(|| {
                let at = name_bytes.len() as u32;
                name_bytes.push(p.name.len() as u8);
                name_bytes.extend_from_slice(p.name.as_bytes());
                at
            });
            others.push((i, at));
        }
    }
    let pops_bytes = Sparse::build(places.len(), &populations);
    let others_bytes = Sparse::build(places.len(), &others);

    // the groups, and the texts of their counties
    let mut group_bytes: Vec<u8> = Vec::new();
    let mut county_text: Vec<u8> = Vec::new();
    let mut county_at: HashMap<&str, u32> = HashMap::new();
    group_bytes.extend_from_slice(&(groups.len() as u32).to_le_bytes());
    for g in &groups {
        let at = *county_at.entry(&g.county).or_insert_with(|| {
            let at = county_text.len() as u32;
            county_text.push(g.county.len() as u8);
            county_text.extend_from_slice(g.county.as_bytes());
            at
        });
        assert!(at < 1 << 24);
        group_bytes.extend_from_slice(&g.first.to_le_bytes());
        group_bytes.extend_from_slice(&(u32::from(g.state) << 24 | at).to_le_bytes());
    }

    // the ZIP codes, each with the place that is named by its line
    let mut by_name: HashMap<(u8, &str, &str), u32> = HashMap::new();
    for (g, group) in groups.iter().enumerate() {
        let end = groups.get(g + 1).map_or(places.len() as u32, |n| n.first);
        for id in group.first..end {
            let key = (
                group.state,
                group.county.as_str(),
                places[id as usize].name.as_str(),
            );
            let before = by_name.insert(key, id);
            assert!(
                before.is_none(),
                "{:?} is in {} {:?} twice in data/places.tsv: a ZIP code could not tell which",
                key.2,
                STATES[usize::from(key.0)].0,
                key.1
            );
        }
    }
    // (code, place, latitude, longitude, the offset of the county of the code)
    let mut zips: Vec<(u32, u32, u32, u32, u32)> = Vec::new();
    let mut state = None;
    for line in zips_text.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(code) = line.strip_prefix('@') {
            state = Some(states::position(code).unwrap_or_else(|| panic!("no state {code}")) as u8);
            continue;
        }
        let mut f = line.split('\t');
        let code: u32 = f.next().and_then(|c| c.parse().ok()).expect("a ZIP code");
        let name = f.next().expect("a name");
        let lat = units(f.next().expect("a latitude"), format::LAT_ZERO);
        let long = units(f.next().expect("a longitude"), format::LONG_ZERO);
        let county = f.next().unwrap_or("");
        // the county of the code, when it is not that of the place
        let own = f.next().unwrap_or(county);
        let state = state.expect("a ZIP code before a state");
        let place = by_name
            .get(&(state, county, name))
            .unwrap_or_else(|| panic!("no place for {line}"));
        assert!(
            own.len() < 256,
            "the county {own:?} of a ZIP code is too long (at most 255 bytes)"
        );
        let at = *county_at.entry(own).or_insert_with(|| {
            let at = county_text.len() as u32;
            county_text.push(own.len() as u8);
            county_text.extend_from_slice(own.as_bytes());
            at
        });
        assert!(
            at < 1 << 16,
            "the counties are too many for a ZIP code to have one"
        );
        zips.push((code, *place, lat, long, at));
    }
    group_bytes.extend_from_slice(&county_text);
    zips.sort_unstable();
    assert!(
        zips.windows(2).all(|w| w[0].0 != w[1].0),
        "a ZIP code is listed twice"
    );
    let mut zip_bytes: Vec<u8> = Vec::new();
    for (code, place, lat, long, county) in &zips {
        format::push_u24(&mut zip_bytes, *code);
        format::push_u24(&mut zip_bytes, *place);
        let p = &places[*place as usize];
        for (zip, at) in [(*lat, p.lat), (*long, p.long)] {
            let delta = i16::try_from(i64::from(zip) - i64::from(at))
                .unwrap_or_else(|_| panic!("ZIP code {code:05} is too far from {}", p.name));
            zip_bytes.extend_from_slice(&delta.to_le_bytes());
        }
        zip_bytes.extend_from_slice(&(*county as u16).to_le_bytes());
    }

    let mut meta: Vec<u8> = Vec::new();
    for v in [places.len(), groups.len(), zips.len(), longest, most_words] {
        meta.extend_from_slice(&(v as u32).to_le_bytes());
    }

    // what a state is called, to read it in text
    let mut state_keys = String::from("pub const STATE_KEYS: &[(&str, u8)] = &[\n");
    let mut add = |key: String, state: usize| {
        let _ = writeln!(state_keys, "    ({key:?}, {state}),");
    };
    for (i, (code, name)) in STATES.iter().enumerate() {
        add(code.to_ascii_lowercase(), i);
        add(text::normalized(name), i);
    }
    for (code, name) in states::OTHER_NAMES {
        add(
            text::normalized(name),
            states::position(code).expect("a state"),
        );
    }
    state_keys.push_str("];\n");

    let parts: [(&str, &[u8]); 9] = [
        ("keys.fst", &fst_bytes),
        ("lists.bin", &list_bytes),
        ("places.bin", &place_bytes),
        ("pops.bin", &pops_bytes),
        ("others.bin", &others_bytes),
        ("names.bin", &name_bytes),
        ("groups.bin", &group_bytes),
        ("zips.bin", &zip_bytes),
        ("meta.bin", &meta),
    ];
    let mut sizes = String::new();
    for (name, bytes) in parts {
        fs::write(out.join(name), bytes).expect("a part");
        let _ = writeln!(sizes, "{name}\t{}", bytes.len());
    }
    fs::write(out.join("state_keys.rs"), state_keys).expect("the state keys");
    let _ = writeln!(
        sizes,
        "build.rs took\t{} ms\nkeys\t{}\nother names\t{}\nplaces\t{}",
        begun.elapsed().as_millis(),
        lists.len(),
        others.len(),
        places.len(),
    );
    fs::write(out.join("parts.txt"), sizes).expect("the sizes");
}
