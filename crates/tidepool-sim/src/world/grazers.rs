//! Those that eat the algae off the rock, and the sea cucumbers.

use super::{DAY, HOUR, Weather, World, arrivals::APART, event};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::{V2, turn};
use crate::rock::{CELL, Rock};

use Doing::*;
use Kind::*;

impl World {
    pub(super) fn grazer(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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
            // It shies from a sea star or a crab that comes near, and from nothing else.
            Topshell => &[Star, Crab],
            _ => &[Star, Whelk, Crab, ShoreCrab, Lobster],
        };
        // From an ochre star's middle to the tip of an arm it is some way.
        let near = if a.kind() == Turban { 130.0 } else { 65.0 };
        if !urchin && let Some(from) = self.threat(a, weather, near, hunters) {
            a.doing = Wander;
            a.until = self.minute + 15;
            self.steer(a, weather, (a.at - from).angle(), speed * 1.8);
            return;
        }
        if self.minute >= a.until {
            // Out at night, more at rest by day, and busier with an empty stomach. Of the topshells
            // only a few move at any time.
            let still = match a.kind() {
                Topshell => 0.8,
                _ if weather.dark() => 0.25,
                _ => 0.55,
            };
            let lazy = still * (0.4 + a.food);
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
        a.size = weather.grown(a, a.size + eaten * 0.0006);
    }

    /// Those with a spot of their own graze around it, and are back on it before the tide is
    /// out. Chitons and cowries do so at night.
    pub(super) fn limpet(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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
        if self.threat(a, weather, 70.0, &hunters).is_some() {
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
        a.size = weather.grown(a, a.size + eaten * 0.0006);
    }

    /// Hours on one spot, and then on to the next across the sand it eats its way through.
    pub(super) fn cucumber(&mut self, a: &mut Animal, weather: &Weather) {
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
                let parts = if weather.logic.looks_ahead {
                    (a.at.dist(to) / CELL).ceil() as u32
                } else {
                    8
                };
                (1..parts).all(|i| {
                    let between = a.at + (to - a.at) * (i as f32 / parts as f32);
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
}
