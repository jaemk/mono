//! Every way there was to work out a pool, by number. What happened by one of them has to come
//! out the same for good, so all of them stay.
//!
//! To change what the animals do:
//!
//! 1. Add a field to `Logic` that says what is different, with what it was in the rows that are there.
//! 2. Add a row for the next simulation, and raise `VERSION` for its `needs`.
//! 3. Ask `weather.logic` for the field where it counts. Nothing asks for the number.
//! 4. Add what it comes to in each place to `PINS` in `tests/simulations.rs`.
//! 5. Order a checkpoint for it on the server, see `spec/tidepool-checkpoints.md`.
//!
//! For something large, add a module beside the old one, and a field that chooses between them.

/// What this build can do. It goes up with every simulation, kind, or number that an older one
/// does not have. Checkpoints, rules, and readings that use one say so in `needs`.
pub const VERSION: u32 = 8;

const DAY: f64 = 86_400.0;

/// What differs between the simulations.
#[derive(Debug)]
pub struct Logic {
    /// The first `VERSION` that has it.
    pub needs: u32,
    /// Whether a name is given to one living animal at a time.
    pub(crate) names_once: bool,
    /// For how many seconds a value counts that was measured, when no newer one comes.
    pub(crate) readings_last: f64,
    /// Between which shares of the largest on arrival an animal is full grown, each at its own. None
    /// for all alike or without end, by kind, which goes well for a month.
    pub(crate) full_size: Option<(f32, f32)>,
    /// Whether the shell that a crab sheds stays in the pool, also one that was at its edge.
    pub(crate) husks_stay_in: bool,
    /// Whether nobody eats what another one is eating, or what is gone.
    pub(crate) eaten_once: bool,
    /// Whether a hermit crab looks again before it moves, as another one may have been faster.
    pub(crate) looks_again: bool,
    /// Whether a crab lets a smaller one be that runs already, or that something eats.
    pub(crate) lets_be: bool,
    /// Whether crabs, sculpins, and gunnels rest for a while after a meal.
    pub(crate) rests: bool,
    /// Whether an animal flees from the nearest hunter, or else from the one that came first.
    pub(crate) flees_nearest: bool,
    /// Whether the cold slows a lumpfish down that flees, as it does all others.
    pub(crate) slow_flight: bool,
    /// Whether a sea cucumber looks at each centimeter of its way before it goes, not at 7 spots.
    pub(crate) looks_ahead: bool,
    /// Whether `Trait::Stays` is in days. It was how often an animal could leave while it did
    /// certain things, so most stayed for far longer. The first numbers differ too.
    pub(crate) stays_in_days: bool,
    /// Whether those that mind the cold go out to deeper water in it, dig in, or gather in crevices,
    /// see `world::winter`, and whether lumpfish leave water that is too warm. Before, only fewer came.
    pub(crate) winters: bool,
    /// Which set of `Rules::built_in` counts as long as there are no others.
    pub(crate) first_numbers: usize,
}

static LOGIC: [Logic; 4] = [
    // From 9 December 2026, when each new moon began another pool.
    Logic {
        needs: 1,
        names_once: false,
        readings_last: f64::INFINITY,
        full_size: None,
        husks_stay_in: false,
        eaten_once: false,
        looks_again: false,
        lets_be: false,
        rests: false,
        flees_nearest: false,
        slow_flight: false,
        looks_ahead: false,
        stays_in_days: false,
        winters: false,
        first_numbers: 0,
    },
    // Since pools go on. With an end to how long readings count, a page needs only those from
    // shortly before the checkpoint it starts at.
    Logic {
        needs: 5,
        names_once: true,
        readings_last: 3.0 * DAY,
        full_size: Some((0.7, 1.1)),
        husks_stay_in: true,
        eaten_once: false,
        looks_again: false,
        lets_be: false,
        rests: false,
        flees_nearest: false,
        slow_flight: false,
        looks_ahead: false,
        stays_in_days: false,
        winters: false,
        first_numbers: 0,
    },
    // Since animals leave after as long as the rules say, and with some faults less.
    Logic {
        needs: 6,
        names_once: true,
        readings_last: 3.0 * DAY,
        full_size: Some((0.7, 1.1)),
        husks_stay_in: true,
        eaten_once: true,
        looks_again: true,
        lets_be: true,
        rests: true,
        flees_nearest: true,
        slow_flight: true,
        looks_ahead: true,
        stays_in_days: true,
        winters: false,
        first_numbers: 1,
    },
    // Since animals get ready for the winter.
    Logic {
        needs: 7,
        names_once: true,
        readings_last: 3.0 * DAY,
        full_size: Some((0.7, 1.1)),
        husks_stay_in: true,
        eaten_once: true,
        looks_again: true,
        lets_be: true,
        rests: true,
        flees_nearest: true,
        slow_flight: true,
        looks_ahead: true,
        stays_in_days: true,
        winters: true,
        first_numbers: 2,
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Simulation(pub(crate) u32);

impl Simulation {
    pub const FIRST: Self = Self(1);
    pub const LATEST: Self = Self(LOGIC.len() as u32);

    /// None for a number that this build does not know.
    pub fn numbered(number: u32) -> Option<Self> {
        (Self::FIRST.0..=Self::LATEST.0)
            .contains(&number)
            .then_some(Self(number))
    }

    pub fn all() -> impl Iterator<Item = Self> {
        (Self::FIRST.0..=Self::LATEST.0).map(Self)
    }

    pub fn number(self) -> u32 {
        self.0
    }

    pub fn logic(self) -> &'static Logic {
        &LOGIC[self.0 as usize - 1]
    }
}

/// How long before a checkpoint readings may still count after it, in seconds, for any simulation
/// that a checkpoint can start with.
pub const LOOK_BACK: i64 = 3 * 86_400;
