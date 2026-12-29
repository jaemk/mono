//! Horseshoe crabs.

use super::{HOUR, Weather, World, event};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::V2;
use crate::rock::{HEIGHT, WIDTH};
use crate::rules::Trait;

use Doing::*;
use Kind::*;

impl World {
    /// Horseshoe crabs come up to lay eggs on the highest tides, at night more
    /// than by day. The male holds on to the female.
    pub(super) fn spawners(&mut self, weather: &Weather, log: &mut Vec<Event>) {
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
    pub(super) fn sand(&mut self, weather: &Weather, from: V2, reach: f32) -> Option<V2> {
        (0..90).find_map(|_| {
            let p = V2::new(
                self.rng.range(170.0, WIDTH - 170.0),
                self.rng.range(170.0, HEIGHT - 170.0),
            );
            (weather.rock.is_sand(p) && (40.0..reach).contains(&p.dist(from))).then_some(p)
        })
    }

    /// A male horseshoe crab goes where the female pulls it.
    pub(super) fn hold_on(&mut self, a: &mut Animal) {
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
    pub(super) fn horseshoe(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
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
}
