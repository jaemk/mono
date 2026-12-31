//! The state of the servers, the moves of the visitor, and what each move did (SPLIT-5, 6, 8).
//!
//! What happened is data: the page writes the sentences.

use crate::message::{Kind, Msg};
use crate::rules::{MAX_BOOKINGS, MAX_ROUNDS, Setup};
use crate::server::{Log, NONE, Role, Server};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Move {
    /// By the number of the message.
    Deliver(u16),
    /// Delivers a copy, and the message stays on the way.
    Copy(u16),
    Timeout(u8),
    Restart(u8),
    Book(u8),
}

impl Move {
    pub fn name(&self) -> &'static str {
        match self {
            Move::Deliver(_) => "deliver",
            Move::Copy(_) => "copy",
            Move::Timeout(_) => "timeout",
            Move::Restart(_) => "restart",
            Move::Book(_) => "book",
        }
    }

    /// The message or the server.
    pub fn arg(&self) -> u16 {
        match *self {
            Move::Deliver(a) | Move::Copy(a) => a,
            Move::Timeout(a) | Move::Restart(a) | Move::Book(a) => u16::from(a),
        }
    }

    pub fn from_parts(name: &str, arg: u16) -> Option<Move> {
        let server = u8::try_from(arg).ok();
        match name {
            "deliver" => Some(Move::Deliver(arg)),
            "copy" => Some(Move::Copy(arg)),
            "timeout" => server.map(Move::Timeout),
            "restart" => server.map(Move::Restart),
            "book" => server.map(Move::Book),
            _ => None,
        }
    }
}

/// A round and a server, for the bookings that were taken and confirmed. Round 0 is none.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Mark {
    pub round: u8,
    pub by: u8,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Failure {
    /// Two servers were elected in the same round.
    TwoLeaders { round: u8, first: u8, second: u8 },
    /// A server was elected in `round` without a booking that was confirmed in an earlier round.
    Lost { round: u8, leader: u8, booking: u8 },
}

/// Everything that decides what can happen next, and what the failures need to be found.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct State {
    pub servers: [Server; 4],
    pub msgs: Vec<Msg>,
    pub next_msg: u16,
    /// How many bookings customers have made so far.
    pub used: u8,
    /// By booking number, from 1: the round and the server that took it.
    pub taken: [Mark; 5],
    /// By booking number, from 1: the round and the server that confirmed it first.
    pub confirmed: [Mark; 5],
    pub restarts: u8,
    pub copies: u8,
    /// By round: who was elected in it.
    pub elected: [u8; MAX_ROUNDS as usize + 1],
    pub failure: Option<Failure>,
}

/// What a message did to its recipient.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Effect {
    TimedOut,
    Restarted,
    /// A booking was taken, and `confirmed` is what it confirmed at once.
    Booked {
        id: u8,
        confirmed: Log,
    },
    Granted,
    RefusedVoted {
        voted: u8,
    },
    RefusedBehind,
    /// Ignored, because the message is from an earlier round than the recipient's.
    Earlier,
    Counted {
        have: u8,
        need: u8,
    },
    Leads,
    Took {
        added: u8,
        dropped: u8,
    },
    Confirmed {
        ids: Log,
    },
    Noted {
        count: u8,
    },
    NoNews,
}

/// One move of the game: who did what, which message it delivered, what came of it, and which
/// messages it sent (those with numbers from `first`, `sent` of them).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Record {
    pub mv: Move,
    pub actor: u8,
    pub msg: Option<Msg>,
    pub effect: Effect,
    /// The actor's round and role before and after, for when it went to a later round or stepped
    /// down.
    pub before: (u8, Role),
    pub after: (u8, Role),
    pub first: u16,
    pub sent: u8,
}

/// Why delivering a message now would do nothing (SPLIT-13).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Nothing {
    Earlier,
    Voted(u8),
    Behind,
    NoNews,
}

