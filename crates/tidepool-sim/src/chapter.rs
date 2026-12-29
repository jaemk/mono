//! What the timeline and the log of a page cover: from the first high water after a new moon
//! to the next one. The pool goes on over the end of a chapter as if there were none.

use crate::place::Place;
use crate::sky;
use crate::tide::Tide;

/// The new moon of 9 December 2026, which the first chapter began with.
pub(crate) const FIRST_MOON: i64 = 333;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Chapter {
    pub(crate) moon: i64,
    /// Unix minutes. The state of the first is that at the end of the chapter before, so what
    /// happens in this one starts a minute later.
    pub start: i64,
    pub end: i64,
}

/// The first high water after a new moon.
fn high_water(place: &Place, moon: i64) -> i64 {
    let new = sky::new_moon(moon);
    (Tide::around(place, new).next(new, true) / 60.0) as i64
}

impl Chapter {
    /// The one that a time in unix seconds is in.
    pub fn at(place: &Place, unix: i64) -> Self {
        let mut moon = sky::moon_before(unix as f64);
        if high_water(place, moon) * 60 > unix {
            moon -= 1;
        }
        Self::of(place, moon)
    }

    pub fn first(place: &Place) -> Self {
        Self::of(place, FIRST_MOON)
    }

    fn of(place: &Place, moon: i64) -> Self {
        Self {
            moon,
            start: high_water(place, moon),
            end: high_water(place, moon + 1),
        }
    }

    pub fn next(&self, place: &Place) -> Self {
        Self::of(place, self.moon + 1)
    }

    /// Counted from the first one, which is number 1.
    pub fn number(&self) -> i64 {
        self.moon - FIRST_MOON + 1
    }

    pub fn minutes(&self) -> u32 {
        (self.end - self.start) as u32
    }

    /// The minute of a time, no earlier than the first and no later than the last.
    pub fn minute_of(&self, unix: i64) -> u32 {
        (unix.div_euclid(60) - self.start).clamp(0, self.end - self.start) as u32
    }

    /// The tide, worked out for the middle of the chapter.
    pub(crate) fn tide(&self, place: &'static Place) -> Tide {
        Tide::around(place, ((self.start + self.end) * 30) as f64)
    }
}
