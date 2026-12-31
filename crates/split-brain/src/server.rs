//! What a server keeps (SPLIT-3).

/// No server, in `voted` and in the table of who was elected.
pub const NONE: u8 = 7;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Role {
    #[default]
    Follower,
    Candidate,
    Leader,
}

impl Role {
    pub fn name(self) -> &'static str {
        match self {
            Role::Follower => "follower",
            Role::Candidate => "candidate",
            Role::Leader => "leader",
        }
    }
}

/// A list of bookings by their numbers, 1 to 4 and in the order of the list. The round in which
/// each was taken is in the state.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Log {
    pub len: u8,
    pub ids: [u8; 4],
}

impl Log {
    pub fn as_slice(&self) -> &[u8] {
        &self.ids[..usize::from(self.len)]
    }

    pub fn push(&mut self, id: u8) {
        self.ids[usize::from(self.len)] = id;
        self.len += 1;
    }

    /// Keeps the first `n` bookings.
    pub fn truncate(&mut self, n: u8) {
        for i in n..self.len {
            self.ids[usize::from(i)] = 0;
        }
        self.len = self.len.min(n);
    }

    pub fn contains(&self, id: u8) -> bool {
        self.as_slice().contains(&id)
    }
}

/// `round` and `voted` are on its disk, and so is `list` unless a rule says otherwise. The rest is
/// in memory. `votes` is the servers that voted, one bit each, or how many votes arrived when
/// voters are not counted. `matched` is how much of its list each server has said it has, and
/// `commit` how much of it is confirmed, both as a leader.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Server {
    pub round: u8,
    pub voted: u8,
    pub role: Role,
    pub votes: u8,
    pub list: Log,
    pub matched: [u8; 4],
    pub commit: u8,
}

impl Default for Server {
    fn default() -> Server {
        Server {
            round: 0,
            voted: NONE,
            role: Role::Follower,
            votes: 0,
            list: Log::default(),
            matched: [0; 4],
            commit: 0,
        }
    }
}