impl State {
    pub fn new(setup: &Setup) -> State {
        State {
            servers: [Server::default(); 4],
            msgs: Vec::new(),
            next_msg: 0,
            used: 0,
            taken: [Mark::default(); 5],
            confirmed: [Mark::default(); 5],
            restarts: setup.restarts,
            copies: setup.copies,
            elected: [NONE; MAX_ROUNDS as usize + 1],
            failure: None,
        }
    }

    /// Becomes a copy of the other state, keeping the room of its own messages.
    pub fn copy_from(&mut self, other: &State) {
        self.msgs.clone_from(&other.msgs);
        self.servers = other.servers;
        self.next_msg = other.next_msg;
        self.used = other.used;
        self.taken = other.taken;
        self.confirmed = other.confirmed;
        self.restarts = other.restarts;
        self.copies = other.copies;
        self.elected = other.elected;
        self.failure = other.failure;
    }

    pub fn round_of(&self, id: u8) -> u8 {
        self.taken[usize::from(id)].round
    }

    /// The round of the last booking of a list, 0 for none.
    pub fn last_round(&self, list: &Log) -> u8 {
        list.as_slice().last().map_or(0, |&id| self.round_of(id))
    }

    pub fn find(&self, id: u16) -> Option<usize> {
        self.msgs.iter().position(|m| m.id == id)
    }

    /// A message that no state of the servers can make matter again: from an earlier round than its
    /// recipient's, or for a role that the recipient can't have in that round again.
    pub fn is_dead(&self, setup: &Setup, m: &Msg) -> bool {
        let s = &self.servers[usize::from(m.to)];
        // Where old votes count, a vote can count in any later round of its recipient.
        if matches!(m.kind, Kind::Vote) && !setup.rules.old_votes {
            return false;
        }
        if m.round < s.round {
            return true;
        }
        if m.round == s.round {
            let r = &setup.rules;
            return match m.kind {
                Kind::Vote => {
                    s.role != Role::Candidate || (r.count_voters && s.votes & (1 << m.from) != 0)
                }
                Kind::Receipt(count) => {
                    s.role == Role::Follower
                        || (s.role == Role::Leader
                            && count.min(s.list.len) <= s.matched[usize::from(m.from)])
                }
                Kind::Request { .. } => {
                    r.one_vote
                        && s.voted != NONE
                        && s.voted != m.from
                        && (r.vote_on_disk || self.restarts == 0)
                }
                Kind::List(_) => s.role == Role::Leader,
            };
        }
        false
    }

    pub fn legal(&self, setup: &Setup, mv: Move) -> bool {
        if self.failure.is_some() {
            return false;
        }
        let n = usize::from(setup.servers);
        match mv {
            Move::Deliver(id) => self.find(id).is_some(),
            Move::Copy(id) => self.copies > 0 && self.find(id).is_some(),
            Move::Timeout(i) => {
                usize::from(i) < n && {
                    let s = &self.servers[usize::from(i)];
                    s.role != Role::Leader && s.round < setup.rounds
                }
            }
            Move::Restart(i) => usize::from(i) < n && self.restarts > 0,
            Move::Book(i) => {
                usize::from(i) < n
                    && self.servers[usize::from(i)].role == Role::Leader
                    && self.used < setup.bookings
            }
        }
    }

    /// Every move that can be made, messages first.
    pub fn moves(&self, setup: &Setup) -> Vec<Move> {
        let mut out = Vec::new();
        if self.failure.is_some() {
            return out;
        }
        for m in &self.msgs {
            out.push(Move::Deliver(m.id));
            if self.copies > 0 {
                out.push(Move::Copy(m.id));
            }
        }
        for i in 0..setup.servers {
            for mv in [Move::Timeout(i), Move::Restart(i), Move::Book(i)] {
                if self.legal(setup, mv) {
                    out.push(mv);
                }
            }
        }
        out
    }

    fn send(&mut self, from: u8, to: u8, round: u8, kind: Kind, at: u16) {
        let id = self.next_msg;
        self.next_msg += 1;
        self.msgs.push(Msg {
            id,
            from,
            to,
            round,
            kind,
            sent_at: at,
        });
    }

