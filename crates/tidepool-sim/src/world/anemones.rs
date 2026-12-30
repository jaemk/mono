//! Anemones and corals, and those that live in a hole.

use super::{DAY, Weather, World, event, inside};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::{TAU, V2, smooth};
use crate::rules::Trait;

use Doing::*;
use Kind::*;

impl World {
    pub(super) fn anemone(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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
        if weather.grows(a) {
            a.size += a.food * large / (40.0 * DAY as f32);
        }
        let reach = a.size * 0.6;
        let near = self
            .shrimps
            .iter()
            .map(|i| &self.animals[*i as usize])
            .filter(|b| b.held == 0 || !weather.logic.eaten_once)
            .find(|b| !b.gone && b.at.dist(a.at) < reach);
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
