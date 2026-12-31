//! The water of the grid: the currents and waves of a cell for each hour, and how a bottle finds
//! the current that moves it (DRIFT-4). Pure: no clock and no network.

use crate::geo::{cell_of, center_of, rad, COLUMNS, KM_PER_DEGREE, ROWS};

/// The mark of an hour that a cell has no value for.
pub const MISSING: i16 = i16::MIN;
/// How far from the place the nearest cell with a current may be, in km.
pub const NEAR_KM: f64 = 15.0;

/// The current and waves at a place and time: `u` east and `v` north in mm/s, `wave` in cm.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Now {
    pub u: f64,
    pub v: f64,
    pub wave: Option<i32>,
}

/// What a field has for a cell and hour.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Look {
    /// It does not know the cell, or the hour.
    Unknown,
    /// The cell has no current then (land, ice).
    Missing,
    At(Now),
}

/// The cell and hour that a field did not know.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Need {
    pub row: i32,
    pub col: i32,
    pub hour: i64,
}

pub trait Field {
    /// The cell (row, col) at `hour`, which is whole hours since 1970.
    fn look(&self, row: i32, col: i32, hour: i64) -> Look;
}

/// What the API gave for one cell: from `first` (whole hours since 1970) an hour at a time.
#[derive(Clone, Debug, PartialEq)]
pub struct CellData {
    pub row: i32,
    pub col: i32,
    pub first: i64,
    pub u: Vec<i16>,
    pub v: Vec<i16>,
    pub wave: Vec<i16>,
}

impl CellData {
    pub fn hours(&self) -> usize {
        self.u.len()
    }

    /// The hour after the last.
    pub fn end(&self) -> i64 {
        self.first + self.hours() as i64
    }

    pub fn look(&self, hour: i64) -> Look {
        let Some(i) = usize::try_from(hour - self.first)
            .ok()
            .filter(|i| *i < self.hours())
        else {
            return Look::Unknown;
        };
        if self.u[i] == MISSING || self.v[i] == MISSING {
            return Look::Missing;
        }
        let wave = self.wave.get(i).copied().filter(|w| *w != MISSING);
        Look::At(Now {
            u: f64::from(self.u[i]),
            v: f64::from(self.v[i]),
            wave: wave.map(i32::from),
        })
    }

    /// The wave at an hour, whether or not there is a current.
    pub fn wave_at(&self, hour: i64) -> Option<i32> {
        let i = usize::try_from(hour - self.first).ok()?;
        self.wave
            .get(i)
            .copied()
            .filter(|w| *w != MISSING)
            .map(i32::from)
    }
}

/// The field of cell (row, col) at `hour`, and `rem` seconds after it.
fn look_at(field: &dyn Field, row: i32, col: i32, hour: i64, rem: i64) -> Look {
    let a = field.look(row, col, hour);
    let Look::At(a) = a else { return a };
    if rem == 0 {
        return Look::At(a);
    }
    match field.look(row, col, hour + 1) {
        Look::At(b) => {
            let f = rem as f64 / 3600.0;
            Look::At(Now {
                u: a.u + (b.u - a.u) * f,
                v: a.v + (b.v - a.v) * f,
                wave: a.wave,
            })
        }
        other => other,
    }
}

