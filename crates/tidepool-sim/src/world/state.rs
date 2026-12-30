//! The state of a pool as bytes, for a checkpoint: all that decides what happens next.
//!
//! The first byte is the number of the format. A format that was used stays as it is, and `load` goes
//! on reading it: add another one instead.

use std::fmt;

use crate::animal::{Animal, Doing, KINDS, Kind, NAMELESS, Who};
use crate::math::{Rng, V2, hash};
use crate::names::NAMES;
use crate::place::{PLACES, Place};
use crate::rock::{COLUMNS, HEIGHT, ROWS, WIDTH};
use crate::world::World;

const FORMAT: u8 = 1;
/// Far more than there is ever room for.
const MOST_ANIMALS: usize = 2_000;

/// Why bytes are not the state of a pool.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Broken {
    /// Of a format that this build does not know.
    Format,
    /// Cut off, too long, or changed on the way.
    Damaged,
    /// Of the pool of another place.
    Place,
    /// Something in it that a pool cannot have.
    Impossible(&'static str),
}

impl fmt::Display for Broken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Format => write!(f, "a state of an unknown format"),
            Self::Damaged => write!(f, "a damaged state"),
            Self::Place => write!(f, "the state of another place"),
            Self::Impossible(what) => write!(f, "a state with an impossible {what}"),
        }
    }
}

impl std::error::Error for Broken {}

struct Writer(Vec<u8>);

impl Writer {
    fn u8(&mut self, n: u8) {
        self.0.push(n);
    }

    fn u32(&mut self, n: u32) {
        self.0.extend(n.to_le_bytes());
    }

    fn u64(&mut self, n: u64) {
        self.0.extend(n.to_le_bytes());
    }

    fn f32(&mut self, n: f32) {
        self.u32(n.to_bits());
    }

    fn v2(&mut self, p: V2) {
        self.f32(p.x);
        self.f32(p.y);
    }

    fn who(&mut self, who: Who) {
        self.u32(who.id);
        self.u8(who.kind as u8);
        self.u8(who.name);
    }
}

struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N], Broken> {
        let (head, rest) = self.0.split_first_chunk::<N>().ok_or(Broken::Damaged)?;
        self.0 = rest;
        Ok(*head)
    }

    fn u8(&mut self) -> Result<u8, Broken> {
        self.take().map(|[n]| n)
    }

    fn u32(&mut self) -> Result<u32, Broken> {
        self.take().map(u32::from_le_bytes)
    }

    fn u64(&mut self) -> Result<u64, Broken> {
        self.take().map(u64::from_le_bytes)
    }

    fn within(&mut self, low: f32, high: f32, what: &'static str) -> Result<f32, Broken> {
        let n = f32::from_bits(self.u32()?);
        // Nothing is within when it is not a number.
        (low..=high)
            .contains(&n)
            .then_some(n)
            .ok_or(Broken::Impossible(what))
    }

    fn up_to(&mut self, most: u32, what: &'static str) -> Result<u32, Broken> {
        let n = self.u32()?;
        (n <= most).then_some(n).ok_or(Broken::Impossible(what))
    }

    fn v2(&mut self) -> Result<V2, Broken> {
        // The first simulation put a few things beside the pool.
        let x = self.within(-WIDTH, 2.0 * WIDTH, "spot")?;
        let y = self.within(-HEIGHT, 2.0 * HEIGHT, "spot")?;
        Ok(V2::new(x, y))
    }

    fn who(&mut self, last_id: u32) -> Result<Who, Broken> {
        let id = self.up_to(last_id, "id")?;
        let kind = usize::from(self.u8()?);
        let name = self.u8()?;
        if usize::from(name) >= NAMES.len() && name != NAMELESS {
            return Err(Broken::Impossible("name"));
        }
        let kind = *KINDS.get(kind).ok_or(Broken::Impossible("kind"))?;
        Ok(Who { id, kind, name })
    }
}

const DOINGS: [Doing; 12] = [
    Doing::Rest,
    Doing::Wander,
    Doing::Graze,
    Doing::Seek,
    Doing::Eat,
    Doing::Hide,
    Doing::Shut,
    Doing::Open,
    Doing::Inspect,
    Doing::Leave,
    Doing::Spawn,
    Doing::Winter,
];

fn checksum(bytes: &[u8]) -> u64 {
    bytes.chunks(8).fold(bytes.len() as u64, |sum, chunk| {
        let word = chunk.iter().fold(0, |word, b| word << 8 | u64::from(*b));
        hash(sum, word, 0)
    })
}

fn number(place: &Place) -> u8 {
    PLACES
        .iter()
        .position(|p| p.key == place.key)
        .expect("a place is one of them") as u8
}

