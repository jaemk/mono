//! The four messages (SPLIT-4).

use crate::server::Log;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// The length of the sender's list and the round of its last booking.
    Request {
        len: u8,
        last: u8,
    },
    Vote,
    List(Log),
    /// How many bookings of the leader's list the sender has.
    Receipt(u8),
}

impl Kind {
    pub fn name(&self) -> &'static str {
        match self {
            Kind::Request { .. } => "request",
            Kind::Vote => "vote",
            Kind::List(_) => "list",
            Kind::Receipt(_) => "receipt",
        }
    }

    fn tag(&self) -> u64 {
        match self {
            Kind::Request { .. } => 0,
            Kind::Vote => 1,
            Kind::List(_) => 2,
            Kind::Receipt(_) => 3,
        }
    }

    fn payload(&self) -> u64 {
        match self {
            Kind::Request { len, last } => (u64::from(*len) << 3) | u64::from(*last),
            Kind::Vote => 0,
            Kind::List(log) => log
                .ids
                .iter()
                .fold(u64::from(log.len), |bits, &id| (bits << 3) | u64::from(id)),
            Kind::Receipt(count) => u64::from(*count),
        }
    }
}

/// `id` stays the same for the whole game, so that the page can follow a message. `sent_at` is the
/// number of the move that sent it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Msg {
    pub id: u16,
    pub from: u8,
    pub to: u8,
    pub round: u8,
    pub kind: Kind,
    pub sent_at: u16,
}

/// The bits of a message's key above its payload: sender, recipient, kind, and round.
pub const HEAD_BITS: u32 = 9;
const PAYLOAD_BITS: u32 = 20;

/// How many bits of the payload a kind of message uses, by its number.
pub fn payload_width(tag: u64) -> u32 {
    [6, 0, 15, 3][tag as usize]
}

impl Msg {
    /// The same for messages that are the same, whatever their `id`, and different for the rest.
    pub fn key(&self) -> u64 {
        self.key_with(self.from, self.to)
    }

    /// The key of the message as if it were from and to other servers.
    pub fn key_with(&self, from: u8, to: u8) -> u64 {
        let head = (u64::from(from) << 2) | u64::from(to);
        let head = (head << 2) | self.kind.tag();
        let head = (head << 3) | u64::from(self.round);
        (head << PAYLOAD_BITS) | self.kind.payload()
    }

    pub fn from_key(id: u16, key: u64) -> Msg {
        let (head, p) = (key >> PAYLOAD_BITS, key & ((1 << PAYLOAD_BITS) - 1));
        let kind = match (head >> 3) & 3 {
            0 => Kind::Request {
                len: ((p >> 3) & 7) as u8,
                last: (p & 7) as u8,
            },
            1 => Kind::Vote,
            2 => {
                let mut log = Log::default();
                for k in 0..(p >> 12) & 7 {
                    log.push(((p >> (9 - 3 * k)) & 7) as u8);
                }
                Kind::List(log)
            }
            _ => Kind::Receipt((p & 7) as u8),
        };
        Msg {
            id,
            from: ((head >> 7) & 3) as u8,
            to: ((head >> 5) & 3) as u8,
            round: (head & 7) as u8,
            kind,
            sent_at: 0,
        }
    }
}
