//! Sea stars, and the snails that hunt.

use super::{DAY, HOUR, Weather, World, event, hunting::Chase, nearest};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};
use crate::math::turn;

use Doing::*;
use Kind::*;

impl World {
    /// Oyster drills, drupes, dogwhelks, and sea stars: slow, and hours over every meal. An
    /// ochre star sits out low tide wherever it is.
    pub(super) fn slow_hunter(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        let ochre = a.kind() == Ochre;
        let star = ochre || a.kind() == Star;
        let speed = if star { 18.0 } else { 6.5 };
        if a.doing == Eat {
            if self.minute >= a.until {
                let prey = self.find(a.target).map(|j| self.animals[j].kind());
                self.finish_eating(a, weather, log);
                a.doing = Rest;
                let hours = match (star, prey) {
                    (true, _) => (8, 26),
                    (false, Some(Mussel)) => weather.place.drilling.after_mussel,
                    (false, _) => weather.place.drilling.after,
                };
                a.until = self.minute + self.rng.minutes(hours.0 * HOUR, hours.1 * HOUR);
                if !star && weather.place.drilling.through_tides {
                    a.shy = a.until;
                }
            }
            return;
        }
        if star && !ochre && self.escape_ebb(a, weather, speed * 1.6) {
            return;
        }
        if weather.depth(a.at) < 0.0 && (!star || ochre) {
            a.doing = Shut;
            a.target = 0;
            a.until = self.minute + 1;
            return;
        }
        if self.minute < a.shy {
            a.doing = Rest;
            return;
        }
        match a.doing {
            Leave => return self.leave(a, weather, speed * 2.0, log),
            Seek => match self.chase(a, weather, speed) {
                Chase::There => {
                    let prey = self.find(a.target).map(|j| self.animals[j].kind());
                    let hours = match (star, prey) {
                        (true, Some(Mussel)) => (5, 9),
                        (true, _) => (3, 6),
                        (false, Some(Mussel)) => weather.place.drilling.mussel,
                        (false, _) => (5, 10),
                    };
                    let minutes = self.rng.minutes(hours.0 * HOUR, hours.1 * HOUR);
                    self.start_eating(a, minutes);
                    return;
                }
                Chase::Going => return,
                Chase::Lost => {
                    a.doing = Wander;
                    a.until = self.minute + 30;
                }
            },
            _ => {}
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        if a.doing == Wander {
            self.wander(a, weather, speed);
        }
        if self.minute < a.until {
            return;
        }
        if a.food < 0.62 {
            a.target = self.pick(a, weather, |prey| {
                let far = prey.at.dist(a.at);
                match prey.kind() {
                    Mussel if star => far,
                    Mussel => far * weather.place.drilling.farther,
                    Barnacle if !star => far,
                    Barnacle | Turban if ochre => far * 2.2,
                    Chiton if ochre => far * 3.0,
                    Periwinkle | Smooth if star => far * 2.5,
                    Dogwhelk if star => far * 3.0,
                    Limpet if star => far * 1.6,
                    Nerite => far,
                    Opihi if prey.size < 30.0 => far * 1.8,
                    _ => f32::MAX,
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 5 * HOUR;
                return;
            }
        }
        a.doing = if self.rng.chance(0.5) { Wander } else { Rest };
        a.until = self.minute + self.rng.minutes(30, 3 * HOUR);
    }

    /// A cushion star hides in a nook by day, and comes out slowly at night to graze the film on
    /// the rock. It stays where there is water.
    pub(super) fn cushion(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if a.food <= 0.0 && self.rng.chance(1.0 / DAY as f32) {
            a.gone = true;
            log.push(event(self.minute, What::Starved, Some(a.who), None, a.at));
            return;
        }
        let out = weather.dark() && self.minute >= a.shy && weather.depth(a.at) > 20.0;
        if !out {
            // It goes to the nook that is nearest, and stays.
            let nook = nearest(weather.rock.nooks.iter().copied(), a.at);
            if a.at.dist(nook) < 10.0 {
                a.doing = Hide;
            } else {
                a.doing = Wander;
                if !self.go_to(a, weather, nook, 7.0) {
                    self.wander(a, weather, 4.0);
                }
            }
            return;
        }
        a.doing = Graze;
        let before = a.at;
        let heading = self.greener(a);
        if !self.steer(a, weather, heading, weather.speed(Cushion, 4.0))
            || weather.depth(a.at) < 20.0
        {
            a.at = before;
            a.heading = turn(0.0, a.heading + self.rng.range(1.5, 4.5));
        }
        let eaten = self.mow(a.at, 0, 40);
        a.food = (a.food + eaten * 0.01).min(1.0);
        a.size = weather.grown(a, a.size + eaten * 0.0004);
    }

    /// Blood stars take specks of food off sponges, for hours, and then go on to the next one.
    pub(super) fn blood_star(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if self.escape_ebb(a, weather, 18.0) {
            return;
        }
        match a.doing {
            Leave => return self.leave(a, weather, 22.0, log),
            Seek => {
                match self.chase(a, weather, 9.0) {
                    Chase::There => {
                        a.doing = Graze;
                        a.target = 0;
                        a.until = self.minute + self.rng.minutes(6 * HOUR, 20 * HOUR);
                    }
                    Chase::Going => {}
                    Chase::Lost => {
                        a.doing = Wander;
                        a.until = self.minute + HOUR;
                    }
                }
                return;
            }
            _ => {}
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        if a.doing == Wander {
            self.wander(a, weather, 7.0);
        }
        if self.minute < a.until {
            return;
        }
        // Not the one it comes from.
        a.target = self.pick(a, weather, |other| {
            let far = other.at.dist(a.at);
            if other.kind() == Crumb && far > 120.0 {
                far
            } else {
                f32::MAX
            }
        });
        a.doing = if a.target == 0 || self.rng.chance(0.3) {
            Wander
        } else {
            Seek
        };
        a.until = self.minute + if a.doing == Seek { 6 * HOUR } else { 2 * HOUR };
    }
}