    fn broadcast(&mut self, setup: &Setup, from: u8, round: u8, kind: Kind, at: u16) {
        for to in 0..setup.servers {
            if to != from {
                self.send(from, to, round, kind, at);
            }
        }
    }

    /// Makes the move as move number `at`. None, with nothing changed, when it can't be made.
    pub fn apply(&mut self, setup: &Setup, mv: Move, at: u16) -> Option<Record> {
        if !self.legal(setup, mv) {
            return None;
        }
        let first = self.next_msg;
        let (actor, msg) = match mv {
            Move::Deliver(id) | Move::Copy(id) => {
                let i = self.find(id)?;
                let m = self.msgs[i];
                if matches!(mv, Move::Copy(_)) {
                    self.copies -= 1;
                } else {
                    self.msgs.remove(i);
                }
                (m.to, Some(m))
            }
            Move::Timeout(i) | Move::Restart(i) | Move::Book(i) => (i, None),
        };
        let look = |s: &Server| (s.round, s.role);
        let before = look(&self.servers[usize::from(actor)]);
        let effect = match (mv, msg) {
            (Move::Timeout(i), _) => self.timeout(setup, i, at),
            (Move::Restart(i), _) => self.restart(setup, i),
            (Move::Book(i), _) => self.book(setup, i, at),
            (_, Some(m)) => self.handle(setup, &m, at),
            _ => return None,
        };
        Some(Record {
            mv,
            actor,
            msg,
            effect,
            before,
            after: look(&self.servers[usize::from(actor)]),
            first,
            sent: (self.next_msg - first) as u8,
        })
    }

    fn timeout(&mut self, setup: &Setup, i: u8, at: u16) -> Effect {
        let s = &mut self.servers[usize::from(i)];
        s.round += 1;
        s.voted = i;
        s.role = Role::Candidate;
        s.votes = if setup.rules.count_voters { 1 << i } else { 1 };
        s.matched = [0; 4];
        s.commit = 0;
        let (round, list) = (s.round, s.list);
        let kind = Kind::Request {
            len: list.len,
            last: self.last_round(&list),
        };
        self.broadcast(setup, i, round, kind, at);
        Effect::TimedOut
    }

    fn restart(&mut self, setup: &Setup, i: u8) -> Effect {
        self.restarts -= 1;
        let s = &mut self.servers[usize::from(i)];
        s.role = Role::Follower;
        s.votes = 0;
        s.matched = [0; 4];
        s.commit = 0;
        if !setup.rules.vote_on_disk {
            s.voted = NONE;
        }
        if !setup.rules.list_on_disk {
            s.list = Log::default();
        }
        Effect::Restarted
    }

    fn book(&mut self, setup: &Setup, i: u8, at: u16) -> Effect {
        self.used += 1;
        let id = self.used;
        let s = &mut self.servers[usize::from(i)];
        s.list.push(id);
        let (round, list) = (s.round, s.list);
        self.taken[usize::from(id)] = Mark { round, by: i };
        self.broadcast(setup, i, round, Kind::List(list), at);
        let confirmed = self.advance_commit(setup, i);
        Effect::Booked { id, confirmed }
    }

    /// Confirms what the leader's list allows, and gives the bookings that this confirmed.
    fn advance_commit(&mut self, setup: &Setup, i: u8) -> Log {
        let s = self.servers[usize::from(i)];
        let mut out = Log::default();
        if s.role != Role::Leader {
            return out;
        }
        let need = if setup.rules.confirm_majority {
            setup.quorum()
        } else {
            1
        };
        let mut best = s.commit;
        for p in s.commit + 1..=s.list.len {
            let others = (0..setup.servers)
                .filter(|&j| j != i && s.matched[usize::from(j)] >= p)
                .count() as u8;
            let own =
                !setup.rules.own_round || self.round_of(s.list.ids[usize::from(p) - 1]) == s.round;
            if 1 + others >= need && own {
                best = p;
            }
        }
        for p in s.commit..best {
            let id = s.list.ids[usize::from(p)];
            out.push(id);
            let mark = &mut self.confirmed[usize::from(id)];
            if mark.round == 0 {
                *mark = Mark {
                    round: s.round,
                    by: i,
                };
            }
        }
        self.servers[usize::from(i)].commit = best;
        out
    }

