//! What is around the animals: the rock, the sea, the sky, and the rules.

use std::cell::RefCell;
use std::rc::Rc;

use crate::animal::Kind;
use crate::chapter::Chapter;
use crate::math::noise;
use crate::place::Place;
use crate::readings::Readings;
use crate::rock::Rock;
use crate::rules::{General, Rulebook, Rules};
use crate::simulation::Logic;
use crate::sky;
use crate::tide::Tide;
use crate::world::{Weather, most_film};

pub struct Surroundings {
    place: &'static Place,
    pub rock: Rock,
    /// Each with the last minute it counts for, in the order of their times.
    tides: Vec<(i64, Tide)>,
    pub(crate) readings: Readings,
    pub(crate) rules: Rulebook,
    /// The most algae that each cell can carry, by the seed of the world.
    most_film: RefCell<Vec<(u64, Rc<[u8]>)>>,
}

impl Surroundings {
    /// From a minute on to the end of a chapter.
    pub(crate) fn new(place: &'static Place, rocks: u64, from: i64, last: &Chapter) -> Self {
        let mut tides = Vec::new();
        // The first minute that is worked out is the one after.
        let mut chapter = Chapter::at(place, from * 60);
        while chapter.end < last.end {
            tides.push((chapter.end, chapter.tide(place)));
            chapter = chapter.next(place);
        }
        tides.push((last.end, last.tide(place)));
        Self {
            place,
            rock: Rock::new(place.ground, rocks),
            tides,
            readings: Readings::default(),
            rules: Rulebook::new(place),
            most_film: RefCell::default(),
        }
    }

    /// Worked out once for each seed, as it takes longer than all else about the algae.
    fn most_film(&self, seed: u64) -> Rc<[u8]> {
        let mut known = self.most_film.borrow_mut();
        if let Some((_, most)) = known.iter().find(|(of, _)| *of == seed) {
            return most.clone();
        }
        let cells = 0..self.rock.heights.len();
        let most: Rc<[u8]> = cells
            .map(|cell| most_film(seed, &self.rock, cell))
            .collect();
        known.push((seed, most.clone()));
        most
    }

    /// The tide of the chapter that a time in unix seconds is in.
    pub fn tide(&self, unix: f64) -> &Tide {
        let of = self
            .tides
            .partition_point(|(end, _)| ((end * 60) as f64) < unix);
        &self.tides[of.min(self.tides.len() - 1)].1
    }

    /// Millimeters of water above the rim, less than 0 when the sea is below it: the predicted tide,
    /// and how far the wind and the air pressure push the sea above or below it. That takes hours,
    /// so a pond follows the sea in it.
    pub fn sea(&self, logic: &Logic, unix: f64) -> f64 {
        let surge = self.readings.within(logic.readings_last).surge(unix);
        (self.tide(unix).at(unix) - self.place.rim + surge) * 1000.0
    }

    /// How rough the water is, from 0 to 1. A barrier beach keeps the swell of the sea out
    /// of the pond, so there it is the wind that makes the waves.
    pub fn swell(&self, logic: &Logic, seed: u64, unix: f64) -> f32 {
        let storm = self.rules.at(logic, unix).all(General::Storm);
        let made_up = made_up_swell(seed, unix);
        let before = f64::from(made_up) * storm;
        let readings = self.readings.within(logic.readings_last);
        let measured = if self.place.open {
            readings.waves(unix, before)
        } else {
            readings.wind(unix, before)
        };
        measured.map_or(made_up, |force| (force / storm).clamp(0.0, 1.0) as f32)
    }

    /// How much of the sky is covered, from 0 to 1.
    pub fn cloud(&self, logic: &Logic, unix: f64) -> f64 {
        self.readings.within(logic.readings_last).cloud(unix)
    }

    /// What it is like for the animals in a unix minute.
    pub(crate) fn weather(&self, logic: &'static Logic, seed: u64, minute: i64) -> Weather<'_> {
        let unix = (minute * 60) as f64;
        let (place, tide) = (self.place, self.tide(unix));
        let rules: &Rules = self.rules.at(logic, unix);
        let readings = self.readings.within(logic.readings_last);
        // The tide can be told a minute ahead, but not what will be measured then.
        let surge = readings.surge(unix);
        let pushed = surge - readings.surge(unix - 60.0);
        let now = tide.at(unix);
        let water = readings.water(unix).map(|degrees| degrees as f32);
        // The day of the year, near enough to tell summer from winter.
        let day = (unix / 86_400.0) % 365.2425;
        let winter = !(120.0..304.0).contains(&day);
        let cold = place.is_cold(day);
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
            rock: &self.rock,
            rules,
            logic,
            seed,
            most_film: self.most_film(seed),
            // As `sea` has it.
            level: ((now - place.rim + surge) * 1000.0).max(0.0) as f32,
            ebbing: tide.at(unix + 60.0) - now + pushed < 0.0,
            sun: sun as f32,
            swell: self.swell(logic, seed, unix),
            cloud: readings.cloud(unix) as f32,
            water,
            winter,
            // From February to May.
            spring: (31.0..151.0).contains(&day),
            spawning,
            cold: water.map_or(cold, |degrees| {
                f64::from(degrees) < rules.all(General::Cold)
            }),
            courting: place.has(Kind::Horseshoe)
                && !(0.08..0.92).contains(&sky::moon_lit(unix))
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
}

/// For the time before the first reading.
fn made_up_swell(seed: u64, unix: f64) -> f32 {
    // Counted from a day in 2026, for the sake of f32.
    let hours = ((unix - 1_790_000_000.0) / 3600.0) as f32;
    noise(seed ^ 31, hours / 20.0, 0.5)
}
