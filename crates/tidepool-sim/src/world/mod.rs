//! The animals and the algae, and what happens to them in a minute.

mod anemones;
mod arrivals;
mod birds;
mod crabs;
mod film;
mod fish;
mod grazers;
mod horseshoes;
mod hunting;
mod moving;
#[cfg(test)]
mod newcomers;
mod octopus;
mod slugs;
mod stars;
pub mod state;
mod weather;
mod winter;

use crate::animal::{Animal, Doing, Kind, Who};
use crate::log::{Event, What};
use crate::math::{Rng, V2, hash};
use crate::rock::{COLUMNS, HEIGHT, ROWS, WIDTH};
use crate::rules::Trait;

pub(crate) use film::most_film;
pub use weather::Weather;

use Doing::*;
use Kind::*;

const HOUR: u32 = 60;
const DAY: u32 = 24 * HOUR;

#[derive(Clone)]
pub struct World {
    pub seed: u64,
    /// The unix minute that `minute` counts from: when the pool was made, or later by as long as
    /// its state was put away.
    pub(crate) origin: i64,
    pub minute: u32,
    /// In the order of their ids.
    pub animals: Vec<Animal>,
    /// Algae on each cell of the rock.
    pub film: Vec<u8>,
    /// The minute a gull last came by, 0 for never.
    pub gull: u32,
    /// The minute the last shorebird landed, 0 for never.
    bird: u32,
    /// The minute the last horseshoe crabs came in, 0 for never.
    horseshoe: u32,
    rng: Rng,
    next_id: u32,
    next_name: u32,
    /// Where the hunters and the shrimp are in `animals`, only right while the animals act.
    hunters: Vec<u32>,
    shrimps: Vec<u32>,
}

/// In the minutes of the world, for `Pool` to change into those of the clock.
fn event(minute: u32, what: What, who: Option<Who>, other: Option<Who>, at: V2) -> Event {
    Event {
        minute: i64::from(minute),
        what,
        who,
        other,
        at,
    }
}

fn nearest(points: impl Iterator<Item = V2>, to: V2) -> V2 {
    let mut best = (f32::MAX, to);
    for p in points {
        let far = p.dist(to);
        if far < best.0 {
            best = (far, p);
        }
    }
    best.1
}

/// Those that `World::threat` can be asked about.
fn is_hunter(kind: Kind) -> bool {
    matches!(
        kind,
        Star | Whelk | Crab | ShoreCrab | Lobster | Ochre | Octopus | Aama | Striped | Moray | Fish
    )
}

fn inside(p: V2) -> bool {
    (12.0..WIDTH - 12.0).contains(&p.x) && (12.0..HEIGHT - 12.0).contains(&p.y)
}

impl World {
    /// A pool that is made in a unix minute, with the id of its first animal.
    pub(crate) fn new(seed: u64, origin: i64, id: u32, weather: &Weather) -> Self {
        let mut world = Self {
            seed,
            origin,
            minute: 0,
            animals: Vec::with_capacity(256),
            film: Vec::with_capacity(COLUMNS * ROWS),
            gull: 0,
            bird: 0,
            horseshoe: 0,
            rng: Rng(seed ^ 0x7001),
            next_id: id,
            next_name: 0,
            hunters: Vec::new(),
            shrimps: Vec::new(),
        };
        for cell in 0..COLUMNS * ROWS {
            let most = f32::from(weather.most_film[cell]);
            world.film.push((most * world.rng.range(0.25, 0.6)) as u8);
        }
        for &kind in weather.place.first {
            if kind == Rose && weather.cold {
                continue;
            }
            for _ in 0..weather.rules.count(kind, Trait::Start) {
                if let Some(at) = world.find_place(kind, weather) {
                    world.add(weather, kind, at);
                }
            }
        }
        world
    }

    pub fn unix_minute(&self) -> i64 {
        self.origin + i64::from(self.minute)
    }

    /// The same state in another unix minute.
    pub(crate) fn resumed(mut self, unix_minute: i64) -> Self {
        self.origin = unix_minute - i64::from(self.minute);
        self
    }

    /// Goes on with ids from this one, if it is not past it.
    pub(crate) fn skip_ids(&mut self, to: u32) {
        self.next_id = self.next_id.max(to);
    }

    pub fn find(&self, id: u32) -> Option<usize> {
        self.animals.binary_search_by_key(&id, Animal::id).ok()
    }

    pub fn count(&self, kind: Kind) -> usize {
        self.animals.iter().filter(|a| a.kind() == kind).count()
    }