    fn handle(&mut self, setup: &Setup, m: &Msg, at: u16) -> Effect {
        let r = &setup.rules;
        let s = &mut self.servers[usize::from(m.to)];
        if m.round > s.round {
            s.round = m.round;
            s.voted = NONE;
            s.role = Role::Follower;
            s.votes = 0;
            s.matched = [0; 4];
            s.commit = 0;
        } else if m.round < s.round {
            let counts = matches!(m.kind, Kind::Vote) && !r.old_votes && s.role == Role::Candidate;
            if !counts {
                return Effect::Earlier;
            }
        }
        match m.kind {
            Kind::Request { len, last } => self.on_request(setup, m, len, last, at),
            Kind::Vote => self.on_vote(setup, m, at),
            Kind::List(list) => self.on_list(setup, m, &list, at),
            Kind::Receipt(count) => self.on_receipt(setup, m, count),
        }
    }

    fn on_request(&mut self, setup: &Setup, m: &Msg, len: u8, last: u8, at: u16) -> Effect {
        let own = self.servers[usize::from(m.to)];
        if setup.rules.one_vote && own.voted != NONE && own.voted != m.from {
            return Effect::RefusedVoted { voted: own.voted };
        }
        let own_last = self.last_round(&own.list);
        let behind = last < own_last || (last == own_last && len < own.list.len);
        if setup.rules.compare_lists && behind {
            return Effect::RefusedBehind;
        }
        self.servers[usize::from(m.to)].voted = m.from;
        self.send(m.to, m.from, m.round, Kind::Vote, at);
        Effect::Granted
    }

    fn on_vote(&mut self, setup: &Setup, m: &Msg, at: u16) -> Effect {
        let s = &mut self.servers[usize::from(m.to)];
        if s.role != Role::Candidate {
            return Effect::NoNews;
        }
        if setup.rules.count_voters {
            let bit = 1 << m.from;
            if s.votes & bit != 0 {
                return Effect::NoNews;
            }
            s.votes |= bit;
        } else {
            s.votes += 1;
        }
        let have = if setup.rules.count_voters {
            s.votes.count_ones() as u8
        } else {
            s.votes
        };
        let need = setup.quorum();
        if have < need {
            return Effect::Counted { have, need };
        }
        self.lead(setup, m.to, at);
        Effect::Leads
    }

    fn lead(&mut self, setup: &Setup, i: u8, at: u16) {
        let s = &mut self.servers[usize::from(i)];
        s.role = Role::Leader;
        s.votes = 0;
        s.matched = [0; 4];
        s.commit = 0;
        let (round, list) = (s.round, s.list);
        if self.failure.is_none() {
            let before = self.elected[usize::from(round)];
            if before != NONE && before != i {
                self.failure = Some(Failure::TwoLeaders {
                    round,
                    first: before,
                    second: i,
                });
            } else {
                self.failure = (1..=self.used)
                    .find(|&id| {
                        let c = self.confirmed[usize::from(id)].round;
                        c > 0 && c < round && !list.contains(id)
                    })
                    .map(|booking| Failure::Lost {
                        round,
                        leader: i,
                        booking,
                    });
            }
        }
        if self.elected[usize::from(round)] == NONE {
            self.elected[usize::from(round)] = i;
        }
        self.broadcast(setup, i, round, Kind::List(list), at);
        self.advance_commit(setup, i);
    }

