//! Sea slugs.

use super::{DAY, HOUR, Weather, World, arrivals::PASSABLE, event, hunting::Chase};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};

use Doing::*;
use Kind::*;

impl World {
    /// A shag-rug nudibranch, here for the anemones, or an opalescent one for the small
    /// ones that grow in clusters.
    pub(super) fn slug(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        let (food, quick, scraps) = if a.kind() == Slug {
            (Anemone, 1.0, 16.0)
        } else {
            (Cluster, 1.7, 9.0)
        };
        if a.doing == Eat {
            if self.minute < a.until {
                return;
            }
            a.doing = Rest;
            a.until = self.minute + self.rng.minutes(10 * HOUR, 20 * HOUR);
            a.food = 1.0;
            if let Some(j) = self.find(a.target) {
                let eaten = &mut self.animals[j];
                eaten.held = 0;
                eaten.size *= 0.72;
                eaten.food *= 0.6;
                let (who, at) = (eaten.who, eaten.at);
                let what = if eaten.size < scraps {
                    eaten.gone = true;
                    What::Ate
                } else {
                    What::Nibbled
                };
                log.push(event(self.minute, what, Some(a.who), Some(who), at));
            }
            a.target = 0;
            return;
        }
        if self.escape_ebb(a, weather, 16.0) {
            return;
        }
        match a.doing {
            Leave => self.leave(a, weather, 20.0, log),
            Seek => match self.chase(a, weather, 9.0 * quick) {
                Chase::There => {
                    let minutes = self.rng.minutes(7 * HOUR, 12 * HOUR);
                    self.start_eating(a, minutes);
                }
                Chase::Going => {}
                Chase::Lost => a.doing = Rest,
            },
            _ if self.minute < a.until => {
                if a.doing == Wander {
                    self.wander(a, weather, 8.0 * quick);
                }
            }
            _ => {
                if self.minute > a.came + 4 * DAY {
                    a.doing = Leave;
                    return;
                }
                a.target = self.pick(a, weather, |prey| {
                    if prey.kind() == food {
                        prey.at.dist(a.at)
                    } else {
                        f32::MAX
                    }
                });
                a.doing = if a.target == 0 { Wander } else { Seek };
                a.until = self.minute + 6 * HOUR;
            }
        }
    }

    /// Hopkins' rose. What it eats grows in patches that are not in here, so it goes from
    /// one spot to the next. It lays its eggs within days, and does not live long.
    pub(super) fn rose(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if self.escape_ebb(a, weather, 12.0) {
            return;
        }
        if a.doing == Leave && weather.level > PASSABLE {
            return self.leave(a, weather, 16.0, log);
        }
        let passable = weather.level > PASSABLE + 25.0 && !weather.ebbing;
        let settled = self.minute >= a.came + 2 * DAY;
        if passable
            && settled
            && ((weather.cold && self.rng.chance(0.002)) || self.tires_of_it(a, weather))
        {
            a.doing = Leave;
            return;
        }
        if self.minute >= a.until {
            if a.claw == 0 && self.minute > a.came + DAY && self.rng.chance(0.1) {
                a.claw = 1;
                log.push(event(self.minute, What::Laid, Some(a.who), None, a.at));
            }
            a.doing = if self.rng.chance(0.65) { Graze } else { Wander };
            a.until = self.minute + self.rng.minutes(30, 4 * HOUR);
        }
        if a.doing == Wander {
            self.wander(a, weather, 5.0);
        }
    }
}
