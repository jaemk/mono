//! The basin the pool stands in, among boulders or in bedrock: heights in
//! millimeters, 0 at the rim that holds the water when the tide is out.

use crate::math::{PI, Rng, TAU, V2, hash, lerp, noise, rough, smooth, unit};
use crate::place::Ground;

/// Cells of 10 mm.
pub const COLUMNS: usize = 120;
pub const ROWS: usize = 80;
pub const CELL: f32 = 10.0;
pub const WIDTH: f32 = COLUMNS as f32 * CELL;
pub const HEIGHT: f32 = ROWS as f32 * CELL;

const SAND: f32 = -165.0;

#[derive(Clone)]
pub struct Rock {
    pub heights: Vec<f32>,
    /// Sheltered spots at the foot of something, where animals hide.
    pub nooks: Vec<V2>,
}

impl Rock {
    pub fn new(ground: Ground, seed: u64) -> Self {
        let mut rng = Rng(seed);
        let boulders: Vec<(V2, f32, f32)> = (0..5)
            .map(|i| {
                let around = TAU * (i as f32 + rng.range(0.1, 0.9)) / 5.0;
                let out = rng.range(90.0, 300.0);
                let at = V2::polar(around, out);
                let at = V2::new(WIDTH / 2.0 + at.x * 1.25, HEIGHT / 2.0 + at.y * 0.75);
                (at, rng.range(55.0, 115.0), rng.range(80.0, 210.0))
            })
            .collect();

        let mut heights = Vec::with_capacity(COLUMNS * ROWS);
        for row in 0..ROWS {
            for column in 0..COLUMNS {
                let p = V2::new((column as f32 + 0.5) * CELL, (row as f32 + 0.5) * CELL);
                heights.push(match ground {
                    Ground::Boulders => height(seed, &boulders, p),
                    Ground::Ledge => ledge(seed, &boulders, p),
                    Ground::Lava => lava(seed, &boulders, p),
                    Ground::Granite => granite(seed, &boulders, p),
                    Ground::Slate => slate(seed, &boulders, p),
                });
            }
        }
        let mut rock = Self {
            heights,
            nooks: Vec::new(),
        };
        rock.find_nooks(&mut rng);
        rock
    }

    fn find_nooks(&mut self, rng: &mut Rng) {
        while self.nooks.len() < 8 {
            let mut best = (f32::MIN, V2::default());
            for _ in 0..80 {
                let p = V2::new(
                    rng.range(80.0, WIDTH - 80.0),
                    rng.range(80.0, HEIGHT - 80.0),
                );
                let z = self.at(p);
                if !(-170.0..-35.0).contains(&z) {
                    continue;
                }
                // Walls around it are good, so is being away from the others.
                let walls = (0..8).fold(0.0, |sum, i| {
                    sum + (self.at(p + V2::polar(i as f32 * TAU / 8.0, 45.0)) - z).max(0.0)
                });
                let alone = self
                    .nooks
                    .iter()
                    .fold(400.0, |d: f32, nook| d.min(nook.dist(p)));
                let score = walls / 8.0 + alone * 0.25;
                if score > best.0 {
                    best = (score, p);
                }
            }
            self.nooks.push(best.1);
        }
    }

    pub fn cell(p: V2) -> usize {
        let column = ((p.x / CELL) as usize).min(COLUMNS - 1);
        let row = ((p.y / CELL) as usize).min(ROWS - 1);
        row * COLUMNS + column
    }

    pub fn at(&self, p: V2) -> f32 {
        self.heights[Self::cell(p)]
    }

    pub fn is_sand(&self, p: V2) -> bool {
        self.at(p) < SAND + 6.0
    }
}

fn height(seed: u64, boulders: &[(V2, f32, f32)], p: V2) -> f32 {
    let bent = V2::new(
        p.x + 260.0 * (rough(seed ^ 11, p.x / 300.0, p.y / 300.0) - 0.5),
        p.y + 260.0 * (rough(seed ^ 12, p.x / 300.0, p.y / 300.0) - 0.5),
    );
    let out = V2::new(
        (bent.x - WIDTH / 2.0) / (WIDTH / 2.0),
        (bent.y - HEIGHT / 2.0) / (HEIGHT / 2.0),
    )
    .len();
    let mut z = lerp(-185.0, 105.0, smooth(0.42, 1.12, out));
    z += 70.0 * (rough(seed ^ 13, p.x / 130.0, p.y / 130.0) - 0.5);
    for &(at, radius, tall) in boulders {
        let wobble = 0.75 + 0.5 * noise(seed ^ 14, p.x / 45.0, p.y / 45.0);
        z += tall * smooth(1.0, 0.45, p.dist(at) / (radius * wobble));
    }
    // Cobbles between the boulders.
    z += 26.0 * (noise(seed ^ 16, p.x / 38.0, p.y / 38.0) - 0.5);
    if z < SAND {
        z = SAND + 5.0 * (noise(seed ^ 15, p.x / 40.0, p.y / 25.0) - 0.5);
    }
    z.min(125.0)
}

