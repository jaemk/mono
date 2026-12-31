//! The layout of the compact form that `build.rs` writes and the crate reads. Both include this
//! file, so the widths and the packing cannot differ. All numbers are little endian.
//!
//! - `keys.fst`: a map from each normalized key (a name, another name of a place, and the text from
//!   each later word of those) to the offset of its list in `lists.bin`. The offsets rise with the
//!   keys, so the FST also gives the key of an offset (`get_key`).
//! - `lists.bin`: for each key, in order of key, the places that have it, in order of place, as
//!   varints of `(change of place number << 2) | later word << 1 | another follows`.
//! - `places.bin`: 7 bytes for each place, in order of state, county, and name (see `pack`).
//! - `pops.bin`: the populations of the places that have one (`Sparse`).
//! - `others.bin` (`Sparse`) and `names.bin`: a place whose name is not what `derive_name` makes of
//!   its key has its name here, as text with a length byte.
//! - `groups.bin`: the number of groups (a state and a county), then for each the number of its first
//!   place, and the state and the offset of the county's text, then the texts.
//! - `zips.bin`: for each ZIP code, in order of code: the code and the place as 3 bytes each, and
//!   how far the ZIP code is from the place in thousandths of latitude and longitude, as 2 bytes each,
//!   and the offset of the text of its county (in the texts of `groups.bin`) as 2 bytes.
//! - `meta.bin`: the numbers of places, groups, and ZIP codes, the longest key, and the most words
//!   in one.

/// Bits of a place's word that its latitude, longitude, and key have.
pub const LAT_BITS: u32 = 17;
pub const LONG_BITS: u32 = 19;
pub const KEY_BITS: u32 = 20;
/// The key of a place whose name has no letters.
pub const NO_KEY: u32 = (1 << KEY_BITS) - 1;
/// Coordinates are kept in thousandths of a degree from a latitude south of American Samoa and from
/// the antimeridian.
pub const LAT_ZERO: f64 = 15.0;
pub const LONG_ZERO: f64 = 180.0;
/// Bytes of a place, and of a ZIP code.
pub const PLACE_SIZE: usize = 7;
pub const ZIP_SIZE: usize = 12;
/// Bytes of a group.
pub const GROUP_SIZE: usize = 8;
/// A rank (see `Sparse`) is kept for this many words.
pub const RANK_EVERY: usize = 8;

pub fn pack(lat: u32, long: u32, key: u32) -> u64 {
    u64::from(lat) | u64::from(long) << LAT_BITS | u64::from(key) << (LAT_BITS + LONG_BITS)
}

/// The thousandths of latitude, longitude, and the key in a place's word.
pub fn unpack(word: u64) -> (u32, u32, u32) {
    (
        (word & ((1 << LAT_BITS) - 1)) as u32,
        ((word >> LAT_BITS) & ((1 << LONG_BITS) - 1)) as u32,
        ((word >> (LAT_BITS + LONG_BITS)) & ((1 << KEY_BITS) - 1)) as u32,
    )
}

/// A degree from thousandths: the same number that parsing its text gives.
pub fn degrees(units: u32, zero: f64) -> f64 {
    (f64::from(units) - zero * 1000.0) / 1000.0
}

/// The name that a key is written as: each word with a capital.
pub fn derive_name(key: &str) -> String {
    let mut name = String::with_capacity(key.len());
    let mut start = true;
    for c in key.chars() {
        if start {
            name.extend(c.to_uppercase());
        } else {
            name.push(c);
        }
        start = c == ' ';
    }
    name
}

/// Reads `bytes[at..at + 3]`, 0 if it is not there.
pub fn u24(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 3) {
        Some(b) => u32::from(b[0]) | u32::from(b[1]) << 8 | u32::from(b[2]) << 16,
        None => 0,
    }
}

pub fn u32_at(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 4) {
        Some(b) => u32::from_le_bytes([b[0], b[1], b[2], b[3]]),
        None => 0,
    }
}

pub fn u64_at(bytes: &[u8], at: usize) -> u64 {
    match bytes.get(at..at + 8) {
        Some(b) => u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]),
        None => 0,
    }
}

/// The 7 bytes of a place.
pub fn place_at(bytes: &[u8], at: usize) -> u64 {
    match bytes.get(at..at + PLACE_SIZE) {
        Some(b) => u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], 0]),
        None => 0,
    }
}

