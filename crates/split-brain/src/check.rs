//! The checker (SPLIT-11, 12): breadth first from a state, so that the first failure it finds is
//! at the least number of moves, in slices so that a page can say how far it is.
//!
//! A state is the same as another when only the order in which messages were sent is different, and
//! messages that can never matter again are left out (`State::is_dead`). Servers are not told apart
//! by their letters either: of the ways to name them, the state is kept as the one with the least
//! key, among those that put the servers in the order of what each holds. States are kept as a few
//! words each, in one list, and found again through a table of their positions.

use crate::game::{Failure, Game, Move, State};
use crate::message::{HEAD_BITS, Msg, payload_width};
use crate::rules::Setup;
use crate::server::{NONE, Role};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    Running,
    /// A failure at the end of `way`.
    Found,
    /// Every state within the limits was tried, and none fails.
    Exhausted,
    /// The number of states was reached first.
    Limit,
}

/// A move in a state as the checker keeps it: what it is in the high bits, and the position of
/// the message among the live ones in order, or the server, in the low ten.
fn step_of(mv: Move) -> u16 {
    let kind = match mv {
        Move::Deliver(_) => 0,
        Move::Copy(_) => 1,
        Move::Timeout(_) => 2,
        Move::Restart(_) => 3,
        Move::Book(_) => 4,
    };
    (kind << 10) | mv.arg()
}

fn move_of(step: u16) -> Move {
    let arg = step & 1023;
    match step >> 10 {
        0 => Move::Deliver(arg),
        1 => Move::Copy(arg),
        2 => Move::Timeout(arg as u8),
        3 => Move::Restart(arg as u8),
        _ => Move::Book(arg as u8),
    }
}

const MESSAGE_COUNT_BITS: u32 = 10;

struct Writer<'a> {
    out: &'a mut Vec<u64>,
    cur: u64,
    bits: u32,
}

impl Writer<'_> {
    fn put(&mut self, value: u8, n: u32) {
        self.put_wide(u64::from(value), n);
    }

    fn put_wide(&mut self, value: u64, n: u32) {
        debug_assert!(value < 1 << n);
        self.cur |= value << self.bits;
        let end = self.bits + n;
        if end >= 64 {
            self.out.push(self.cur);
            self.cur = if end > 64 {
                value >> (64 - self.bits)
            } else {
                0
            };
            self.bits = end - 64;
        } else {
            self.bits = end;
        }
    }

    fn finish(self) {
        if self.bits > 0 {
            self.out.push(self.cur);
        }
    }
}

struct Reader<'a> {
    words: &'a [u64],
    at: u32,
}

impl Reader<'_> {
    fn get(&mut self, n: u32) -> u64 {
        if n == 0 {
            return 0;
        }
        let (word, off) = ((self.at / 64) as usize, self.at % 64);
        let mut value = self.words[word] >> off;
        if off + n > 64 {
            value |= self.words[word + 1] << (64 - off);
        }
        self.at += n;
        value & ((1 << n) - 1)
    }

    fn byte(&mut self, n: u32) -> u8 {
        self.get(n) as u8
    }
}

/// A way to name the servers: `perm[new]` is the old letter of the server that is named `new`.
type Perm = [u8; 4];

#[derive(Default)]
struct Scratch {
    live: Vec<usize>,
    keys: Vec<u64>,
    tmp: Vec<u64>,
}

fn permutations(n: u8) -> Vec<Perm> {
    fn go(n: u8, at: &mut Perm, used: u8, i: u8, out: &mut Vec<Perm>) {
        if i == n {
            out.push(*at);
            return;
        }
        for s in 0..n {
            if used & (1 << s) == 0 {
                at[usize::from(i)] = s;
                go(n, at, used | (1 << s), i + 1, out);
            }
        }
    }
    let mut out = Vec::new();
    go(n, &mut [0, 1, 2, 3], 0, 0, &mut out);
    for p in &mut out {
        for i in n..4 {
            p[usize::from(i)] = i;
        }
    }
    out
}

