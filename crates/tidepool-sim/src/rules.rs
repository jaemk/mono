//! The numbers the animals live by. They come with a time from which they count,
//! as the readings do: other numbers change what happens from then on, and leave
//! what has happened as it was.

use crate::animal::{KINDS, Kind};
use crate::place::{BAR_HARBOR, MONTEREY, OAHU, PORTHLEVEN, Place, QUONNIE};
use crate::simulation::{Logic, Simulation};
use Kind::*;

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
    /// The days a full stomach lasts, 0 for those that need none.
    Eats,
    /// The days it stays before it leaves, on average. It waits for the tide, and for water that is
    /// not too cold for it. 0 for those that stay for good, or that have another way to know. In the
    /// first two simulations most stay for far longer, see `Logic::stays_in_days`.
    Stays,
    /// How fast it is beside the others of its kind elsewhere, 1 for as fast.
    Speed,
    /// The water, in degrees, at which the fewest and the most of them are about in
    /// the shallows, and the share that is when it is colder. Where the others are is in
    /// `world::winter`.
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
    /// Below this many degrees sea slugs come to the pond, and lumpfish and roses leave.
    Cold,
    /// From this many degrees horseshoe crabs lay eggs.
    Courting,
    /// What makes the waves as high as they get in a pool: wind in km/h, or on an
    /// open coast the waves of the sea in decimeters.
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

/// How long the kinds stay since that is in days. The others have it from `Rules::first`.
const STAYS: [(Kind, f64); 11] = [
    (Whelk, 40.0),
    (Drupe, 40.0),
    (Dogwhelk, 40.0),
    (Crab, 60.0),
    (ShoreCrab, 50.0),
    (Striped, 50.0),
    (Aama, 50.0),
    (Hermit, 60.0),
    (Lobster, 20.0),
    (Blenny, 40.0),
    (Tang, 25.0),
];

/// `Numb`, `Lively`, and `Hardy` of some kinds since those that are not about go somewhere for the
/// winter. The others have them from `Rules::first`.
static WINTERS: [(&Place, Kind, [f64; 3]); 8] = [
    // It digs in.
    (&QUONNIE, Whelk, [4.0, 10.0, 0.0]),
    (&QUONNIE, Hermit, [4.0, 10.0, 0.1]),
    (&QUONNIE, ShoreCrab, [4.0, 10.0, 0.0]),
    // Most stay.
    (&QUONNIE, Shrimp, [3.0, 10.0, 0.6]),
    // Near the bottom.
    (&QUONNIE, Fish, [3.0, 10.0, 0.6]),
    // In crevices.
    (&BAR_HARBOR, Dogwhelk, [3.0, 8.0, 0.1]),
    // Gone from December to April.
    (&BAR_HARBOR, Lobster, [5.0, 10.0, 0.0]),
    (&BAR_HARBOR, Gunnel, [6.0, 10.0, 0.0]),
];

