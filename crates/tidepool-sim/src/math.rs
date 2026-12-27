//! Numbers that come out the same on every machine.

use std::ops::{Add, Mul, Sub};

pub const TAU: f32 = std::f32::consts::TAU;
pub const PI: f32 = std::f32::consts::PI;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct V2 {
    pub x: f32,
    pub y: f32,
}

impl V2 {
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }

    pub fn polar(angle: f32, length: f32) -> Self {
        Self::new(libm::cosf(angle) * length, libm::sinf(angle) * length)
    }

    pub fn len(self) -> f32 {
        (self.x * self.x + self.y * self.y).sqrt()
    }

    pub fn dist(self, other: Self) -> f32 {
        (self - other).len()
    }

    pub fn angle(self) -> f32 {
        libm::atan2f(self.y, self.x)
    }
}

impl Add for V2 {
    type Output = Self;
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y)
    }
}

impl Sub for V2 {
    type Output = Self;
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y)
    }
}

impl Mul<f32> for V2 {
    type Output = Self;
    fn mul(self, k: f32) -> Self {
        Self::new(self.x * k, self.y * k)
    }
}

pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

pub fn smooth(lo: f32, hi: f32, x: f32) -> f32 {
    let t = ((x - lo) / (hi - lo)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// The shorter way around from `a` to `b`, in radians.
pub fn turn(a: f32, b: f32) -> f32 {
    let mut d = (b - a) % TAU;
    if d > PI {
        d -= TAU;
    } else if d < -PI {
        d += TAU;
    }
    d
}

pub fn mix(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

/// From 0 up to 1, 1 not included.
pub fn unit(x: u64) -> f32 {
    (x >> 40) as f32 / (1u64 << 24) as f32
}

pub fn hash(a: u64, b: u64, c: u64) -> u64 {
    mix(mix(mix(a) ^ b) ^ c)
}

/// Splitmix64.
#[derive(Clone, Copy, Debug)]
pub struct Rng(pub u64);

impl Rng {
    pub fn bits(&mut self) -> u64 {
        let out = mix(self.0);
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        out
    }

    pub fn unit(&mut self) -> f32 {
        unit(self.bits())
    }

    pub fn range(&mut self, lo: f32, hi: f32) -> f32 {
        lerp(lo, hi, self.unit())
    }

    pub fn below(&mut self, n: usize) -> usize {
        (self.bits() % n as u64) as usize
    }

    pub fn minutes(&mut self, lo: u32, hi: u32) -> u32 {
        lo + self.below((hi - lo) as usize) as u32
    }

    pub fn chance(&mut self, p: f32) -> bool {
        self.unit() < p
    }
}

/// Smooth noise from 0 to 1 with features about 1 apart.
pub fn noise(seed: u64, x: f32, y: f32) -> f32 {
    let (ix, iy) = (x.floor(), y.floor());
    let (fx, fy) = (smooth(0.0, 1.0, x - ix), smooth(0.0, 1.0, y - iy));
    let at = |dx: f32, dy: f32| unit(hash(seed, (ix + dx) as i64 as u64, (iy + dy) as i64 as u64));
    lerp(
        lerp(at(0.0, 0.0), at(1.0, 0.0), fx),
        lerp(at(0.0, 1.0), at(1.0, 1.0), fx),
        fy,
    )
}

/// A few octaves of `noise`, still from 0 to 1.
pub fn rough(seed: u64, x: f32, y: f32) -> f32 {
    let mut sum = 0.0;
    let mut scale = 1.0;
    let mut weight = 0.5;
    for octave in 0..4 {
        sum += weight * noise(seed ^ octave, x * scale, y * scale);
        scale *= 2.0;
        weight *= 0.5;
    }
    sum / 0.9375
}