    /// Most of what decides what happens next, in one number. For all of it, see `save`.
    pub fn fingerprint(&self) -> u64 {
        let mut sum = hash(u64::from(self.minute), self.rng.0, u64::from(self.gull));
        for a in &self.animals {
            for part in [a.at.x, a.at.y, a.heading, a.size, a.food, a.shell, a.growth] {
                sum = hash(sum, u64::from(part.to_bits()), 0);
            }
            sum = hash(sum, u64::from(a.id()), u64::from(a.until));
            sum = hash(sum, u64::from(a.target), a.doing as u64);
        }
        for cells in self.film.chunks(8) {
            let word = cells.iter().fold(0, |word, c| word << 8 | u64::from(*c));
            sum = hash(sum, word, 1);
        }
        sum
    }

    pub fn step(&mut self, weather: &Weather, log: &mut Vec<Event>) {
        self.minute += 1;
        self.grow_film(weather);
        self.come_and_go(weather, log);
        self.gull(weather, log);
        self.shorebird(weather, log);
        self.spawners(weather, log);
        self.look_around();
        // Those that get added on the way start with the next minute.
        for i in 0..self.animals.len() {
            if !self.animals[i].gone {
                self.act(i, weather, log);
            }
        }
        self.animals.retain(|a| !a.gone);
    }

    /// Lists those that many others look for. None of them come while the animals act, and all keep
    /// their places until the end of the minute.
    fn look_around(&mut self) {
        self.hunters.clear();
        self.shrimps.clear();
        for (i, a) in self.animals.iter().enumerate() {
            if is_hunter(a.kind()) {
                self.hunters.push(i as u32);
            } else if a.kind() == Shrimp {
                self.shrimps.push(i as u32);
            }
        }
    }

    fn act(&mut self, i: usize, weather: &Weather, log: &mut Vec<Event>) {
        let mut a = self.animals[i];
        if a.doing != Winter {
            a.food = (a.food - weather.hunger(a.kind())).max(0.0);
        }
        if a.held != 0 {
            let eater = self.find(a.held).map(|j| self.animals[j]);
            if eater.is_none_or(|e| e.gone || e.doing != Eat || e.target != a.id()) {
                a.held = 0;
            }
            self.animals[i] = a;
            return;
        }
        if weather.logic.stays_in_days && self.moves_on(&a, weather) {
            a.doing = Leave;
            a.target = 0;
        }
        if weather.logic.winters && self.winters(&mut a, weather, log) {
            self.animals[i] = a;
            return;
        }
        match a.kind() {
            Weed | Barnacle | Mussel | Grass | Limu | Moss | Kelp | Crumb | Coralweed | Fork => {
                if weather.grows(&a) {
                    let (_, large) = weather.sizes(a.kind());
                    a.size += large / (20.0 * DAY as f32);
                }
                a.doing = if weather.depth(a.at) > 4.0 {
                    Open
                } else {
                    Shut
                };
            }
            Shell | Husk => {}
            Anemone | Green | Cluster | Dahlia | Beadlet | Snakelocks => {
                self.anemone(&mut a, weather, log);
            }
            Cushion => self.cushion(&mut a, weather, log),
            Sucker => self.sucker(&mut a, weather, log),
            Periwinkle | Urchin | Turban | Nerite | Smooth | GreenUrchin | Topshell => {
                self.grazer(&mut a, weather, log);
            }
            Whelk | Star | Ochre | Drupe | Dogwhelk => self.slow_hunter(&mut a, weather, log),
            Crab | Lobster => self.crab(&mut a, weather, log),
            Hermit => self.hermit(&mut a, weather, log),
            Shrimp => self.shrimp(&mut a, weather),
            Fish => self.fish(&mut a, weather, log),
            Slug | Opal => self.slug(&mut a, weather, log),
            Limpet | Chiton | Opihi | Helmet | Cowrie => self.limpet(&mut a, weather, log),
            Lumpfish => self.lumpfish(&mut a, weather, log),
            ShoreCrab | Striped | Aama => self.crab(&mut a, weather, log),
            Sandpiper | Oystercatcher | Turnstone => self.wader(&mut a, weather, log),
            Horseshoe if a.target != 0 => self.hold_on(&mut a),
            Horseshoe => self.horseshoe(&mut a, weather, log),
            Sculpin | Gunnel | Shanny | Goby => self.sculpin(&mut a, weather, log),
            BloodStar => self.blood_star(&mut a, weather, log),
            Rose => self.rose(&mut a, weather, log),
            Octopus | Moray => self.octopus(&mut a, weather, log),
            Coral => self.coral(&mut a, weather, log),
            Borer | Brittle => self.stay_in(&mut a, weather),
            Blenny => self.blenny(&mut a, weather, log),
            Tang => self.tang(&mut a, weather, log),
            Cucumber => self.cucumber(&mut a, weather),
        }
        self.animals[i] = a;
    }
}
