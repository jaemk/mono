//! The simulated disk: two files of 64 byte sectors. A write goes to the operating system, which may
//! put it on the disk at any time and in any order; a sync of a file returns when all writes to it
//! are on the disk (UNPLUGGED-3, UNPLUGGED-4).

pub const SECTOR: usize = 64;
/// 32 pages of two sectors.
pub const DATA_SECTORS: usize = 64;
pub const LOG_SECTORS: usize = 40;

pub type Sector = [u8; SECTOR];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum File {
    Data,
    Log,
}

impl File {
    pub fn name(self) -> &'static str {
        match self {
            File::Data => "data",
            File::Log => "log",
        }
    }
}

/// A write that the operating system has not put on the disk yet.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Write {
    pub file: File,
    pub sector: usize,
    pub bytes: Sector,
}

/// The unsynced writes to one sector that can make a difference: each value that is not what the
/// disk holds already, once, in the order of the writes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Group {
    pub file: File,
    pub sector: usize,
    pub values: Vec<Sector>,
}

/// What a cut chooses for a sector: 0 for what the disk holds, else the number of a value.
pub type Pick = usize;

#[derive(Clone, PartialEq, Eq)]
pub struct Disk {
    pub data: [Sector; DATA_SECTORS],
    pub log: [Sector; LOG_SECTORS],
    pub pending: Vec<Write>,
}

impl Disk {
    pub fn blank() -> Disk {
        Disk {
            data: [[0; SECTOR]; DATA_SECTORS],
            log: [[0; SECTOR]; LOG_SECTORS],
            pending: Vec::new(),
        }
    }

    pub fn kept(&self, file: File, sector: usize) -> &Sector {
        match file {
            File::Data => &self.data[sector],
            File::Log => &self.log[sector],
        }
    }

    fn kept_mut(&mut self, file: File, sector: usize) -> &mut Sector {
        match file {
            File::Data => &mut self.data[sector],
            File::Log => &mut self.log[sector],
        }
    }

    /// A read sees the latest write.
    pub fn read(&self, file: File, sector: usize) -> &Sector {
        self.pending
            .iter()
            .rev()
            .find(|w| w.file == file && w.sector == sector)
            .map_or_else(|| self.kept(file, sector), |w| &w.bytes)
    }

    /// What there is for `sector` to read in the file, or zeros past its end.
    pub fn sectors(file: File) -> usize {
        match file {
            File::Data => DATA_SECTORS,
            File::Log => LOG_SECTORS,
        }
    }

    pub fn write(&mut self, file: File, sector: usize, bytes: Sector) {
        debug_assert!(sector < Disk::sectors(file));
        self.pending.push(Write {
            file,
            sector,
            bytes,
        });
    }

    pub fn sync(&mut self, file: File) {
        let pending = std::mem::take(&mut self.pending);
        for w in pending {
            if w.file == file {
                *self.kept_mut(file, w.sector) = w.bytes;
            } else {
                self.pending.push(w);
            }
        }
    }

    /// The sectors with unsynced writes, by file and sector.
    pub fn groups(&self) -> Vec<Group> {
        let mut groups: Vec<Group> = Vec::new();
        for w in &self.pending {
            let at = groups
                .iter()
                .position(|g| g.file == w.file && g.sector == w.sector);
            let group = match at {
                Some(at) => &mut groups[at],
                None => {
                    groups.push(Group {
                        file: w.file,
                        sector: w.sector,
                        values: Vec::new(),
                    });
                    groups.last_mut().expect("just pushed")
                }
            };
            if w.bytes != *self.kept(w.file, w.sector) && !group.values.contains(&w.bytes) {
                group.values.push(w.bytes);
            }
        }
        groups.retain(|g| !g.values.is_empty());
        groups.sort_by_key(|g| (g.file, g.sector));
        groups
    }

    /// The disk after power is cut: each group holds one of its values, or what it held.
    pub fn after_cut(&self, groups: &[Group], picks: &[Pick]) -> Disk {
        let mut disk = self.clone();
        disk.pending.clear();
        for (g, &pick) in groups.iter().zip(picks) {
            if pick > 0 {
                *disk.kept_mut(g.file, g.sector) = g.values[pick - 1];
            }
        }
        disk
    }

    /// 128 bits that are the same for disks that hold the same.
    pub fn fingerprint(&self) -> (u64, u64) {
        let mut a: u64 = 0xcbf2_9ce4_8422_2325;
        let mut b: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut feed = |bytes: &[u8]| {
            for chunk in bytes.as_chunks::<8>().0 {
                let word = u64::from_le_bytes(*chunk);
                a = (a ^ word).wrapping_mul(0x0000_0100_0000_01b3);
                a ^= a >> 29;
                b = (b.rotate_left(23) ^ word).wrapping_mul(0xff51_afd7_ed55_8ccd);
                b ^= b >> 31;
            }
        };
        for s in &self.data {
            feed(s);
        }
        for s in &self.log {
            feed(s);
        }
        (a, b)
    }
}

impl std::fmt::Debug for Disk {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Disk({} unsynced)", self.pending.len())
    }
}
