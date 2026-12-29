//! The animals and the algae, and what happens to them in a minute.

use crate::animal::{Animal, Doing, KINDS, Kind, NAMELESS, Who};
use crate::log::{Event, What};
use crate::math::{PI, Rng, TAU, V2, hash, noise, smooth, turn, unit};
use crate::names::NAMES;
use crate::place::Place;
use crate::rock::{CELL, COLUMNS, HEIGHT, ROWS, Rock, WIDTH};
use crate::rules::{Rules, Trait};

use Doing::*;
use Kind::*;

const HOUR: u32 = 60;
const DAY: u32 = 24 * HOUR;
/// Each cell of the algae grows once in this many minutes.
const GROWTH_ROUND: usize = 30;
/// With this much water over the rim, animals come and go. High water is 100 to
/// 500 mm over it.
const PASSABLE: f32 = 60.0;
/// When the sea falls to this, it is about 20 minutes until the pool is cut off.
const LEAVING: f32 = 70.0;

/// Between the middles of two sea cucumbers, so that they don't lie over each other.
const APART: f32 = 190.0;

/// A bird wades no deeper than this.
fn wading(bird: Kind) -> f32 {
    if bird == Oystercatcher { 60.0 } else { 28.0 }
}

/// What the sky and the sea do in a minute.
pub struct Weather<'a> {
    pub place: &'static Place,
    pub rock: &'a Rock,
    pub rules: &'a Rules,
    pub seed: u64,
    /// Millimeters of water above the rim, 0 when the pool is cut off.
    pub level: f32,
    pub ebbing: bool,
    /// Altitude of the sun in degrees.
    pub sun: f32,
    /// How rough the sea is, from 0 to 1.
    pub swell: f32,
    /// How much of the sky is covered, from 0 to 1.
    pub cloud: f32,
    /// Degrees Celsius, when it was measured.
    pub water: Option<f32>,
    /// From November to April.
    pub winter: bool,
    /// Whether the water is cold for this place.
    pub cold: bool,
    /// The days around the new and the full moon from May to early July, when
    /// horseshoe crabs lay their eggs. Early or late by how warm the water is.
    pub courting: bool,
    /// The hour in which the corals let go of their eggs.
    pub spawning: bool,
}

impl Weather<'_> {
    fn dark(&self) -> bool {
        self.sun < -4.0
    }

    fn cut_off(&self) -> bool {
        self.level <= 0.0
    }

    pub fn depth(&self, p: V2) -> f32 {
        self.level - self.rock.at(p)
    }

    /// Smallest and largest on arrival.
    fn sizes(&self, kind: Kind) -> (f32, f32) {
        let of = |what| self.rules.of(kind, what);
        (of(Trait::Small), of(Trait::Large))
    }

    /// How fast cold blood runs: 1 in the usual water of the place, 12 degrees in the pond, and
    /// twice that when it is 10 degrees warmer.
    fn pace(&self) -> f32 {
        self.water.map_or(1.0, |degrees| {
            libm::exp2f((degrees - self.place.usual) / 10.0).clamp(0.4, 1.6)
        })
    }

    /// How a kind's own speed changes with it. A bird is as fast as ever.
    fn speed(&self, kind: Kind, speed: f32) -> f32 {
        let speed = speed * self.rules.of(kind, Trait::Speed);
        if kind.is_bird() {
            speed
        } else {
            speed * self.pace()
        }
    }

    /// Crabs and fish stay hidden for part of the time when the water is cold,
    /// and for most of it near freezing.
    fn too_cold_for(&self, id: u32, minute: u32) -> bool {
        let watch = u64::from(minute / (6 * HOUR));
        self.pace() < 0.35 + 0.5 * unit(hash(self.seed, u64::from(id), watch))
    }

    /// How many of those that would come are in shallow water at all. The others
    /// are off to deeper water, or in the mud.
    fn about(&self, kind: Kind) -> f32 {
        let of = |what| self.rules.of(kind, what);
        let (numb, lively, hardy) = (of(Trait::Numb), of(Trait::Lively), of(Trait::Hardy));
        match self.water {
            Some(degrees) if lively > numb => hardy + (1.0 - hardy) * smooth(numb, lively, degrees),
            _ => 1.0,
        }
    }

    /// Whether a kind comes in on its own now. Birds and horseshoe crabs have their
    /// own ways.
    fn brings(&self, kind: Kind, counts: &[usize; KINDS.len()]) -> bool {
        match kind {
            Sandpiper | Oystercatcher | Turnstone | Horseshoe => false,
            Lumpfish | Rose => !self.cold,
            Slug => self.cold && counts[Anemone as usize] > 2,
            Opal => counts[Cluster as usize] > 2,
            Octopus | Moray | Lobster => self.dark(),
            _ => true,
        }
    }

    /// How much food an animal goes through in a minute.
    fn hunger(&self, kind: Kind) -> f32 {
        let days = self.rules.of(kind, Trait::Eats);
        if days > 0.0 {
            1.0 / (days * DAY as f32) * self.pace()
        } else {
            0.0
        }
    }
}

#[derive(Clone)]
pub struct World {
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
}

enum Chase {
    There,
    Going,
    Lost,
}

fn needed_depth(kind: Kind) -> f32 {
    match kind {
        Fish | Lobster => 25.0,
        Urchin | GreenUrchin => 20.0,
        Tang => 20.0,
        Crab | Slug | Lumpfish | Sculpin | Octopus | Blenny | Moray | Gunnel => 15.0,
        Star | ShoreCrab | BloodStar => 12.0,
        _ => 9.0,
    }
}

/// How much a crab counts for in a fight. The small ones from Asia are fierce.
fn might(crab: &Animal) -> f32 {
    crab.size * if crab.kind() == ShoreCrab { 1.35 } else { 1.0 }
}

/// Seaweed that hides what is under it.
fn is_cover(kind: Kind) -> bool {
    matches!(kind, Weed | Limu | Moss | Kelp)
}

fn inside(p: V2) -> bool {
    (12.0..WIDTH - 12.0).contains(&p.x) && (12.0..HEIGHT - 12.0).contains(&p.y)
}

