//! Helpers that play a game by naming messages, as the tests of the rules do.
#![allow(dead_code)]

use split_brain::game::{Effect, Game, Move, State};
use split_brain::message::Kind;
use split_brain::rules::{Rules, Setup};
use split_brain::server::Server;

pub fn setup(rules: Rules, servers: u8, bookings: u8, restarts: u8, copies: u8) -> Setup {
    Setup {
        rules,
        servers,
        bookings,
        restarts,
        copies,
        rounds: 6,
    }
}

pub fn game(rules: Rules, servers: u8, bookings: u8, restarts: u8, copies: u8) -> Game {
    Game::new(setup(rules, servers, bookings, restarts, copies))
}

pub fn raft(servers: u8, bookings: u8, restarts: u8, copies: u8) -> Game {
    game(Rules::raft(), servers, bookings, restarts, copies)
}

/// The number of the first message on the way with that sender, recipient, kind, and round.
pub fn msg(g: &Game, from: u8, to: u8, kind: &str, round: u8) -> u16 {
    g.state
        .msgs
        .iter()
        .find(|m| m.from == from && m.to == to && m.kind.name() == kind && m.round == round)
        .unwrap_or_else(|| panic!("no {kind} from {from} to {to} in round {round}"))
        .id
}

pub fn has(g: &Game, from: u8, to: u8, kind: &str, round: u8) -> bool {
    g.state
        .msgs
        .iter()
        .any(|m| m.from == from && m.to == to && m.kind.name() == kind && m.round == round)
}

fn play(g: &mut Game, mv: Move) -> Effect {
    assert!(g.play(mv), "{mv:?} can't be played");
    g.records.last().unwrap().effect
}

pub fn deliver(g: &mut Game, from: u8, to: u8, kind: &str, round: u8) -> Effect {
    let id = msg(g, from, to, kind, round);
    play(g, Move::Deliver(id))
}

pub fn copy(g: &mut Game, from: u8, to: u8, kind: &str, round: u8) -> Effect {
    let id = msg(g, from, to, kind, round);
    play(g, Move::Copy(id))
}

pub fn timeout(g: &mut Game, s: u8) -> Effect {
    play(g, Move::Timeout(s))
}

pub fn restart(g: &mut Game, s: u8) -> Effect {
    play(g, Move::Restart(s))
}

pub fn book(g: &mut Game, s: u8) -> Effect {
    play(g, Move::Book(s))
}

/// `leader` times out and the `voters` grant it their votes, in order. Gives the effect of the
/// last vote.
pub fn elect(g: &mut Game, leader: u8, voters: &[u8]) -> Effect {
    timeout(g, leader);
    let round = g.state.servers[usize::from(leader)].round;
    let mut last = Effect::NoNews;
    for &v in voters {
        deliver(g, leader, v, "request", round);
        last = deliver(g, v, leader, "vote", round);
    }
    last
}

pub fn server(g: &Game, i: u8) -> &Server {
    &g.state.servers[usize::from(i)]
}

pub fn list(g: &Game, i: u8) -> Vec<u8> {
    server(g, i).list.as_slice().to_vec()
}

/// Everything about the servers that the state keeps, to compare before and after.
pub fn servers_of(st: &State) -> Vec<Server> {
    st.servers.to_vec()
}

pub fn kind_of(g: &Game, id: u16) -> Kind {
    g.state.msgs[g.state.find(id).unwrap()].kind
}

/// The highest round that any server reached.
pub fn top_round(g: &Game) -> u8 {
    g.state.servers.iter().map(|s| s.round).max().unwrap()
}

/// The fewest moves to a failure from the state of the game, by the plainest search there is: every
/// state is kept as it is (messages in the order they were sent, only their numbers and the move
/// they were sent at are left out), no message is thought dead, no servers are swapped, and no move
/// is left out. None when there is none, and Err when more than `cap` states were found.
pub fn naive_least(game: &Game, cap: usize) -> Result<Option<usize>, usize> {
    use std::collections::HashSet;
    use std::hash::{DefaultHasher, Hash, Hasher};
    // The text of the state, hashed to 64 bits to keep millions of them.
    let key = |st: &State| {
        let mut st = st.clone();
        st.next_msg = 0;
        for m in &mut st.msgs {
            m.id = 0;
            m.sent_at = 0;
        }
        let mut hasher = DefaultHasher::new();
        format!("{st:?}").hash(&mut hasher);
        hasher.finish()
    };
    if game.state.failure.is_some() {
        return Ok(Some(0));
    }
    let mut seen: HashSet<u64> = HashSet::new();
    seen.insert(key(&game.state));
    let mut layer = vec![game.state.clone()];
    let mut depth = 0;
    while !layer.is_empty() {
        depth += 1;
        let mut next = Vec::new();
        for st in &layer {
            for mv in st.moves(&game.setup) {
                let mut child = st.clone();
                child.apply(&game.setup, mv, 0).unwrap();
                if child.failure.is_some() {
                    return Ok(Some(depth));
                }
                if seen.insert(key(&child)) {
                    if seen.len() > cap {
                        return Err(seen.len());
                    }
                    next.push(child);
                }
            }
        }
        layer = next;
    }
    Ok(None)
}

/// A parsed JSON value, enough to read what the engine writes. Parsing is strict, so a view that
/// is not valid JSON fails the test that reads it.
#[derive(Debug, Clone, PartialEq)]
pub enum J {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

impl J {
    pub fn parse(text: &str) -> J {
        let mut p = Parser {
            b: text.as_bytes(),
            at: 0,
        };
        let v = p.value();
        p.skip();
        assert_eq!(p.at, p.b.len(), "text after the value in {text}");
        v
    }

