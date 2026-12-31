//! Fish.

use super::{
    DAY, HOUR, Weather, World, arrivals::PASSABLE, event, hunting::Chase, inside, moving::LEAVING,
    nearest,
};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::{TAU, V2, hash, turn, unit};

use Doing::*;
use Kind::*;

impl World {
    pub(super) fn fish(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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

    /// Where a lumpfish holds on to a rockweed.
    fn hold(a: &Animal, weed: &Animal) -> V2 {
        let turn = unit(hash(u64::from(a.id()), u64::from(weed.id()), 5)) * TAU;
        weed.at + V2::polar(turn, weed.size * 0.24)
    }

    /// A young lumpfish swims badly, and so holds on to rockweed most of the time.
    pub(super) fn lumpfish(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if self.escape_ebb(a, weather, 110.0) {
            return;
        }
        a.size = weather.grown(a, a.size + 0.35 / DAY as f32);
        let passable = weather.level > PASSABLE + 10.0 && !weather.ebbing;
        if a.doing == Leave && weather.level > PASSABLE {
            return self.leave(a, weather, 110.0, log);
        }
        let unfit = weather.cold || weather.too_warm(0.0);
        if passable && (unfit || self.tires_of_it(a, weather)) {
            a.doing = Leave;
            return;
        }
        if let Some(from) = self.threat(a, weather, 60.0, &[Crab, ShoreCrab, Fish, Lobster]) {
            a.doing = Wander;
            a.target = 0;
            a.until = self.minute + 3;
            let speed = if weather.logic.slow_flight {
                weather.speed(Lumpfish, 110.0)
            } else {
                110.0
            };
            self.steer(a, weather, (a.at - from).angle(), speed);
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

    /// A small fish that sits still and looks like the rock, or like a ribbon under the weed.
    /// It knows its own crevice, and is back in it when the tide goes out.
    pub(super) fn sculpin(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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
        let (shanny, goby) = (a.kind() == Shanny, a.kind() == Goby);
        // A shanny feeds while the tide comes in and at high water, and is back soon after.
        let early = if shanny { 3.0 } else { 2.0 };
        let low = weather.cut_off()
            || (weather.ebbing && weather.level < early * LEAVING * weather.place.haste);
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
        if weather.logic.rests && a.doing == Rest && self.minute < a.until {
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
        // It is mostly out by day.
        let sleepy = shanny && weather.dark();
        if a.food < 0.7 && self.rng.chance(if sleepy { 0.008 } else { 0.03 }) {
            a.target = self.pick(a, weather, |prey| {
                let far = prey.at.dist(a.at);
                if far >= 260.0 || shanny && weather.depth(prey.at) <= 15.0 {
                    return f32::MAX;
                }
                match prey.kind() {
                    // Barnacles most of all, and snails and mussels that fit into its mouth.
                    Barnacle if shanny => far,
                    Topshell | Limpet | Mussel if shanny && prey.size < a.size * 0.13 => far,
                    // Most are too large and too fast for a goby.
                    Shrimp if goby && prey.size > a.size * 0.4 => f32::MAX,
                    Shrimp if !shanny => far,
                    _ => f32::MAX,
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 6;
                return;
            }
        }
        // A hop now and then. A goby sits still more, and hops less far.
        a.doing = Rest;
        let hops = match a.kind() {
            Goby => 0.05,
            _ if sleepy => 0.03,
            _ => 0.12,
        };
        if self.rng.chance(hops) {
            a.doing = Wander;
            let hop = if goby {
                self.rng.range(20.0, 80.0)
            } else {
                self.rng.range(30.0, 130.0)
            };
            self.wander(a, weather, hop);
            // Most of what a goby eats is too small to be drawn, amphipods and the like. A shanny
            // takes some of that, and algae.
            if goby {
                a.food = (a.food + 0.009).min(1.0);
            } else if shanny {
                a.food = (a.food + 0.002 + self.mow(a.at, 0, 15) * 0.05).min(1.0);
            }
        }
    }

    /// A Cornish sucker sits in its nook most of the time. With the tide in it dashes out for
    /// something to eat, by day or by night, and goes straight back.
    pub(super) fn sucker(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if weather.rock.at(a.home) > -35.0 {
            // It came in just now, and picks one.
            let i = self.rng.below(weather.rock.nooks.len());
            a.home = weather.rock.nooks[i];
        }
        if self.escape_ebb(a, weather, 120.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 120.0, log);
        }
        let low = weather.cut_off()
            || (weather.ebbing && weather.level < 2.0 * LEAVING * weather.place.haste);
        let away = a.at.dist(a.home);
        if a.doing == Wander && self.minute < a.until && !low {
            if away < 60.0 {
                self.wander(a, weather, 45.0);
            }
            return;
        }
        if away > 8.0 {
            a.doing = Wander;
            a.until = self.minute;
            if !self.go_to(a, weather, a.home, 120.0) {
                self.wander(a, weather, 30.0);
            }
            return;
        }
        a.doing = Hide;
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        if !low
            && self.minute >= a.shy
            && !weather.too_cold_for(a.id(), self.minute)
            && self.rng.chance(1.0 / 12.0)
        {
            a.doing = Wander;
            a.heading = self.rng.range(0.0, TAU);
            a.until = self.minute + self.rng.minutes(2, 4);
        }
    }

    /// A blenny knows the hollows around it, and leaps over the rock from one to the next when
    /// something comes near.
    pub(super) fn blenny(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if weather.rock.at(a.home) > -30.0 {
            a.home = nearest(weather.rock.nooks.iter().copied(), a.at);
        }
        if self.escape_ebb(a, weather, 200.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 200.0, log);
        }
        let chased = self.threat(a, weather, 90.0, &[Aama, Moray]).is_some();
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
    pub(super) fn tang(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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
}
