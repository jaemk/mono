//! The algae on the rock.

use super::{Weather, World, inside};
use crate::animal::Animal;
use crate::math::{V2, hash, noise, smooth, unit};
use crate::rock::{CELL, COLUMNS, Rock};

/// Each cell of the algae grows once in this many minutes.
const GROWTH_ROUND: usize = 30;
/// The most algae a cell can carry: patchy, and little where it dries out.
pub(super) fn most_film(weather: &Weather, cell: usize) -> u8 {
    let (x, y) = ((cell % COLUMNS) as f32, (cell / COLUMNS) as f32);
    let patch = 0.35 + 0.65 * noise(weather.seed ^ 21, x / 9.0, y / 9.0);
    let height = weather.rock.heights[cell];
    let wet = 1.0 - 0.75 * smooth(-10.0, 70.0, height);
    let sand = if height < -160.0 { 0.35 } else { 1.0 };
    (255.0 * patch * wet * sand) as u8
}

impl World {
    pub(super) fn grow_film(&mut self, weather: &Weather) {
        let light = smooth(-2.0, 35.0, weather.sun)
            * if weather.level > 0.0 { 0.7 } else { 1.0 }
            * (1.0 - 0.6 * weather.cloud);
        if light <= 0.0 {
            return;
        }
        let first = self.minute as usize % GROWTH_ROUND;
        for cell in (first..self.film.len()).step_by(GROWTH_ROUND) {
            let now = self.film[cell];
            if now >= most_film(weather, cell) {
                continue;
            }
            let gain = light * (4.0 + 11.0 * f32::from(now) / 255.0);
            let chance = unit(hash(weather.seed, u64::from(self.minute), cell as u64));
            self.film[cell] = now.saturating_add((gain + chance) as u8);
        }
    }

    pub(super) fn mow(&mut self, at: V2, wide: i32, most: u8) -> f32 {
        let mut eaten = 0.0;
        for dy in -wide..=wide {
            for dx in -wide..=wide {
                let p = at + V2::new(dx as f32 * CELL, dy as f32 * CELL);
                if inside(p) {
                    let cell = &mut self.film[Rock::cell(p)];
                    let bite = (*cell).min(most);
                    *cell -= bite;
                    eaten += f32::from(bite) / 255.0;
                }
            }
        }
        eaten
    }

    /// The heading to the side with more algae.
    pub(super) fn greener(&mut self, a: &Animal) -> f32 {
        let mut best = (f32::MIN, a.heading);
        for off in [-0.8, 0.0, 0.8] {
            let p = a.at + V2::polar(a.heading + off, 18.0);
            if inside(p) {
                let green = f32::from(self.film[Rock::cell(p)]) / 255.0 + self.rng.range(0.0, 0.35);
                if green > best.0 {
                    best = (green, a.heading + off);
                }
            }
        }
        best.1 + self.rng.range(-0.15, 0.15)
    }
}
