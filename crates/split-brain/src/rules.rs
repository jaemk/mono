//! The ten switches and what a game starts with (SPLIT-7).

pub const RULE_COUNT: usize = 10;

/// In the order of the table in SPLIT-7.
pub const RULE_IDS: [&str; RULE_COUNT] = [
    "majority",
    "one-vote",
    "vote-on-disk",
    "count-voters",
    "old-votes",
    "confirm-majority",
    "compare-lists",
    "list-on-disk",
    "drop-different",
    "own-round",
];

pub const RULE_NAMES: [&str; RULE_COUNT] = [
    "more than half",
    "one vote in a round",
    "the vote is on the disk",
    "voters are counted",
    "old votes don't count",
    "confirm once more than half have it",
    "compare lists before voting",
    "the list is on the disk",
    "only drop what is different",
    "only count bookings of its own round",
];

pub const MAX_SERVERS: usize = 4;
pub const MAX_ROUNDS: u8 = 7;
pub const MAX_BOOKINGS: u8 = 4;
pub const MAX_RESTARTS: u8 = 15;
pub const MAX_COPIES: u8 = 15;

/// Each field is true when the rule is on, as in Raft.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Rules {
    pub majority: bool,
    pub one_vote: bool,
    pub vote_on_disk: bool,
    pub count_voters: bool,
    pub old_votes: bool,
    pub confirm_majority: bool,
    pub compare_lists: bool,
    pub list_on_disk: bool,
    pub drop_different: bool,
    pub own_round: bool,
}

impl Rules {
    pub fn raft() -> Rules {
        Rules::from_bits((1 << RULE_COUNT) - 1)
    }

    /// Raft with the rule of that number off.
    pub fn without(rule: usize) -> Rules {
        Rules::from_bits(((1 << RULE_COUNT) - 1) & !(1 << rule))
    }

    /// Bit `i` is rule `i`, set when it is on.
    pub fn bits(&self) -> u16 {
        let all = [
            self.majority,
            self.one_vote,
            self.vote_on_disk,
            self.count_voters,
            self.old_votes,
            self.confirm_majority,
            self.compare_lists,
            self.list_on_disk,
            self.drop_different,
            self.own_round,
        ];
        all.iter()
            .enumerate()
            .fold(0, |bits, (i, &on)| bits | (u16::from(on) << i))
    }

    pub fn from_bits(bits: u16) -> Rules {
        let on = |i: usize| bits & (1 << i) != 0;
        Rules {
            majority: on(0),
            one_vote: on(1),
            vote_on_disk: on(2),
            count_voters: on(3),
            old_votes: on(4),
            confirm_majority: on(5),
            compare_lists: on(6),
            list_on_disk: on(7),
            drop_different: on(8),
            own_round: on(9),
        }
    }
}

/// The rules and what the visitor has to work with. Bookings, restarts, and copies are how many
/// can be used in all, and `rounds` is the highest round a server can go to.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Setup {
    pub rules: Rules,
    pub servers: u8,
    pub bookings: u8,
    pub restarts: u8,
    pub copies: u8,
    pub rounds: u8,
}

impl Setup {
    pub fn valid(&self) -> bool {
        (3..=MAX_SERVERS as u8).contains(&self.servers)
            && self.bookings <= MAX_BOOKINGS
            && self.restarts <= MAX_RESTARTS
            && self.copies <= MAX_COPIES
            && (1..=MAX_ROUNDS).contains(&self.rounds)
    }

    /// How many servers it takes to lead: more than half, or half with the first rule off.
    pub fn quorum(&self) -> u8 {
        if self.rules.majority {
            self.servers / 2 + 1
        } else {
            self.servers.div_ceil(2)
        }
    }

    /// The seven bytes of the wasm interface: servers, bookings, restarts, copies, rounds, and the
    /// rules as two bytes.
    pub fn parse(bytes: &[u8]) -> Option<Setup> {
        let [servers, bookings, restarts, copies, rounds, lo, hi] = *bytes else {
            return None;
        };
        let setup = Setup {
            rules: Rules::from_bits(u16::from(lo) | (u16::from(hi) << 8)),
            servers,
            bookings,
            restarts,
            copies,
            rounds,
        };
        setup.valid().then_some(setup)
    }
}
