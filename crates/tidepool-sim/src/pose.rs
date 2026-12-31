//! Where everything is between two minutes. The world moves in steps of a
//! minute, which is smooth enough for a snail. A crab walks in bouts and a
//! shrimp jumps, at moments that are the same for everyone.

use crate::animal::Kind;
use crate::math::{V2, hash, lerp, smooth, turn, unit};
use crate::pool::Pool;

/// Numbers for each animal, in the order that `frame` writes them.
pub const FIELDS: usize = 16;

/// How far off a bird is when it comes into sight, in millimeters.
const FLIGHT: f32 = 1500.0;

/// The share of a minute's way that is done at a fraction of the minute.
fn progress(kind: Kind, dice: u64, f: f32) -> f32 {
    match kind {
        Kind::Crab
        | Kind::Hermit
        | Kind::ShoreCrab
        | Kind::Sandpiper
        | Kind::Striped
        | Kind::Octopus
        | Kind::Oystercatcher
        | Kind::Aama
        | Kind::Tang
        | Kind::Moray
        | Kind::Turnstone
        | Kind::Lobster => {
            let bouts = 1 + dice % 3;
            let part = 1.0 / bouts as f32;
            (0..bouts).fold(0.0, |sum, i| {
                let start = (i as f32 + 0.55 * unit(hash(dice, i, 1))) * part;
                sum + part * smooth(start, start + 0.4 * part, f)
            })
        }
        Kind::Shrimp
        | Kind::Fish
        | Kind::Sculpin
        | Kind::Blenny
        | Kind::Gunnel
        | Kind::Shanny
        | Kind::Goby
        | Kind::Sucker => {
            let start = 0.05 + 0.85 * unit(dice);
            let long = if kind == Kind::Shrimp { 0.012 } else { 0.03 };
            smooth(start, start + long, f)
        }
        _ => f,
    }
}

/// How far a bird is from where it stands, from -1 when it has yet to land to 1
/// when it is off. It lands in the first seconds after it came, and takes off in
/// the last seconds of the minute it leaves in.
fn flight(age: u32, leaves: bool, f: f32) -> f32 {
    let landing = if age <= 1 {
        smooth(0.0, 0.05, f) - 1.0
    } else {
        0.0
    };
    let taking_off = if leaves { smooth(0.95, 1.0, f) } else { 0.0 };
    landing + taking_off
}

/// Writes the animals at a fraction of the way from the minute before to this
/// one. `live` is for real time. Sped up, bouts and jumps are only a flicker.
pub fn frame(pool: &Pool, f: f32, live: bool, out: &mut Vec<f32>) {
    out.clear();
    let (before, world) = (&pool.before, &pool.world);
    for a in &before.animals {
        let next = world.find(a.id());
        let b = next.map_or(a, |i| &world.animals[i]);
        let kind = a.kind();
        let done = if live {
            let dice = hash(world.seed, u64::from(a.id()), u64::from(world.minute));
            progress(kind, dice, f)
        } else {
            f
        };
        let way = (b.at - a.at).len();
        let turned = if live { smooth(0.0, 0.25, f) } else { f };
        // How fast it is right now, as a share of the way in a hundredth.
        let age = world.minute - a.came.min(world.minute);
        let up = if live && kind.is_bird() {
            flight(age, next.is_none(), f)
        } else {
            0.0
        };
        let off = V2::polar(a.heading, FLIGHT * up);
        // More than 1 is off the ground.
        let moving = if up != 0.0 {
            1.0 + up.abs()
        } else if way < 0.5 || (done <= 0.0 || done >= 1.0) {
            0.0
        } else {
            1.0
        };
        out.extend([
            a.id() as f32,
            f32::from(kind as u8),
            lerp(a.at.x, b.at.x, done) + off.x,
            lerp(a.at.y, b.at.y, done) + off.y,
            a.heading + turn(a.heading, b.heading) * turned,
            lerp(a.size, b.size, f),
            f32::from(b.doing as u8),
            way * done,
            b.shell,
            f32::from(b.grew_it.kind as u8),
            f32::from(b.claw),
            pool.rock().at(a.at),
            b.food,
            if b.held == 0 { 0.0 } else { 1.0 },
            moving,
            age as f32,
        ]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_goes_from_start_to_end() {
        for kind in [
            Kind::Crab,
            Kind::Sandpiper,
            Kind::Shrimp,
            Kind::Fish,
            Kind::Sculpin,
            Kind::Octopus,
            Kind::Blenny,
            Kind::Periwinkle,
        ] {
            for dice in 0..200 {
                let dice = hash(dice, 0, 0);
                let mut last = progress(kind, dice, 0.0);
                assert_eq!(last, 0.0);
                for i in 1..=100 {
                    let now = progress(kind, dice, i as f32 / 100.0);
                    assert!(now >= last);
                    last = now;
                }
                assert!((last - 1.0).abs() < 1e-5, "{kind:?} stops at {last}");
            }
        }
    }
}
