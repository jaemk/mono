//! Getting around, and out of the way.

use super::{
    DAY, Weather, World, arrivals::PASSABLE, birds::wading, event, inside, is_hunter, nearest,
};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::{PI, V2, hash, turn, unit};
use crate::rock::{HEIGHT, WIDTH};
use crate::rules::Trait;

use Doing::*;
use Kind::*;

/// When the sea falls to this, it is about 20 minutes until the pool is cut off.
pub(super) const LEAVING: f32 = 70.0;

pub(super) fn needed_depth(kind: Kind) -> f32 {
    match kind {
        Fish | Lobster => 25.0,
        Urchin | GreenUrchin => 20.0,
        Tang => 20.0,
        Crab | Slug | Lumpfish | Sculpin | Octopus | Blenny | Moray | Gunnel | Goby => 15.0,
        Star | ShoreCrab | BloodStar => 12.0,
        _ => 9.0,
    }
}

/// Seaweed that hides what is under it.
pub(super) fn is_cover(kind: Kind) -> bool {
    matches!(kind, Weed | Limu | Moss | Kelp | Fork)
}

impl World {
    /// Moves toward `heading`, around what is in the way. False when stuck.
    pub(super) fn steer(
        &mut self,
        a: &mut Animal,
        weather: &Weather,
        heading: f32,
        step: f32,
    ) -> bool {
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

    pub(super) fn go_to(
        &mut self,
        a: &mut Animal,
        weather: &Weather,
        goal: V2,
        speed: f32,
    ) -> bool {
        let way = goal - a.at;
        let far = way.len();
        let speed = weather.speed(a.kind(), speed);
        far > 1.0 && self.steer(a, weather, way.angle(), speed.min(far))
    }

    pub(super) fn wander(&mut self, a: &mut Animal, weather: &Weather, speed: f32) {
        let speed = weather.speed(a.kind(), speed);
        let heading = a.heading + self.rng.range(-0.6, 0.6);
        if !self.steer(a, weather, heading, speed) {
            a.heading = turn(0.0, a.heading + PI * self.rng.range(0.6, 1.4));
        }
    }

    /// Takes an animal that needs water back to it before the tide is out.
    /// True when that is what it did.
    pub(super) fn escape_ebb(&mut self, a: &mut Animal, weather: &Weather, speed: f32) -> bool {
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
    pub(super) fn leave(
        &mut self,
        a: &mut Animal,
        weather: &Weather,
        speed: f32,
        log: &mut Vec<Event>,
    ) {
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
            let what = if weather.logic.winters && self.one_too_many(a, weather) {
                What::WentDeeper
            } else {
                What::Left
            };
            log.push(event(self.minute, what, Some(a.who), None, a.at));
        } else {
            self.go_to(a, weather, edge, speed);
        }
    }

    /// Whether an animal leaves with this tide, whatever it is doing. Each day may be its last, by a
    /// chance that is the same all day, and it goes with the first tide it can take after that. One
    /// with nothing to eat goes sooner.
    pub(super) fn moves_on(&mut self, a: &Animal, weather: &Weather) -> bool {
        /// After this long it stays after all.
        const WAITS: u32 = 5 * DAY;
        let days = weather.rules.of(a.kind(), Trait::Stays);
        if days <= 0.0
            || !a.kind().comes_and_goes()
            || matches!(a.doing, Leave | Eat | Winter)
            || weather.level <= PASSABLE + 25.0
            || weather.ebbing
            || self.minute < a.shy
            || (matches!(a.kind(), Blenny | Tang) && weather.dark())
            || (a.kind() == Rose && self.minute < a.came + 2 * DAY)
            || weather.too_cold_for(a.id(), self.minute)
            // It barely moves by then.
            || (weather.logic.winters && a.kind() == Star && weather.about(Star) < 0.5)
        {
            return false;
        }
        let last = |ago: u32| {
            // Not at the same time of day for all.
            let day = (u64::from(self.minute - ago) + u64::from(a.id()) * 97) / u64::from(DAY);
            unit(hash(self.seed ^ 41, u64::from(a.id()), day)) * days < 1.0
        };
        let since = (self.minute - a.came).min(WAITS - 1);
        (0..=since).step_by(DAY as usize).any(last)
            || (a.food < 0.08 && self.rng.chance(80.0 / (days * DAY as f32)))
    }

    /// Leaves now and then, and when there is nothing to eat. See `moves_on` for what came after it.
    pub(super) fn tires_of_it(&mut self, a: &Animal, weather: &Weather) -> bool {
        let days = weather.rules.of(a.kind(), Trait::Stays);
        let hungry = if a.food < 0.08 { 20.0 } else { 1.0 };
        !weather.logic.stays_in_days
            && weather.level > PASSABLE + 25.0
            && !weather.ebbing
            && days > 0.0
            && self.rng.chance(4.0 * hungry / (days * DAY as f32))
    }

    /// Where one of those kinds is about that is close enough.
    pub(super) fn threat(
        &self,
        a: &Animal,
        weather: &Weather,
        reach: f32,
        kinds: &[Kind],
    ) -> Option<V2> {
        debug_assert!(kinds.iter().all(|kind| is_hunter(*kind)));
        let mut near = self
            .hunters
            .iter()
            .map(|i| &self.animals[*i as usize])
            .filter(|b| {
                kinds.contains(&b.kind())
                    && !b.gone
                    && matches!(b.doing, Seek | Wander)
                    && b.at.dist(a.at) < reach
            })
            .map(|b| b.at);
        if weather.logic.flees_nearest {
            near.min_by(|p, q| p.dist(a.at).total_cmp(&q.dist(a.at)))
        } else {
            near.next()
        }
    }

    /// Back to a nook, where a crab also changes its shell.
    pub(super) fn hide(
        &mut self,
        a: &mut Animal,
        weather: &Weather,
        speed: f32,
        log: &mut Vec<Event>,
    ) {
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
                                | Shanny
                                | Goby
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
            a.size = weather.grown(a, a.size * 1.2);
            a.shy = self.minute + 2 * DAY;
            log.push(event(self.minute, What::Molted, Some(a.who), None, a.at));
            let mut at = a.at + V2::polar(a.heading, old * 0.9);
            if weather.logic.husks_stay_in {
                at = V2::new(
                    at.x.clamp(20.0, WIDTH - 20.0),
                    at.y.clamp(20.0, HEIGHT - 20.0),
                );
            }
            self.add(weather, Husk, at);
            if let Some(husk) = self.animals.last_mut() {
                husk.grew_it = a.who;
                husk.size = old;
                husk.heading = a.heading;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chapter::Chapter;
    use crate::place::QUONNIE;
    use crate::readings::Reading;
    use crate::simulation::Simulation;
    use crate::surroundings::Surroundings;

    const HERE: V2 = V2::new(600.0, 400.0);

    /// Just after high water in winter, by each simulation: one of a kind, and two green crabs, the
    /// first of them farther away.
    fn between_crabs(kind: Kind, check: impl Fn(&Simulation, &mut World, Animal, &Weather)) {
        let chapter = Chapter::first(&QUONNIE);
        let mut around = Surroundings::new(&QUONNIE, 1, chapter.start, &chapter);
        around.readings.put(Reading {
            from: chapter.start * 60 - 3600,
            water: Some(20),
            wind: None,
            cloud: None,
            surge: None,
            waves: None,
        });
        for simulation in Simulation::all() {
            let weather = around.weather(simulation.logic(), 5, chapter.start + 1);
            let mut world = World::new(5, chapter.start, 1, &weather);
            world.animals.clear();
            for (kind, far) in [(Crab, 55.0), (Crab, 20.0), (kind, 0.0)] {
                world.add(&weather, kind, HERE + V2::new(far, 0.0));
            }
            for a in &mut world.animals {
                a.doing = Wander;
            }
            world.look_around();
            let last = world.animals[2];
            check(&simulation, &mut world, last, &weather);
        }
    }

    #[test]
    fn the_nearest_one_is_the_threat() {
        between_crabs(Periwinkle, |simulation, world, snail, weather| {
            let from = world.threat(&snail, weather, 60.0, &[Crab]).unwrap();
            let far = if simulation.number() < 3 { 55.0 } else { 20.0 };
            assert_eq!(from.dist(HERE), far, "{simulation:?}");
            assert!(world.threat(&snail, weather, 15.0, &[Crab]).is_none());
        });
    }

    #[test]
    fn cold_water_slows_a_lumpfish_down() {
        between_crabs(Lumpfish, |simulation, world, mut fish, weather| {
            world.lumpfish(&mut fish, weather, &mut Vec::new());
            let fled = fish.at.dist(HERE);
            let slow = weather.speed(Lumpfish, 110.0);
            assert!(slow < 60.0, "{slow}");
            let expected = if simulation.number() < 3 { 110.0 } else { slow };
            assert!((fled - expected).abs() < 0.1, "{simulation:?}: {fled}");
        });
    }

    /// A gull took the snail in the last minute of the meal.
    #[test]
    fn there_is_nothing_to_eat_of_what_is_gone() {
        between_crabs(Periwinkle, |simulation, world, snail, weather| {
            let mut crab = world.animals[0];
            crab.target = snail.id();
            crab.food = 0.2;
            world.animals[2].gone = true;
            let mut log = Vec::new();
            world.finish_eating(&mut crab, weather, &mut log);
            assert_eq!(crab.target, 0);
            let fed = simulation.number() < 3;
            assert_eq!((crab.food > 0.2, log.is_empty()), (fed, !fed));
        });
    }
}