/// What a server holds, without the letters of other servers in it.
fn signature(st: &State, i: u8) -> u64 {
    let s = &st.servers[usize::from(i)];
    let mut sig = u64::from(s.round);
    sig = (sig << 2) | s.role as u64;
    sig = (sig << 3) | u64::from(s.list.len);
    for &id in &s.list.ids {
        sig = (sig << 3) | u64::from(id);
    }
    sig = (sig << 3) | u64::from(s.commit);
    sig = (sig << 4) | u64::from(s.votes.count_ones() as u8);
    (sig << 1) | u64::from(s.voted == i)
}

/// None when there are more messages than the key has room for.
fn encode(st: &State, setup: &Setup, perm: &Perm, sc: &mut Scratch) -> bool {
    let n = setup.servers;
    let mut inv = [NONE; 8];
    for (new, &old) in perm.iter().enumerate().take(usize::from(n)) {
        inv[usize::from(old)] = new as u8;
    }
    sc.keys.clear();
    for &i in &sc.live {
        let m = &st.msgs[i];
        sc.keys
            .push(m.key_with(inv[usize::from(m.from)], inv[usize::from(m.to)]));
    }
    if sc.keys.len() >= 1 << MESSAGE_COUNT_BITS {
        return false;
    }
    sc.keys.sort_unstable();
    sc.tmp.clear();
    let mut w = Writer {
        out: &mut sc.tmp,
        cur: 0,
        bits: 0,
    };
    for i in 0..n {
        let s = &st.servers[usize::from(perm[usize::from(i)])];
        let mut bits = u64::from(s.round)
            | (u64::from(inv[usize::from(s.voted)]) << 3)
            | ((s.role as u64) << 6)
            | (u64::from(s.list.len) << 8);
        for (k, &id) in s.list.as_slice().iter().enumerate() {
            bits |= u64::from(id) << (11 + 3 * k);
        }
        w.put_wide(bits, 11 + 3 * u32::from(s.list.len));
        match s.role {
            Role::Candidate => {
                if setup.rules.count_voters {
                    let bits = (0..n).fold(0, |bits, j| {
                        bits | (((s.votes >> perm[usize::from(j)]) & 1) << j)
                    });
                    w.put(bits, 4);
                } else {
                    w.put(s.votes, 4);
                }
            }
            Role::Leader => {
                let mut bits = u64::from(s.commit);
                for (k, j) in (0..n).filter(|&j| j != i).enumerate() {
                    bits |= u64::from(s.matched[usize::from(perm[usize::from(j)])]) << (3 + 3 * k);
                }
                w.put_wide(bits, 3 * u32::from(n));
            }
            Role::Follower => {}
        }
    }
    w.put_wide(
        u64::from(st.used) | (u64::from(st.restarts) << 3) | (u64::from(st.copies) << 7),
        11,
    );
    let mut bits = 0;
    for id in 1..=usize::from(st.used) {
        let mark = u64::from(st.taken[id].round) | (u64::from(st.confirmed[id].round) << 3);
        bits |= mark << (6 * (id - 1));
    }
    w.put_wide(bits, 6 * u32::from(st.used));
    let mut bits = 0;
    for round in 1..=usize::from(setup.rounds) {
        bits |= u64::from(inv[usize::from(st.elected[round])]) << (3 * (round - 1));
    }
    w.put_wide(bits, 3 * u32::from(setup.rounds));
    w.put_wide(sc.keys.len() as u64, MESSAGE_COUNT_BITS);
    for &key in &sc.keys {
        let (head, payload) = (key >> 20, key & ((1 << 20) - 1));
        let width = payload_width((head >> 3) & 3);
        w.put_wide((payload << HEAD_BITS) | head, HEAD_BITS + width);
    }
    w.finish();
    true
}