/// Bedrock: steps down to the deepest part, and joints across it that the surf has
/// opened into channels.
fn ledge(seed: u64, knobs: &[(V2, f32, f32)], p: V2) -> f32 {
    let bend = |n: u64, wide: f32| rough(seed ^ n, p.x / wide, p.y / wide) - 0.5;
    let bent = V2::new(p.x + 330.0 * bend(11, 260.0), p.y + 330.0 * bend(12, 260.0));
    let out = V2::new(
        (bent.x - WIDTH / 2.0) / (WIDTH / 2.0),
        (bent.y - HEIGHT / 2.0) / (HEIGHT / 2.0),
    )
    .len();
    let mut z = lerp(-195.0, 110.0, smooth(0.40, 1.15, out)) + 60.0 * bend(13, 170.0);
    // Steps, softened by the sea.
    let step = 48.0;
    let (floor, part) = ((z / step).floor(), z / step - (z / step).floor());
    z = lerp(z, (floor + smooth(0.32, 0.78, part)) * step, 0.7);
    // Knobs that stand up in the pool, fewer than there are boulders.
    for &(at, radius, tall) in &knobs[..3] {
        let wobble = 0.7 + 0.6 * noise(seed ^ 14, p.x / 60.0, p.y / 60.0);
        z += 0.8 * tall * smooth(1.0, 0.35, p.dist(at) / (radius * 1.15 * wobble));
    }
    // Two sets of joints, nearly straight.
    let lean = 0.35 + 0.5 * noise(seed ^ 17, 0.5, 0.5);
    for (i, turn) in [lean, lean + 1.45].into_iter().enumerate() {
        let across = V2::polar(turn, 1.0);
        let far = p.x * across.x + p.y * across.y + 34.0 * bend(18 + i as u64, 210.0);
        let apart = [310.0, 420.0][i];
        let off = (far / apart - (far / apart).floor() - 0.5).abs() * apart;
        z -= [62.0, 44.0][i] * smooth(24.0, 4.0, off);
    }
    z += 9.0 * (noise(seed ^ 16, p.x / 30.0, p.y / 30.0) - 0.5);
    if z < SAND {
        z = SAND + 5.0 * (noise(seed ^ 15, p.x / 40.0, p.y / 25.0) - 0.5);
    }
    z.min(125.0)
}

/// Lava: a broad shelf that falls off in rounded steps, with potholes sunk into it. The
/// potholes are where the boulders of other pools would be.
fn lava(seed: u64, holes: &[(V2, f32, f32)], p: V2) -> f32 {
    let bend = |n: u64, wide: f32| rough(seed ^ n, p.x / wide, p.y / wide) - 0.5;
    let bent = V2::new(p.x + 300.0 * bend(11, 280.0), p.y + 300.0 * bend(12, 280.0));
    let out = V2::new(
        (bent.x - WIDTH / 2.0) / (WIDTH / 2.0),
        (bent.y - HEIGHT / 2.0) / (HEIGHT / 2.0),
    )
    .len();
    let mut z = lerp(-178.0, 100.0, smooth(0.42, 1.18, out)) + 95.0 * bend(13, 150.0);
    for (i, &(at, radius, tall)) in holes.iter().enumerate() {
        let wobble = 0.85 + 0.3 * noise(seed ^ 14, p.x / 55.0, p.y / 55.0);
        let far = p.dist(at) / (radius * wobble);
        if i < 4 {
            // Steep walls, and a low lip around them.
            z -= 0.75 * tall * smooth(1.05, 0.62, far);
            z += 14.0 * smooth(1.4, 1.1, far) * smooth(0.95, 1.1, far);
        } else {
            z += 0.8 * tall * smooth(1.0, 0.4, far);
        }
    }
    z += 16.0 * (noise(seed ^ 16, p.x / 34.0, p.y / 34.0) - 0.5);
    if z < SAND {
        z = SAND + 5.0 * (noise(seed ^ 15, p.x / 40.0, p.y / 25.0) - 0.5);
    }
    z.min(125.0)
}

