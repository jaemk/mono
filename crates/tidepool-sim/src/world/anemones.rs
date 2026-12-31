//! Anemones and corals, and those that live in a hole.

use super::{DAY, Weather, World, event, inside};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::{TAU, V2, smooth};
use crate::rules::Trait;

use Doing::*;
use Kind::*;

/// A beadlet in a pool moves to another spot about once in this many minutes.
const MOVES: f32 = 3.0 * DAY as f32;
/// How many of those that come to sit by another one fight with it.
const FIGHTS: f32 = 0.57;
/// Two beadlets closer than this may fight, in mm.
pub(super) const FIGHT_REACH: f32 = 60.0;
/// The one that lost is left alone for this many minutes.
const LEFT_ALONE: u32 = 2 * DAY;

/// From what size a kind splits in two, and in about how many minutes when it is well fed.
fn splits(kind: Kind) -> Option<(f32, f32)> {
    match kind {
        Anemone => Some((36.0, 8_000.0)),
        Cluster => Some((22.0, 8_000.0)),
        // Only in spring, so that most large ones do it once a year.
        Snakelocks => Some((100.0, 120.0 * DAY as f32)),
        _ => None,
    }
}

impl World {
    pub(super) fn anemone(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if weather.depth(a.at) < 10.0 {
            a.doing = Shut;
            a.until = self.minute + 5;
            return;
        }
        let kind = a.kind();
        if kind == Beadlet && a.doing == Wander {
            // On its way to a new spot, a little at a time. One that lost a fight first draws back
            // by 25 mm in some minutes. It stops for good where the tide leaves it dry.
            let since = self.minute + LEFT_ALONE - a.shy;
            if a.at.dist(a.home) > 2.0 {
                self.go_to(a, weather, a.home, if since <= 5 { 5.0 } else { 0.4 });
            } else {
                a.doing = Open;
                if a.shy <= self.minute && self.rng.chance(FIGHTS) {
                    self.fight(a, weather, log);
                }
            }
            return;
        }
        if self.minute < a.until {
            return;
        }
        a.doing = Open;
        let (_, large) = weather.sizes(kind);
        if !matches!(kind, Anemone | Dahlia | Beadlet) {
            // Algae live in these, and share what they make of the light.
            let light = smooth(5.0, 40.0, weather.sun) * (1.0 - 0.6 * weather.cloud);
            a.food = (a.food + light / (4.0 * DAY as f32)).min(1.0);
        }
        if kind == Beadlet && !weather.cut_off() {
            // Most of its food is what the waves wash onto it: dead animals, and small ones.
            a.food = (a.food + weather.pace() / (7.0 * DAY as f32)).min(1.0);
        }
        if weather.grows(a) {
            a.size += a.food * large / (40.0 * DAY as f32);
        }
        let reach = a.size * 0.6;
        let near = self
            .shrimps
            .iter()
            .map(|i| &self.animals[*i as usize])
            .filter(|b| b.held == 0 || !weather.logic.eaten_once)
            .find(|b| !b.gone && b.at.dist(a.at) < reach && (kind != Beadlet || b.size < a.size));
        // The large ones reach far, and most of what brushes past them gets away. Prawns nearly always
        // do.
        let luck = match kind {
            Green => 0.04,
            Snakelocks => 0.001,
            Beadlet => 0.01,
            _ => 0.25,
        };
        if let Some(shrimp) = near.map(Animal::id)
            && self.rng.chance(luck)
        {
            a.target = shrimp;
            self.finish_eating(a, weather, log);
            // A snakelocks never closes, and its tentacles are out for the next one.
            a.doing = if kind == Snakelocks { Open } else { Shut };
            a.until = self.minute + self.rng.minutes(40, 100);
        } else if kind == Beadlet && self.rng.chance(weather.pace() / MOVES) {
            if let Some(to) = self.spot_near(a.at, weather) {
                a.home = to;
                a.doing = Wander;
            }
        } else if let Some((size, minutes)) = splits(kind)
            && a.food > 0.8
            && a.size > size
            && self.count(kind)
                < weather.rules.count(kind, Trait::Room) + if kind == Snakelocks { 0 } else { 3 }
            && (kind != Snakelocks || weather.spring)
            && self.rng.chance(1.0 / minutes)
        {
            // A snakelocks comes apart lengthwise, in two of the same size.
            let (new, old, lowest) = match kind {
                Snakelocks => (0.7, 0.7, -80.0),
                _ => (0.4, 0.85, -30.0),
            };
            let at = a.at + V2::polar(self.rng.range(0.0, TAU), a.size * 0.95);
            if inside(at) && weather.rock.at(at) < lowest {
                let young = self.add(weather, kind, at);
                if let Some(b) = self.animals.last_mut() {
                    b.size = a.size * new;
                    a.size *= old;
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

    /// A beadlet anemone fights with one that it is touching or near, with the blue beads under
    /// its tentacles. The smaller one, or the one with the higher number if they are the same size,
    /// leaves for a spot 80 to 200 mm away, and is left alone for two days. True when there was one
    /// to fight.
    pub(super) fn fight(
        &mut self,
        a: &mut Animal,
        weather: &Weather,
        log: &mut Vec<Event>,
    ) -> bool {
        let other = self.animals.iter().position(|b| {
            b.kind() == Beadlet
                && !b.gone
                && b.id() != a.id()
                && b.at.dist(a.at) < FIGHT_REACH
                && b.shy <= self.minute
                && b.doing != Wander
        });
        let Some(other) = other else {
            return false;
        };
        let b = self.animals[other];
        let wins = b.size < a.size || (b.size == a.size && b.id() > a.id());
        let (winner, beaten) = if wins { (*a, b) } else { (b, *a) };
        let Some(to) = self.spot_near(beaten.at, weather) else {
            return false;
        };
        let loser = if wins { &mut self.animals[other] } else { a };
        loser.home = to;
        loser.doing = Wander;
        loser.shy = self.minute + LEFT_ALONE;
        log.push(event(
            self.minute,
            What::Fought,
            Some(winner.who),
            Some(beaten.who),
            beaten.at,
        ));
        true
    }

    /// Free rock for a beadlet, 80 to 200 mm from another place, where the water stays.
    fn spot_near(&mut self, from: V2, weather: &Weather) -> Option<V2> {
        for _ in 0..30 {
            let to = from + V2::polar(self.rng.range(0.0, TAU), self.rng.range(80.0, 200.0));
            let crowded = self.animals.iter().any(|b| {
                b.kind().is_fixed() && !b.gone && b.at.dist(to) < (b.size + 20.0).min(60.0) * 0.5
            });
            if inside(to) && (-140.0..-50.0).contains(&weather.rock.at(to)) && !crowded {
                return Some(to);
            }
        }
        None
    }

    /// A cauliflower coral feeds at night. All of them spawn on the same mornings of the year.
    pub(super) fn coral(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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
    pub(super) fn stay_in(&mut self, a: &mut Animal, weather: &Weather) {
        if weather.grows(a) {
            let (_, large) = weather.sizes(a.kind());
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
}
