//! Coming in with the tide, and going with it.

use super::{DAY, HOUR, Weather, World, event, inside};
use crate::animal::{Animal, Doing, KINDS, Kind, NAMELESS, Who};
use crate::log::{Event, What};
use crate::math::{TAU, V2};
use crate::names::NAMES;
use crate::rock::{HEIGHT, WIDTH};
use crate::rules::Trait;

use Doing::*;
use Kind::*;

/// With this much water over the rim, animals come and go. High water is 100 to
/// 500 mm over it.
pub(super) const PASSABLE: f32 = 60.0;

/// Between the middles of two sea cucumbers, so that they don't lie over each other.
pub(super) const APART: f32 = 190.0;

impl World {
    pub(super) fn add(&mut self, weather: &Weather, kind: Kind, at: V2) -> Who {
        let id = self.next_id;
        self.next_id += 1;
        let name = if kind.is_named() {
            self.pick_name(weather)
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

    /// An index into `NAMES`.
    fn pick_name(&mut self, weather: &Weather) -> u8 {
        // Another order in every pool: all of these share no factor with 144.
        let step = [29, 31, 37, 55, 67, 89, 103][(weather.seed % 7) as usize];
        let mut name = 0;
        // With more animals than names, some have to share one.
        for _ in 0..NAMES.len() {
            let index = u64::from(self.next_name) * step + weather.seed / 7;
            name = (index % NAMES.len() as u64) as u8;
            self.next_name = self.next_name.wrapping_add(1);
            let taken = || self.animals.iter().any(|a| a.who.name == name);
            if !weather.logic.names_once || !taken() {
                break;
            }
        }
        name
    }

    /// A shell left on the rock, with nobody in it.
    pub(super) fn drop_shell(&mut self, weather: &Weather, grew_it: Who, size: f32, at: V2) {
        self.add(weather, Shell, at);
        if let Some(shell) = self.animals.last_mut() {
            shell.grew_it = grew_it;
            shell.size = size;
        }
    }

    /// A spot where a kind would settle, or start out.
    pub(super) fn find_place(&mut self, kind: Kind, weather: &Weather) -> Option<V2> {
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
            Coralweed => (-150.0, -30.0),
            Fork => (-150.0, -70.0),
            Beadlet => (-140.0, 40.0),
            // The pool is at level 0 when it is cut off, so this is water that stays 80 mm deep.
            Snakelocks => (-150.0, -80.0),
            Topshell => (-130.0, -10.0),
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

    pub(super) fn come_and_go(&mut self, weather: &Weather, log: &mut Vec<Event>) {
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
            let (count, about) = (counts[kind as usize], weather.about(kind));
            let free = if weather.logic.winters && about < 1.0 && kind != Star {
                // Not one that would have to go again.
                let room = room as f32 * about;
                if count as f32 + 1.0 > room {
                    0.0
                } else {
                    1.0 - count as f32 / room
                }
            } else {
                room.saturating_sub(count) as f32 / room as f32
            };
            if !self.rng.chance(chance * free * about) {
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

    pub(super) fn edge(&mut self) -> V2 {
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
}