impl World {
    pub fn new(seed: u64, weather: &Weather) -> Self {
        let mut world = Self {
            minute: 0,
            animals: Vec::with_capacity(256),
            film: Vec::with_capacity(COLUMNS * ROWS),
            gull: 0,
            bird: 0,
            horseshoe: 0,
            rng: Rng(seed ^ 0x7001),
            next_id: 1,
            next_name: 0,
        };
        for cell in 0..COLUMNS * ROWS {
            let most = f32::from(most_film(weather, cell));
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

    pub fn find(&self, id: u32) -> Option<usize> {
        self.animals.binary_search_by_key(&id, Animal::id).ok()
    }

    pub fn count(&self, kind: Kind) -> usize {
        self.animals.iter().filter(|a| a.kind() == kind).count()
    }

    /// Everything that decides what happens next, in one number.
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

    // ---- coming and going

    fn add(&mut self, weather: &Weather, kind: Kind, at: V2) -> Who {
        let id = self.next_id;
        self.next_id += 1;
        let name = if kind.is_named() {
            // Another order in every pool: all of these share no factor with 144.
            let step = [29, 31, 37, 55, 67, 89, 103][(weather.seed % 7) as usize];
            let index = (u64::from(self.next_name) * step + weather.seed / 7) % NAMES.len() as u64;
            self.next_name += 1;
            index as u8
        } else {
            NAMELESS
        };
        let who = Who { id, kind, name };
        let (small, large) = weather.sizes(kind);
        let size = self.rng.range(small, large);
        let nobody = |kind| Who {
            id: 0,
            kind,
            name: NAMELESS,
        };
        let grew_it = if self.rng.chance(0.3) {
            nobody(weather.place.shells[1])
        } else {
            nobody(weather.place.shells[0])
        };
        self.animals.push(Animal {
            who,
            at,
            heading: self.rng.range(0.0, TAU),
            size,
            food: self.rng.range(0.4, 0.8),
            doing: Rest,
            until: self.minute + self.rng.minutes(1, HOUR),
            target: 0,
            held: 0,
            came: self.minute,
            home: at,
            shell: if kind == Hermit {
                size * self.rng.range(1.0, 1.3)
            } else {
                0.0
            },
            grew_it,
            growth: self.rng.range(0.0, 0.9),
            claw: 0,
            shy: 0,
            gone: false,
        });
        who
    }

    /// A shell left on the rock, with nobody in it.
    fn drop_shell(&mut self, weather: &Weather, grew_it: Who, size: f32, at: V2) {
        self.add(weather, Shell, at);
        if let Some(shell) = self.animals.last_mut() {
            shell.grew_it = grew_it;
            shell.size = size;
        }
    }

    /// A spot where a kind would settle, or start out.
    fn find_place(&mut self, kind: Kind, weather: &Weather) -> Option<V2> {
        let (low, high) = match kind {
            Weed => (-110.0, 45.0),
            Barnacle => (-25.0, 95.0),
            Mussel => (-60.0, 35.0),
            Anemone => (-150.0, -50.0),
            Periwinkle => (-120.0, 40.0),
            Limpet => (-110.0, 25.0),
            Grass => (-120.0, -15.0),
            Green => (-150.0, -45.0),
            Cluster => (-60.0, 20.0),
            Turban => (-120.0, 35.0),
            Ochre => (-130.0, 10.0),
            Chiton => (-140.0, -45.0),
            Limu => (-120.0, 5.0),
            Coral => (-150.0, -70.0),
            Nerite => (-50.0, 60.0),
            Opihi => (-50.0, 50.0),
            Borer => (-130.0, -40.0),
            Helmet => (-35.0, 60.0),
            Cowrie => (-125.0, -35.0),
            Brittle => (-150.0, -60.0),
            // Only on the sand.
            Cucumber => (-175.0, -160.0),
            Moss => (-130.0, -20.0),
            // On the lowest rock.
            Kelp => (-158.0, -90.0),
            Crumb => (-135.0, -35.0),
            Dahlia => (-150.0, -55.0),
            Smooth => (-110.0, 40.0),
            Dogwhelk => (-60.0, 50.0),
            _ => (-160.0, -40.0),
        };
        let clumps = matches!(kind, Barnacle | Mussel | Cluster);
        let (_, large) = weather.sizes(kind);
        // Nothing grows over a coral.
        let wide = |kind, size: f32| if kind == Coral { size } else { size.min(60.0) };
        for _ in 0..90 {
            let mut p = V2::new(
                self.rng.range(20.0, WIDTH - 20.0),
                self.rng.range(20.0, HEIGHT - 20.0),
            );
            if clumps && self.rng.chance(0.85) {
                let same: Vec<V2> = self
                    .animals
                    .iter()
                    .filter(|a| a.kind() == kind)
                    .map(|a| a.at)
                    .collect();
                if !same.is_empty() {
                    let near = same[self.rng.below(same.len())];
                    p = near
                        + V2::polar(self.rng.range(0.0, TAU), large * self.rng.range(0.55, 1.1));
                }
            }
            if !inside(p) || !(low..high).contains(&weather.rock.at(p)) {
                continue;
            }
            let crowded = self.animals.iter().any(|a| {
                let room = if a.kind() == kind && clumps {
                    0.42
                } else {
                    0.5
                };
                let far = a.at.dist(p);
                a.kind().is_fixed() && far < (wide(a.kind(), a.size) + wide(kind, large)) * room
                    || kind == Cucumber && a.kind() == Cucumber && far < APART
            });
            if !crowded {
                return Some(p);
            }
        }
        None
    }

    fn come_and_go(&mut self, weather: &Weather, log: &mut Vec<Event>) {
        if weather.level < PASSABLE {
            return;
        }
        let mut counts = [0usize; KINDS.len()];
        for a in &self.animals {
            counts[a.kind() as usize] += 1;
        }
        for &kind in weather.place.kinds {
            if kind == Horseshoe {
                // In pairs, see `spawners`.
                continue;
            }
            let chance = if weather.brings(kind, &counts) {
                weather.rules.of(kind, Trait::Come)
            } else {
                0.0
            };
            let room = weather.rules.count(kind, Trait::Room).max(1);
            let free = room.saturating_sub(counts[kind as usize]) as f32 / room as f32;
            if !self.rng.chance(chance * free * weather.about(kind)) {
                continue;
            }
            let settles = kind.settles();
            let at = if settles {
                self.find_place(kind, weather)
            } else {
                Some(self.edge())
            };
            let Some(at) = at else { continue };
            let who = self.add(weather, kind, at);
            if let Some(a) = self.animals.last_mut() {
                if settles {
                    // A young one.
                    a.size *= if kind.is_fixed() { 0.3 } else { 0.6 };
                } else {
                    a.heading = (V2::new(WIDTH / 2.0, HEIGHT / 2.0) - at).angle();
                    a.doing = Wander;
                    a.until = self.minute + 20;
                }
            }
            log.push(event(self.minute, What::Came, Some(who), None, at));
        }

        // Empty shells and torn off mussels go wherever the water goes.
        for i in 0..self.animals.len() {
            let days = match self.animals[i].kind() {
                Shell
                    if matches!(
                        self.animals[i].grew_it.kind,
                        Mussel | Barnacle | Limpet | Opihi
                    ) =>
                {
                    3.0
                }
                Shell => 9.0,
                Husk => 1.5,
                _ => continue,
            };
            if self.rng.chance(2.0 / (days * DAY as f32)) {
                self.animals[i].gone = true;
            }
        }
        if weather.swell > 0.8 && weather.level < 200.0 && self.rng.chance(0.004) {
            let mussels: Vec<usize> = (0..self.animals.len())
                .filter(|i| self.animals[*i].kind() == Mussel && self.animals[*i].held == 0)
                .collect();
            if mussels.len() > 10 {
                let lost = 1 + self.rng.below(4);
                let from = self.rng.below(mussels.len() - lost);
                for i in &mussels[from..from + lost] {
                    self.animals[*i].gone = true;
                }
                let at = self.animals[mussels[from]].at;
                log.push(event(self.minute, What::Swept(lost as u8), None, None, at));
            }
        }
    }

    fn edge(&mut self) -> V2 {
        let (x, y) = (
            self.rng.range(30.0, WIDTH - 30.0),
            self.rng.range(30.0, HEIGHT - 30.0),
        );
        match self.rng.below(4) {
            0 => V2::new(x, 14.0),
            1 => V2::new(x, HEIGHT - 14.0),
            2 => V2::new(14.0, y),
            _ => V2::new(WIDTH - 14.0, y),
        }
    }

    // ---- a minute

    pub fn step(&mut self, weather: &Weather, log: &mut Vec<Event>) {
        self.minute += 1;
        self.grow_film(weather);
        self.come_and_go(weather, log);
        self.gull(weather, log);
        self.shorebird(weather, log);
        self.spawners(weather, log);
        // Those that get added on the way start with the next minute.
        for i in 0..self.animals.len() {
            if !self.animals[i].gone {
                self.act(i, weather, log);
            }
        }
        self.animals.retain(|a| !a.gone);
    }

    fn grow_film(&mut self, weather: &Weather) {
        let light = smooth(-2.0, 35.0, weather.sun)
            * if weather.level > 0.0 { 0.7 } else { 1.0 }
            * (1.0 - 0.6 * weather.cloud);
        if light <= 0.0 {
            return;
        }
        let first = self.minute as usize % GROWTH_ROUND;
        for cell in (first..self.film.len()).step_by(GROWTH_ROUND) {
            let now = self.film[cell];
            if now >= most_film(weather, cell) {
                continue;
            }
            let gain = light * (4.0 + 11.0 * f32::from(now) / 255.0);
            let chance = unit(hash(weather.seed, u64::from(self.minute), cell as u64));
            self.film[cell] = now.saturating_add((gain + chance) as u8);
        }
    }

    fn gull(&mut self, weather: &Weather, log: &mut Vec<Event>) {
        if !weather.place.gulls {
            return;
        }
        let rested = self.gull == 0 || self.minute > self.gull + 5 * HOUR;
        if !weather.cut_off() || weather.sun < 5.0 || !rested || !self.rng.chance(1.0 / 500.0) {
            return;
        }
        self.gull = self.minute;
        let seen: Vec<usize> = (0..self.animals.len())
            .filter(|i| {
                let a = &self.animals[*i];
                matches!(
                    a.kind(),
                    Crab | Star | Urchin | Fish | ShoreCrab | Striped | GreenUrchin
                ) && a.doing != Hide
                    && weather.depth(a.at) < 120.0
            })
            .collect();
        if seen.is_empty() || self.rng.chance(0.4) {
            let at = V2::new(WIDTH / 2.0, HEIGHT / 2.0);
            log.push(event(self.minute, What::GullLooked, None, None, at));
        } else {
            let taken = &mut self.animals[seen[self.rng.below(seen.len())]];
            taken.gone = true;
            let (who, at) = (taken.who, taken.at);
            log.push(event(self.minute, What::GullTook, None, Some(who), at));
        }
        self.scare();
    }

    /// Everything that can hides from what comes from above.
    fn scare(&mut self) {
        for a in &mut self.animals {
            if matches!(
                a.kind(),
                Crab | Fish
                    | Hermit
                    | Shrimp
                    | ShoreCrab
                    | Lumpfish
                    | Striped
                    | Sculpin
                    | Octopus
                    | Aama
                    | Blenny
                    | Tang
                    | Lobster
                    | Gunnel
            ) {
                a.shy = a.shy.max(self.minute + 12 + a.id() % 25);
            }
            if a.kind().is_bird() {
                a.until = self.minute;
            }
        }
    }

    /// Purple sandpipers winter on the shore of New England, and turnstones on that of Hawaii.
    /// Oystercatchers live in California all year. All look over what the tide leaves bare.
    fn shorebird(&mut self, weather: &Weather, log: &mut Vec<Event>) {
        let bird = weather.place.bird;
        let here = weather.winter || bird == Oystercatcher;
        let fit = here && weather.cut_off() && weather.sun > 3.0;
        let rested = self.bird == 0 || self.minute > self.bird + 20 * HOUR;
        if !fit || !rested || !self.rng.chance(weather.rules.of(bird, Trait::Come)) {
            return;
        }
        let edge = self.edge();
        let at = edge + (V2::new(WIDTH / 2.0, HEIGHT / 2.0) - edge) * 0.2;
        if weather.depth(at) > wading(bird) {
            return;
        }
        self.bird = self.minute;
        self.scare();
        let who = self.add(weather, bird, at);
        if let Some(a) = self.animals.last_mut() {
            a.heading = (V2::new(WIDTH / 2.0, HEIGHT / 2.0) - at).angle();
            a.doing = Wander;
            a.until = self.minute + 15 + a.id() % 25;
        }
        log.push(event(self.minute, What::Came, Some(who), None, at));
    }

    /// Horseshoe crabs come up to lay eggs on the highest tides, at night more
    /// than by day. The male holds on to the female.
    fn spawners(&mut self, weather: &Weather, log: &mut Vec<Event>) {
        let rested = self.horseshoe == 0 || self.minute > self.horseshoe + 10 * HOUR;
        if !weather.courting || weather.ebbing || weather.level < 180.0 || !rested {
            return;
        }
        let chance = weather.rules.of(Horseshoe, Trait::Come);
        let chance = if weather.dark() { chance } else { chance / 8.0 };
        if !self.rng.chance(chance) {
            return;
        }
        let at = self.edge();
        let Some(nest) = self.sand(weather, at, f32::MAX) else {
            return;
        };
        self.horseshoe = self.minute;
        let female = self.add(weather, Horseshoe, at);
        let mut size = 0.0;
        if let Some(a) = self.animals.last_mut() {
            a.home = nest;
            a.heading = (nest - at).angle();
            a.doing = Seek;
            a.until = self.minute + 45;
            size = a.size;
        }
        let male = self.add(weather, Horseshoe, at);
        if let Some(a) = self.animals.last_mut() {
            a.size = size * 0.75;
            a.heading = (nest - at).angle();
            a.target = female.id;
        }
        log.push(event(self.minute, What::Came, Some(female), Some(male), at));
    }

    /// A spot of sand within reach, with room around it for a horseshoe crab.
    fn sand(&mut self, weather: &Weather, from: V2, reach: f32) -> Option<V2> {
        (0..90).find_map(|_| {
            let p = V2::new(
                self.rng.range(170.0, WIDTH - 170.0),
                self.rng.range(170.0, HEIGHT - 170.0),
            );
            (weather.rock.is_sand(p) && (40.0..reach).contains(&p.dist(from))).then_some(p)
        })
    }

    fn act(&mut self, i: usize, weather: &Weather, log: &mut Vec<Event>) {
        let mut a = self.animals[i];
        a.food = (a.food - weather.hunger(a.kind())).max(0.0);
        if a.held != 0 {
            let eater = self.find(a.held).map(|j| self.animals[j]);
            if eater.is_none_or(|e| e.gone || e.doing != Eat || e.target != a.id()) {
                a.held = 0;
            }
            self.animals[i] = a;
            return;
        }
        match a.kind() {
            Weed | Barnacle | Mussel | Grass | Limu | Moss | Kelp | Crumb => {
                let (_, large) = weather.sizes(a.kind());
                if a.size < large {
                    a.size += large / (20.0 * DAY as f32);
                }
                a.doing = if weather.depth(a.at) > 4.0 {
                    Open
                } else {
                    Shut
                };
            }
            Shell | Husk => {}
            Anemone | Green | Cluster | Dahlia => self.anemone(&mut a, weather, log),
            Periwinkle | Urchin | Turban | Nerite | Smooth | GreenUrchin => {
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
            Sculpin | Gunnel => self.sculpin(&mut a, weather, log),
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

    // ---- getting around

    /// Moves toward `heading`, around what is in the way. False when stuck.
    fn steer(&mut self, a: &mut Animal, weather: &Weather, heading: f32, step: f32) -> bool {
        let need = if a.kind().needs_water() {
            needed_depth(a.kind())
        } else {
            f32::MIN
        };
        let here = weather.depth(a.at);
        let side = if self.rng.chance(0.5) { 1.0 } else { -1.0 };
        for off in [0.0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6, 2.4, -2.4] {
            let to = heading + off * side;
            let there = a.at + V2::polar(to, step);
            let halfway = a.at + V2::polar(to, step / 2.0);
            if !inside(there) {
                continue;
            }
            let depth = weather.depth(there).min(weather.depth(halfway));
            let deepest = weather.depth(there).max(weather.depth(halfway));
            let fits = if a.kind().is_bird() {
                deepest <= wading(a.kind()) || deepest < here
            } else {
                depth >= need || depth > here
            };
            if fits {
                a.at = there;
                a.heading = turn(0.0, to);
                return true;
            }
        }
        false
    }

    fn go_to(&mut self, a: &mut Animal, weather: &Weather, goal: V2, speed: f32) -> bool {
        let way = goal - a.at;
        let far = way.len();
        let speed = weather.speed(a.kind(), speed);
        far > 1.0 && self.steer(a, weather, way.angle(), speed.min(far))
    }

    fn wander(&mut self, a: &mut Animal, weather: &Weather, speed: f32) {
        let speed = weather.speed(a.kind(), speed);
        let heading = a.heading + self.rng.range(-0.6, 0.6);
        if !self.steer(a, weather, heading, speed) {
            a.heading = turn(0.0, a.heading + PI * self.rng.range(0.6, 1.4));
        }
    }

    /// Takes an animal that needs water back to it before the tide is out.
    /// True when that is what it did.
    fn escape_ebb(&mut self, a: &mut Animal, weather: &Weather, speed: f32) -> bool {
        let need = needed_depth(a.kind());
        let ground = weather.rock.at(a.at);
        let soon = weather.ebbing && weather.level < LEAVING * weather.place.haste;
        if ground < -need - 10.0 || !(soon || weather.cut_off()) {
            return false;
        }
        a.doing = Wander;
        a.target = 0;
        let nook = nearest(weather.rock.nooks.iter().copied(), a.at);
        let way = nook - a.at;
        // Over dry rock if it has to be.
        a.heading = way.angle();
        a.at = a.at + V2::polar(a.heading, speed.min(way.len()));
        true
    }

    /// Walks out to the open sea. Gone once it is at the edge.
    fn leave(&mut self, a: &mut Animal, weather: &Weather, speed: f32, log: &mut Vec<Event>) {
        if weather.level < PASSABLE {
            a.doing = Rest;
            a.until = self.minute + 30;
            return;
        }
        let edges = [
            V2::new(13.0, a.at.y),
            V2::new(WIDTH - 13.0, a.at.y),
            V2::new(a.at.x, 13.0),
            V2::new(a.at.x, HEIGHT - 13.0),
        ];
        let edge = nearest(edges.into_iter(), a.at);
        if a.at.dist(edge) < 12.0 {
            a.gone = true;
            log.push(event(self.minute, What::Left, Some(a.who), None, a.at));
        } else {
            self.go_to(a, weather, edge, speed);
        }
    }

    /// Leaves now and then, and when there is nothing to eat.
    fn tires_of_it(&mut self, a: &Animal, weather: &Weather) -> bool {
        let days = weather.rules.of(a.kind(), Trait::Stays);
        let hungry = if a.food < 0.08 { 20.0 } else { 1.0 };
        weather.level > PASSABLE + 25.0
            && !weather.ebbing
            && days > 0.0
            && self.rng.chance(4.0 * hungry / (days * DAY as f32))
    }

    // ---- hunting

    /// The prey with the lowest score that can be reached now.
    fn pick(&self, a: &Animal, weather: &Weather, score: impl Fn(&Animal) -> f32) -> u32 {
        let need = needed_depth(a.kind());
        let mut best = (f32::MAX, 0);
        for prey in &self.animals {
            if prey.gone || prey.held != 0 || prey.id() == a.id() {
                continue;
            }
            let score = score(prey);
            if score < best.0 && (!a.kind().needs_water() || weather.depth(prey.at) >= need) {
                best = (score, prey.id());
            }
        }
        best.1
    }

    fn chase(&mut self, a: &mut Animal, weather: &Weather, speed: f32) -> Chase {
        let prey = self.find(a.target).map(|j| self.animals[j]);
        let Some(prey) = prey.filter(|p| !p.gone && p.held == 0 && self.minute < a.until) else {
            a.target = 0;
            return Chase::Lost;
        };
        let reach = match a.kind() {
            Star | Ochre => prey.size * 0.3,
            Whelk | Drupe | Dogwhelk => prey.size * 0.4,
            _ => (a.size + prey.size) * 0.4,
        };
        if a.at.dist(prey.at) <= reach.max(6.0) {
            Chase::There
        } else {
            self.go_to(a, weather, prey.at, speed);
            Chase::Going
        }
    }

    fn start_eating(&mut self, a: &mut Animal, minutes: u32) {
        if let Some(j) = self.find(a.target) {
            self.animals[j].held = a.id();
            a.doing = Eat;
            a.until = self.minute + minutes;
        }
    }

    fn finish_eating(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        let Some(j) = self.find(a.target) else {
            return;
        };
        let prey = self.animals[j];
        self.animals[j].gone = true;
        a.target = 0;
        log.push(event(
            self.minute,
            What::Ate,
            Some(a.who),
            Some(prey.who),
            prey.at,
        ));
        a.food = (a.food
            + match prey.kind() {
                Mussel => 0.55,
                Barnacle => 0.3,
                Shrimp => 0.3,
                _ => 0.45,
            })
        .min(1.0);
        // A crab may leave nothing but crumbs.
        let whole = !a.kind().is_crab()
            || (matches!(
                prey.kind(),
                Periwinkle | Turban | Nerite | Smooth | Dogwhelk
            ) && self.rng.chance(0.6));
        match prey.kind() {
            // A sandpiper swallows the shell too.
            _ if a.kind() == Sandpiper => {}
            Mussel | Barnacle | Periwinkle | Whelk | Limpet | Turban | Nerite | Opihi | Smooth
            | Dogwhelk
                if whole =>
            {
                self.drop_shell(weather, prey.who, prey.size, prey.at);
            }
            Hermit => self.drop_shell(weather, prey.grew_it, prey.shell, prey.at),
            _ => {}
        }
    }

    fn threat(&self, a: &Animal, reach: f32, kinds: &[Kind]) -> Option<V2> {
        self.animals
            .iter()
            .filter(|b| {
                kinds.contains(&b.kind())
                    && !b.gone
                    && matches!(b.doing, Seek | Wander)
                    && b.at.dist(a.at) < reach
            })
            .map(|b| b.at)
            .next()
    }

    // ---- the kinds

    fn anemone(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if weather.depth(a.at) < 10.0 {
            a.doing = Shut;
            a.until = self.minute + 5;
            return;
        }
        if self.minute < a.until {
            return;
        }
        a.doing = Open;
        let kind = a.kind();
        let (_, large) = weather.sizes(kind);
        if !matches!(kind, Anemone | Dahlia) {
            // Algae live in these, and share what they make of the light.
            let light = smooth(5.0, 40.0, weather.sun) * (1.0 - 0.6 * weather.cloud);
            a.food = (a.food + light / (4.0 * DAY as f32)).min(1.0);
        }
        if a.size < large {
            a.size += a.food * large / (40.0 * DAY as f32);
        }
        let reach = a.size * 0.6;
        let near = self
            .animals
            .iter()
            .find(|b| b.kind() == Shrimp && !b.gone && b.at.dist(a.at) < reach);
        // The large ones reach far, and most of what brushes past them gets away.
        let luck = if kind == Green { 0.04 } else { 0.25 };
        if let Some(shrimp) = near.map(Animal::id)
            && self.rng.chance(luck)
        {
            a.target = shrimp;
            self.finish_eating(a, weather, log);
            a.doing = Shut;
            a.until = self.minute + self.rng.minutes(40, 100);
        } else if !matches!(kind, Green | Dahlia)
            && a.food > 0.8
            && a.size > if kind == Anemone { 36.0 } else { 22.0 }
            && self.count(kind) < weather.rules.count(kind, Trait::Room) + 3
            && self.rng.chance(1.0 / 8000.0)
        {
            let at = a.at + V2::polar(self.rng.range(0.0, TAU), a.size * 0.95);
            if inside(at) && weather.rock.at(at) < -30.0 {
                let young = self.add(weather, kind, at);
                if let Some(b) = self.animals.last_mut() {
                    b.size = a.size * 0.4;
                    a.size *= 0.85;
                    a.food = 0.5;
                }
                log.push(event(
                    self.minute,
                    What::Split,
                    Some(a.who),
                    Some(young),
                    at,
                ));
            }
        }
    }

    fn mow(&mut self, at: V2, wide: i32, most: u8) -> f32 {
        let mut eaten = 0.0;
        for dy in -wide..=wide {
            for dx in -wide..=wide {
                let p = at + V2::new(dx as f32 * CELL, dy as f32 * CELL);
                if inside(p) {
                    let cell = &mut self.film[Rock::cell(p)];
                    let bite = (*cell).min(most);
                    *cell -= bite;
                    eaten += f32::from(bite) / 255.0;
                }
            }
        }
        eaten
    }

    fn grazer(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        let urchin = matches!(a.kind(), Urchin | GreenUrchin);
        let speed = weather.speed(a.kind(), if urchin { 6.0 } else { 9.0 } + a.size * 0.05);
        if urchin && self.escape_ebb(a, weather, speed * 1.5) {
            return;
        }
        if a.food <= 0.0 && self.rng.chance(1.0 / DAY as f32) {
            a.gone = true;
            log.push(event(self.minute, What::Starved, Some(a.who), None, a.at));
            if !urchin {
                self.drop_shell(weather, a.who, a.size, a.at);
            }
            return;
        }
        if weather.depth(a.at) < 0.0 {
            a.doing = Shut;
            a.until = self.minute + 1;
            return;
        }
        let hunters: &[Kind] = match a.kind() {
            Turban => &[Ochre, Octopus],
            Nerite => &[Aama],
            _ => &[Star, Whelk, Crab, ShoreCrab, Lobster],
        };
        // From an ochre star's middle to the tip of an arm it is some way.
        let near = if a.kind() == Turban { 130.0 } else { 65.0 };
        if !urchin && let Some(from) = self.threat(a, near, hunters) {
            a.doing = Wander;
            a.until = self.minute + 15;
            self.steer(a, weather, (a.at - from).angle(), speed * 1.8);
            return;
        }
        if self.minute >= a.until {
            // Out at night, more at rest by day, and busier with an empty stomach.
            let lazy = if weather.dark() { 0.25 } else { 0.55 } * (0.4 + a.food);
            a.doing = if self.rng.chance(lazy) { Rest } else { Graze };
            a.until = self.minute + self.rng.minutes(40, 160);
        }
        if a.doing == Rest {
            return;
        }
        let heading = self.greener(a);
        let green = f32::from(self.film[Rock::cell(a.at)]) / 255.0;
        // Slower where there is more to eat.
        let step = speed * (1.15 - 0.7 * green);
        if !self.steer(a, weather, heading, step) {
            a.heading = turn(0.0, a.heading + self.rng.range(1.5, 4.5));
        }
        let eaten = if urchin {
            self.mow(a.at, 1, 22) * 0.3
        } else {
            self.mow(a.at, 0, 60)
        };
        a.food = (a.food + eaten * 0.0035).min(1.0);
        a.size += eaten * 0.0006;
    }

    /// The heading to the side with more algae.
    fn greener(&mut self, a: &Animal) -> f32 {
        let mut best = (f32::MIN, a.heading);
        for off in [-0.8, 0.0, 0.8] {
            let p = a.at + V2::polar(a.heading + off, 18.0);
            if inside(p) {
                let green = f32::from(self.film[Rock::cell(p)]) / 255.0 + self.rng.range(0.0, 0.35);
                if green > best.0 {
                    best = (green, a.heading + off);
                }
            }
        }
        best.1 + self.rng.range(-0.15, 0.15)
    }

    /// Oyster drills, drupes, dogwhelks, and sea stars: slow, and hours over every meal. An
    /// ochre star sits out low tide wherever it is.
    fn slow_hunter(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        let ochre = a.kind() == Ochre;
        let star = ochre || a.kind() == Star;
        let speed = if star { 18.0 } else { 6.5 };
        if a.doing == Eat {
            if self.minute >= a.until {
                self.finish_eating(a, weather, log);
                a.doing = Rest;
                a.until = self.minute
                    + if star {
                        self.rng.minutes(8 * HOUR, 26 * HOUR)
                    } else {
                        self.rng.minutes(4 * HOUR, 14 * HOUR)
                    };
            }
            return;
        }
        if star && !ochre && self.escape_ebb(a, weather, speed * 1.6) {
            return;
        }
        if weather.depth(a.at) < 0.0 && (!star || ochre) {
            a.doing = Shut;
            a.target = 0;
            a.until = self.minute + 1;
            return;
        }
        match a.doing {
            Leave => return self.leave(a, weather, speed * 2.0, log),
            Seek => match self.chase(a, weather, speed) {
                Chase::There => {
                    let prey = self.find(a.target).map(|j| self.animals[j].kind());
                    let hours = match (star, prey) {
                        (true, Some(Mussel)) => (5, 9),
                        (true, _) => (3, 6),
                        (false, Some(Mussel)) => (28, 48),
                        (false, _) => (5, 10),
                    };
                    let minutes = self.rng.minutes(hours.0 * HOUR, hours.1 * HOUR);
                    self.start_eating(a, minutes);
                    return;
                }
                Chase::Going => return,
                Chase::Lost => {
                    a.doing = Wander;
                    a.until = self.minute + 30;
                }
            },
            _ => {}
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        if a.doing == Wander {
            self.wander(a, weather, speed);
        }
        if self.minute < a.until {
            return;
        }
        if a.food < 0.62 {
            a.target = self.pick(a, weather, |prey| {
                let far = prey.at.dist(a.at);
                match prey.kind() {
                    Mussel => far * if star { 1.0 } else { 2.2 },
                    Barnacle if !star => far,
                    Barnacle | Turban if ochre => far * 2.2,
                    Chiton if ochre => far * 3.0,
                    Periwinkle | Smooth if star => far * 2.5,
                    Dogwhelk if star => far * 3.0,
                    Limpet if star => far * 1.6,
                    Nerite => far,
                    Opihi if prey.size < 30.0 => far * 1.8,
                    _ => f32::MAX,
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 5 * HOUR;
                return;
            }
        }
        a.doing = if self.rng.chance(0.5) { Wander } else { Rest };
        a.until = self.minute + self.rng.minutes(30, 3 * HOUR);
    }

    fn crab(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if a.food > 0.25 {
            a.growth += 1.0 / (15.0 * DAY as f32);
        }
        if a.doing == Eat {
            if self.minute >= a.until {
                self.finish_eating(a, weather, log);
                a.doing = Rest;
                a.until = self.minute + 10;
            }
            return;
        }
        // The striped ones and those of Hawaii are as well off on dry rock, and feed there.
        let striped = matches!(a.kind(), Striped | Aama);
        let lobster = a.kind() == Lobster;
        if !striped && self.escape_ebb(a, weather, 160.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 170.0, log);
        }
        let brave = self.minute >= a.shy && !weather.too_cold_for(a.id(), self.minute);
        let wet = weather.level > 0.0;
        let day = wet != striped && !lobster;
        let out = brave && (weather.dark() || day) && a.food < 0.75;
        if !out {
            return self.hide(a, weather, 190.0, log);
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        let rival = self.animals.iter().position(|b| {
            b.kind().is_crab()
                && b.id() != a.id()
                // A lobster is after the small ones for another reason, and lets those be that
                // are on their way already.
                && b.id() != a.target
                && !(lobster && self.minute < b.shy)
                && !b.gone
                && might(b) < might(a)
                && !matches!(b.doing, Hide | Eat)
                && b.at.dist(a.at) < 95.0
        });
        if let Some(j) = rival {
            let clawed = self.animals[j].claw == 0 && self.rng.chance(0.3);
            let claw = 1 + self.rng.below(2) as u8;
            let loser = &mut self.animals[j];
            loser.shy = self.minute + 6 * HOUR;
            loser.target = 0;
            loser.doing = Wander;
            if clawed {
                loser.claw = claw;
            }
            let what = if clawed { What::Clawed } else { What::Chased };
            let (who, at) = (loser.who, loser.at);
            log.push(event(self.minute, what, Some(a.who), Some(who), at));
        }
        if a.doing == Seek {
            match self.chase(a, weather, 150.0) {
                Chase::There => {
                    if let Some(j) = self.find(a.target)
                        && matches!(self.animals[j].kind(), Limpet | Opihi)
                        && !self.rng.chance(0.25)
                    {
                        // The crabs know for a while that this one is no use.
                        self.animals[j].shy = self.minute + 4 * DAY;
                        let (who, at) = (self.animals[j].who, self.animals[j].at);
                        log.push(event(self.minute, What::HeldOn, Some(a.who), Some(who), at));
                        a.target = 0;
                        a.doing = Wander;
                        return;
                    }
                    let minutes = self.rng.minutes(12, 45);
                    self.start_eating(a, minutes);
                }
                Chase::Going => {}
                Chase::Lost => a.doing = Wander,
            }
            return;
        }
        a.doing = Wander;
        // Little but algae for those of Hawaii.
        let hunts = if a.kind() == Aama { 0.008 } else { 0.03 };
        if self.rng.chance(hunts) {
            // The small kind opens only small shells.
            let strong = match a.kind() {
                Crab => 1.0,
                Lobster => 1.4,
                _ => 0.8,
            };
            let now = self.minute;
            a.target = self.pick(a, weather, |prey| {
                let far = prey.at.dist(a.at);
                match prey.kind() {
                    Mussel if prey.size < 34.0 * strong => far * 2.0,
                    Periwinkle if prey.size < 18.0 * strong => far * 1.3,
                    Shrimp => far * 1.5,
                    Barnacle => far * 1.8,
                    Hermit if prey.shell < 16.0 * strong => far * 5.0,
                    Limpet if prey.size < 24.0 * strong && prey.shy <= now => far * 2.5,
                    Turban if prey.size < 18.0 * strong => far * 1.6,
                    Lumpfish => far * 3.0,
                    Nerite if prey.size < 15.0 * strong => far * 1.4,
                    Opihi if prey.size < 38.0 * strong && prey.shy <= now => far * 2.5,
                    Smooth if prey.size < 12.0 * strong => far * 1.6,
                    Dogwhelk if prey.size < 20.0 * strong => far * 1.6,
                    GreenUrchin if lobster && prey.size < 40.0 => far * 2.0,
                    Crab if lobster && prey.size < 46.0 && prey.doing != Hide => far,
                    _ => f32::MAX,
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 45;
            }
        } else if self.rng.chance(0.45) {
            let speed = self.rng.range(40.0, 130.0);
            self.wander(a, weather, speed);
            if a.kind() == ShoreCrab || striped {
                // Algae too, when there is nothing better, or most of the time.
                let filling = if striped { 0.05 } else { 0.02 };
                a.food = (a.food + self.mow(a.at, 0, 25) * filling).min(1.0);
            }
        }
    }

    /// Back to a nook, where a crab also changes its shell.
    fn hide(&mut self, a: &mut Animal, weather: &Weather, speed: f32, log: &mut Vec<Event>) {
        if a.doing != Hide {
            a.target = 0;
            let taken = |nook: &V2| {
                self.animals.iter().any(|b| {
                    b.id() != a.id()
                        && matches!(
                            b.kind(),
                            Crab | Fish
                                | ShoreCrab
                                | Striped
                                | Sculpin
                                | Octopus
                                | Aama
                                | Moray
                                | Lobster
                                | Gunnel
                        )
                        && b.home.dist(*nook) < 5.0
                        && !b.gone
                })
            };
            let nooks = weather.rock.nooks.iter().copied();
            a.home = nearest(nooks.filter(|nook| !taken(nook)), a.at);
            if a.at.dist(a.home) > 8.0 {
                a.doing = Wander;
                if !self.go_to(a, weather, a.home, speed) {
                    self.wander(a, weather, speed * 0.5);
                }
            } else {
                a.doing = Hide;
            }
        } else if a.kind().is_crab() && a.growth >= 1.0 {
            a.growth = 0.0;
            a.claw = 0;
            let old = a.size;
            a.size *= 1.2;
            a.shy = self.minute + 2 * DAY;
            log.push(event(self.minute, What::Molted, Some(a.who), None, a.at));
            let at = a.at + V2::polar(a.heading, old * 0.9);
            self.add(weather, Husk, at);
            if let Some(husk) = self.animals.last_mut() {
                husk.grew_it = a.who;
                husk.size = old;
                husk.heading = a.heading;
            }
        }
    }

    fn hermit(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        a.size *= 1.0 + 0.016 / DAY as f32;
        if self.escape_ebb(a, weather, 90.0) {
            return;
        }
        if self.minute < a.shy {
            a.doing = Shut;
            return;
        }
        match a.doing {
            Leave => return self.leave(a, weather, 90.0, log),
            Seek => {
                match self.chase(a, weather, 70.0) {
                    Chase::There => {
                        a.doing = Inspect;
                        a.until = self.minute + self.rng.minutes(6, 16);
                    }
                    Chase::Going => {}
                    Chase::Lost => a.doing = Wander,
                }
                return;
            }
            Inspect => {
                let Some(j) = self.find(a.target).filter(|j| !self.animals[*j].gone) else {
                    a.doing = Wander;
                    a.target = 0;
                    return;
                };
                if self.minute < a.until {
                    return;
                }
                let new = self.animals[j];
                log.push(event(
                    self.minute,
                    What::Moved,
                    Some(a.who),
                    Some(new.grew_it),
                    a.at,
                ));
                // The two trade places, and the old shell is up for grabs.
                self.animals[j].size = a.shell;
                self.animals[j].grew_it = a.grew_it;
                a.shell = new.size;
                a.grew_it = new.grew_it;
                a.doing = Rest;
                a.target = 0;
                a.until = self.minute + 20;
                return;
            }
            Shut => a.doing = Rest,
            _ => {}
        }
        if self.minute >= a.until {
            a.doing = if self.rng.chance(0.35) { Rest } else { Wander };
            a.until = self.minute + self.rng.minutes(5, 50);
            if self.tires_of_it(a, weather) {
                a.doing = Leave;
                return;
            }
        }
        // Always an eye out for a better shell.
        if self.rng.chance(0.1) {
            let (body, shell) = (a.size, a.shell);
            let wants = shell < body * 1.22;
            a.target = self.pick(a, weather, |other| {
                let snail = matches!(
                    other.grew_it.kind,
                    Periwinkle | Whelk | Turban | Nerite | Drupe | Smooth | Dogwhelk
                );
                let fits = other.size > shell * 1.05 && other.size < body * 1.75;
                let far = other.at.dist(a.at);
                if other.kind() == Shell && snail && fits && (wants || far < 60.0) && far < 260.0 {
                    far
                } else {
                    f32::MAX
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 40;
                return;
            }
        }
        if a.doing == Wander && self.rng.chance(0.6) {
            let speed = self.rng.range(12.0, 55.0);
            self.wander(a, weather, speed);
        }
    }

    fn shrimp(&mut self, a: &mut Animal, weather: &Weather) {
        if self.escape_ebb(a, weather, 120.0) {
            return;
        }
        if weather.level > PASSABLE && self.rng.chance(1.0 / 2500.0) {
            a.gone = true;
            return;
        }
        a.doing = Wander;
        if self.minute < a.shy || !self.rng.chance(if weather.dark() { 0.5 } else { 0.22 }) {
            return;
        }
        let weeds = self.animals.iter();
        let weeds = weeds.filter(|b| is_cover(b.kind()));
        let weed = nearest(weeds.map(|b| b.at), a.at);
        let step = self.rng.range(12.0, 70.0);
        // Under cover by day.
        if a.at.dist(weed) > 80.0 && self.rng.chance(if weather.dark() { 0.1 } else { 0.7 }) {
            self.go_to(a, weather, weed, step);
        } else {
            a.heading += self.rng.range(-1.5, 1.5);
            self.wander(a, weather, step);
        }
    }

    fn fish(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if a.doing == Eat {
            if self.minute >= a.until {
                self.finish_eating(a, weather, log);
                a.doing = Rest;
            }
            return;
        }
        if self.escape_ebb(a, weather, 200.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 220.0, log);
        }
        let out = self.minute >= a.shy
            && (weather.dark() || weather.level > 90.0)
            && !weather.too_cold_for(a.id(), self.minute);
        if !out {
            return self.hide(a, weather, 220.0, log);
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        if a.doing == Seek {
            match self.chase(a, weather, 170.0) {
                Chase::There => self.start_eating(a, 2),
                Chase::Going => {}
                Chase::Lost => a.doing = Wander,
            }
            return;
        }
        a.doing = Wander;
        if a.food < 0.6 && self.rng.chance(0.02) {
            a.target = self.pick(a, weather, |prey| match prey.kind() {
                Shrimp if prey.at.dist(a.at) < 320.0 => prey.at.dist(a.at),
                _ => f32::MAX,
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 8;
            }
        } else if self.rng.chance(0.25) {
            let speed = self.rng.range(30.0, 160.0);
            self.wander(a, weather, speed);
        }
    }

    /// A shag-rug nudibranch, here for the anemones, or an opalescent one for the small
    /// ones that grow in clusters.
    fn slug(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        let (food, quick, scraps) = if a.kind() == Slug {
            (Anemone, 1.0, 16.0)
        } else {
            (Cluster, 1.7, 9.0)
        };
        if a.doing == Eat {
            if self.minute < a.until {
                return;
            }
            a.doing = Rest;
            a.until = self.minute + self.rng.minutes(10 * HOUR, 20 * HOUR);
            a.food = 1.0;
            if let Some(j) = self.find(a.target) {
                let eaten = &mut self.animals[j];
                eaten.held = 0;
                eaten.size *= 0.72;
                eaten.food *= 0.6;
                let (who, at) = (eaten.who, eaten.at);
                let what = if eaten.size < scraps {
                    eaten.gone = true;
                    What::Ate
                } else {
                    What::Nibbled
                };
                log.push(event(self.minute, what, Some(a.who), Some(who), at));
            }
            a.target = 0;
            return;
        }
        if self.escape_ebb(a, weather, 16.0) {
            return;
        }
        match a.doing {
            Leave => self.leave(a, weather, 20.0, log),
            Seek => match self.chase(a, weather, 9.0 * quick) {
                Chase::There => {
                    let minutes = self.rng.minutes(7 * HOUR, 12 * HOUR);
                    self.start_eating(a, minutes);
                }
                Chase::Going => {}
                Chase::Lost => a.doing = Rest,
            },
            _ if self.minute < a.until => {
                if a.doing == Wander {
                    self.wander(a, weather, 8.0 * quick);
                }
            }
            _ => {
                if self.minute > a.came + 4 * DAY {
                    a.doing = Leave;
                    return;
                }
                a.target = self.pick(a, weather, |prey| {
                    if prey.kind() == food {
                        prey.at.dist(a.at)
                    } else {
                        f32::MAX
                    }
                });
                a.doing = if a.target == 0 { Wander } else { Seek };
                a.until = self.minute + 6 * HOUR;
            }
        }
    }

    /// Those with a spot of their own graze around it, and are back on it before the tide is
    /// out. Chitons and cowries do so at night.
    fn limpet(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        let speed = 4.5 + a.size * 0.05;
        if a.food <= 0.0 && self.rng.chance(1.0 / DAY as f32) {
            a.gone = true;
            log.push(event(self.minute, What::Starved, Some(a.who), None, a.at));
            if matches!(a.kind(), Limpet | Opihi) {
                self.drop_shell(weather, a.who, a.size, a.at);
            }
            return;
        }
        if weather.depth(a.at) < 0.0 {
            a.doing = Shut;
            a.until = self.minute + 1;
            return;
        }
        let hunters = [
            Star, Crab, ShoreCrab, Ochre, Striped, Octopus, Aama, Lobster,
        ];
        if self.threat(a, 70.0, &hunters).is_some() {
            a.doing = Shut;
            a.until = self.minute + 12;
            return;
        }
        if a.doing == Shut && self.minute < a.until {
            return;
        }
        let far = a.at.dist(a.home);
        // The time it takes to get back, by how fast the sea can fall.
        let late = weather.ebbing
            && weather.level < (50.0 + far * 0.55 / weather.pace().min(1.0)) * weather.place.haste;
        if a.doing == Seek || a.doing == Shut || far > 120.0 || late {
            if far > 3.0 {
                a.doing = Seek;
                self.go_to(a, weather, a.home, speed * 1.2);
            } else if a.doing != Rest || self.minute >= a.until {
                a.doing = Rest;
                a.until = self.minute + self.rng.minutes(30, 150);
            }
            return;
        }
        if self.minute >= a.until {
            if a.doing == Graze {
                a.doing = Seek;
                return;
            }
            let day = if matches!(a.kind(), Chiton | Cowrie) {
                2.0
            } else {
                0.5
            };
            let lazy = if weather.dark() { 0.2 } else { day } * (0.4 + a.food);
            a.doing = if self.rng.chance(lazy) { Rest } else { Graze };
            a.until = self.minute + self.rng.minutes(40, 160);
        }
        if a.doing == Rest {
            return;
        }
        let heading = self.greener(a);
        if !self.steer(a, weather, heading, weather.speed(a.kind(), speed)) {
            a.heading = turn(0.0, a.heading + self.rng.range(1.5, 4.5));
        }
        let eaten = self.mow(a.at, 0, 60);
        a.food = (a.food + eaten * 0.007).min(1.0);
        a.size += eaten * 0.0006;
    }

    /// Where a lumpfish holds on to a rockweed.
    fn hold(a: &Animal, weed: &Animal) -> V2 {
        let turn = unit(hash(u64::from(a.id()), u64::from(weed.id()), 5)) * TAU;
        weed.at + V2::polar(turn, weed.size * 0.24)
    }

    /// A young lumpfish swims badly, and so holds on to rockweed most of the time.
    fn lumpfish(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if self.escape_ebb(a, weather, 110.0) {
            return;
        }
        a.size += 0.35 / DAY as f32;
        let passable = weather.level > PASSABLE + 10.0 && !weather.ebbing;
        if a.doing == Leave && weather.level > PASSABLE {
            return self.leave(a, weather, 110.0, log);
        }
        if passable && (weather.cold || self.tires_of_it(a, weather)) {
            a.doing = Leave;
            return;
        }
        if let Some(from) = self.threat(a, 60.0, &[Crab, ShoreCrab, Fish, Lobster]) {
            a.doing = Wander;
            a.target = 0;
            a.until = self.minute + 3;
            self.steer(a, weather, (a.at - from).angle(), 110.0);
            return;
        }
        if a.doing == Seek {
            let weed = self.find(a.target).map(|j| self.animals[j]);
            let Some(weed) = weed else {
                a.doing = Wander;
                return;
            };
            let spot = Self::hold(a, &weed);
            if a.at.dist(spot) < 4.0 {
                a.doing = Rest;
                a.target = 0;
                a.until = self.minute + self.rng.minutes(40, 5 * HOUR);
            } else if self.minute >= a.until || !self.go_to(a, weather, spot, 55.0) {
                a.doing = Wander;
                a.until = self.minute + 5;
            }
            return;
        }
        if self.minute < a.until || self.minute < a.shy {
            if a.doing != Rest {
                a.doing = Wander;
                self.wander(a, weather, 25.0);
            }
            return;
        }
        // One that stays under water at low tide, and not the one it is on.
        let weeds: Vec<u32> = self
            .animals
            .iter()
            .filter(|b| matches!(b.kind(), Weed | Kelp))
            .filter(|b| {
                let spot = Self::hold(a, b);
                inside(spot) && weather.rock.at(spot) < -30.0 && spot.dist(a.at) > 5.0
            })
            .map(Animal::id)
            .collect();
        a.doing = Wander;
        a.until = self.minute + 20;
        if !weeds.is_empty() {
            a.target = weeds[self.rng.below(weeds.len())];
            a.doing = Seek;
            a.until = self.minute + 60;
        }
    }

    /// A bird, as it walks around the pool.
    fn wader(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if a.doing == Eat {
            self.finish_eating(a, weather, log);
            a.doing = Wander;
            // One more, or enough for today.
            a.claw += 1;
        }
        let full = a.claw >= 2 + (a.id() % 3) as u8;
        if self.minute >= a.until || full || !weather.cut_off() || weather.sun < 0.0 {
            a.gone = true;
            log.push(event(self.minute, What::Left, Some(a.who), None, a.at));
            return;
        }
        if a.doing == Seek {
            match self.chase_ashore(a, weather) {
                Chase::There => self.start_eating(a, 1),
                Chase::Going => {}
                Chase::Lost => a.doing = Wander,
            }
            return;
        }
        a.doing = Wander;
        let small = a.kind() != Oystercatcher;
        let reach = if small { 420.0 } else { 700.0 };
        if self.rng.chance(0.3) {
            a.target = self.pick(a, weather, |prey| {
                let far = prey.at.dist(a.at);
                if far > reach || weather.depth(prey.at) > wading(a.kind()) {
                    return f32::MAX;
                }
                match prey.kind() {
                    Mussel if !small => far,
                    Limpet | Chiton if !small => far * 0.7,
                    _ if !small => f32::MAX,
                    Periwinkle if prey.size < 17.0 => far,
                    Mussel if prey.size < 24.0 => far * 1.2,
                    Limpet if prey.size < 13.0 => far * 2.0,
                    Nerite if prey.size < 14.0 => far,
                    Opihi if prey.size < 25.0 => far * 1.4,
                    Smooth => far,
                    Dogwhelk if prey.size < 19.0 => far * 1.2,
                    Shrimp => far * 1.5,
                    _ => f32::MAX,
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                return;
            }
        }
        if self.rng.chance(0.7) {
            let speed = self.rng.range(60.0, 220.0);
            self.wander(a, weather, speed);
        }
    }

    /// Blood stars take specks of food off sponges, for hours, and then go on to the next one.
    fn blood_star(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if self.escape_ebb(a, weather, 18.0) {
            return;
        }
        match a.doing {
            Leave => return self.leave(a, weather, 22.0, log),
            Seek => {
                match self.chase(a, weather, 9.0) {
                    Chase::There => {
                        a.doing = Graze;
                        a.target = 0;
                        a.until = self.minute + self.rng.minutes(6 * HOUR, 20 * HOUR);
                    }
                    Chase::Going => {}
                    Chase::Lost => {
                        a.doing = Wander;
                        a.until = self.minute + HOUR;
                    }
                }
                return;
            }
            _ => {}
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        if a.doing == Wander {
            self.wander(a, weather, 7.0);
        }
        if self.minute < a.until {
            return;
        }
        // Not the one it comes from.
        a.target = self.pick(a, weather, |other| {
            let far = other.at.dist(a.at);
            if other.kind() == Crumb && far > 120.0 {
                far
            } else {
                f32::MAX
            }
        });
        a.doing = if a.target == 0 || self.rng.chance(0.3) {
            Wander
        } else {
            Seek
        };
        a.until = self.minute + if a.doing == Seek { 6 * HOUR } else { 2 * HOUR };
    }

    /// A small fish that sits still and looks like the rock, or like a ribbon under the weed.
    /// It knows its own crevice, and is back in it when the tide goes out.
    fn sculpin(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if a.doing == Eat {
            if self.minute >= a.until {
                self.finish_eating(a, weather, log);
                a.doing = Rest;
                a.until = self.minute + 10;
            }
            return;
        }
        if weather.rock.at(a.home) > -35.0 {
            // It came in just now, and picks one.
            let i = self.rng.below(weather.rock.nooks.len());
            a.home = weather.rock.nooks[i];
        }
        if self.escape_ebb(a, weather, 200.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 200.0, log);
        }
        let low = weather.cut_off()
            || (weather.ebbing && weather.level < 2.0 * LEAVING * weather.place.haste);
        if low || self.minute < a.shy {
            a.target = 0;
            if a.at.dist(a.home) < 12.0 {
                a.doing = Hide;
            } else {
                a.doing = Wander;
                if !self.go_to(a, weather, a.home, 170.0) {
                    self.wander(a, weather, 90.0);
                }
            }
            return;
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        if a.doing == Seek {
            match self.chase(a, weather, 170.0) {
                Chase::There => self.start_eating(a, 2),
                Chase::Going => {}
                Chase::Lost => a.doing = Wander,
            }
            return;
        }
        if a.food < 0.7 && self.rng.chance(0.03) {
            a.target = self.pick(a, weather, |prey| match prey.kind() {
                Shrimp if prey.at.dist(a.at) < 260.0 => prey.at.dist(a.at),
                _ => f32::MAX,
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 6;
                return;
            }
        }
        // A hop now and then.
        a.doing = Rest;
        if self.rng.chance(0.12) {
            a.doing = Wander;
            let hop = self.rng.range(30.0, 130.0);
            self.wander(a, weather, hop);
        }
    }

    /// Hopkins' rose. What it eats grows in patches that are not in here, so it goes from
    /// one spot to the next. It lays its eggs within days, and does not live long.
    fn rose(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if self.escape_ebb(a, weather, 12.0) {
            return;
        }
        if a.doing == Leave && weather.level > PASSABLE {
            return self.leave(a, weather, 16.0, log);
        }
        let passable = weather.level > PASSABLE + 25.0 && !weather.ebbing;
        let settled = self.minute >= a.came + 2 * DAY;
        if passable
            && settled
            && ((weather.cold && self.rng.chance(0.002)) || self.tires_of_it(a, weather))
        {
            a.doing = Leave;
            return;
        }
        if self.minute >= a.until {
            if a.claw == 0 && self.minute > a.came + DAY && self.rng.chance(0.1) {
                a.claw = 1;
                log.push(event(self.minute, What::Laid, Some(a.who), None, a.at));
            }
            a.doing = if self.rng.chance(0.65) { Graze } else { Wander };
            a.until = self.minute + self.rng.minutes(30, 4 * HOUR);
        }
        if a.doing == Wander {
            self.wander(a, weather, 5.0);
        }
    }

    /// An octopus, or a moray eel: in a crevice by day, and after crabs at night. An octopus
    /// eats snails too.
    fn octopus(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if a.doing == Eat {
            if self.minute >= a.until {
                self.finish_eating(a, weather, log);
                a.doing = Rest;
            }
            return;
        }
        if self.escape_ebb(a, weather, 220.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 230.0, log);
        }
        // It stays for a night or a few, and goes as it came.
        let nights = 1 + a.id() % 4;
        if self.minute > a.came + nights * DAY
            && weather.dark()
            && !weather.ebbing
            && weather.level > PASSABLE + 25.0
        {
            a.doing = Leave;
            return;
        }
        if self.minute < a.shy || !weather.dark() || a.food > 0.85 {
            return self.hide(a, weather, 180.0, log);
        }
        if a.doing == Seek {
            match self.chase(a, weather, 240.0) {
                Chase::There => {
                    let minutes = self.rng.minutes(15, 60);
                    self.start_eating(a, minutes);
                }
                Chase::Going => {}
                Chase::Lost => a.doing = Wander,
            }
            return;
        }
        a.doing = Wander;
        if self.rng.chance(0.03) {
            a.target = self.pick(a, weather, |prey| {
                let far = prey.at.dist(a.at);
                match prey.kind() {
                    Striped | Aama => far,
                    Turban => far * 1.8,
                    Hermit if a.kind() == Octopus => far * 1.8,
                    Shrimp | Sculpin | Blenny => far * 3.0,
                    _ => f32::MAX,
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 30;
            }
        } else if self.rng.chance(0.55) {
            let speed = self.rng.range(25.0, 120.0);
            self.wander(a, weather, speed);
        }
    }

    /// A cauliflower coral feeds at night. All of them spawn on the same mornings of the year.
    fn coral(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        let before = a.doing;
        a.doing = if weather.depth(a.at) < 4.0 {
            Shut
        } else if weather.spawning {
            Spawn
        } else if weather.dark() {
            Open
        } else {
            Rest
        };
        let first = self.animals.iter().find(|b| b.kind() == Coral);
        if a.doing == Spawn && before != Spawn && first.is_some_and(|b| b.id() == a.id()) {
            log.push(event(self.minute, What::Spawned, Some(a.who), None, a.at));
        }
    }

    /// A rock-boring urchin sits in its hole and scrapes what is within reach, and a brittle
    /// star puts its arms out from under a stone at night.
    fn stay_in(&mut self, a: &mut Animal, weather: &Weather) {
        let (_, large) = weather.sizes(a.kind());
        if a.size < large {
            a.size += large / (60.0 * DAY as f32);
        }
        let dark = weather.dark();
        a.doing = match a.kind() {
            Borer if dark => Graze,
            Borer => Rest,
            _ if dark => Open,
            _ => Hide,
        };
        if a.kind() == Borer {
            self.mow(a.at, 2, if dark { 3 } else { 1 });
        }
    }

    /// A blenny knows the hollows around it, and leaps over the rock from one to the next when
    /// something comes near.
    fn blenny(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if weather.rock.at(a.home) > -30.0 {
            a.home = nearest(weather.rock.nooks.iter().copied(), a.at);
        }
        if self.escape_ebb(a, weather, 200.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 200.0, log);
        }
        let chased = self.threat(a, 90.0, &[Aama, Moray]).is_some();
        let leaps = if chased { 0.05 } else { 1.0 / 14_000.0 };
        if weather.cut_off() && self.minute >= a.shy && !weather.dark() && self.rng.chance(leaps) {
            let others = weather.rock.nooks.iter().copied();
            let others: Vec<V2> = others
                .filter(|nook| (140.0..480.0).contains(&nook.dist(a.at)))
                .collect();
            if !others.is_empty() {
                let to = others[self.rng.below(others.len())];
                a.heading = turn(0.0, (to - a.at).angle());
                a.at = to;
                a.home = to;
                a.doing = Wander;
                a.shy = self.minute + 10 * HOUR;
                log.push(event(self.minute, What::Leapt, Some(a.who), None, to));
                return;
            }
        }
        if weather.dark() {
            // Beside the middle of the hollow, where a crab may sit.
            let beside = V2::polar(unit(hash(u64::from(a.id()), 5, 9)) * TAU, 45.0);
            let bed = Some(a.home + beside).filter(|bed| weather.rock.at(*bed) < -35.0);
            let bed = bed.unwrap_or(a.home);
            if a.at.dist(bed) < 12.0 {
                a.doing = Hide;
            } else {
                a.doing = Wander;
                if !self.go_to(a, weather, bed, 170.0) {
                    self.wander(a, weather, 90.0);
                }
            }
            return;
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        a.doing = Rest;
        if self.rng.chance(0.25) {
            a.doing = Graze;
            let hop = self.rng.range(20.0, 100.0);
            self.wander(a, weather, hop);
            a.food = (a.food + self.mow(a.at, 0, 35) * 0.04).min(1.0);
        }
    }

    /// Young convict tangs graze in a school by day, and spend the night in a corner. The one
    /// that has been there the longest leads.
    fn tang(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if self.escape_ebb(a, weather, 210.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 220.0, log);
        }
        let first = self.animals.iter().find(|b| b.kind() == Tang && !b.gone);
        let (leader, lead) = first.map_or((a.id(), a.at), |b| (b.id(), b.at));
        if self.minute < a.shy || weather.dark() {
            let nook = nearest(weather.rock.nooks.iter().copied(), lead);
            if a.at.dist(nook) < 45.0 {
                a.doing = Hide;
            } else {
                a.doing = Wander;
                if !self.go_to(a, weather, nook, 200.0) {
                    self.wander(a, weather, 90.0);
                }
            }
            return;
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        if a.id() != leader && a.at.dist(lead) > 120.0 {
            a.doing = Wander;
            let beside = unit(hash(u64::from(a.id()), 3, 7)) * TAU;
            self.go_to(a, weather, lead + V2::polar(beside, 55.0), 160.0);
            return;
        }
        a.doing = Graze;
        if self.rng.chance(0.4) {
            let heading = self.greener(a);
            let step = self.rng.range(12.0, 70.0);
            if !self.steer(a, weather, heading, weather.speed(Tang, step)) {
                a.heading = turn(0.0, a.heading + self.rng.range(1.5, 4.5));
            }
            a.food = (a.food + self.mow(a.at, 0, 35) * 0.05).min(1.0);
        }
    }

    /// Hours on one spot, and then on to the next across the sand it eats its way through.
    fn cucumber(&mut self, a: &mut Animal, weather: &Weather) {
        if a.doing == Graze {
            if self.minute >= a.until
                || a.at.dist(a.home) < 6.0
                || !self.go_to(a, weather, a.home, 3.5)
            {
                a.doing = Rest;
                a.until = self.minute + self.rng.minutes(HOUR, 6 * HOUR);
            }
        } else if self.minute >= a.until {
            // Never over rock that the tide may leave dry.
            let deep = |to: V2| {
                (1..8).all(|i| {
                    let between = a.at + (to - a.at) * (i as f32 / 8.0);
                    weather.rock.at(between) < -90.0
                })
            };
            a.until = self.minute + 3 * HOUR;
            let spot = self.sand(weather, a.at, 300.0).filter(|to| {
                let mut others = self.animals.iter().filter(|b| b.kind() == Cucumber);
                let far = |b: &Animal| b.at.dist(*to).min(b.home.dist(*to));
                deep(*to) && others.all(|b| b.id() == a.id() || far(b) > APART)
            });
            if let Some(spot) = spot {
                a.home = spot;
                a.doing = Graze;
            }
        }
    }

    /// A male horseshoe crab goes where the female pulls it.
    fn hold_on(&mut self, a: &mut Animal) {
        let Some(female) = self.find(a.target).map(|j| self.animals[j]) else {
            a.gone = true;
            return;
        };
        // Its front lies over her back end.
        let behind = female.size * 0.17 + a.size * 0.28;
        let at = female.at - V2::polar(female.heading, behind);
        a.at = V2::new(at.x.clamp(1.0, WIDTH - 1.0), at.y.clamp(1.0, HEIGHT - 1.0));
        a.heading = female.heading;
        a.doing = female.doing;
        a.gone = female.gone;
    }

    /// A female digs a few nests in the sand, and is off before the tide is out.
    fn horseshoe(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        const NESTS: u8 = 3;
        if self.escape_ebb(a, weather, 60.0) {
            a.claw = NESTS;
            return;
        }
        if a.claw >= NESTS || (weather.ebbing && weather.level < 170.0) {
            a.claw = NESTS;
            a.doing = Leave;
            return self.leave(a, weather, 75.0, log);
        }
        if a.doing == Seek {
            if a.at.dist(a.home) < 8.0 {
                a.doing = Rest;
                a.until = self.minute + self.rng.minutes(12, 25);
            } else if self.minute >= a.until || !self.go_to(a, weather, a.home, 60.0) {
                a.claw = NESTS;
            }
        } else if self.minute >= a.until {
            if a.claw == 0 {
                log.push(event(self.minute, What::Laid, Some(a.who), None, a.at));
            }
            a.claw += 1;
            if let Some(next) = self.sand(weather, a.at, 220.0) {
                a.home = next;
                a.doing = Seek;
                a.until = self.minute + 30;
            } else {
                a.claw = NESTS;
            }
        }
    }

    /// Up to where the bill reaches the prey.
    fn chase_ashore(&mut self, a: &mut Animal, weather: &Weather) -> Chase {
        let prey = self.find(a.target).map(|j| self.animals[j]);
        let Some(prey) = prey.filter(|p| !p.gone && p.held == 0) else {
            a.target = 0;
            return Chase::Lost;
        };
        let way = prey.at - a.at;
        let far = way.len();
        let bill = a.size * 0.5;
        if (far - bill).abs() < 12.0 {
            a.heading = turn(0.0, way.angle());
            return Chase::There;
        }
        let (heading, step) = if far > bill {
            (way.angle(), (far - bill).min(240.0))
        } else {
            (way.angle() + PI, bill - far)
        };
        if self.steer(a, weather, heading, step) {
            Chase::Going
        } else {
            a.target = 0;
            Chase::Lost
        }
    }
}

fn event(minute: u32, what: What, who: Option<Who>, other: Option<Who>, at: V2) -> Event {
    Event {
        minute,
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

/// The most algae a cell can carry: patchy, and little where it dries out.
fn most_film(weather: &Weather, cell: usize) -> u8 {
    let (x, y) = ((cell % COLUMNS) as f32, (cell / COLUMNS) as f32);
    let patch = 0.35 + 0.65 * noise(weather.seed ^ 21, x / 9.0, y / 9.0);
    let height = weather.rock.heights[cell];
    let wet = 1.0 - 0.75 * smooth(-10.0, 70.0, height);
    let sand = if height < -160.0 { 0.35 } else { 1.0 };
    (255.0 * patch * wet * sand) as u8
}
