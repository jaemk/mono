//! The pool of a place in a chapter, worked out minute by minute from the checkpoint before it.

use crate::chapter::Chapter;
use crate::checkpoint::{Checkpoint, Start, moon_seed, rocks};
use crate::log::{Event, What};
use crate::math::V2;
use crate::place::Place;
use crate::readings::Reading;
use crate::rock::{HEIGHT, Rock, WIDTH};
use crate::rules::Rules;
use crate::simulation::{Logic, Simulation};
use crate::surroundings::Surroundings;
use crate::tide::Tide;
use crate::world::World;

/// A copy of the world is kept for every this many minutes, to go back to.
const KEEP_EVERY: i64 = 360;

pub struct Pool {
    pub place: &'static Place,
    pub chapter: Chapter,
    around: Surroundings,
    /// In the order of their times. The first is what the pool was worked out from.
    checkpoints: Vec<Checkpoint>,
    /// The world at some minute, and what it was a minute before.
    pub world: World,
    pub before: World,
    /// What happened in the chapter.
    pub log: Vec<Event>,
    /// From the first checkpoint on.
    kept: Vec<World>,
}

impl Pool {
    /// The pool there is at a time when nothing is known of any checkpoint, at the start of its
    /// chapter.
    pub fn at(place: &'static Place, unix: i64) -> Self {
        let chapter = Chapter::at(place, unix);
        Self::new(
            place,
            chapter,
            rocks(place),
            Checkpoint::first(place, &chapter),
        )
    }

    /// The pool there is at a time when it is known that no checkpoint has a state yet, worked out
    /// from the first chapter on.
    pub fn from_the_first(place: &'static Place, unix: i64) -> Self {
        let first = Checkpoint::first(place, &Chapter::first(place));
        Self::new(place, Chapter::at(place, unix), rocks(place), first)
    }

    /// The pool of a chapter from a checkpoint that is not after its start. None for one without a
    /// state to start from.
    pub fn from(place: &'static Place, chapter: Chapter, first: Checkpoint) -> Option<Self> {
        let starts = !matches!(first.start, Start::Carried(None)) && first.at <= chapter.start;
        starts.then(|| Self::new(place, chapter, rocks(place), first))
    }

    /// A pool with rocks and animals of its own at the start of the chapter that a time is in, as
    /// every new moon made one until pools went on.
    pub fn made(place: &'static Place, unix: i64, simulation: Simulation) -> Self {
        let chapter = Chapter::at(place, unix);
        Self::new(
            place,
            chapter,
            moon_seed(place, chapter.moon),
            Checkpoint::made(place, &chapter, simulation),
        )
    }

    fn new(place: &'static Place, chapter: Chapter, rocks: u64, first: Checkpoint) -> Self {
        let around = Surroundings::new(place, rocks, first.at, &chapter);
        let world = begin(&around, &first).expect("a first checkpoint has a state");
        let mut pool = Self {
            place,
            chapter,
            around,
            checkpoints: vec![first],
            before: world.clone(),
            kept: vec![world.clone()],
            world,
            log: Vec::new(),
        };
        pool.note_beginning(0);
        pool
    }

    /// The unix minute that the pool is at.
    pub fn minute(&self) -> i64 {
        self.world.unix_minute()
    }

    /// Where the pool was worked out from, a unix minute.
    fn first(&self) -> i64 {
        self.checkpoints[0].at
    }

    /// Takes in what was measured. Goes back to before it when the pool is past
    /// that already, so `go` has to follow. True when it did.
    pub fn read(&mut self, reading: Reading) -> bool {
        self.around.readings.put(reading) && self.forget(reading.from.div_euclid(60) + 1)
    }

    /// Takes in the rules from a time in unix seconds on, as `read` does.
    pub fn rule(&mut self, from: i64, rules: Rules) -> bool {
        if !self.around.rules.put(from, rules) {
            return false;
        }
        if from >= self.first() * 60 {
            return self.forget(from.div_euclid(60) + 1);
        }
        // Those that were there from the start may be others.
        let started = self.minute() > self.first();
        self.world = begin(&self.around, &self.checkpoints[0]).expect("it did before");
        self.kept = vec![self.world.clone()];
        self.go_back(self.first());
        started
    }

    /// Takes in a later checkpoint, as `read` does. One that is known, or that is not after the first,
    /// changes nothing.
    pub fn plan(&mut self, checkpoint: Checkpoint) -> bool {
        let at = checkpoint.at;
        let carried = matches!(checkpoint.start, Start::Carried(_));
        match self.checkpoints.binary_search_by_key(&at, |c| c.at) {
            Err(i) if i > 0 => self.checkpoints.insert(i, checkpoint),
            _ => return false,
        }
        self.forget(at + i64::from(carried))
    }