/// Granite: two sets of straight joints cut it into blocks, each a little higher or lower
/// than the next and tilted its own way. Stones that the sea has rolled round lie at the
/// bottom.
fn granite(seed: u64, stones: &[(V2, f32, f32)], p: V2) -> f32 {
    let bend = |n: u64, wide: f32| rough(seed ^ n, p.x / wide, p.y / wide) - 0.5;
    let bent = V2::new(p.x + 230.0 * bend(11, 300.0), p.y + 230.0 * bend(12, 300.0));
    let out = V2::new(
        (bent.x - WIDTH / 2.0) / (WIDTH / 2.0),
        (bent.y - HEIGHT / 2.0) / (HEIGHT / 2.0),
    )
    .len();
    let mut z = lerp(-188.0, 104.0, smooth(0.42, 1.14, out)) + 34.0 * bend(13, 180.0);

    let lean = 0.15 + 0.55 * noise(seed ^ 17, 0.5, 0.5);
    let (along, across) = (V2::polar(lean, 1.0), V2::polar(lean + PI / 2.0, 1.0));
    let (long, wide) = (215.0, 150.0);
    let u = (p.x * along.x + p.y * along.y + 16.0 * bend(18, 160.0)) / long;
    let column = u.floor();
    // The joints of one row do not go on in the next.
    let shift = unit(hash(seed, 19, column as i64 as u64));
    let v = (p.x * across.x + p.y * across.y + 16.0 * bend(20, 160.0)) / wide + shift;
    let row = v.floor();
    let block = hash(seed ^ 21, column as i64 as u64, row as i64 as u64);
    let dice = |n: u64| unit(hash(block, n, 0)) - 0.5;
    let (in_u, in_v) = (u - column, v - row);
    z += 74.0 * dice(1) + 34.0 * dice(2) * (in_u - 0.5) + 34.0 * dice(3) * (in_v - 0.5);
    // How far it is to the nearest joint.
    let off = (in_u.min(1.0 - in_u) * long).min(in_v.min(1.0 - in_v) * wide);
    z -= 34.0 * smooth(16.0, 2.0, off);

    for &(at, radius, tall) in stones {
        let wobble = 0.9 + 0.2 * noise(seed ^ 14, p.x / 70.0, p.y / 70.0);
        let far = p.dist(at) / (radius * 0.72 * wobble);
        if far < 1.0 {
            z = z.max(SAND - 10.0 + 0.62 * tall * (1.0 - far * far).sqrt());
        }
    }
    z += 6.0 * (noise(seed ^ 16, p.x / 28.0, p.y / 28.0) - 0.5);
    if z < SAND {
        z = SAND + 5.0 * (noise(seed ^ 15, p.x / 40.0, p.y / 25.0) - 0.5);
    }
    z.min(125.0)
}

/// The angle that the layers of slate run at, from the long side of the pool.
fn slate_lean(seed: u64) -> f32 {
    0.55 + 0.35 * noise(seed ^ 17, 0.5, 0.5)
}

