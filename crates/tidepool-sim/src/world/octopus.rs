//! Octopuses and moray eels.

use super::{DAY, Weather, World, arrivals::PASSABLE, hunting::Chase};
use crate::animal::{Animal, Doing, Kind};
use crate::log::Event;

use Doing::*;
use Kind::*;

impl World {
    /// An octopus, or a moray eel: in a crevice by day, and after crabs at night. An octopus
    /// eats snails too.
    pub(super) fn octopus(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if a.doing == Eat {
            if self.minute >= a.until {
                self.finish_eating(a, weather, log);
                a.doing = Rest;
            }
            return;
        }
        if self.escape_ebb(a, weather, 220.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 230.0, log);
        }
        // It stays for a night or a few, and goes as it came.
        let nights = 1 + a.id() % 4;
        if self.minute > a.came + nights * DAY
            && weather.dark()
            && !weather.ebbing
            && weather.level > PASSABLE + 25.0
        {
            a.doing = Leave;
            return;
        }
        if self.minute < a.shy || !weather.dark() || a.food > 0.85 {
            return self.hide(a, weather, 180.0, log);
        }
        if a.doing == Seek {
            match self.chase(a, weather, 240.0) {
                Chase::There => {
                    let minutes = self.rng.minutes(15, 60);
                    self.start_eating(a, minutes);
                }
                Chase::Going => {}
                Chase::Lost => a.doing = Wander,
            }
            return;
        }
        a.doing = Wander;
        if self.rng.chance(0.03) {
            a.target = self.pick(a, weather, |prey| {
                let far = prey.at.dist(a.at);
                match prey.kind() {
                    Striped | Aama => far,
                    Turban => far * 1.8,
                    Hermit if a.kind() == Octopus => far * 1.8,
                    Shrimp | Sculpin | Blenny => far * 3.0,
                    _ => f32::MAX,
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 30;
            }
        } else if self.rng.chance(0.55) {
            let speed = self.rng.range(25.0, 120.0);
            self.wander(a, weather, speed);
        }
    }
}
