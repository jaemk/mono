//! Where a pool goes on from, and by which simulation.

use crate::chapter::{Chapter, FIRST_MOON};
use crate::math::hash;
use crate::place::Place;
use crate::simulation::Simulation;
use crate::world::World;

/// 1 December 2026 in unix minutes, before any pool.
const LONG_AGO: i64 = 1_796_083_200 / 60;

#[derive(Clone)]
pub struct Checkpoint {
    /// Unix minutes. The simulation counts from the minute after it.
    pub at: i64,
    pub simulation: Simulation,
    pub start: Start,
}

#[derive(Clone)]
pub enum Start {
    /// The pool as it was, with its state when that was worked out before.
    Carried(Option<World>),
    /// A state of another time, or one that was edited. It goes on as if no time had passed.
    Given(World),
    /// Another pool on the same rocks, with its seed and the id of its first animal.
    Fresh { seed: u64, id: u32 },
}

/// An id that no animal had before a minute: there never are as many as minutes.
fn unused_id(minute: i64) -> u32 {
    (minute - LONG_AGO).max(1) as u32
}

impl Checkpoint {
    pub fn carried(at: i64, simulation: Simulation, state: Option<World>) -> Self {
        Self {
            at,
            simulation,
            start: Start::Carried(state),
        }
    }

    pub fn given(at: i64, simulation: Simulation, mut state: World) -> Self {
        state.skip_ids(unused_id(at));
        Self {
            at,
            simulation,
            start: Start::Given(state),
        }
    }

    pub fn fresh(place: &Place, at: i64, simulation: Simulation) -> Self {
        let start = Start::Fresh {
            seed: hash(place.seed, at as u64, 1),
            id: unused_id(at),
        };
        Self {
            at,
            simulation,
            start,
        }
    }

    /// Where a pool starts that nothing is known of: with the first chapter of all as it was, or
    /// else as a fresh one at the start of the chapter.
    pub fn first(place: &Place, chapter: &Chapter) -> Self {
        if chapter.moon == FIRST_MOON {
            Self::made(place, chapter, Simulation::FIRST)
        } else {
            Self::fresh(place, chapter.start, Simulation::LATEST)
        }
    }

    /// As each new moon made one until pools went on.
    pub(crate) fn made(place: &Place, chapter: &Chapter, simulation: Simulation) -> Self {
        let start = Start::Fresh {
            seed: moon_seed(place, chapter.moon),
            id: 1,
        };
        Self {
            at: chapter.start,
            simulation,
            start,
        }
    }
}

pub(crate) fn moon_seed(place: &Place, moon: i64) -> u64 {
    hash(place.seed, moon as u64, 0)
}

/// The rocks are those of the first chapter.
pub(crate) fn rocks(place: &Place) -> u64 {
    moon_seed(place, FIRST_MOON)
}