fn decode(words: &[u64], setup: &Setup) -> State {
    let mut r = Reader { words, at: 0 };
    let mut st = State::new(setup);
    let n = setup.servers;
    for i in 0..n {
        let s = &mut st.servers[usize::from(i)];
        let bits = r.get(11);
        s.round = (bits & 7) as u8;
        s.voted = ((bits >> 3) & 7) as u8;
        s.role = match (bits >> 6) & 3 {
            0 => Role::Follower,
            1 => Role::Candidate,
            _ => Role::Leader,
        };
        for _ in 0..(bits >> 8) & 7 {
            s.list.push(r.byte(3));
        }
        match s.role {
            Role::Candidate => s.votes = r.byte(4),
            Role::Leader => {
                s.commit = r.byte(3);
                for j in (0..n).filter(|&j| j != i) {
                    s.matched[usize::from(j)] = r.byte(3);
                }
            }
            Role::Follower => {}
        }
    }
    let bits = r.get(11);
    st.used = (bits & 7) as u8;
    st.restarts = ((bits >> 3) & 15) as u8;
    st.copies = ((bits >> 7) & 15) as u8;
    for id in 1..=usize::from(st.used) {
        let bits = r.get(6);
        st.taken[id].round = (bits & 7) as u8;
        st.confirmed[id].round = (bits >> 3) as u8;
    }
    for elected in &mut st.elected[1..=usize::from(setup.rounds)] {
        *elected = r.byte(3);
    }
    let count = r.get(MESSAGE_COUNT_BITS) as u16;
    for id in 0..count {
        let head = r.get(HEAD_BITS);
        let payload = r.get(payload_width((head >> 3) & 3));
        st.msgs.push(Msg::from_key(id, (head << 20) | payload));
    }
    st.next_msg = count;
    st
}

fn hash(words: &[u64]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for &w in words {
        h = (h ^ w).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h ^= h >> 29;
    }
    h
}

const EMPTY: u32 = u32::MAX;

pub struct Search {
    setup: Setup,
    root: State,
    /// The number of moves made before the root.
    at: u16,
    /// Every way to name the servers, or just the one when servers are told apart by letter.
    perms: Vec<Perm>,
    symmetric: bool,
    arena: Vec<u64>,
    starts: Vec<u32>,
    parent: Vec<u32>,
    steps: Vec<u16>,
    table: Vec<u32>,
    /// The next state to try, the depth that it is at, and where that depth ends.
    head: usize,
    depth: u32,
    layer_end: usize,
    limit: usize,
    status: Status,
    way: Vec<Move>,
    key: Vec<u64>,
    scratch: Scratch,
    /// Whether the search ends at the first failure, or goes on to every state and notes the
    /// kinds of failure: bit 0 is two leaders, bit 1 is a lost booking.
    stop_at_first: bool,
    kinds: u8,
    edges: u64,
}

impl Search {
    /// A search from the state of a game, which stops at `limit` states.
    pub fn new(game: &Game, limit: usize) -> Search {
        Search::with_symmetry(game, limit, true)
    }

    /// With `symmetric` false, servers with other letters are other states: slower, and the same
    /// answers.
    pub fn with_symmetry(game: &Game, limit: usize, symmetric: bool) -> Search {
        let perms = if symmetric {
            permutations(game.setup.servers)
        } else {
            vec![[0, 1, 2, 3]]
        };
        let mut search = Search {
            setup: game.setup,
            root: game.state.clone(),
            at: game.moves.len() as u16,
            perms,
            symmetric,
            arena: Vec::new(),
            starts: Vec::new(),
            parent: Vec::new(),
            steps: Vec::new(),
            table: vec![EMPTY; 1 << 12],
            head: 0,
            depth: 0,
            layer_end: 1,
            limit,
            status: Status::Running,
            way: Vec::new(),
            key: Vec::new(),
            scratch: Scratch::default(),
            stop_at_first: true,
            kinds: 0,
            edges: 0,
        };
        if search.root.failure.is_some() {
            search.status = Status::Found;
            return search;
        }
        let root = search.root.clone();
        search.canonical(&root);
        search.insert(EMPTY, 0);
        search
    }