    /// Forgets how the pool was from a unix minute on. False when it is not there yet.
    fn forget(&mut self, from: i64) -> bool {
        // The first state is never forgotten.
        let from = from.max(self.first() + 1);
        if from > self.minute() {
            return false;
        }
        // `before` has to be right too in the last minute that stays.
        let good = self.kept_at(from - 2);
        self.kept.truncate(good + 1);
        self.go_back(from - 2);
        true
    }

    /// The latest kept copy that is not after a unix minute.
    fn kept_at(&self, minute: i64) -> usize {
        ((minute - self.first()).max(0) / KEEP_EVERY) as usize
    }

    /// To that copy.
    fn go_back(&mut self, minute: i64) {
        self.world.clone_from(&self.kept[self.kept_at(minute)]);
        self.before.clone_from(&self.world);
        let now = self.minute();
        self.log.retain(|event| event.minute <= now);
        if now == self.first() {
            self.log.clear();
            self.note_beginning(0);
        }
    }

    /// A pool that begins in the chapter is the first thing that happens in it, also when its first
    /// state was saved.
    fn note_beginning(&mut self, checkpoint: usize) {
        let Checkpoint { at, start, .. } = &self.checkpoints[checkpoint];
        let begins =
            matches!(start, Start::Fresh { .. }) || *at == Chapter::first(self.place).start;
        if begins && *at >= self.chapter.start {
            self.log.push(Event {
                minute: *at,
                what: What::Began,
                who: None,
                other: None,
                at: V2::new(WIDTH / 2.0, HEIGHT / 2.0),
            });
        }
    }

    /// What a unix minute is worked out by.
    fn logic(&self, minute: i64) -> &'static Logic {
        let next = self.checkpoints.partition_point(|c| c.at < minute);
        self.checkpoints[next.max(1) - 1].simulation.logic()
    }

    fn logic_at(&self, unix: f64) -> &'static Logic {
        self.logic((unix / 60.0).ceil() as i64)
    }

    /// Works out the next minute. Nobody looks at what was before it unless it is the last one for now.
    fn step(&mut self, last: bool) {
        let minute = self.minute() + 1;
        let weather = self
            .around
            .weather(self.logic(minute), self.world.seed, minute);
        if last {
            self.before.clone_from(&self.world);
        }
        let known = self.log.len();
        self.world.step(&weather, &mut self.log);
        if minute > self.chapter.start {
            for event in &mut self.log[known..] {
                event.minute = minute;
            }
        } else {
            self.log.truncate(known);
        }
        if let Ok(i) = self.checkpoints.binary_search_by_key(&minute, |c| c.at)
            && !matches!(self.checkpoints[i].start, Start::Carried(_))
            && let Some(world) = begin(&self.around, &self.checkpoints[i])
        {
            self.before.clone_from(&world);
            self.world = world;
            self.note_beginning(i);
        }
        if minute == self.first() + self.kept.len() as i64 * KEEP_EVERY {
            self.kept.push(self.world.clone());
        }
    }

    /// Goes to a minute of the chapter, back or forth, in at most `steps` steps. Returns the minute it
    /// got to, less than 0 on the way from an earlier checkpoint.
    pub fn go(&mut self, minute: u32, steps: u32) -> i64 {
        let goal = self.chapter.start + i64::from(minute.min(self.chapter.minutes()));
        if goal < self.minute() {
            // One earlier, so that `before` is right too.
            self.go_back(goal - 1);
        }
        for left in (0..steps).rev() {
            if self.minute() >= goal {
                break;
            }
            self.step(left == 0 || self.minute() + 1 >= goal);
        }
        self.minute() - self.chapter.start
    }

    pub fn rock(&self) -> &Rock {
        &self.around.rock
    }

    pub fn tide(&self, unix: f64) -> &Tide {
        self.around.tide(unix)
    }

    /// Millimeters of water above the rim at a time in unix seconds.
    pub fn level(&self, unix: f64) -> f64 {
        self.sea(unix).max(0.0)
    }

    /// The same, and less than 0 when the sea is below the rim.
    pub fn sea(&self, unix: f64) -> f64 {
        self.around.sea(self.logic_at(unix), unix)
    }

    /// How rough the water is, from 0 to 1.
    pub fn swell(&self, unix: f64) -> f32 {
        self.around
            .swell(self.logic_at(unix), self.world.seed, unix)
    }

    /// How much of the sky is covered, from 0 to 1.
    pub fn cloud(&self, unix: f64) -> f64 {
        self.around.cloud(self.logic_at(unix), unix)
    }
}

/// The state that a checkpoint brings with it. None when that is what the pool was.
fn begin(around: &Surroundings, checkpoint: &Checkpoint) -> Option<World> {
    let Checkpoint {
        at,
        simulation,
        start,
    } = checkpoint;
    match start {
        Start::Carried(state) => state.clone().map(|world| world.resumed(*at)),
        Start::Given(state) => Some(state.clone().resumed(*at)),
        Start::Fresh { seed, id } => {
            let weather = around.weather(simulation.logic(), *seed, *at);
            Some(World::new(*seed, *at, *id, &weather))
        }
    }
}
