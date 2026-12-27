//! The numbers the animals live by. They come with a time from which they count,
//! as the readings do: other numbers change what happens from then on, and leave
//! what has happened as it was.

use crate::animal::{KINDS, Kind};
use Kind::*;

/// What this build can do. It goes up with every kind, number, or habit that an
/// older one does not have, and rules that use it say so in `needs`. A habit
/// that changes has to ask for `Rules::needs`, so that the past stays the past.
pub const VERSION: u32 = 1;

/// Numbers of a kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(usize)]
pub enum Trait {
    /// Smallest and largest on arrival, in millimeters.
    Small,
    Large,
    /// How many a pool begins with, and about how many it holds.
    Start,
    Room,
    /// The chance in a minute that one comes when there are none. For horseshoe
    /// crabs, at night.
    Come,
    /// The days a full stomach lasts, 0 for those that need none, and the days
    /// it stays before it tires of the pool.
    Eats,
    Stays,
    /// How fast it is beside the others of its kind elsewhere, 1 for as fast.
    Speed,
    /// The water, in degrees, at which the fewest and the most of them are in
    /// the shallows, and the share that is there when it is colder.
    Numb,
    Lively,
    Hardy,
}

pub const TRAITS: [&str; 11] = [
    "small", "large", "start", "room", "come", "eats", "stays", "speed", "numb", "lively", "hardy",
];

/// Numbers of the pool as a whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(usize)]
pub enum General {
    /// Below this many degrees sea slugs come and lumpfish leave.
    Cold,
    /// From this many degrees horseshoe crabs lay eggs.
    Courting,
    /// The wind that makes the waves as high as they get here, in km/h.
    Storm,
}

pub const GENERAL: [&str; 3] = ["cold", "courting", "storm"];

#[derive(Clone, Debug, PartialEq)]
pub struct Rules {
    /// The `VERSION` they were written for.
    pub needs: u32,
    pub general: [f64; GENERAL.len()],
    pub kinds: [[f64; TRAITS.len()]; KINDS.len()],
}

impl Rules {
    pub fn of(&self, kind: Kind, what: Trait) -> f32 {
        self.kinds[kind as usize][what as usize] as f32
    }

    pub fn count(&self, kind: Kind, what: Trait) -> usize {
        self.of(kind, what) as usize
    }

    pub fn all(&self, what: General) -> f64 {
        self.general[what as usize]
    }

    /// `{"needs":1,"general":{"cold":11,...},"kinds":{"weed":{"small":70,...},...}}`
    pub fn json(&self) -> String {
        let object = |names: &[&str], values: &[f64]| {
            let pairs: Vec<String> = names
                .iter()
                .zip(values)
                .map(|(name, value)| format!(r#""{name}":{value}"#))
                .collect();
            format!("{{{}}}", pairs.join(","))
        };
        let kinds: Vec<String> = KINDS
            .iter()
            .zip(&self.kinds)
            .map(|(kind, numbers)| {
                let name = format!("{kind:?}").to_lowercase();
                format!(r#""{name}":{}"#, object(&TRAITS, numbers))
            })
            .collect();
        format!(
            r#"{{"needs":{},"general":{},"kinds":{{{}}}}}"#,
            self.needs,
            object(&GENERAL, &self.general),
            kinds.join(",")
        )
    }
}

impl Default for Rules {
    /// What there was before there were others, which is the first set too.
    #[rustfmt::skip]
    fn default() -> Self {
        let kinds = KINDS.map(|kind| match kind {
            //              small  large start  room     come   eats stays speed numb lively hardy
            Weed       => [  70.0, 130.0, 12.0, 12.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Barnacle   => [   7.0,  15.0, 46.0, 60.0, 0.008,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Mussel     => [  24.0,  52.0, 28.0, 34.0, 0.012,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Anemone    => [  32.0,  62.0,  3.0,  4.0, 0.0004,  12.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Periwinkle => [  12.0,  24.0,  9.0, 18.0, 0.006,   10.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Urchin     => [  34.0,  58.0,  2.0,  3.0, 0.0015,  12.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Whelk      => [  20.0,  32.0,  2.0,  4.0, 0.003,    5.0, 16.0, 1.0, 0.0,  0.0, 1.0],
            Star       => [  75.0, 125.0,  1.0,  2.0, 0.002,    6.0, 16.0, 1.0, 2.0, 10.0, 0.3],
            Crab       => [  34.0,  58.0,  1.0,  3.0, 0.003,    3.5, 12.0, 1.0, 2.0, 10.0, 0.3],
            // The body. The shell is about as long again.
            Hermit     => [   9.5,  17.0,  3.0,  6.0, 0.005,    0.0,  2.5, 1.0, 2.0, 10.0, 0.3],
            Shrimp     => [  18.0,  32.0,  5.0, 11.0, 0.03,     0.0,  0.0, 1.0, 3.0, 10.0, 0.15],
            Fish       => [  48.0,  88.0,  1.0,  3.0, 0.004,    3.0,  5.0, 1.0, 3.0, 10.0, 0.15],
            Slug       => [  38.0,  60.0,  0.0,  0.0, 0.000_08, 8.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Shell      => [  14.0,  28.0,  3.0,  0.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Husk       => [  14.0,  28.0,  0.0,  0.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Limpet     => [  15.0,  28.0,  4.0,  6.0, 0.002,   18.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            Lumpfish   => [  16.0,  34.0,  0.0,  2.0, 0.002,    0.0,  7.0, 1.0, 0.0,  0.0, 1.0],
            ShoreCrab  => [  20.0,  34.0,  1.0,  3.0, 0.0025,   4.0, 12.0, 1.0, 2.0, 10.0, 0.3],
            Sandpiper  => [ 195.0, 215.0,  0.0,  0.0, 0.002,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0],
            // With the tail. This is the female, and the male is three quarters of it.
            Horseshoe  => [ 400.0, 460.0,  0.0,  0.0, 0.012,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0],
        });
        Self { needs: 1, general: [11.0, 12.0, 45.0], kinds }
    }
}

/// Every set there was, in the order of their times.
#[derive(Clone, Debug, Default)]
pub struct Rulebook {
    first: Rules,
    others: Vec<(i64, Rules)>,
}

impl Rulebook {
    /// Adds the rules from a time in unix seconds on. False when they were known.
    pub fn put(&mut self, from: i64, rules: Rules) -> bool {
        match self.others.binary_search_by_key(&from, |(at, _)| *at) {
            Ok(i) if self.others[i].1 == rules => return false,
            Ok(i) => self.others[i].1 = rules,
            Err(i) => self.others.insert(i, (from, rules)),
        }
        true
    }

    /// The rules of a time. A set counts after its own minute, as a reading does.
    pub fn at(&self, unix: f64) -> &Rules {
        let known = self
            .others
            .partition_point(|(from, _)| (*from as f64) < unix);
        known
            .checked_sub(1)
            .map_or(&self.first, |i| &self.others[i].1)
    }
}