impl World {
    /// Its time is not in there, as it can go on at another one.
    pub fn save(&self, place: &Place) -> Vec<u8> {
        let mut out = Writer(Vec::with_capacity(32 * 1024));
        out.u8(FORMAT);
        out.u8(number(place));
        out.u64(self.seed);
        out.u64(self.rng.0);
        for n in [
            self.minute,
            self.gull,
            self.bird,
            self.horseshoe,
            self.next_id,
            self.next_name,
        ] {
            out.u32(n);
        }
        out.0.extend(&self.film);
        out.u32(self.animals.len() as u32);
        for a in &self.animals {
            // Those that are gone are taken out at the end of each minute.
            let Animal {
                who,
                at,
                heading,
                size,
                food,
                doing,
                until,
                target,
                held,
                came,
                home,
                shell,
                grew_it,
                growth,
                claw,
                shy,
                gone: _,
            } = *a;
            out.who(who);
            out.v2(at);
            for n in [heading, size, food, shell, growth] {
                out.f32(n);
            }
            out.u8(doing as u8);
            for n in [until, target, held, came, shy] {
                out.u32(n);
            }
            out.v2(home);
            out.who(grew_it);
            out.u8(claw);
        }
        out.u64(checksum(&out.0));
        out.0
    }

    pub fn load(place: &Place, bytes: &[u8]) -> Result<Self, Broken> {
        match bytes.first() {
            Some(&FORMAT) => Self::load_first(place, bytes),
            Some(_) => Err(Broken::Format),
            None => Err(Broken::Damaged),
        }
    }

    fn load_first(place: &Place, bytes: &[u8]) -> Result<Self, Broken> {
        let (body, sum) = bytes.split_last_chunk::<8>().ok_or(Broken::Damaged)?;
        if checksum(body) != u64::from_le_bytes(*sum) {
            return Err(Broken::Damaged);
        }
        let mut from = Reader(&body[1..]);
        if from.u8()? != number(place) {
            return Err(Broken::Place);
        }
        let seed = from.u64()?;
        let rng = Rng(from.u64()?);
        let minute = from.u32()?;
        let [gull, bird, horseshoe] = [
            from.up_to(minute, "gull")?,
            from.up_to(minute, "bird")?,
            from.up_to(minute, "horseshoe crab")?,
        ];
        let next_id = from.u32()?;
        let last_id = next_id.checked_sub(1).ok_or(Broken::Impossible("id"))?;
        let next_name = from.u32()?;
        let (film, rest) = from
            .0
            .split_at_checked(COLUMNS * ROWS)
            .ok_or(Broken::Damaged)?;
        from.0 = rest;
        let count = from.up_to(MOST_ANIMALS as u32, "number of animals")?;
        let mut animals: Vec<Animal> = Vec::with_capacity(256.max(count as usize));
        for _ in 0..count {
            let who = from.who(last_id)?;
            if who.id <= animals.last().map_or(0, Animal::id) {
                return Err(Broken::Impossible("order"));
            }
            if !place.has(who.kind) {
                return Err(Broken::Impossible("kind"));
            }
            let at = from.v2()?;
            let turns = 100.0;
            let heading = from.within(-turns, turns, "heading")?;
            let size = from.within(0.1, 2_000.0, "size")?;
            let food = from.within(0.0, 1.0, "stomach")?;
            let shell = from.within(0.0, 500.0, "shell")?;
            let growth = from.within(0.0, 10.0, "growth")?;
            let doing = usize::from(from.u8()?);
            let doing = *DOINGS.get(doing).ok_or(Broken::Impossible("habit"))?;
            let until = from.u32()?;
            let target = from.up_to(last_id, "target")?;
            let held = from.up_to(last_id, "eater")?;
            let came = from.up_to(minute, "arrival")?;
            let shy = from.u32()?;
            animals.push(Animal {
                who,
                at,
                heading,
                size,
                food,
                doing,
                until,
                target,
                held,
                came,
                home: from.v2()?,
                shell,
                grew_it: from.who(last_id)?,
                growth,
                claw: from.u8()?,
                shy,
                gone: false,
            });
        }
        if !from.0.is_empty() {
            return Err(Broken::Damaged);
        }
        Ok(Self {
            seed,
            origin: 0,
            minute,
            animals,
            film: film.to_vec(),
            gull,
            bird,
            horseshoe,
            rng,
            next_id,
            next_name,
            hunters: Vec::new(),
            shrimps: Vec::new(),
        })
    }

    /// Leaves only so many of a kind, those that have been there the longest.
    pub fn thin(&mut self, kind: Kind, keep: usize) {
        let mut left = keep;
        self.animals.retain(|a| {
            let stays = a.kind() != kind || left > 0;
            left -= usize::from(a.kind() == kind && stays);
            stays
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_doings_are_in_their_order() {
        for (i, doing) in DOINGS.into_iter().enumerate() {
            assert_eq!(doing as usize, i);
        }
        for (i, kind) in KINDS.into_iter().enumerate() {
            assert_eq!(kind as usize, i);
        }
    }
}