    fn on_list(&mut self, setup: &Setup, m: &Msg, theirs: &Log, at: u16) -> Effect {
        let to = usize::from(m.to);
        let mut own = self.servers[to].list;
        match self.servers[to].role {
            Role::Leader => return Effect::NoNews,
            Role::Candidate => {
                self.servers[to].role = Role::Follower;
                self.servers[to].votes = 0;
            }
            Role::Follower => {}
        }
        let old = own.len;
        let (added, dropped);
        let same = |a: u8, b: u8| self.round_of(a) == self.round_of(b);
        let common = own
            .as_slice()
            .iter()
            .zip(theirs.as_slice())
            .take_while(|&(&a, &b)| setup.rules.drop_different && same(a, b))
            .count() as u8;
        let diverged = common < own.len.min(theirs.len) || !setup.rules.drop_different;
        if diverged {
            own.truncate(common);
            for &id in &theirs.as_slice()[usize::from(common)..] {
                own.push(id);
            }
            dropped = old - common;
            added = theirs.len - common;
        } else {
            for &id in theirs.as_slice().iter().skip(usize::from(own.len)) {
                own.push(id);
            }
            dropped = 0;
            added = own.len - old;
        }
        self.servers[to].list = own;
        let round = self.servers[to].round;
        self.send(m.to, m.from, round, Kind::Receipt(theirs.len), at);
        Effect::Took { added, dropped }
    }

    fn on_receipt(&mut self, setup: &Setup, m: &Msg, count: u8) -> Effect {
        let to = usize::from(m.to);
        let s = &mut self.servers[to];
        if s.role != Role::Leader {
            return Effect::NoNews;
        }
        let count = count.min(s.list.len);
        if count <= s.matched[usize::from(m.from)] {
            return Effect::NoNews;
        }
        s.matched[usize::from(m.from)] = count;
        let ids = self.advance_commit(setup, m.to);
        if ids.len > 0 {
            Effect::Confirmed { ids }
        } else {
            Effect::Noted { count }
        }
    }

    /// True when the servers and what is remembered are the same in the other state, which only
    /// differs in the messages.
    pub fn same_but_messages(&self, after: &State) -> bool {
        after.servers == self.servers
            && after.used == self.used
            && after.confirmed == self.confirmed
            && after.elected == self.elected
            && after.failure == self.failure
    }

    /// Why delivering the message now would do nothing, or None when it would do something.
    pub fn nothing(&self, setup: &Setup, id: u16) -> Option<Nothing> {
        let mut after = self.clone();
        let record = after.apply(setup, Move::Deliver(id), 0)?;
        if record.sent != 0 || !self.same_but_messages(&after) {
            return None;
        }
        Some(match record.effect {
            Effect::Earlier => Nothing::Earlier,
            Effect::RefusedVoted { voted } => Nothing::Voted(voted),
            Effect::RefusedBehind => Nothing::Behind,
            _ => Nothing::NoNews,
        })
    }

    /// The numbers of the messages that can matter, as the checker keeps them: those that are not
    /// dead, in the order of their content.
    pub fn live_order(&self, setup: &Setup) -> Vec<usize> {
        let mut order: Vec<usize> = (0..self.msgs.len())
            .filter(|&i| !self.is_dead(setup, &self.msgs[i]))
            .collect();
        order.sort_by_key(|&i| self.msgs[i].key());
        order
    }
}

/// The moves made so far, what each did, and the state they lead to.
#[derive(Clone, Debug)]
pub struct Game {
    pub setup: Setup,
    pub moves: Vec<Move>,
    pub records: Vec<Record>,
    pub state: State,
}

impl Game {
    pub fn new(setup: Setup) -> Game {
        debug_assert!(setup.valid() && setup.bookings <= MAX_BOOKINGS);
        Game {
            state: State::new(&setup),
            setup,
            moves: Vec::new(),
            records: Vec::new(),
        }
    }

    /// False, with nothing changed, when the move can't be made.
    pub fn play(&mut self, mv: Move) -> bool {
        let at = self.moves.len() as u16 + 1;
        match self.state.apply(&self.setup, mv, at) {
            Some(record) => {
                self.moves.push(mv);
                self.records.push(record);
                true
            }
            None => false,
        }
    }

    /// Takes back every move after the first `n`, by playing those again from the start.
    pub fn back(&mut self, n: usize) {
        let keep: Vec<Move> = self.moves.iter().copied().take(n).collect();
        *self = Game::new(self.setup);
        for mv in keep {
            self.play(mv);
        }
    }
}