/// The cells around (row, col) that are at most `NEAR_KM` from (lat, lon), nearest first.
fn around(row: i32, col: i32, lat: f64, lon: f64) -> Vec<(i32, i32)> {
    let cos = rad(lat).cos().max(0.05);
    let reach = (1.7 / cos).ceil() as i32;
    let mut found = Vec::new();
    for dr in -2..=2 {
        let r = row + dr;
        if !(0..ROWS).contains(&r) {
            continue;
        }
        for dc in -reach..=reach {
            if dr == 0 && dc == 0 {
                continue;
            }
            let c = (col + dc).rem_euclid(COLUMNS);
            let (clat, clon) = center_of(r, c);
            let mut dlon = clon - lon;
            if dlon > 180.0 {
                dlon -= 360.0;
            }
            if dlon < -180.0 {
                dlon += 360.0;
            }
            let x = dlon * KM_PER_DEGREE * cos;
            let y = (clat - lat) * KM_PER_DEGREE;
            let km = (x * x + y * y).sqrt();
            if km <= NEAR_KM {
                found.push((km, dr, dc, r, c));
            }
        }
    }
    found.sort_by(|p, q| {
        p.0.partial_cmp(&q.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(p.1.cmp(&q.1))
            .then(p.2.cmp(&q.2))
    });
    found.into_iter().map(|(_, _, _, r, c)| (r, c)).collect()
}

/// The current of the cell that the place is in, or else of the nearest cell within `NEAR_KM` that
/// has one. None where there is none.
pub fn current_at(
    field: &dyn Field,
    lat: f64,
    lon: f64,
    hour: i64,
    rem: i64,
) -> Result<Option<Now>, Need> {
    let (row, col) = cell_of(lat, lon);
    let need = |row, col| Need { row, col, hour };
    match look_at(field, row, col, hour, rem) {
        Look::Unknown => return Err(need(row, col)),
        Look::At(now) => return Ok(Some(now)),
        Look::Missing => {}
    }
    for (r, c) in around(row, col, lat, lon) {
        match look_at(field, r, c, hour, rem) {
            Look::Unknown => return Err(need(r, c)),
            Look::At(now) => return Ok(Some(now)),
            Look::Missing => {}
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(u: &[i16]) -> CellData {
        CellData {
            row: 0,
            col: 0,
            first: 100,
            u: u.to_vec(),
            v: u.to_vec(),
            wave: vec![150; u.len()],
        }
    }

    #[test]
    fn a_cell_knows_its_hours_and_nothing_else() {
        let cell = data(&[10, MISSING, 30]);
        assert_eq!(cell.end(), 103);
        assert_eq!(cell.look(99), Look::Unknown);
        assert_eq!(cell.look(103), Look::Unknown);
        assert_eq!(cell.look(101), Look::Missing);
        assert_eq!(
            cell.look(102),
            Look::At(Now {
                u: 30.0,
                v: 30.0,
                wave: Some(150)
            })
        );
        assert_eq!(cell.wave_at(101), Some(150));
        assert_eq!(cell.wave_at(50), None);
    }

    struct One(Look);
    impl Field for One {
        fn look(&self, _: i32, _: i32, _: i64) -> Look {
            self.0
        }
    }

    #[test]
    fn a_field_that_does_not_know_a_cell_names_it() {
        let (row, col) = cell_of(41.28, -71.62);
        let need = current_at(&One(Look::Unknown), 41.28, -71.62, 7, 0).unwrap_err();
        assert_eq!(need, Need { row, col, hour: 7 });
    }

    #[test]
    fn a_place_with_no_cell_that_has_a_current_has_none() {
        let seen = std::cell::RefCell::new(Vec::new());
        struct Empty<'a>(&'a std::cell::RefCell<Vec<(i32, i32)>>);
        impl Field for Empty<'_> {
            fn look(&self, row: i32, col: i32, _: i64) -> Look {
                self.0.borrow_mut().push((row, col));
                Look::Missing
            }
        }
        assert_eq!(current_at(&Empty(&seen), 10.0, 10.0, 1, 0), Ok(None));
        let n = seen.borrow().len();
        assert!((9..=12).contains(&n), "{n}");
    }

    struct Hours;
    impl Field for Hours {
        fn look(&self, _: i32, _: i32, hour: i64) -> Look {
            Look::At(Now {
                u: if hour == 5 { 0.0 } else { 1200.0 },
                v: 0.0,
                wave: None,
            })
        }
    }

    #[test]
    fn the_current_is_between_the_two_hours_around_the_time() {
        let at = |hour, rem| current_at(&Hours, 0.0, 0.0, hour, rem).unwrap().unwrap().u;
        assert_eq!(at(5, 0), 0.0);
        assert_eq!(at(5, 1800), 600.0);
        assert_eq!(at(4, 1800), 600.0);
        assert_eq!(at(4, 0), 1200.0);
    }
}
