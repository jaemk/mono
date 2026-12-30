//! The write-ahead log (UNPLUGGED-7, UNPLUGGED-10): a header sector with the number of its round,
//! then records.
//!
//! - header: `[1, round x4]`
//! - page image, three sectors: `[2, round x4, page, crc x4]`, then the two sectors of the page
//! - commit, one sector: `[3, round x4, crc x4]`
//!
//! With checksums on, the crc of an image is the CRC-32 of its first nine bytes without the crc
//! and the page, and that of a commit is the CRC-32 of the page numbers and pages of all the images
//! since the last commit, in order. With checksums off both are zero and nobody looks at them.

use crate::disk::{Disk, File, LOG_SECTORS, SECTOR, Sector};
use crate::page::{Bytes, MAX_PAGES, PAGE};

pub const HEADER: u8 = 1;
pub const IMAGE: u8 = 2;
pub const COMMIT: u8 = 3;

const fn table() -> [u32; 256] {
    let mut t = [0; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 {
                0xedb8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        t[i] = c;
        i += 1;
    }
    t
}

static TABLE: [u32; 256] = table();

/// CRC-32 (IEEE) of some parts, as if they were one.
pub fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c = !0u32;
    for part in parts {
        for &b in *part {
            c = TABLE[usize::from((c as u8) ^ b)] ^ (c >> 8);
        }
    }
    !c
}

pub fn header(round: u32) -> Sector {
    let mut s = [0; SECTOR];
    s[0] = HEADER;
    s[1..5].copy_from_slice(&round.to_le_bytes());
    s
}

fn image_crc(round: u32, page: u8, bytes: &Bytes) -> u32 {
    crc32(&[&[IMAGE], &round.to_le_bytes(), &[page], bytes])
}

/// The three sectors of a page image.
pub fn image(round: u32, page: u8, bytes: &Bytes, checksums: bool) -> [Sector; 3] {
    let mut first = [0; SECTOR];
    first[0] = IMAGE;
    first[1..5].copy_from_slice(&round.to_le_bytes());
    first[5] = page;
    if checksums {
        first[6..10].copy_from_slice(&image_crc(round, page, bytes).to_le_bytes());
    }
    let (a, b) = bytes.split_at(SECTOR);
    [
        first,
        a.try_into().expect("a sector"),
        b.try_into().expect("a sector"),
    ]
}

fn commit_crc(images: &[(u8, Bytes)]) -> u32 {
    let mut parts: Vec<&[u8]> = Vec::new();
    let pages: Vec<[u8; 1]> = images.iter().map(|(p, _)| [*p]).collect();
    for (i, (_, bytes)) in images.iter().enumerate() {
        parts.push(&pages[i]);
        parts.push(bytes);
    }
    crc32(&parts)
}

pub fn commit(round: u32, images: &[(u8, Bytes)], checksums: bool) -> Sector {
    let mut s = [0; SECTOR];
    s[0] = COMMIT;
    s[1..5].copy_from_slice(&round.to_le_bytes());
    if checksums {
        s[5..9].copy_from_slice(&commit_crc(images).to_le_bytes());
    }
    s
}

pub fn round_of(sector: &Sector) -> u32 {
    u32::from_le_bytes(sector[1..5].try_into().expect("4 bytes"))
}

/// What the log holds when the power comes back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Replay {
    /// The round of the header.
    pub round: u32,
    /// The sector after the last valid commit record, where appending goes on.
    pub end: usize,
    /// The page images before valid commit records, in order.
    pub pages: Vec<(u8, Bytes)>,
}

/// Reads the header, then the records in order until one is not valid: of an unknown kind, with
/// another number than the header's, or, with checksums on, with a checksum that does not match.
pub fn replay(disk: &Disk, checksums: bool) -> Replay {
    let head = disk.read(File::Log, 0);
    let round = if head[0] == HEADER { round_of(head) } else { 0 };
    let mut out = Replay {
        round,
        end: 1,
        pages: Vec::new(),
    };
    let (mut at, mut waiting): (usize, Vec<(u8, Bytes)>) = (1, Vec::new());
    while at < LOG_SECTORS {
        let s = disk.read(File::Log, at);
        if s[0] == IMAGE && round_of(s) == round {
            if at + 3 > LOG_SECTORS {
                break;
            }
            let page = s[5];
            if usize::from(page) >= MAX_PAGES {
                break;
            }
            let mut bytes = [0; PAGE];
            bytes[..SECTOR].copy_from_slice(disk.read(File::Log, at + 1));
            bytes[SECTOR..].copy_from_slice(disk.read(File::Log, at + 2));
            let crc = u32::from_le_bytes(s[6..10].try_into().expect("4 bytes"));
            if checksums && crc != image_crc(round, page, &bytes) {
                break;
            }
            waiting.push((page, bytes));
            at += 3;
        } else if s[0] == COMMIT && round_of(s) == round {
            let crc = u32::from_le_bytes(s[5..9].try_into().expect("4 bytes"));
            if checksums && crc != commit_crc(&waiting) {
                break;
            }
            out.pages.append(&mut waiting);
            at += 1;
            out.end = at;
        } else {
            break;
        }
    }
    out
}

/// A sector of the log in words, for the page: what it is, and its round.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Empty,
    Header,
    Image(u8),
    /// The first or second sector of the page of an image.
    Half(u8, usize),
    Commit,
    Other,
}

/// Reads the whole log as records without looking at checksums, for the picture of it.
pub fn kinds(disk: &Disk) -> [Kind; LOG_SECTORS] {
    let mut out = [Kind::Empty; LOG_SECTORS];
    out[0] = if disk.read(File::Log, 0)[0] == HEADER {
        Kind::Header
    } else {
        Kind::Other
    };
    let mut at = 1;
    while at < LOG_SECTORS {
        let s = disk.read(File::Log, at);
        match s[0] {
            IMAGE if at + 2 < LOG_SECTORS => {
                out[at] = Kind::Image(s[5]);
                out[at + 1] = Kind::Half(s[5], 0);
                out[at + 2] = Kind::Half(s[5], 1);
                at += 3;
                continue;
            }
            COMMIT => out[at] = Kind::Commit,
            0 => {}
            _ => out[at] = Kind::Other,
        }
        at += 1;
    }
    out
}
