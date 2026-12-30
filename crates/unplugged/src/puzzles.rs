//! The seven puzzles (UNPLUGGED-18) and the lists every design is checked against
//! (UNPLUGGED-13).

use crate::design::{Design, EmptyStep as E, PayStep as P, Txn};

pub struct Puzzle {
    pub title: &'static str,
    /// The design with its one mistake.
    pub design: Design,
    /// The transactions it is tried with.
    pub list: Vec<Txn>,
}

pub fn puzzles() -> Vec<Puzzle> {
    let sound = Design::sound;
    let pays = |pay: Vec<P>| Design { pay, ..sound() };
    let empties = |empty: Vec<E>| Design { empty, ..sound() };
    vec![
        Puzzle {
            title: "Straight to the file",
            design: pays(vec![P::DataPages, P::SyncData, P::Confirm]),
            list: vec![Txn::pay("Ana", "Finn", 10)],
        },
        Puzzle {
            title: "Confirmed too early",
            design: pays(vec![P::LogPages, P::LogCommit, P::Confirm, P::SyncLog]),
            list: vec![Txn::pay("Ana", "Ben", 10), Txn::pay("Ema", "Dov", 5)],
        },
        Puzzle {
            title: "Ahead of the log",
            design: pays(vec![
                P::DataPages,
                P::LogPages,
                P::LogCommit,
                P::SyncLog,
                P::Confirm,
            ]),
            list: vec![Txn::pay("Ana", "Finn", 10)],
        },
        Puzzle {
            title: "No checksums",
            design: Design {
                checksums: false,
                ..sound()
            },
            list: vec![Txn::pay("Ana", "Finn", 10)],
        },
        Puzzle {
            title: "Emptied too early",
            design: empties(vec![E::CopyPages, E::StartOver, E::SyncData, E::SyncLog]),
            list: vec![
                Txn::pay("Ana", "Ben", 10),
                Txn::pay("Ema", "Finn", 5),
                Txn::Empty,
            ],
        },
        Puzzle {
            title: "Old records",
            design: Design {
                new_round: false,
                ..sound()
            },
            list: vec![
                Txn::pay("Ana", "Ben", 10),
                Txn::pay("Ema", "Finn", 5),
                Txn::Empty,
                Txn::pay("Ema", "Dov", 15),
            ],
        },
        Puzzle {
            title: "One sync short",
            design: empties(vec![E::CopyPages, E::SyncData, E::StartOver]),
            list: vec![
                Txn::pay("Ana", "Ben", 10),
                Txn::pay("Ana", "Cleo", 5),
                Txn::Empty,
                // The new account is in another page than Hana's, so the payment is long enough to
                // write over the end of the old records and leave their start alone.
                Txn::open("Hana", "Bo", 15),
            ],
        },
    ]
}

/// The lists that every design is checked against, by what each is for.
pub fn lists() -> Vec<(&'static str, Vec<Txn>)> {
    vec![
        (
            "payments within a page",
            vec![
                Txn::pay("Ana", "Ben", 10),
                Txn::pay("Ana", "Cleo", 5),
                Txn::pay("Ema", "Dov", 5),
            ],
        ),
        (
            "payments across two pages",
            vec![Txn::pay("Ana", "Finn", 10), Txn::pay("Hana", "Ben", 5)],
        ),
        (
            "an account whose opening splits a page",
            vec![
                Txn::open("Ana", "Bo", 5),
                Txn::open("Ana", "Cy", 5),
                Txn::pay("Hana", "Ana", 10),
            ],
        ),
        (
            "a small round of the log followed by a larger one",
            vec![
                Txn::pay("Ana", "Ben", 10),
                Txn::pay("Ana", "Cleo", 5),
                Txn::Empty,
                Txn::pay("Ana", "Finn", 5),
            ],
        ),
        (
            "a larger round followed by a smaller one",
            vec![
                Txn::pay("Ana", "Finn", 10),
                Txn::Empty,
                Txn::pay("Ben", "Cleo", 5),
            ],
        ),
        (
            "a list that empties the log twice",
            vec![
                Txn::pay("Ana", "Finn", 5),
                Txn::pay("Hana", "Ben", 5),
                Txn::pay("Ema", "Ivo", 5),
                Txn::pay("Gus", "Cleo", 5),
                Txn::pay("Dov", "Hana", 5),
                Txn::Empty,
                Txn::pay("Ben", "Gus", 5),
                Txn::pay("Ivo", "Ana", 5),
                Txn::pay("Finn", "Dov", 5),
            ],
        ),
    ]
}