pub fn u16_at(bytes: &[u8], at: usize) -> u32 {
    match bytes.get(at..at + 2) {
        Some(b) => u32::from(u16::from_le_bytes([b[0], b[1]])),
        None => 0,
    }
}

pub fn i16_at(bytes: &[u8], at: usize) -> i32 {
    match bytes.get(at..at + 2) {
        Some(b) => i32::from(i16::from_le_bytes([b[0], b[1]])),
        None => 0,
    }
}

pub fn push_u24(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes()[..3]);
}

pub fn push_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v & 0x7f) as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

/// The varint at `*at`, moving `*at` past it. 0 at the end of the bytes.
pub fn read_varint(bytes: &[u8], at: &mut usize) -> u64 {
    let mut value = 0u64;
    let mut shift = 0;
    while let Some(&b) = bytes.get(*at) {
        *at += 1;
        value |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 || shift >= 56 {
            break;
        }
        shift += 7;
    }
    value
}

/// Values for some of the numbers `0..len`, in a bitmap with the number of bits that are set before
/// each few words, so that the value of one is found without searching. The bytes are
///
/// ```text
/// words: u32 | the bitmap: u64 each | ranks: u32 for each RANK_EVERY words | the values: 3 bytes each
/// ```
#[derive(Clone, Copy)]
pub struct Sparse<'a>(pub &'a [u8]);

impl<'a> Sparse<'a> {
    /// The bytes for `values`, a value of each number that has one, in order of number.
    pub fn build(len: usize, values: &[(usize, u32)]) -> Vec<u8> {
        let words = len.div_ceil(64);
        let mut bitmap = vec![0u64; words];
        for &(at, _) in values {
            bitmap[at / 64] |= 1 << (at % 64);
        }
        let mut out = Vec::new();
        out.extend_from_slice(&(words as u32).to_le_bytes());
        for w in &bitmap {
            out.extend_from_slice(&w.to_le_bytes());
        }
        let mut before = 0u32;
        for (i, w) in bitmap.iter().enumerate() {
            if i % RANK_EVERY == 0 {
                out.extend_from_slice(&before.to_le_bytes());
            }
            before += w.count_ones();
        }
        for &(_, v) in values {
            push_u24(&mut out, v);
        }
        out
    }

    fn words(&self) -> usize {
        u32_at(self.0, 0) as usize
    }

    fn word(&self, i: usize) -> u64 {
        u64_at(self.0, 4 + i * 8)
    }

    /// How many numbers before the first of word `i` have a value.
    fn rank(&self, i: usize) -> usize {
        let ranks = 4 + self.words() * 8;
        let block = i / RANK_EVERY;
        let mut rank = u32_at(self.0, ranks + block * 4) as usize;
        for j in block * RANK_EVERY..i {
            rank += self.word(j).count_ones() as usize;
        }
        rank
    }

    fn value(&self, rank: usize) -> u32 {
        let ranks = self.words().div_ceil(RANK_EVERY);
        u24(self.0, 4 + self.words() * 8 + ranks * 4 + rank * 3)
    }

    pub fn get(&self, at: usize) -> Option<u32> {
        let i = at / 64;
        if i >= self.words() {
            return None;
        }
        let word = self.word(i);
        let bit = at % 64;
        if word >> bit & 1 == 0 {
            return None;
        }
        let rank = self.rank(i) + (word & ((1u64 << bit) - 1)).count_ones() as usize;
        Some(self.value(rank))
    }

