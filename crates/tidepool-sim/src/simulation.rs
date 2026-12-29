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
pub const VERSION: u32 = 5;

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
}

static LOGIC: [Logic; 2] = [
    // From 9 December 2026, when each new moon began another pool.
    Logic {
        needs: 1,
        names_once: false,
        readings_last: f64::INFINITY,
        full_size: None,
        husks_stay_in: false,
    },
    // Since pools go on. With an end to how long readings count, a page needs only those from
    // shortly before the checkpoint it starts at.
    Logic {
        needs: 5,
        names_once: true,
        readings_last: 3.0 * DAY,
        full_size: Some((0.7, 1.1)),
        husks_stay_in: true,
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Simulation(u32);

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