    /// A search that goes through every state instead of stopping at a failure, and notes the kinds
    /// of failure that it meets: see `failure_kinds`. It ends as `Exhausted`.
    pub fn exhaustive(game: &Game, limit: usize) -> Search {
        let mut search = Search::new(game, limit);
        search.stop_at_first = false;
        if search.status == Status::Found {
            search.status = Status::Exhausted;
        }
        search
    }

    /// Bit 0 is set when two leaders were met, and bit 1 when a lost booking was, by a search that
    /// does not stop at the first failure.
    pub fn failure_kinds(&self) -> u8 {
        self.kinds
    }

    /// How many moves were made from the states that were tried.
    pub fn edges(&self) -> u64 {
        self.edges
    }

    pub fn status(&self) -> Status {
        self.status
    }

    /// How many different states were found, tried or not.
    pub fn tried(&self) -> usize {
        self.starts.len()
    }

    /// The number of moves from the start to the state that is being tried.
    pub fn depth(&self) -> u32 {
        self.depth
    }

    /// The moves to a failure, as the game plays them, once the status is `Found`.
    pub fn way(&self) -> &[Move] {
        &self.way
    }

    /// About how much memory the search holds, in bytes.
    pub fn memory(&self) -> usize {
        self.arena.capacity() * 8
            + self.starts.capacity() * 4
            + self.parent.capacity() * 4
            + self.steps.capacity() * 2
            + self.table.len() * 4
    }

    /// Puts the state's key in `self.key`, and gives the naming that it has. None when the state has
    /// too many messages for a key.
    fn canonical(&mut self, st: &State) -> Option<Perm> {
        let setup = self.setup;
        let n = usize::from(setup.servers);
        let sc = &mut self.scratch;
        sc.live.clear();
        sc.live
            .extend((0..st.msgs.len()).filter(|&i| !st.is_dead(&setup, &st.msgs[i])));
        let mut sigs = [0; 4];
        for (i, sig) in sigs.iter_mut().enumerate().take(n) {
            *sig = signature(st, i as u8);
        }
        let mut best: Option<Perm> = None;
        for perm in &self.perms {
            let ordered =
                (1..n).all(|i| sigs[usize::from(perm[i - 1])] <= sigs[usize::from(perm[i])]);
            if self.symmetric && !ordered {
                continue;
            }
            if !encode(st, &setup, perm, sc) {
                return None;
            }
            if best.is_none() || sc.tmp < self.key {
                self.key.clone_from(&sc.tmp);
                best = Some(*perm);
            }
        }
        best
    }

    fn find(&self, words: &[u64]) -> Result<u32, usize> {
        let mask = self.table.len() - 1;
        let mut at = hash(words) as usize & mask;
        loop {
            let slot = self.table[at];
            if slot == EMPTY {
                return Err(at);
            }
            if self.words(slot as usize) == words {
                return Ok(slot);
            }
            at = (at + 1) & mask;
        }
    }

    fn words(&self, index: usize) -> &[u64] {
        let from = self.starts[index] as usize;
        let to = self
            .starts
            .get(index + 1)
            .map_or(self.arena.len(), |&t| t as usize);
        &self.arena[from..to]
    }

    /// Adds the key, unless it is there already.
    fn insert(&mut self, parent: u32, step: u16) {
        let Err(slot) = self.find(&self.key) else {
            return;
        };
        if self.starts.len() >= self.limit.max(1) {
            self.status = Status::Limit;
            return;
        }
        let index = self.starts.len() as u32;
        self.table[slot] = index;
        self.starts.push(self.arena.len() as u32);
        self.arena.extend_from_slice(&self.key);
        self.parent.push(parent);
        self.steps.push(step);
        if self.starts.len() * 2 > self.table.len() {
            self.grow();
        }
    }

    fn grow(&mut self) {
        let size = self.table.len() * 2;
        let mut table = vec![EMPTY; size];
        for index in 0..self.starts.len() {
            let mut at = hash(self.words(index)) as usize & (size - 1);
            while table[at] != EMPTY {
                at = (at + 1) & (size - 1);
            }
            table[at] = index as u32;
        }
        self.table = table;
    }