/// From how many degrees horseshoe crabs lay eggs since the water of the pond is measured where it is
/// as shallow. The open sea was at 12 by then.
const COURTING: f64 = 13.0;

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

    /// Those of a place's kinds: `{"needs":1,"general":{"cold":11,...},"kinds":{"weed":{"small":70,...},...}}`
    pub fn json(&self, place: &Place) -> String {
        let object = |names: &[&str], values: &[f64]| {
            let pairs: Vec<String> = names
                .iter()
                .zip(values)
                .map(|(name, value)| format!(r#""{name}":{value}"#))
                .collect();
            format!("{{{}}}", pairs.join(","))
        };
        let kinds: Vec<String> = place
            .kinds
            .iter()
            .map(|kind| {
                let name = kind.key();
                let numbers = &self.kinds[*kind as usize];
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

impl Rules {
    /// What counts in a place by a simulation as long as there are no others.
    pub fn built_in(place: &Place, simulation: Simulation) -> Self {
        let mut rules = Self::first(place);
        if simulation.logic().stays_in_days {
            rules.needs = simulation.logic().needs;
            for (kind, days) in STAYS {
                if place.has(kind) {
                    rules.kinds[kind as usize][Trait::Stays as usize] = days;
                }
            }
        }
        if simulation.logic().winters {
            for (_, kind, numbers) in WINTERS.iter().filter(|(at, ..)| at.key == place.key) {
                let numb = Trait::Numb as usize;
                rules.kinds[*kind as usize][numb..numb + 3].copy_from_slice(numbers);
            }
            if place.has(Horseshoe) {
                rules.general[General::Courting as usize] = COURTING;
            }
        }
        rules
    }

    /// Those of the first two simulations.
    #[rustfmt::skip]
    pub fn first(place: &Place) -> Self {
        let mut rules = Self::default();
        let (general, kinds): (_, &[(Kind, [f64; TRAITS.len()])]) = if std::ptr::eq(place, &MONTEREY) {
            ([14.0, 0.0, 45.0], &[
            //               small  large  start  room     come   eats stays speed numb lively hardy
            (Weed,          [  60.0, 105.0,  5.0,  5.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Mussel,        [  40.0,  85.0, 26.0, 32.0, 0.012,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Urchin,        [  38.0,  62.0,  5.0,  8.0, 0.002,   12.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Hermit,        [   9.5,  17.0,  5.0,  8.0, 0.006,    0.0,  3.0, 1.0, 0.0,  0.0, 1.0]),
            (Limpet,        [  15.0,  30.0,  5.0,  8.0, 0.002,   18.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Shrimp,        [  18.0,  32.0,  8.0, 13.0, 0.07,     0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Shell,         [  15.0,  27.0,  4.0,  0.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Grass,         [ 150.0, 250.0,  5.0,  5.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Green,         [  70.0, 130.0,  3.0,  4.0, 0.000_2, 14.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Cluster,       [  16.0,  30.0, 16.0, 24.0, 0.003,   12.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Turban,        [  15.0,  27.0, 12.0, 18.0, 0.006,   10.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Ochre,         [ 130.0, 210.0,  1.0,  3.0, 0.002,    7.0, 14.0, 1.0, 0.0,  0.0, 1.0]),
            (Striped,       [  26.0,  44.0,  3.0,  5.0, 0.004,    4.0, 10.0, 1.0, 0.0,  0.0, 1.0]),
            (Sculpin,       [  35.0,  75.0,  3.0,  5.0, 0.005,    3.0, 12.0, 1.0, 0.0,  0.0, 1.0]),
            (Opal,          [  25.0,  45.0,  1.0,  2.0, 0.001_2,  3.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            // Only when the water is warm.
            (Rose,          [  15.0,  27.0,  2.0,  4.0, 0.000_8,  0.0, 10.0, 1.0, 0.0,  0.0, 1.0]),
            (Chiton,        [  20.0,  38.0,  2.0,  4.0, 0.001_5, 16.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            // From the tip of one arm to that of another. It comes at night.
            (Octopus,       [ 170.0, 240.0,  0.0,  1.0, 0.000_3,  3.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Oystercatcher, [ 400.0, 440.0,  0.0,  0.0, 0.002_5,  0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            ])
        } else if std::ptr::eq(place, &OAHU) {
            // Nobody there minds the coolest water there is.
            ([20.0, 0.0, 50.0], &[
            //               small  large  start  room     come   eats stays speed numb lively hardy
            (Limu,          [  90.0, 170.0,  6.0,  6.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Coral,         [  70.0, 150.0,  4.0,  4.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Nerite,        [   8.0,  17.0, 20.0, 28.0, 0.008,   10.0,  0.0, 0.8, 0.0,  0.0, 1.0]),
            (Opihi,         [  22.0,  46.0,  6.0,  8.0, 0.002,   18.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Borer,         [  26.0,  46.0, 10.0, 13.0, 0.002,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Helmet,        [  30.0,  55.0,  4.0,  6.0, 0.001_5, 18.0,  0.0, 0.7, 0.0,  0.0, 1.0]),
            (Cowrie,        [  22.0,  36.0,  2.0,  4.0, 0.001_5, 14.0,  0.0, 1.6, 0.0,  0.0, 1.0]),
            (Drupe,         [  15.0,  27.0,  2.0,  3.0, 0.002,   13.0, 16.0, 1.6, 0.0,  0.0, 1.0]),
            (Aama,          [  34.0,  62.0,  3.0,  5.0, 0.004,    6.0, 12.0, 1.2, 0.0,  0.0, 1.0]),
            (Blenny,        [  50.0, 105.0,  3.0,  5.0, 0.005,    3.0, 12.0, 1.0, 0.0,  0.0, 1.0]),
            (Tang,          [  38.0,  72.0,  5.0,  7.0, 0.012,    2.0,  8.0, 1.0, 0.0,  0.0, 1.0]),
            (Brittle,       [  60.0, 110.0,  4.0,  5.0, 0.002,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Cucumber,      [ 110.0, 200.0,  2.0,  2.0, 0.001,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            // It comes at night, and stays for a few.
            (Moray,         [ 260.0, 420.0,  0.0,  1.0, 0.000_3,  6.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Turnstone,     [ 210.0, 240.0,  0.0,  0.0, 0.001_2,  0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Hermit,        [   7.5,  14.0,  6.0,  9.0, 0.006,    0.0,  3.0, 1.0, 0.0,  0.0, 1.0]),
            (Shrimp,        [  18.0,  34.0,  8.0, 13.0, 0.07,     0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Shell,         [  11.0,  24.0,  4.0,  0.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            ])
        } else if std::ptr::eq(place, &BAR_HARBOR) {
            // What is not here is as in the pond.
            ([9.0, 0.0, 40.0], &[
            //               small  large  start  room     come   eats stays speed numb lively hardy
            (Weed,          [  80.0, 150.0,  8.0,  8.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Star,          [  90.0, 150.0,  1.0,  2.0, 0.002,    6.0, 16.0, 1.0, 2.0,  9.0, 0.3]),
            (Crab,          [  34.0,  60.0,  2.0,  3.0, 0.003,    3.5, 12.0, 1.0, 2.0,  9.0, 0.3]),
            (Hermit,        [   9.5,  17.0,  4.0,  7.0, 0.005,    0.0,  2.5, 1.0, 2.0,  9.0, 0.3]),
            (Shrimp,        [  18.0,  32.0,  7.0, 12.0, 0.05,     0.0,  0.0, 1.0, 2.0,  9.0, 0.25]),
            (Shell,         [  14.0,  28.0,  4.0,  0.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Limpet,        [  15.0,  30.0,  5.0,  7.0, 0.002,   18.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Moss,          [  45.0,  80.0,  9.0,  9.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Kelp,          [ 170.0, 280.0,  3.0,  3.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Crumb,         [  60.0, 120.0,  4.0,  4.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Dahlia,        [  60.0, 105.0,  2.0,  3.0, 0.000_3, 14.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Smooth,        [   7.5,  13.0, 10.0, 14.0, 0.008,   10.0,  0.0, 0.8, 0.0,  0.0, 1.0]),
            (Dogwhelk,      [  18.0,  32.0,  5.0,  8.0, 0.003,    6.0, 20.0, 1.0, 0.0,  0.0, 1.0]),
            (GreenUrchin,   [  28.0,  55.0,  5.0,  7.0, 0.003,   12.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (BloodStar,     [  35.0,  65.0,  1.0,  2.0, 0.001_5,  0.0, 20.0, 1.0, 0.0,  0.0, 1.0]),
            // A young one, without the feelers. It comes at night.
            (Lobster,       [  80.0, 125.0,  0.0,  1.0, 0.0015,   3.0,  6.0, 1.0, 3.0, 10.0, 0.1]),
            (Gunnel,        [  80.0, 150.0,  2.0,  4.0, 0.004,    3.0, 12.0, 1.0, 1.0,  8.0, 0.2]),
            ])
        } else if std::ptr::eq(place, &PORTHLEVEN) {
            // The sea there is at 9 to 18 degrees through the year, so there are no numbers for
            // the winter. What is not here is as in the pond, and `stays` is in days. The pool is
            // about a square meter, so `start` can be held against counts of that.
            ([0.0, 0.0, 50.0], &[
            //               small  large  start  room     come   eats stays speed numb lively hardy
            (Coralweed,     [  50.0, 110.0, 20.0, 20.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Fork,          [ 100.0, 200.0,  6.0,  6.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Beadlet,       [  14.0,  45.0,  5.0,  8.0, 0.001,   12.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Snakelocks,    [  70.0, 160.0,  3.0,  5.0, 0.000_5, 14.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Topshell,      [  12.0,  22.0,  7.0,  9.0, 0.006,   10.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            // It grazes slowly, and is out of sight by day.
            (Cushion,       [  18.0,  45.0,  2.0,  4.0, 0.002,    8.0,  0.0, 0.6, 0.0,  0.0, 1.0]),
            // Young ones. Those that are larger live in crevices farther down the shore.
            (Shanny,        [  40.0,  90.0,  2.0,  5.0, 0.005,    3.0, 45.0, 1.0, 0.0,  0.0, 1.0]),
            (Goby,          [  40.0,  90.0,  1.0,  2.0, 0.003,    3.0, 90.0, 0.7, 0.0,  0.0, 1.0]),
            // Most live farther down, so one comes in about three months.
            (Sucker,        [  35.0,  65.0,  0.0,  1.0, 0.000_015, 0.0, 20.0, 1.0, 0.0, 0.0, 1.0]),
            (Limpet,        [  18.0,  42.0,  7.0,  9.0, 0.002,   18.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            // Smaller kinds than in the pond.
            (Barnacle,      [   5.0,  11.0, 60.0, 80.0, 0.02,     0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Mussel,        [  24.0,  52.0,  6.0,  9.0, 0.012,    0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Dogwhelk,      [  18.0,  32.0,  2.0,  3.0, 0.003,   10.0, 40.0, 1.0, 0.0,  0.0, 1.0]),
            (Crab,          [  15.0,  50.0,  1.0,  2.0, 0.003,    3.5, 60.0, 1.0, 0.0,  0.0, 1.0]),
            (Hermit,        [   9.5,  17.0,  4.0,  7.0, 0.005,    0.0, 60.0, 1.0, 0.0,  0.0, 1.0]),
            (Shrimp,        [  20.0,  50.0,  7.0, 12.0, 0.03,     0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Shell,         [  14.0,  28.0,  3.0,  0.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Crumb,         [  60.0, 120.0,  3.0,  3.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Kelp,          [ 170.0, 280.0,  2.0,  2.0, 0.0,      0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            (Turnstone,     [ 210.0, 240.0,  0.0,  0.0, 0.001_2,  0.0,  0.0, 1.0, 0.0,  0.0, 1.0]),
            ])
        } else {
            return rules;
        };
        rules.needs = place.needs;
        rules.general = general;
        for (kind, numbers) in kinds {
            rules.kinds[*kind as usize] = *numbers;
        }
        rules
    }
}

impl Default for Rules {
    /// Those of the pond, which are the first set in its database too.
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
            // Not in the pond.
            _ => [0.0; TRAITS.len()],
        });
        Self { needs: QUONNIE.needs, general: [11.0, 12.0, 45.0], kinds }
    }
}

/// Every set there was, in the order of their times.
#[derive(Clone, Debug)]
pub struct Rulebook {
    /// In the order of `Logic::first_numbers`.
    built_in: Vec<Rules>,
    others: Vec<(i64, Rules)>,
}

impl Rulebook {
    pub fn new(place: &Place) -> Self {
        let mut built_in = Vec::new();
        for simulation in Simulation::all() {
            if simulation.logic().first_numbers == built_in.len() {
                built_in.push(Rules::built_in(place, simulation));
            }
        }
        Self {
            built_in,
            others: Vec::new(),
        }
    }

    /// Adds the rules from a time in unix seconds on. False when they were known.
    pub fn put(&mut self, from: i64, rules: Rules) -> bool {
        match self.others.binary_search_by_key(&from, |(at, _)| *at) {
            Ok(i) if self.others[i].1 == rules => return false,
            Ok(i) => self.others[i].1 = rules,
            Err(i) => self.others.insert(i, (from, rules)),
        }
        true
    }

    /// The rules of a time. A set counts after its own minute, as a reading does. Before there is
    /// one, those of the simulation count.
    pub fn at(&self, logic: &Logic, unix: f64) -> &Rules {
        let known = self
            .others
            .partition_point(|(from, _)| (*from as f64) < unix);
        match known.checked_sub(1) {
            Some(i) => &self.others[i].1,
            None => &self.built_in[logic.first_numbers],
        }
    }
}
