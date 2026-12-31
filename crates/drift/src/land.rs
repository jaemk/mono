//! The land of Natural Earth (1:10m land and the minor islands, public domain), read from
//! `data/land.bin`, which `bin/drift-maps.mjs` writes; the format is described in
//! `bin/drift-geo.mjs`. The same arithmetic as there.

use crate::geo::{norm_lon, rad, KM_PER_DEGREE};
use std::sync::OnceLock;

const UNIT: f64 = 1e5;
const CELLS_X: usize = 360;
const CELLS_Y: usize = 180;

static BUNDLED: &[u8] = include_bytes!("../data/land.bin");

pub struct Land {
    pub header: String,
    xs: Vec<i32>,
    ys: Vec<i32>,
    /// The first edge of each cell in `edges`.
    start: Vec<u32>,
    edges: Vec<u32>,
    /// Whether the reference point of each cell is on land.
    state: Vec<u8>,
}

/// The land nearest to a place.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Nearest {
    pub km: f64,
    pub lat: f64,
    pub lon: f64,
}

/// A cursor over bytes, for the files of `bin/drift-maps.mjs`.
pub struct Cursor<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Cursor<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, at: 0 }
    }

    pub fn varint(&mut self) -> Result<u64, String> {
        let mut result = 0u64;
        let mut shift = 0;
        loop {
            let b = *self.bytes.get(self.at).ok_or("the file ends too soon")?;
            self.at += 1;
            result |= u64::from(b & 0x7f) << shift;
            if b < 0x80 {
                return Ok(result);
            }
            shift += 7;
            if shift > 63 {
                return Err("a number is too long".into());
            }
        }
    }

    pub fn signed(&mut self) -> Result<i64, String> {
        let n = self.varint()?;
        Ok(if n % 2 == 0 {
            (n / 2) as i64
        } else {
            -(n.div_ceil(2) as i64)
        })
    }

    pub fn u32(&mut self) -> Result<u32, String> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    pub fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(n).ok_or("the file ends too soon")?;
        let slice = self
            .bytes
            .get(self.at..end)
            .ok_or("the file ends too soon")?;
        self.at = end;
        Ok(slice)
    }

    pub fn text(&mut self, n: usize) -> Result<String, String> {
        String::from_utf8(self.take(n)?.to_vec()).map_err(|e| e.to_string())
    }
}

fn cell_x(x: f64) -> usize {
    (((x + 18_000_000.0) / UNIT).floor().max(0.0) as usize).min(CELLS_X - 1)
}

fn cell_y(y: f64) -> usize {
    (((y + 9_000_000.0) / UNIT).floor().max(0.0) as usize).min(CELLS_Y - 1)
}

fn ref_x(cx: usize) -> f64 {
    cx as f64 * UNIT - 18_000_000.0 + 0.37
}

fn ref_y(cy: usize) -> f64 {
    cy as f64 * UNIT - 9_000_000.0 + 0.61
}

