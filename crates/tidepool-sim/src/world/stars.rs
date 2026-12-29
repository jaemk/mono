//! Sea stars, and the snails that hunt.

use super::{HOUR, Weather, World, hunting::Chase};
use crate::animal::{Animal, Doing, Kind};
use crate::log::Event;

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
                self.finish_eating(a, weather, log);
                a.doing = Rest;
                a.until = self.minute
                    + if star {
                        self.rng.minutes(8 * HOUR, 26 * HOUR)
                    } else {
                        self.rng.minutes(4 * HOUR, 14 * HOUR)
                    };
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
        match a.doing {
            Leave => return self.leave(a, weather, speed * 2.0, log),
            Seek => match self.chase(a, weather, speed) {
                Chase::There => {
                    let prey = self.find(a.target).map(|j| self.animals[j].kind());
                    let hours = match (star, prey) {
                        (true, Some(Mussel)) => (5, 9),
                        (true, _) => (3, 6),
                        (false, Some(Mussel)) => (28, 48),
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
                    Mussel => far * if star { 1.0 } else { 2.2 },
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