    /// Calls `f` with each number in `from..to` that has a value, and the value.
    pub fn each(&self, from: usize, to: usize, mut f: impl FnMut(usize, u32)) {
        if from >= to {
            return;
        }
        let first = from / 64;
        let mut rank = self.rank(first);
        let last = ((to - 1) / 64).min(self.words().saturating_sub(1));
        for i in first..=last {
            let word = self.word(i);
            let mut bits = word;
            let mut r = rank;
            if i == first {
                let skip = from % 64;
                r += (word & ((1u64 << skip) - 1)).count_ones() as usize;
                bits &= !((1u64 << skip) - 1);
            }
            while bits != 0 {
                let at = i * 64 + bits.trailing_zeros() as usize;
                if at >= to {
                    return;
                }
                f(at, self.value(r));
                r += 1;
                bits &= bits - 1;
            }
            rank += word.count_ones() as usize;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_a_place_packs_its_coordinates_and_key() {
        let word = pack(131_071, 524_287, NO_KEY - 5);
        assert_eq!(unpack(word), (131_071, 524_287, NO_KEY - 5));
        assert!(LAT_BITS + LONG_BITS + KEY_BITS <= PLACE_SIZE as u32 * 8);
        // Alaska to American Samoa, and Guam to the Aleutians
        assert!(1 << LAT_BITS > (72.0 + LAT_ZERO) as u32 * 1000);
        const { assert!(1 << LONG_BITS > 360_000) };
        let bytes = word.to_le_bytes();
        assert_eq!(place_at(&bytes, 0), word);
        assert_eq!(place_at(&bytes[..6], 0), 0);
    }

    #[test]
    fn test_degrees_are_what_the_text_parses_to() {
        for text in ["41.123", "0.001", "-14.271", "71.29", "145.752"] {
            let value: f64 = text.parse().unwrap();
            for zero in [LAT_ZERO, LONG_ZERO] {
                let units = ((value + zero) * 1000.0).round() as u32;
                assert_eq!(degrees(units, zero), value, "{text}");
            }
        }
        let units = ((-71.5 + LONG_ZERO) * 1000.0).round() as u32;
        assert_eq!(degrees(units, LONG_ZERO), -71.5);
    }

    #[test]
    fn test_a_name_is_its_key_with_capitals() {
        assert_eq!(derive_name("new york"), "New York");
        assert_eq!(derive_name("a"), "A");
        assert_eq!(derive_name(""), "");
        assert_eq!(derive_name("st  x"), "St  X");
    }

    #[test]
    fn test_varints_are_read_as_written() {
        let mut out = Vec::new();
        let numbers = [0u64, 1, 127, 128, 300, 16_384, u64::from(u32::MAX), 1 << 40];
        for n in numbers {
            push_varint(&mut out, n);
        }
        let mut at = 0;
        for n in numbers {
            assert_eq!(read_varint(&out, &mut at), n);
        }
        assert_eq!(at, out.len());
        assert_eq!(read_varint(&out, &mut at), 0);
    }

    #[test]
    fn test_reading_past_the_end_gives_zero() {
        assert_eq!(u24(&[1, 2], 0), 0);
        assert_eq!(u32_at(&[1, 2, 3], 0), 0);
        assert_eq!(u64_at(&[], 4), 0);
        assert_eq!(u24(&[1, 2, 3, 4], 1), 0x04_03_02);
    }

    #[test]
    fn test_sparse_values_are_found_by_number() {
        let len = 5000;
        let values: Vec<(usize, u32)> = (0..len)
            .filter(|n| n % 7 == 0 || *n == 4999 || (1000..1100).contains(n))
            .map(|n| (n, n as u32 * 3 + 1))
            .collect();
        let bytes = Sparse::build(len, &values);
        let sparse = Sparse(&bytes);
        for n in 0..len {
            let want = values.iter().find(|v| v.0 == n).map(|v| v.1);
            assert_eq!(sparse.get(n), want, "{n}");
        }
        assert_eq!(sparse.get(1_000_000), None);
        for (from, to) in [
            (0, 5000),
            (3, 70),
            (64, 128),
            (999, 1101),
            (4990, 5000),
            (7, 7),
        ] {
            let mut got = Vec::new();
            sparse.each(from, to, |n, v| got.push((n, v)));
            let want: Vec<(usize, u32)> = values
                .iter()
                .copied()
                .filter(|v| v.0 >= from && v.0 < to)
                .collect();
            assert_eq!(got, want, "{from}..{to}");
        }
    }

    #[test]
    fn test_no_values_and_garbage_are_safe() {
        let bytes = Sparse::build(100, &[]);
        assert_eq!(Sparse(&bytes).get(5), None);
        Sparse(&bytes).each(0, 100, |_, _| panic!("no values"));
        assert_eq!(Sparse(&[]).get(0), None);
        Sparse(&[1, 2, 3]).each(0, 10, |_, _| {});
        Sparse(&[255; 40]).each(0, 100, |_, _| {});
    }
}