/// Slate: the layers stand nearly on edge and run diagonally through the pool. The sea has worn
/// the softer ones into long, straight gullies, and each harder one ends in a sharp step. Cross
/// joints break the ridges now and then. Thin plates lie at the bottom, and a few cobbles.
fn slate(seed: u64, stones: &[(V2, f32, f32)], p: V2) -> f32 {
    let bend = |n: u64, wide: f32| rough(seed ^ n, p.x / wide, p.y / wide) - 0.5;
    let bent = V2::new(p.x + 210.0 * bend(11, 320.0), p.y + 210.0 * bend(12, 320.0));
    let out = V2::new(
        (bent.x - WIDTH / 2.0) / (WIDTH / 2.0),
        (bent.y - HEIGHT / 2.0) / (HEIGHT / 2.0),
    )
    .len();
    let mut z = lerp(-140.0, 104.0, smooth(0.55, 1.14, out)) + 28.0 * bend(13, 210.0);

    // The layers run the same way everywhere, to within a few degrees.
    let lean = slate_lean(seed);
    let (along, across) = (V2::polar(lean, 1.0), V2::polar(lean + PI / 2.0, 1.0));
    let (length, width) = (
        p.x * along.x + p.y * along.y,
        p.x * across.x + p.y * across.y,
    );
    let apart = 96.0;
    let v = (width + 12.0 * bend(18, 280.0) + 0.03 * length) / apart + 0.3 * bend(19, 420.0);
    let layer = v.floor();
    let in_layer = v - layer;
    let dice = |n: u64, a: i64| unit(hash(seed ^ n, layer as i64 as u64, a as u64)) - 0.5;
    // Each layer a little higher or lower than the next, and tilted up to its step.
    z += 80.0 * dice(21, 0) + (140.0 + 40.0 * dice(22, 0)) * in_layer - 70.0;
    // The gully at the foot of the step, with a sharp edge where the next layer begins.
    z -= 36.0 * smooth(20.0, 3.0, in_layer * apart);
    // Cross joints.
    let u = length / 330.0 + 0.3 * bend(20, 300.0);
    let cross = u.floor();
    z += 8.0 * dice(23, cross as i64);
    let nearest = (u - cross).min(1.0 - (u - cross)) * 330.0;
    z -= 8.0 * smooth(10.0, 1.0, nearest);

    // Thin plates in the deeper water, each a few millimeters higher than the one below.
    let plate = 7.0;
    z = lerp(
        z,
        (z / plate).round() * plate,
        0.55 * smooth(-30.0, -130.0, z),
    );
    for &(at, radius, tall) in &stones[..3] {
        let wobble = 0.9 + 0.2 * noise(seed ^ 14, p.x / 70.0, p.y / 70.0);
        let far = p.dist(at) / (radius * 0.55 * wobble);
        if far < 1.0 {
            z = z.max(SAND - 8.0 + 0.5 * tall * (1.0 - far * far).sqrt());
        }
    }
    z += 5.0 * (noise(seed ^ 16, p.x / 26.0, p.y / 26.0) - 0.5);
    if z < SAND {
        z = SAND + 5.0 * (noise(seed ^ 15, p.x / 40.0, p.y / 25.0) - 0.5);
    }
    z.min(125.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How much higher or lower the rock is, on average, 80 mm away in a direction, in the middle
    /// of the pool, where the walls are not.
    fn change(rock: &Rock, angle: f32) -> f32 {
        let mut sum = 0.0;
        let mut count = 0.0;
        for row in (10..ROWS - 10).step_by(2) {
            for column in (10..COLUMNS - 10).step_by(2) {
                let p = V2::new((column as f32 + 0.5) * CELL, (row as f32 + 0.5) * CELL);
                let out = V2::new(
                    (p.x - WIDTH / 2.0) / (WIDTH / 2.0),
                    (p.y - HEIGHT / 2.0) / (HEIGHT / 2.0),
                );
                if out.len() > 0.5 {
                    continue;
                }
                sum += (rock.at(p + V2::polar(angle, 80.0)) - rock.at(p)).abs();
                count += 1.0;
            }
        }
        sum / count
    }

    /// The ridges are long and nearly parallel, run diagonally, and end in steps with sharp edges.
    #[test]
    fn slate_runs_in_diagonal_ridges() {
        for seed in 0..12 {
            let rock = Rock::new(Ground::Slate, seed);
            // Neither across nor along the pool.
            let lean = slate_lean(seed);
            assert!(
                (0.5..1.0).contains(&lean),
                "seed {seed}: the ridges run at {lean}"
            );
            let (along, across) = (change(&rock, lean), change(&rock, lean + PI / 2.0));
            assert!(
                along < 0.75 * across,
                "seed {seed}: {along} along and {across} across"
            );
            // Along is the way with the least change of all.
            for i in 0..12 {
                let other = change(&rock, lean + 0.25 * PI * i as f32 / 12.0 + 0.1);
                assert!(
                    along <= other,
                    "seed {seed}: {along} along and {other} at {i}"
                );
            }
            // A step is a jump of more than 2 cm between two cells next to each other.
            let steps = (0..ROWS * COLUMNS - 1)
                .filter(|i| (rock.heights[*i + 1] - rock.heights[*i]).abs() > 20.0)
                .count();
            assert!(steps > 60, "seed {seed}: {steps} steps");
        }
    }

    #[test]
    fn every_seed_makes_a_pool() {
        for (seed, ground) in (0..40)
            .map(|seed| (seed, Ground::Boulders))
            .chain((0..40).map(|seed| (seed, Ground::Ledge)))
            .chain((0..40).map(|seed| (seed, Ground::Lava)))
            .chain((0..40).map(|seed| (seed, Ground::Granite)))
            .chain((0..40).map(|seed| (seed, Ground::Slate)))
        {
            let rock = Rock::new(ground, seed);
            let share = |test: fn(f32) -> bool| {
                rock.heights.iter().filter(|z| test(**z)).count() as f32 / rock.heights.len() as f32
            };
            let water = share(|z| z < 0.0);
            assert!((0.45..0.9).contains(&water), "seed {seed}: {water} water");
            assert!(share(|z| z < -80.0) > 0.2, "seed {seed} is shallow");
            assert_eq!(rock.nooks.len(), 8);
            if ground == Ground::Lava {
                // Room for sea cucumbers.
                let sand = share(|z| z < SAND + 6.0);
                assert!((0.03..0.4).contains(&sand), "seed {seed}: {sand} sand");
            }
            assert!(rock.nooks.iter().all(|nook| rock.at(*nook) < -30.0));
        }
    }
}
