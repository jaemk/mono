//! Gulls, and the birds that wade.

use super::{HOUR, Weather, World, event, hunting::Chase};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::{PI, V2, turn};
use crate::rock::{HEIGHT, WIDTH};
use crate::rules::Trait;

use Doing::*;
use Kind::*;

/// A bird wades no deeper than this.
pub(super) fn wading(bird: Kind) -> f32 {
    if bird == Oystercatcher { 60.0 } else { 28.0 }
}

impl World {
    pub(super) fn gull(&mut self, weather: &Weather, log: &mut Vec<Event>) {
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
                    Crab | Star | Urchin | Fish | ShoreCrab | Striped | GreenUrchin | Shanny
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
                    | Shanny
                    | Goby
                    | Sucker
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
    pub(super) fn shorebird(&mut self, weather: &Weather, log: &mut Vec<Event>) {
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

    /// A bird, as it walks around the pool.
    pub(super) fn wader(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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
                    Barnacle if a.kind() == Turnstone => far * 1.2,
                    Periwinkle if prey.size < 17.0 => far,
                    Topshell if prey.size < 15.0 => far * 1.2,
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