    pub fn get(&self, key: &str) -> Option<&J> {
        match self {
            J::Obj(fields) => fields.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    pub fn keys(&self) -> Vec<&str> {
        match self {
            J::Obj(fields) => fields.iter().map(|(k, _)| k.as_str()).collect(),
            _ => panic!("not an object: {self:?}"),
        }
    }

    pub fn arr(&self) -> &[J] {
        match self {
            J::Arr(items) => items,
            _ => panic!("not an array: {self:?}"),
        }
    }

    pub fn str(&self) -> &str {
        match self {
            J::Str(s) => s,
            _ => panic!("not a string: {self:?}"),
        }
    }

    pub fn num(&self) -> u64 {
        match self {
            J::Num(n) => *n as u64,
            _ => panic!("not a number: {self:?}"),
        }
    }

    pub fn is_null(&self) -> bool {
        *self == J::Null
    }

    /// Numbers of an array.
    pub fn nums(&self) -> Vec<u64> {
        self.arr().iter().map(J::num).collect()
    }

    /// Strings of an array.
    pub fn strs(&self) -> Vec<&str> {
        self.arr().iter().map(J::str).collect()
    }
}

impl std::ops::Index<&str> for J {
    type Output = J;
    fn index(&self, key: &str) -> &J {
        self.get(key)
            .unwrap_or_else(|| panic!("no field {key} in {self:?}"))
    }
}

impl std::ops::Index<usize> for J {
    type Output = J;
    fn index(&self, i: usize) -> &J {
        &self.arr()[i]
    }
}

struct Parser<'a> {
    b: &'a [u8],
    at: usize,
}

impl Parser<'_> {
    fn skip(&mut self) {
        while self.at < self.b.len() && self.b[self.at].is_ascii_whitespace() {
            self.at += 1;
        }
    }

    fn eat(&mut self, c: u8) {
        self.skip();
        assert_eq!(
            self.b.get(self.at),
            Some(&c),
            "expected {} at {}",
            c as char,
            self.at
        );
        self.at += 1;
    }

    fn word(&mut self, word: &str, v: J) -> J {
        assert!(
            self.b[self.at..].starts_with(word.as_bytes()),
            "bad word at {}",
            self.at
        );
        self.at += word.len();
        v
    }

    fn value(&mut self) -> J {
        self.skip();
        match self.b[self.at] {
            b'n' => self.word("null", J::Null),
            b't' => self.word("true", J::Bool(true)),
            b'f' => self.word("false", J::Bool(false)),
            b'"' => J::Str(self.string()),
            b'[' => {
                self.at += 1;
                let mut items = Vec::new();
                self.skip();
                if self.b[self.at] == b']' {
                    self.at += 1;
                    return J::Arr(items);
                }
                loop {
                    items.push(self.value());
                    self.skip();
                    match self.b[self.at] {
                        b',' => self.at += 1,
                        b']' => {
                            self.at += 1;
                            return J::Arr(items);
                        }
                        c => panic!("unexpected {} at {}", c as char, self.at),
                    }
                }
            }
            b'{' => {
                self.at += 1;
                let mut fields = Vec::new();
                self.skip();
                if self.b[self.at] == b'}' {
                    self.at += 1;
                    return J::Obj(fields);
                }
                loop {
                    self.skip();
                    let key = self.string();
                    self.eat(b':');
                    let v = self.value();
                    assert!(fields.iter().all(|(k, _)| *k != key), "key {key} twice");
                    fields.push((key, v));
                    self.skip();
                    match self.b[self.at] {
                        b',' => self.at += 1,
                        b'}' => {
                            self.at += 1;
                            return J::Obj(fields);
                        }
                        c => panic!("unexpected {} at {}", c as char, self.at),
                    }
                }
            }
            b'-' | b'0'..=b'9' => {
                let start = self.at;
                while self.at < self.b.len() && matches!(self.b[self.at], b'-' | b'0'..=b'9' | b'.')
                {
                    self.at += 1;
                }
                J::Num(
                    std::str::from_utf8(&self.b[start..self.at])
                        .unwrap()
                        .parse()
                        .unwrap(),
                )
            }
            c => panic!("unexpected {} at {}", c as char, self.at),
        }
    }

    fn string(&mut self) -> String {
        self.eat(b'"');
        let mut out = Vec::new();
        loop {
            let c = self.b[self.at];
            self.at += 1;
            match c {
                b'"' => return String::from_utf8(out).unwrap(),
                b'\\' => {
                    out.push(self.b[self.at]);
                    self.at += 1;
                }
                c => out.push(c),
            }
        }
    }
}

/// A random number generator with a fixed algorithm (splitmix64), so that the same seed always
/// plays the same game.
pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    pub fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

/// Plays up to `moves` random moves, in which deliveries are twice as likely as the other kinds
/// of move, and gives how many were made. Stops at a failure.
pub fn random_play(g: &mut Game, rng: &mut Rng, moves: usize) -> usize {
    for n in 0..moves {
        let all = g.state.moves(&g.setup);
        if all.is_empty() {
            return n;
        }
        let weights: Vec<usize> = all
            .iter()
            .map(|m| match m {
                Move::Deliver(_) => 6,
                Move::Copy(_) => 1,
                Move::Timeout(_) => 2,
                Move::Restart(_) => 1,
                Move::Book(_) => 3,
            })
            .collect();
        let mut pick = rng.below(weights.iter().sum());
        let chosen = weights
            .iter()
            .position(|&w| {
                if pick < w {
                    true
                } else {
                    pick -= w;
                    false
                }
            })
            .unwrap();
        assert!(g.play(all[chosen]));
    }
    moves
}
