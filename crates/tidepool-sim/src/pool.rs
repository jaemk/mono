//! One pool, from the new moon it began with to the next.

use crate::animal::Kind;
use crate::log::{Event, What};
use crate::math::{V2, hash, noise};
use crate::place::Place;
use crate::readings::{Reading, Readings};
use crate::rock::{HEIGHT, Rock, WIDTH};
use crate::rules::{General, Rulebook, Rules};
use crate::sky;
use crate::tide::Tide;
use crate::world::{Weather, World};

/// The new moon of 9 December 2026 made the first pools.
const FIRST_MOON: i64 = 333;
/// A copy of the world is kept for every this many minutes, to go back to.
const KEEP_EVERY: u32 = 360;

pub struct Pool {
    pub place: &'static Place,
    /// Counted from the first pool, which is number 1.
    pub number: i64,
    /// Unix minutes.
    pub start: i64,
    pub end: i64,
    pub seed: u64,
    pub rock: Rock,
    pub tide: Tide,
    readings: Readings,
    rules: Rulebook,
    /// The world at some minute, and what it was a minute before.
    pub world: World,
    pub before: World,
    pub log: Vec<Event>,
    kept: Vec<World>,
}

/// The first high water after a new moon, which washes the pool.
fn wash(place: &Place, moon: i64) -> i64 {
    let new = sky::new_moon(moon);
    (Tide::around(place, new).next(new, true) / 60.0) as i64
}

impl Pool {
    /// The pool there is at a time, in its first minute.
    pub fn at(place: &'static Place, unix: i64) -> Self {
        let mut moon = sky::moon_before(unix as f64);
        if wash(place, moon) * 60 > unix {
            moon -= 1;
        }
        Self::of(place, moon)
    }

    fn of(place: &'static Place, moon: i64) -> Self {
        let (start, end) = (wash(place, moon), wash(place, moon + 1));
        let seed = hash(place.seed, moon as u64, 0);
        let rock = Rock::new(place.ground, seed);
        let tide = Tide::around(place, ((start + end) * 30) as f64);
        let readings = Readings::default();
        let rules = Rulebook::new(place);
        let world = World::new(
            seed,
            &weather(place, &rock, &tide, &readings, &rules, seed, start),
        );
        Self {
            place,
            number: moon - FIRST_MOON + 1,
            start,
            end,
            seed,
            rock,
            tide,
            readings,
            rules,
            before: world.clone(),
            kept: vec![world.clone()],
            world,
            log: vec![Event {
                minute: 0,
                what: What::Began,
                who: None,
                other: None,
                at: V2::new(WIDTH / 2.0, HEIGHT / 2.0),
            }],
        }
    }

    pub fn minutes(&self) -> u32 {
        (self.end - self.start) as u32
    }

    /// The minute of a time, no earlier than the first and no later than the last.
    pub fn minute_of(&self, unix: i64) -> u32 {
        (unix.div_euclid(60) - self.start).clamp(0, self.end - self.start) as u32
    }

    /// Takes in what was measured. Goes back to before it when the pool is past
    /// that already, so `go` has to follow. True when it did.
    pub fn read(&mut self, reading: Reading) -> bool {
        if !self.readings.put(reading) {
            return false;
        }
        self.go_before(reading.from)
    }

    /// Takes in the rules from a time in unix seconds on, as `read` does.
    pub fn rule(&mut self, from: i64, rules: Rules) -> bool {
        if !self.rules.put(from, rules) {
            return false;
        }
        if from >= self.start * 60 {
            return self.go_before(from);
        }
        // Those that were there from the start may be others.
        let started = self.world.minute > 0;
        self.world = World::new(self.seed, &self.weather(self.start));
        self.kept = vec![self.world.clone()];
        self.go_back(0);
        started
    }

    /// Forgets what came after a time in unix seconds. False when it is not
    /// there yet.
    fn go_before(&mut self, unix: i64) -> bool {
        let from = (unix.div_euclid(60) - self.start).max(0);
        if from >= i64::from(self.world.minute) {
            return false;
        }
        // One earlier, as in `go`.
        let good = (from - 1).max(0) as u32 / KEEP_EVERY;
        self.kept.truncate(good as usize + 1);
        self.go_back(good);
        true
    }

