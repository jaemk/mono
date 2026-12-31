//! What the sky and the sea do in a minute, and what that means for a kind.

use std::rc::Rc;

use super::{DAY, HOUR};
use crate::animal::{Animal, KINDS, Kind};
use crate::math::{V2, hash, lerp, smooth, unit};
use crate::place::Place;
use crate::rock::Rock;
use crate::rules::{Rules, Trait};
use crate::simulation::Logic;

use Kind::*;

/// At how many degrees lumpfish start to die when the water stays like that.
const DEADLY: f32 = 18.0;

/// What the sky and the sea do in a minute.
pub struct Weather<'a> {
    pub place: &'static Place,
    pub rock: &'a Rock,
    pub rules: &'a Rules,
    pub logic: &'static Logic,
    pub seed: u64,
    /// The most algae that each cell can carry.
    pub most_film: Rc<[u8]>,
    /// Millimeters of water above the rim, 0 when the pool is cut off.
    pub level: f32,
    pub ebbing: bool,
    /// Altitude of the sun in degrees.
    pub sun: f32,
    /// How rough the sea is, from 0 to 1.
    pub swell: f32,
    /// How much of the sky is covered, from 0 to 1.
    pub cloud: f32,
    /// Degrees Celsius, when it was measured.
    pub water: Option<f32>,
    /// From November to April.
    pub winter: bool,
    /// From February to May.
    pub spring: bool,
    /// Whether the water is cold for this place.
    pub cold: bool,
    /// The days around the new and the full moon from May to early July, when
    /// horseshoe crabs lay their eggs. Early or late by how warm the water is.
    pub courting: bool,
    /// The hour in which the corals let go of their eggs.
    pub spawning: bool,
}

impl Weather<'_> {
    pub(super) fn dark(&self) -> bool {
        self.sun < -4.0
    }

    pub(super) fn cut_off(&self) -> bool {
        self.level <= 0.0
    }

    pub fn depth(&self, p: V2) -> f32 {
        self.level - self.rock.at(p)
    }

    /// Smallest and largest on arrival.
    pub(super) fn sizes(&self, kind: Kind) -> (f32, f32) {
        let of = |what| self.rules.of(kind, what);
        (of(Trait::Small), of(Trait::Large))
    }

    /// The size at which an animal is full grown, if there is one for each.
    fn full(&self, a: &Animal) -> Option<f32> {
        let (_, large) = self.sizes(a.kind());
        let own = || unit(hash(self.seed, u64::from(a.id()), 0x6772_6f77));
        let share = |(least, most)| lerp(least, most, own());
        self.logic.full_size.map(|shares| large * share(shares))
    }

    /// Whether one still grows, of a kind that never grew past the largest on arrival.
    pub(super) fn grows(&self, a: &Animal) -> bool {
        let (_, large) = self.sizes(a.kind());
        a.size < self.full(a).unwrap_or(large)
    }

    /// The size of one that would grow to `size`, of any other kind. One that came larger than it
    /// would get here stays as it is.
    pub(super) fn grown(&self, a: &Animal, size: f32) -> f32 {
        self.full(a).map_or(size, |full| size.min(a.size.max(full)))
    }

    /// How fast cold blood runs: 1 in the usual water of the place, 12 degrees in the pond, and
    /// twice that when it is 10 degrees warmer.
    pub(super) fn pace(&self) -> f32 {
        self.water.map_or(1.0, |degrees| {
            libm::exp2f((degrees - self.place.usual) / 10.0).clamp(0.4, 1.6)
        })
    }

    /// How a kind's own speed changes with it. A bird is as fast as ever.
    pub(super) fn speed(&self, kind: Kind, speed: f32) -> f32 {
        let speed = speed * self.rules.of(kind, Trait::Speed);
        if kind.is_bird() {
            speed
        } else {
            speed * self.pace()
        }
    }

    /// Crabs and fish stay hidden for part of the time when the water is cold,
    /// and for most of it near freezing.
    pub(super) fn too_cold_for(&self, id: u32, minute: u32) -> bool {
        let watch = u64::from(minute / (6 * HOUR));
        self.pace() < 0.35 + 0.5 * unit(hash(self.seed, u64::from(id), watch))
    }

    /// Whether the water is as warm as lumpfish die in, or some degrees less than that.
    pub(super) fn too_warm(&self, less: f32) -> bool {
        self.logic.winters && self.water.is_some_and(|degrees| degrees >= DEADLY - less)
    }

    /// How many of a kind are about in shallow water at all, from 0 to 1. The others
    /// are off to deeper water, or dug in, see `winter`.
    pub(super) fn about(&self, kind: Kind) -> f32 {
        self.about_when(kind, 0.0)
    }

    /// The same for water that is some degrees warmer than it is.
    pub(super) fn about_when(&self, kind: Kind, warmer: f32) -> f32 {
        let of = |what| self.rules.of(kind, what);
        let (numb, lively, hardy) = (of(Trait::Numb), of(Trait::Lively), of(Trait::Hardy));
        match self.water {
            Some(degrees) if lively > numb => {
                hardy + (1.0 - hardy) * smooth(numb, lively, degrees + warmer)
            }
            _ => 1.0,
        }
    }

    /// Whether a kind comes in on its own now. Birds and horseshoe crabs have their
    /// own ways.
    pub(super) fn brings(&self, kind: Kind, counts: &[usize; KINDS.len()]) -> bool {
        match kind {
            Sandpiper | Oystercatcher | Turnstone | Horseshoe => false,
            // Not one that would have to go again on the next warm day.
            Lumpfish => !self.cold && !self.too_warm(2.0),
            Rose => !self.cold,
            Slug => self.cold && counts[Anemone as usize] > 2,
            Opal => counts[Cluster as usize] > 2,
            Octopus | Moray | Lobster => self.dark(),
            _ => true,
        }
    }

    /// How much food an animal goes through in a minute.
    pub(super) fn hunger(&self, kind: Kind) -> f32 {
        let days = self.rules.of(kind, Trait::Eats);
        if days > 0.0 {
            1.0 / (days * DAY as f32) * self.pace()
        } else {
            0.0
        }
    }
}
