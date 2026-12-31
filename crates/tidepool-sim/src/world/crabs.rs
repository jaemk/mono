//! Crabs, lobsters, hermit crabs, and shrimp.

use super::{
    DAY, HOUR, Weather, World, arrivals::PASSABLE, event, hunting::Chase, moving::is_cover, nearest,
};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};

use Doing::*;
use Kind::*;

/// How much a crab counts for in a fight. The small ones from Asia are fierce.
fn might(crab: &Animal) -> f32 {
    crab.size * if crab.kind() == ShoreCrab { 1.35 } else { 1.0 }
}

impl World {
    pub(super) fn crab(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        if a.food > 0.25 {
            a.growth += 1.0 / (15.0 * DAY as f32);
        }
        if a.doing == Eat {
            if self.minute >= a.until {
                self.finish_eating(a, weather, log);
                a.doing = Rest;
                a.until = self.minute + 10;
            }
            return;
        }
        // The striped ones and those of Hawaii are as well off on dry rock, and feed there.
        let striped = matches!(a.kind(), Striped | Aama);
        let lobster = a.kind() == Lobster;
        if !striped && self.escape_ebb(a, weather, 160.0) {
            return;
        }
        if a.doing == Leave {
            return self.leave(a, weather, 170.0, log);
        }
        let brave = self.minute >= a.shy && !weather.too_cold_for(a.id(), self.minute);
        if weather.logic.rests && brave && a.doing == Rest && self.minute < a.until {
            return;
        }
        let wet = weather.level > 0.0;
        let day = wet != striped && !lobster;
        let out = brave && (weather.dark() || day) && a.food < 0.75;
        if !out {
            return self.hide(a, weather, 190.0, log);
        }
        if self.tires_of_it(a, weather) {
            a.doing = Leave;
            return;
        }
        let rival = self.animals.iter().position(|b| {
            b.kind().is_crab()
                && b.id() != a.id()
                // A lobster is after the small ones for another reason, and lets those be that
                // are on their way already.
                && b.id() != a.target
                && !((lobster || weather.logic.lets_be) && self.minute < b.shy)
                && !(weather.logic.lets_be && b.held != 0)
                && !b.gone
                && might(b) < might(a)
                && !matches!(b.doing, Hide | Eat)
                && b.at.dist(a.at) < 95.0
        });
        if let Some(j) = rival {
            let clawed = self.animals[j].claw == 0 && self.rng.chance(0.3);
            let claw = 1 + self.rng.below(2) as u8;
            let loser = &mut self.animals[j];
            loser.shy = self.minute + 6 * HOUR;
            loser.target = 0;
            loser.doing = Wander;
            if clawed {
                loser.claw = claw;
            }
            let what = if clawed { What::Clawed } else { What::Chased };
            let (who, at) = (loser.who, loser.at);
            log.push(event(self.minute, what, Some(a.who), Some(who), at));
        }
        if a.doing == Seek {
            match self.chase(a, weather, 150.0) {
                Chase::There => {
                    if let Some(j) = self.find(a.target)
                        && matches!(self.animals[j].kind(), Limpet | Opihi)
                        && !self.rng.chance(0.25)
                    {
                        // The crabs know for a while that this one is no use.
                        self.animals[j].shy = self.minute + 4 * DAY;
                        let (who, at) = (self.animals[j].who, self.animals[j].at);
                        log.push(event(self.minute, What::HeldOn, Some(a.who), Some(who), at));
                        a.target = 0;
                        a.doing = Wander;
                        return;
                    }
                    let minutes = self.rng.minutes(12, 45);
                    self.start_eating(a, minutes);
                }
                Chase::Going => {}
                Chase::Lost => a.doing = Wander,
            }
            return;
        }
        a.doing = Wander;
        // Little but algae for those of Hawaii.
        let hunts = if a.kind() == Aama { 0.008 } else { 0.03 };
        if self.rng.chance(hunts) {
            // The small kind opens only small shells, and so does a young one.
            let strong = match a.kind() {
                Crab => (a.size / 34.0).min(1.0),
                Lobster => 1.4,
                _ => 0.8,
            };
            let now = self.minute;
            a.target = self.pick(a, weather, |prey| {
                let far = prey.at.dist(a.at);
                match prey.kind() {
                    Mussel if prey.size < 34.0 * strong => far * 2.0,
                    Periwinkle if prey.size < 18.0 * strong => far * 1.3,
                    Shrimp if a.kind() != Crab || prey.size < 33.0 * strong => far * 1.5,
                    Barnacle => far * 1.8,
                    Hermit if prey.shell < 16.0 * strong => far * 5.0,
                    Limpet if prey.size < 24.0 * strong && prey.shy <= now => far * 2.5,
                    Turban | Topshell if prey.size < 18.0 * strong => far * 1.6,
                    Lumpfish => far * 3.0,
                    Nerite if prey.size < 15.0 * strong => far * 1.4,
                    Opihi if prey.size < 38.0 * strong && prey.shy <= now => far * 2.5,
                    Smooth if prey.size < 12.0 * strong => far * 1.6,
                    Dogwhelk if prey.size < 20.0 * strong => far * 1.6,
                    GreenUrchin if lobster && prey.size < 40.0 => far * 2.0,
                    Crab if lobster && prey.size < 46.0 && prey.doing != Hide => far,
                    _ => f32::MAX,
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 45;
            }
        } else if self.rng.chance(0.45) {
            let speed = self.rng.range(40.0, 130.0);
            self.wander(a, weather, speed);
            if a.kind() == ShoreCrab || striped {
                // Algae too, when there is nothing better, or most of the time.
                let filling = if striped { 0.05 } else { 0.02 };
                a.food = (a.food + self.mow(a.at, 0, 25) * filling).min(1.0);
            }
        }
    }

    pub(super) fn hermit(&mut self, a: &mut Animal, weather: &Weather, log: &mut Vec<Event>) {
        a.size = weather.grown(a, a.size * (1.0 + 0.016 / DAY as f32));
        if self.escape_ebb(a, weather, 90.0) {
            return;
        }
        if self.minute < a.shy {
            a.doing = Shut;
            return;
        }
        match a.doing {
            Leave => return self.leave(a, weather, 90.0, log),
            Seek => {
                match self.chase(a, weather, 70.0) {
                    Chase::There => {
                        a.doing = Inspect;
                        a.until = self.minute + self.rng.minutes(6, 16);
                    }
                    Chase::Going => {}
                    Chase::Lost => a.doing = Wander,
                }
                return;
            }
            Inspect => {
                let Some(j) = self.find(a.target).filter(|j| !self.animals[*j].gone) else {
                    a.doing = Wander;
                    a.target = 0;
                    return;
                };
                if self.minute < a.until {
                    return;
                }
                let new = self.animals[j];
                if weather.logic.looks_again && new.size <= a.shell {
                    a.doing = Wander;
                    a.target = 0;
                    return;
                }
                log.push(event(
                    self.minute,
                    What::Moved,
                    Some(a.who),
                    Some(new.grew_it),
                    a.at,
                ));
                // The two trade places, and the old shell is up for grabs.
                self.animals[j].size = a.shell;
                self.animals[j].grew_it = a.grew_it;
                a.shell = new.size;
                a.grew_it = new.grew_it;
                a.doing = Rest;
                a.target = 0;
                a.until = self.minute + 20;
                return;
            }
            Shut => a.doing = Rest,
            _ => {}
        }
        if self.minute >= a.until {
            a.doing = if self.rng.chance(0.35) { Rest } else { Wander };
            a.until = self.minute + self.rng.minutes(5, 50);
            if self.tires_of_it(a, weather) {
                a.doing = Leave;
                return;
            }
        }
        // Always an eye out for a better shell.
        if self.rng.chance(0.1) {
            let (body, shell) = (a.size, a.shell);
            let wants = shell < body * 1.22;
            a.target = self.pick(a, weather, |other| {
                let snail = matches!(
                    other.grew_it.kind,
                    Periwinkle | Whelk | Turban | Nerite | Drupe | Smooth | Dogwhelk | Topshell
                );
                let fits = other.size > shell * 1.05 && other.size < body * 1.75;
                let far = other.at.dist(a.at);
                if other.kind() == Shell && snail && fits && (wants || far < 60.0) && far < 260.0 {
                    far
                } else {
                    f32::MAX
                }
            });
            if a.target != 0 {
                a.doing = Seek;
                a.until = self.minute + 40;
                return;
            }
        }
        if a.doing == Wander && self.rng.chance(0.6) {
            let speed = self.rng.range(12.0, 55.0);
            self.wander(a, weather, speed);
        }
    }

    pub(super) fn shrimp(&mut self, a: &mut Animal, weather: &Weather) {
        if self.escape_ebb(a, weather, 120.0) {
            return;
        }
        if weather.level > PASSABLE && self.rng.chance(1.0 / 2500.0) {
            a.gone = true;
            return;
        }
        a.doing = Wander;
        if self.minute < a.shy || !self.rng.chance(if weather.dark() { 0.5 } else { 0.22 }) {
            return;
        }
        let weeds = self.animals.iter();
        let weeds = weeds.filter(|b| is_cover(b.kind()));
        let weed = nearest(weeds.map(|b| b.at), a.at);
        let step = self.rng.range(12.0, 70.0);
        // Under cover by day.
        if a.at.dist(weed) > 80.0 && self.rng.chance(if weather.dark() { 0.1 } else { 0.7 }) {
            self.go_to(a, weather, weed, step);
        } else {
            a.heading += self.rng.range(-1.5, 1.5);
            self.wander(a, weather, step);
        }
    }
}