fn cross(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64) -> f64 {
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

/// Whether the segments a-b and c-d cross.
#[allow(clippy::too_many_arguments)]
fn crosses(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> bool {
    let d1 = cross(cx, cy, dx, dy, ax, ay) > 0.0;
    let d2 = cross(cx, cy, dx, dy, bx, by) > 0.0;
    if d1 == d2 {
        return false;
    }
    let d3 = cross(ax, ay, bx, by, cx, cy) > 0.0;
    let d4 = cross(ax, ay, bx, by, dx, dy) > 0.0;
    d3 != d4
}

impl Land {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        let mut r = Cursor::new(bytes);
        if r.take(4)? != b"DLND" {
            return Err("not a land file".into());
        }
        if r.u32()? != 1 {
            return Err("unknown version of the land file".into());
        }
        let n = r.u32()? as usize;
        let header = r.text(n)?;
        let count = r.u32()? as usize;
        let (mut xs, mut ys) = (Vec::new(), Vec::new());
        let mut ends = Vec::with_capacity(count);
        for _ in 0..count {
            let n = r.varint()? as usize;
            let first = xs.len();
            let (mut x, mut y) = (0i64, 0i64);
            for _ in 0..n {
                x += r.signed()?;
                y += r.signed()?;
                xs.push(x as i32);
                ys.push(y as i32);
            }
            xs.push(xs[first]);
            ys.push(ys[first]);
            ends.push(xs.len());
        }
        let bits = r.take((CELLS_X * CELLS_Y).div_ceil(8))?;
        let state = (0..CELLS_X * CELLS_Y)
            .map(|i| (bits[i >> 3] >> (i & 7)) & 1)
            .collect();
        let mut land = Self {
            header,
            xs,
            ys,
            start: Vec::new(),
            edges: Vec::new(),
            state,
        };
        land.index(&ends);
        Ok(land)
    }

    /// The land that is part of the program.
    pub fn bundled() -> &'static Land {
        static LAND: OnceLock<Land> = OnceLock::new();
        LAND.get_or_init(|| Land::parse(BUNDLED).expect("data/land.bin"))
    }

    fn index(&mut self, ends: &[usize]) {
        let cells = CELLS_X * CELLS_Y;
        let mut count = vec![0u32; cells + 1];
        for pass in 0..2 {
            let mut fill = count.clone();
            let mut first = 0;
            for &end in ends {
                for e in first..end - 1 {
                    let (x0, x1) = minmax(self.xs[e], self.xs[e + 1]);
                    let (y0, y1) = minmax(self.ys[e], self.ys[e + 1]);
                    for cy in cell_y(f64::from(y0))..=cell_y(f64::from(y1)) {
                        for cx in cell_x(f64::from(x0))..=cell_x(f64::from(x1)) {
                            let cell = cy * CELLS_X + cx;
                            if pass == 0 {
                                count[cell + 1] += 1;
                            } else {
                                self.edges[fill[cell] as usize] = e as u32;
                                fill[cell] += 1;
                            }
                        }
                    }
                }
                first = end;
            }
            if pass == 0 {
                for i in 0..cells {
                    count[i + 1] += count[i];
                }
                self.edges = vec![0; count[cells] as usize];
                self.start = count.clone();
            }
        }
    }

    fn cell_edges(&self, cell: usize) -> &[u32] {
        &self.edges[self.start[cell] as usize..self.start[cell + 1] as usize]
    }

    fn edge(&self, e: u32) -> (f64, f64, f64, f64) {
        let e = e as usize;
        (
            f64::from(self.xs[e]),
            f64::from(self.ys[e]),
            f64::from(self.xs[e + 1]),
            f64::from(self.ys[e + 1]),
        )
    }

    /// Whether (lat, lon) is on land.
    pub fn is_land(&self, lat: f64, lon: f64) -> bool {
        let x = norm_lon(lon) * UNIT;
        let y = lat * UNIT;
        let (cx, cy) = (cell_x(x), cell_y(y));
        let cell = cy * CELLS_X + cx;
        let mut inside = self.state[cell] == 1;
        let (rx, ry) = (ref_x(cx), ref_y(cy));
        for &e in self.cell_edges(cell) {
            let (ax, ay, bx, by) = self.edge(e);
            if crosses(rx, ry, x, y, ax, ay, bx, by) {
                inside = !inside;
            }
        }
        inside
    }

    /// The land nearest to (lat, lon) within `max_km`, at the nearest point of the coast. On land
    /// the distance is 0.
    pub fn nearest(&self, lat: f64, lon: f64, max_km: f64) -> Option<Nearest> {
        if self.is_land(lat, lon) {
            return Some(Nearest { km: 0.0, lat, lon });
        }
        let cos = rad(lat).cos().max(0.01);
        let d_lat = max_km / KM_PER_DEGREE;
        let d_lon = (max_km / (KM_PER_DEGREE * cos)).min(180.0);
        let y0 = cell_y((lat - d_lat) * UNIT);
        let y1 = cell_y((lat + d_lat) * UNIT);
        let x0 = (lon - d_lon + 180.0).floor() as i64;
        let x1 = (lon + d_lon + 180.0).floor() as i64;
        let mut best = Nearest {
            km: f64::INFINITY,
            lat: 0.0,
            lon: 0.0,
        };
        for cy in y0..=y1 {
            for gx in x0..=x1.min(x0 + CELLS_X as i64 - 1) {
                let cell = cy * CELLS_X + gx.rem_euclid(CELLS_X as i64) as usize;
                for &e in self.cell_edges(cell) {
                    let at = |i: usize| {
                        let mut d = f64::from(self.xs[i]) / UNIT - lon;
                        if d > 180.0 {
                            d -= 360.0;
                        }
                        if d < -180.0 {
                            d += 360.0;
                        }
                        (
                            d * KM_PER_DEGREE * cos,
                            (f64::from(self.ys[i]) / UNIT - lat) * KM_PER_DEGREE,
                        )
                    };
                    let (ax, ay) = at(e as usize);
                    let (bx, by) = at(e as usize + 1);
                    let (sx, sy) = (bx - ax, by - ay);
                    let length = sx * sx + sy * sy;
                    let t = if length == 0.0 {
                        0.0
                    } else {
                        (-(ax * sx + ay * sy) / length).clamp(0.0, 1.0)
                    };
                    let (px, py) = (ax + t * sx, ay + t * sy);
                    let km = (px * px + py * py).sqrt();
                    if km < best.km {
                        best = Nearest {
                            km,
                            lat: lat + py / KM_PER_DEGREE,
                            lon: norm_lon(lon + px / (KM_PER_DEGREE * cos)),
                        };
                    }
                }
            }
        }
        (best.km <= max_km).then_some(best)
    }

    /// Whether there is land within `km` of the place.
    pub fn within(&self, lat: f64, lon: f64, km: f64) -> bool {
        self.nearest(lat, lon, km).is_some()
    }
}

fn minmax(a: i32, b: i32) -> (i32, i32) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_land_that_is_part_of_the_program_says_where_it_is_from() {
        let land = Land::bundled();
        assert!(
            land.header.contains("Natural Earth 5.1.2"),
            "{}",
            land.header
        );
    }

    #[test]
    fn cursors_read_varints_and_stop_at_the_end() {
        let mut c = Cursor::new(&[0x05, 0xac, 0x02, 0x01, 0x02]);
        assert_eq!(c.varint().unwrap(), 5);
        assert_eq!(c.varint().unwrap(), 300);
        assert_eq!(c.signed().unwrap(), -1);
        assert_eq!(c.signed().unwrap(), 1);
        assert!(c.varint().is_err());
        assert!(c.take(1).is_err());
        assert!(Land::parse(b"DLND").is_err());
        assert!(Land::parse(b"nothing").is_err());
    }
}