    /// Tries at least `states` more states, and stops early when the search is over.
    pub fn run(&mut self, states: usize) -> Status {
        let mut child = State::new(&self.setup);
        for _ in 0..states {
            if self.status != Status::Running {
                break;
            }
            self.expand(&mut child);
        }
        self.status
    }

    pub fn finish(&mut self) -> Status {
        let mut child = State::new(&self.setup);
        while self.status == Status::Running {
            self.expand(&mut child);
        }
        self.status
    }

    fn expand(&mut self, child: &mut State) {
        if self.head == self.starts.len() {
            self.status = Status::Exhausted;
            return;
        }
        if self.head == self.layer_end {
            self.depth += 1;
            self.layer_end = self.starts.len();
        }
        let index = self.head;
        self.head += 1;
        let state = decode(self.words(index), &self.setup);
        for mv in state.moves(&self.setup) {
            child.copy_from(&state);
            let record = child.apply(&self.setup, mv, 0);
            // A message that does nothing is left on the way: every way from the state without it
            // is a way from the state with it, one move shorter. Messages that are dead on
            // arrival are not something.
            let delivery = matches!(mv, Move::Deliver(_) | Move::Copy(_));
            if delivery && state.same_but_messages(child) {
                let sent = record.map_or(0, |r| usize::from(r.sent));
                let new = &child.msgs[child.msgs.len() - sent..];
                if new.iter().all(|m| child.is_dead(&self.setup, m)) {
                    continue;
                }
            }
            if let Some(failure) = child.failure {
                if self.stop_at_first {
                    self.found(index as u32, step_of(mv));
                    return;
                }
                self.kinds |= match failure {
                    Failure::TwoLeaders { .. } => 1,
                    Failure::Lost { .. } => 2,
                };
                continue;
            }
            self.edges += 1;
            if self.canonical(child).is_none() {
                self.status = Status::Limit;
                return;
            }
            self.insert(index as u32, step_of(mv));
            if self.status != Status::Running {
                return;
            }
        }
    }

    /// Works out the way to the state at `index` and then `last`, as moves of the game.
    fn found(&mut self, index: u32, last: u16) {
        let mut steps = vec![last];
        let mut at = index;
        while self.parent[at as usize] != EMPTY {
            steps.push(self.steps[at as usize]);
            at = self.parent[at as usize];
        }
        steps.reverse();
        let mut state = self.root.clone();
        let mut way = Vec::new();
        for (n, &step) in steps.iter().enumerate() {
            let perm = self.canonical(&state).unwrap_or([0, 1, 2, 3]);
            let mv = match move_of(step) {
                Move::Deliver(i) => Move::Deliver(self.real(&state, &perm, i)),
                Move::Copy(i) => Move::Copy(self.real(&state, &perm, i)),
                Move::Timeout(s) => Move::Timeout(perm[usize::from(s)]),
                Move::Restart(s) => Move::Restart(perm[usize::from(s)]),
                Move::Book(s) => Move::Book(perm[usize::from(s)]),
            };
            state.apply(&self.setup, mv, self.at + n as u16 + 1);
            way.push(mv);
        }
        self.depth = way.len() as u32;
        self.way = way;
        self.status = Status::Found;
    }

    /// The number of the message that is the `i`-th live one when the servers are named as `perm`.
    fn real(&self, state: &State, perm: &Perm, i: u16) -> u16 {
        let mut inv = [NONE; 8];
        for (new, &old) in perm
            .iter()
            .enumerate()
            .take(usize::from(self.setup.servers))
        {
            inv[usize::from(old)] = new as u8;
        }
        let mut live: Vec<(u64, u16)> = state
            .msgs
            .iter()
            .filter(|m| !state.is_dead(&self.setup, m))
            .map(|m| {
                (
                    m.key_with(inv[usize::from(m.from)], inv[usize::from(m.to)]),
                    m.id,
                )
            })
            .collect();
        live.sort_by_key(|&(key, _)| key);
        live[usize::from(i)].1
    }
}
