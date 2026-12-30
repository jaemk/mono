//! A page of the tree: 128 bytes, the two sectors of a block of the data file (UNPLUGGED-5).
//!
//! A leaf is `[1, rows]`, with two rows of 16 bytes (12 of name, 4 of coins) from byte 16 and two
//! more from byte 64. A branch is `[2, keys, children x5]`, with two keys of 12 bytes from byte 16
//! and two more from byte 64. Whatever else is in a page is zero.

use crate::disk::SECTOR;

pub const PAGE: usize = 2 * SECTOR;
pub const MAX_PAGES: usize = 32;
pub const NAME: usize = 12;
pub const LEAF_ROWS: usize = 4;
pub const BRANCH_KEYS: usize = 4;

pub type Bytes = [u8; PAGE];

/// 1 to 12 ascii letters.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct Name([u8; NAME]);

impl Name {
    pub fn new(text: &str) -> Option<Name> {
        Name::from_bytes(text.as_bytes())
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Name> {
        if bytes.is_empty() || bytes.len() > NAME {
            return None;
        }
        let mut name = [0; NAME];
        for (i, &b) in bytes.iter().enumerate() {
            if !b.is_ascii_alphabetic() {
                return None;
            }
            name[i] = b;
        }
        Some(Name(name))
    }

    pub fn as_str(&self) -> &str {
        let end = self.0.iter().position(|&b| b == 0).unwrap_or(NAME);
        std::str::from_utf8(&self.0[..end]).unwrap_or("")
    }

    /// The name in a slot of a page, `None` for an empty or a bad one.
    fn read(slot: &[u8]) -> Option<Name> {
        let end = slot[..NAME].iter().position(|&b| b == 0).unwrap_or(NAME);
        // Nothing may follow the first zero.
        if slot[end..NAME].iter().any(|&b| b != 0) {
            return None;
        }
        Name::from_bytes(&slot[..end])
    }
}

impl std::fmt::Display for Name {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Node {
    Leaf(Vec<(Name, u32)>),
    Branch { keys: Vec<Name>, kids: Vec<u8> },
}

const LEAF: u8 = 1;
const BRANCH: u8 = 2;

fn slot(i: usize, size: usize) -> usize {
    if i < 2 {
        16 + size * i
    } else {
        SECTOR + size * (i - 2)
    }
}

impl Node {
    /// `None` when the bytes are not a page of the tree.
    pub fn parse(bytes: &Bytes) -> Option<Node> {
        let n = usize::from(bytes[1]);
        match bytes[0] {
            LEAF if (1..=LEAF_ROWS).contains(&n) => {
                let mut rows: Vec<(Name, u32)> = Vec::with_capacity(n);
                for i in 0..n {
                    let at = slot(i, 16);
                    let name = Name::read(&bytes[at..at + NAME])?;
                    if rows.last().is_some_and(|(last, _)| *last >= name) {
                        return None;
                    }
                    let coins = u32::from_le_bytes(bytes[at + NAME..at + 16].try_into().ok()?);
                    rows.push((name, coins));
                }
                Some(Node::Leaf(rows))
            }
            BRANCH if (1..=BRANCH_KEYS).contains(&n) => {
                let kids: Vec<u8> = bytes[2..3 + n].to_vec();
                if kids.iter().any(|&k| usize::from(k) >= MAX_PAGES) {
                    return None;
                }
                let mut keys: Vec<Name> = Vec::with_capacity(n);
                for i in 0..n {
                    let at = slot(i, NAME);
                    let key = Name::read(&bytes[at..at + NAME])?;
                    if keys.last().is_some_and(|last| *last >= key) {
                        return None;
                    }
                    keys.push(key);
                }
                Some(Node::Branch { keys, kids })
            }
            _ => None,
        }
    }

    pub fn bytes(&self) -> Bytes {
        let mut bytes = [0; PAGE];
        match self {
            Node::Leaf(rows) => {
                bytes[0] = LEAF;
                bytes[1] = rows.len() as u8;
                for (i, (name, coins)) in rows.iter().enumerate() {
                    let at = slot(i, 16);
                    bytes[at..at + NAME].copy_from_slice(&name.0);
                    bytes[at + NAME..at + 16].copy_from_slice(&coins.to_le_bytes());
                }
            }
            Node::Branch { keys, kids } => {
                bytes[0] = BRANCH;
                bytes[1] = keys.len() as u8;
                bytes[2..2 + kids.len()].copy_from_slice(kids);
                for (i, key) in keys.iter().enumerate() {
                    let at = slot(i, NAME);
                    bytes[at..at + NAME].copy_from_slice(&key.0);
                }
            }
        }
        bytes
    }
}

/// What a sector of a page holds, in words for the page: the rows of a leaf, the children and
/// keys of a branch. `half` is 0 for the first sector of a page and 1 for the second, and `kind`
/// is the first byte of the page's first sector.
pub fn describe(sector: &[u8; SECTOR], half: usize, kind: u8) -> Vec<String> {
    let mut out = Vec::new();
    let (first, size) = (
        if half == 0 { 16 } else { 0 },
        if kind == BRANCH { NAME } else { 16 },
    );
    if kind != LEAF && kind != BRANCH {
        return out;
    }
    if half == 0 && kind == BRANCH {
        let n = usize::from(sector[1]).min(BRANCH_KEYS);
        let kids: Vec<String> = sector[2..3 + n].iter().map(|k| k.to_string()).collect();
        out.push(format!("pages {}", kids.join(" ")));
    }
    for i in 0..2 {
        let at = first + size * i;
        if half == 0 && i >= usize::from(sector[1]) {
            break;
        }
        let Some(name) = Name::read(&sector[at..at + NAME]) else {
            continue;
        };
        if kind == BRANCH {
            out.push(name.to_string());
        } else {
            let coins = u32::from_le_bytes(sector[at + NAME..at + 16].try_into().expect("4"));
            out.push(format!("{name} {coins}"));
        }
    }
    out
}
