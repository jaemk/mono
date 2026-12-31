//! Finding, catching, and eating others.

use super::{Weather, World, event, moving::needed_depth};
use crate::animal::{Animal, Doing, Kind};
use crate::log::{Event, What};

use Doing::*;
use Kind::*;

pub(super) enum Chase {
    There,
    Going,
    Lost,
}

impl World {
    /// The prey with the lowest score that can be reached now.
    pub(super) fn pick(
        &self,
        a: &Animal,
        weather: &Weather,
        score: impl Fn(&Animal) -> f32,
    ) -> u32 {
        let need = needed_depth(a.kind());
        let mut best = (f32::MAX, 0);
        for prey in &self.animals {
            if prey.gone || prey.held != 0 || prey.id() == a.id() {
                continue;
            }
            let score = score(prey);
            if score < best.0 && (!a.kind().needs_water() || weather.depth(prey.at) >= need) {
                best = (score, prey.id());
            }
        }
        best.1
    }

    pub(super) fn chase(&mut self, a: &mut Animal, weather: &Weather, speed: f32) -> Chase {
        let prey = self.find(a.target).map(|j| self.animals[j]);
        let Some(prey) = prey.filter(|p| !p.gone && p.held == 0 && self.minute < a.until) else {
            a.target = 0;
            return Chase::Lost;
        };
        let reach = match a.kind() {
            Star | Ochre => prey.size * 0.3,
            Whelk | Drupe | Dogwhelk => prey.size * 0.4,
            _ => (a.size + prey.size) * 0.4,
        };
        if a.at.dist(prey.at) <= reach.max(6.0) {
            Chase::There
        } else {
            self.go_to(a, weather, prey.at, speed);
            Chase::Going
        }
    }

    pub(super) fn start_eating(&mut self, a: &mut Animal, minutes: u32) {
        if let Some(j) = self.find(a.target) {
            self.animals[j].held = a.id();
            a.doing = Eat;
            a.until = self.minute + minutes;
        }
    }

    pub(super) fn finish_eating(
        &mut self,
        a: &mut Animal,
        weather: &Weather,
        log: &mut Vec<Event>,
    ) {
        let Some(j) = self.find(a.target) else {
            return;
        };
        let prey = self.animals[j];
        self.animals[j].gone = true;
        a.target = 0;
        if prey.gone && weather.logic.eaten_once {
            // A gull was faster.
            return;
        }
        log.push(event(
            self.minute,
            What::Ate,
            Some(a.who),
            Some(prey.who),
            prey.at,
        ));
        a.food = (a.food
            + match prey.kind() {
                Mussel => 0.55,
                Barnacle => 0.3,
                Shrimp => 0.3,
                _ => 0.45,
            })
        .min(1.0);
        // A crab may leave nothing but crumbs.
        let whole = !a.kind().is_crab()
            || (matches!(
                prey.kind(),
                Periwinkle | Turban | Nerite | Smooth | Dogwhelk | Topshell
            ) && self.rng.chance(0.6));
        match prey.kind() {
            // A sandpiper swallows the shell too, and so does a shanny if it is a small snail's.
            _ if a.kind() == Sandpiper => {}
            Topshell | Limpet | Mussel if a.kind() == Shanny => {}
            Mussel | Barnacle | Periwinkle | Whelk | Limpet | Turban | Nerite | Opihi | Smooth
            | Dogwhelk | Topshell
                if whole =>
            {
                self.drop_shell(weather, prey.who, prey.size, prey.at);
            }
            Hermit => self.drop_shell(weather, prey.grew_it, prey.shell, prey.at),
            _ => {}
        }
    }
}