    fn weather(&self, minute: i64) -> Weather<'_> {
        weather(
            self.place,
            &self.rock,
            &self.tide,
            &self.readings,
            &self.rules,
            self.seed,
            minute,
        )
    }

    /// To a kept copy of the world.
    fn go_back(&mut self, kept: u32) {
        self.world.clone_from(&self.kept[kept as usize]);
        self.before.clone_from(&self.world);
        let now = self.world.minute;
        self.log.retain(|event| event.minute <= now);
    }

    fn step(&mut self) {
        let minute = self.start + i64::from(self.world.minute) + 1;
        let weather = weather(
            self.place,
            &self.rock,
            &self.tide,
            &self.readings,
            &self.rules,
            self.seed,
            minute,
        );
        self.before.clone_from(&self.world);
        self.world.step(&weather, &mut self.log);
        let kept = self.kept.len() as u32;
        if self.world.minute == kept * KEEP_EVERY {
            self.kept.push(self.world.clone());
        }
    }

    /// Goes to a minute of the pool, back or forth, in at most `steps` steps.
    /// Returns the minute it got to.
    pub fn go(&mut self, minute: u32, steps: u32) -> u32 {
        let minute = minute.min(self.minutes());
        if minute < self.world.minute {
            // One earlier, so that `before` is right too.
            self.go_back(minute.saturating_sub(1) / KEEP_EVERY);
        }
        for _ in 0..steps {
            if self.world.minute >= minute {
                break;
            }
            self.step();
        }
        self.world.minute
    }

    /// Millimeters of water above the rim at a time in unix seconds.
    pub fn level(&self, unix: f64) -> f64 {
        self.sea(unix).max(0.0)
    }

    /// The same, and less than 0 when the sea is below the rim.
    pub fn sea(&self, unix: f64) -> f64 {
        sea(self.place, &self.tide, &self.readings, unix)
    }

    pub fn swell(&self, unix: f64) -> f32 {
        swell(
            self.place,
            &self.readings,
            self.rules.at(unix),
            self.seed,
            unix,
        )
    }

    /// How much of the sky is covered, from 0 to 1.
    pub fn cloud(&self, unix: f64) -> f64 {
        self.readings.cloud(unix)
    }
}

/// The predicted tide, and how far the wind and the air pressure push the sea
/// above or below it. That takes hours, so a pond follows the sea in it.
fn sea(place: &Place, tide: &Tide, readings: &Readings, unix: f64) -> f64 {
    (tide.at(unix) - place.rim + readings.surge(unix)) * 1000.0
}

/// How rough the water is, from 0 to 1. A barrier beach keeps the swell of the sea out
/// of the pond, so there it is the wind that makes the waves.
fn swell(place: &Place, readings: &Readings, rules: &Rules, seed: u64, unix: f64) -> f32 {
    let storm = rules.all(General::Storm);
    let made_up = made_up_swell(seed, unix);
    let before = f64::from(made_up) * storm;
    let measured = if place.open {
        readings.waves(unix, before)
    } else {
        readings.wind(unix, before)
    };
    measured.map_or(made_up, |force| (force / storm).clamp(0.0, 1.0) as f32)
}

/// For the time before the first reading.
fn made_up_swell(seed: u64, unix: f64) -> f32 {
    // Counted from a day in 2026, for the sake of f32.
    let hours = ((unix - 1_790_000_000.0) / 3600.0) as f32;
    noise(seed ^ 31, hours / 20.0, 0.5)
}

fn weather<'a>(
    place: &'static Place,
    rock: &'a Rock,
    tide: &Tide,
    readings: &Readings,
    rules: &'a Rulebook,
    seed: u64,
    minute: i64,
) -> Weather<'a> {
    let unix = (minute * 60) as f64;
    let rules = rules.at(unix);
    let level = sea(place, tide, readings, unix);
    // The tide can be told a minute ahead, but not what will be measured then.
    let pushed = readings.surge(unix) - readings.surge(unix - 60.0);
    let water = readings.water(unix).map(|degrees| degrees as f32);
    // The day of the year, near enough to tell summer from winter.
    let day = (unix / 86_400.0) % 365.2425;
    let winter = !(120.0..304.0).contains(&day);
    let cold = place.is_cold(day);
    let lit = sky::moon_lit(unix);
    let sun = sky::sun_altitude(place, unix);
    // From April to June, soon after sunrise on the second and third day after a full moon.
    let spawning = place.has(Kind::Coral)
        && (95.0..165.0).contains(&day)
        && (17.0..23.0).contains(&sun)
        && sky::sun_altitude(place, unix + 60.0) > sun
        && {
            let moon = sky::moon_before(unix);
            let full = (sky::new_moon(moon) + sky::new_moon(moon + 1)) / 2.0;
            (1.0..3.0).contains(&((unix - full) / 86_400.0))
        };
    Weather {
        place,
        rock,
        rules,
        seed,
        level: level.max(0.0) as f32,
        ebbing: tide.at(unix + 60.0) - tide.at(unix) + pushed < 0.0,
        sun: sun as f32,
        swell: swell(place, readings, rules, seed, unix),
        cloud: readings.cloud(unix) as f32,
        water,
        winter,
        spawning,
        cold: water.map_or(cold, |degrees| {
            f64::from(degrees) < rules.all(General::Cold)
        }),
        courting: place.has(Kind::Horseshoe)
            && !(0.08..0.92).contains(&lit)
            && match water {
                // The sea has to be warm enough, and by then the pond is warmer.
                Some(degrees) => {
                    (120.0..222.0).contains(&day)
                        && f64::from(degrees) >= rules.all(General::Courting)
                }
                None => (120.0..192.0).contains(&day),
            },
    }
}
