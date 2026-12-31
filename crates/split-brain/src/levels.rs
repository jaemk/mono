//! The eleven levels (SPLIT-9) and the way that the page shows for each (SPLIT-10).

use crate::game::Move::{self, Book, Copy, Deliver, Restart, Timeout};
use crate::rules::{Rules, Setup};

pub struct Level {
    pub name: &'static str,
    /// The rule that is off, by its number.
    pub off: Option<usize>,
    pub setup: Setup,
    /// How the servers fail: `two-leaders`, `lost`, or `never`.
    pub fails: &'static str,
    /// One way with the least number of moves, which the tests keep equal to what the checker
    /// finds. None for the level with no known mistake.
    pub way: Option<&'static [Move]>,
}

/// Restarts, copies, and the highest round of the levels that have them.
pub const RESTARTS: u8 = 2;
pub const COPIES: u8 = 2;
pub const ROUNDS: u8 = 5;

/// The limits of the last level, which the checker tries every state within. They are what a tab
/// can search in about ten seconds: 3 servers, 2 bookings, up to 2 restarts, 1 copy, and round 3.
pub fn no_known_mistake() -> Setup {
    Setup {
        rounds: 3,
        copies: 1,
        ..setup(None, 3, 2, RESTARTS, 0)
    }
}

fn setup(off: Option<usize>, servers: u8, bookings: u8, restarts: u8, copies: u8) -> Setup {
    Setup {
        rules: off.map_or(Rules::raft(), Rules::without),
        servers,
        bookings,
        restarts,
        copies,
        rounds: ROUNDS,
    }
}

/// The way of each level, as `split-brain way level:N` finds it.
const WAYS: [&[Move]; 10] = [
    &[
        Timeout(0),
        Deliver(0),
        Deliver(3),
        Timeout(2),
        Deliver(9),
        Deliver(10),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Deliver(2),
        Timeout(2),
        Deliver(6),
        Deliver(7),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Deliver(2),
        Timeout(2),
        Restart(1),
        Deliver(6),
        Deliver(7),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Copy(3),
        Deliver(3),
        Timeout(2),
        Deliver(9),
        Copy(10),
        Deliver(10),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Timeout(1),
        Deliver(4),
        Deliver(5),
        Timeout(0),
        Deliver(2),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Deliver(2),
        Timeout(1),
        Deliver(6),
        Book(0),
        Deliver(7),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Deliver(2),
        Timeout(1),
        Book(0),
        Deliver(8),
        Deliver(9),
        Deliver(6),
        Deliver(10),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Deliver(2),
        Timeout(1),
        Book(0),
        Deliver(8),
        Deliver(9),
        Restart(2),
        Deliver(6),
        Deliver(10),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Deliver(2),
        Timeout(1),
        Book(0),
        Deliver(8),
        Deliver(9),
        Deliver(4),
        Deliver(6),
        Deliver(11),
    ],
    &[
        Timeout(0),
        Deliver(0),
        Deliver(2),
        Timeout(1),
        Deliver(6),
        Deliver(7),
        Book(0),
        Deliver(5),
        Timeout(0),
        Deliver(13),
        Deliver(14),
        Deliver(16),
        Deliver(17),
        Book(1),
        Deliver(12),
        Timeout(1),
        Deliver(21),
        Deliver(22),
    ],
];

pub fn levels() -> Vec<Level> {
    let rows: [(&str, usize, u8, u8, u8, u8, &str); 10] = [
        ("Half the votes", 0, 4, 0, 0, 0, "two-leaders"),
        ("Yes to everyone", 1, 3, 0, 0, 0, "two-leaders"),
        ("Short memory", 2, 3, 0, RESTARTS, 0, "two-leaders"),
        ("Counted twice", 3, 4, 0, 0, COPIES, "two-leaders"),
        ("A late vote", 4, 3, 0, 0, 0, "two-leaders"),
        ("Confirmed too early", 5, 3, 1, 0, 0, "lost"),
        ("Any leader will do", 6, 3, 1, 0, 0, "lost"),
        ("Not written down", 7, 3, 1, RESTARTS, 0, "lost"),
        ("An old list", 8, 3, 1, 0, 0, "lost"),
        ("An old booking", 9, 3, 2, 0, 0, "lost"),
    ];
    let mut out: Vec<Level> = rows
        .iter()
        .enumerate()
        .map(
            |(i, &(name, off, servers, bookings, restarts, copies, fails))| Level {
                name,
                off: Some(off),
                setup: setup(Some(off), servers, bookings, restarts, copies),
                fails,
                way: Some(WAYS[i]),
            },
        )
        .collect();
    out.push(Level {
        name: "No known mistake",
        off: None,
        setup: no_known_mistake(),
        fails: "never",
        way: None,
    });
    out
}
