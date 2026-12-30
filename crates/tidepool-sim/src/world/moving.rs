//! Getting around, and out of the way.

use super::{
    DAY, Weather, World, arrivals::PASSABLE, birds::wading, event, inside, is_hunter, nearest,
};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::{PI, V2, turn};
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
        Crab | Slug | Lumpfish | Sculpin | Octopus | Blenny | Moray | Gunnel => 15.0,
        Star | ShoreCrab | BloodStar => 12.0,
        _ => 9.0,
    }
}

/// Seaweed that hides what is under it.
pub(super) fn is_cover(kind: Kind) -> bool {
    matches!(kind, Weed | Limu | Moss | Kelp)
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
            log.push(event(self.minute, What::Left, Some(a.who), None, a.at));
        } else {
            self.go_to(a, weather, edge, speed);
        }
    }

    /// Leaves now and then, and when there is nothing to eat.
    pub(super) fn tires_of_it(&mut self, a: &Animal, weather: &Weather) -> bool {
        let days = weather.rules.of(a.kind(), Trait::Stays);
        let hungry = if a.food < 0.08 { 20.0 } else { 1.0 };
        weather.level > PASSABLE + 25.0
            && !weather.ebbing
            && days > 0.0
            && self.rng.chance(4.0 * hungry / (days * DAY as f32))
    }

    pub(super) fn threat(&self, a: &Animal, reach: f32, kinds: &[Kind]) -> Option<V2> {
        debug_assert!(kinds.iter().all(|kind| is_hunter(*kind)));
        self.hunters
            .iter()
            .map(|i| &self.animals[*i as usize])
            .filter(|b| {
                kinds.contains(&b.kind())
                    && !b.gone
                    && matches!(b.doing, Seek | Wander)
                    && b.at.dist(a.at) < reach
            })
            .map(|b| b.at)
            .next()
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
