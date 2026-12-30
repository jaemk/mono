//! What animals do when the water gets cold (SIDE-11). How many of a kind are still about in it is in
//! `Weather::about`. Most of the others go out to deeper water, and the snails that hunt stay in the
//! pool and wait until it is warmer. Sea stars stay too, see `World::moves_on`.

use super::{DAY, HOUR, Weather, World, arrivals::PASSABLE, event};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::{TAU, V2, hash, unit};
use crate::rules::Trait;

use Doing::*;
use Kind::*;

/// How many degrees warmer it has to get for one to come out again than when it went in. The water of
/// a pond can change by that much from the morning to the evening.
const WARMER: f32 = 1.5;

impl World {
    /// True when this is all that an animal does in a minute.
    pub(super) fn winters(
        &mut self,
        a: &mut Animal,
        weather: &Weather,
        log: &mut Vec<Event>,
    ) -> bool {
        match a.kind() {
            Whelk | Dogwhelk => self.waits_for_spring(a, weather, log),
            kind if kind.comes_and_goes() || kind == Shrimp => {
                if self.goes_deeper(a, weather) {
                    a.target = 0;
                    a.doing = Leave;
                    // Nobody sees a shrimp go.
                    a.gone = kind == Shrimp;
                }
                a.gone
            }
            _ => false,
        }
    }

    /// Whether there are as many of its kind without it as stay in water this cold. Those that have
    /// been here for longer count, so the last to come are the first to go. A sea star only slows
    /// down.
    pub(super) fn one_too_many(&self, a: &Animal, weather: &Weather) -> bool {
        let about = weather.about(a.kind());
        if about >= 1.0 || a.kind() == Star {
            return false;
        }
        let before = self.animals.iter().take_while(|b| b.id() < a.id());
        let before = before.filter(|b| b.kind() == a.kind() && !b.gone && b.doing != Leave);
        before.count() as f32 + 0.5 >= weather.rules.of(a.kind(), Trait::Room) * about
    }

    /// Whether an animal leaves with this tide because of the cold. They don't all go on the same day.
    fn goes_deeper(&self, a: &Animal, weather: &Weather) -> bool {
        let day = || (u64::from(self.minute) + u64::from(a.id()) * 97) / u64::from(DAY);
        !matches!(a.doing, Leave | Eat)
            && weather.level > PASSABLE + 25.0
            && !weather.ebbing
            && self.minute >= a.shy
            && unit(hash(self.seed ^ 43, u64::from(a.id()), day())) < 0.34
            && self.one_too_many(a, weather)
    }

    /// An oyster drill digs into the sand, and a dogwhelk goes to a crevice where others may be too.
    /// Each does so at a temperature of its own.
    fn waits_for_spring(
        &mut self,
        a: &mut Animal,
        weather: &Weather,
        log: &mut Vec<Event>,
    ) -> bool {
        let own = unit(hash(self.seed ^ 47, u64::from(a.id()), 0));
        if a.doing == Winter {
            if own >= weather.about_when(a.kind(), -WARMER) {
                return true;
            }
            a.doing = Rest;
            a.until = self.minute + self.rng.minutes(30, 3 * HOUR);
            log.push(event(self.minute, What::WokeUp, Some(a.who), None, a.at));
            return false;
        }
        // One that is out of the water stays shut, and one with a meal eats up first.
        if matches!(a.doing, Eat | Leave) || weather.depth(a.at) < 0.0 {
            return false;
        }
        let on_its_way = a.doing == Seek && a.target == 0;
        if own < weather.about(a.kind()) {
            if on_its_way {
                a.doing = Rest;
            }
            return false;
        }
        if !on_its_way {
            let spot = if a.kind() == Whelk {
                self.sand(weather, a.at, 300.0)
                    .or_else(|| self.sand(weather, a.at, f32::MAX))
            } else {
                let nooks = weather.rock.nooks.iter().copied();
                let nook = nooks.min_by(|p, q| p.dist(a.at).total_cmp(&q.dist(a.at)));
                nook.map(|nook| {
                    nook + V2::polar(self.rng.range(0.0, TAU), self.rng.range(6.0, 34.0))
                })
            };
            let Some(spot) = spot else { return false };
            a.home = spot;
            a.target = 0;
            a.doing = Seek;
        }
        if a.at.dist(a.home) < 3.0 {
            a.doing = Winter;
            log.push(event(self.minute, What::DugIn, Some(a.who), None, a.at));
        } else {
            self.go_to(a, weather, a.home, 6.5);
        }
        true
    }
}
