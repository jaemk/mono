//! A design is two lists of steps and two switches (UNPLUGGED-8), and a transaction is what the
//! customers ask for (UNPLUGGED-6).

use crate::page::Name;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PayStep {
    LogPages,
    LogCommit,
    SyncLog,
    Confirm,
    DataPages,
    SyncData,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EmptyStep {
    CopyPages,
    SyncData,
    StartOver,
    SyncLog,
}

impl PayStep {
    pub const ALL: [PayStep; 6] = [
        PayStep::LogPages,
        PayStep::LogCommit,
        PayStep::SyncLog,
        PayStep::Confirm,
        PayStep::DataPages,
        PayStep::SyncData,
    ];

    pub fn id(self) -> &'static str {
        match self {
            PayStep::LogPages => "log-pages",
            PayStep::LogCommit => "log-commit",
            PayStep::SyncLog => "sync-log",
            PayStep::Confirm => "confirm",
            PayStep::DataPages => "data-pages",
            PayStep::SyncData => "sync-data",
        }
    }

    pub fn from_number(n: u8) -> Option<PayStep> {
        PayStep::ALL.get(usize::from(n)).copied()
    }
}

impl EmptyStep {
    pub const ALL: [EmptyStep; 4] = [
        EmptyStep::CopyPages,
        EmptyStep::SyncData,
        EmptyStep::StartOver,
        EmptyStep::SyncLog,
    ];

    pub fn id(self) -> &'static str {
        match self {
            EmptyStep::CopyPages => "copy-pages",
            EmptyStep::SyncData => "sync-data",
            EmptyStep::StartOver => "start-over",
            EmptyStep::SyncLog => "sync-log",
        }
    }

    pub fn from_number(n: u8) -> Option<EmptyStep> {
        EmptyStep::ALL.get(usize::from(n)).copied()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Design {
    /// The steps of each payment.
    pub pay: Vec<PayStep>,
    /// The steps when the log is emptied, and when the power comes back.
    pub empty: Vec<EmptyStep>,
    pub checksums: bool,
    pub new_round: bool,
}

impl Design {
    /// The order that survives every cut.
    pub fn sound() -> Design {
        use EmptyStep as E;
        use PayStep as P;
        Design {
            pay: vec![P::LogPages, P::LogCommit, P::SyncLog, P::Confirm],
            empty: vec![E::CopyPages, E::SyncData, E::StartOver, E::SyncLog],
            checksums: true,
            new_round: true,
        }
    }

    /// How many syncs a payment takes.
    pub fn syncs(&self) -> usize {
        self.pay
            .iter()
            .filter(|s| matches!(s, PayStep::SyncLog | PayStep::SyncData))
            .count()
    }

    /// Bytes for `parse`: switches, then the length and numbers of each list.
    pub fn encode(&self) -> Vec<u8> {
        let mut out = vec![u8::from(self.checksums), u8::from(self.new_round)];
        out.push(self.pay.len() as u8);
        out.extend(
            self.pay
                .iter()
                .map(|s| PayStep::ALL.iter().position(|a| a == s).unwrap_or(0) as u8),
        );
        out.push(self.empty.len() as u8);
        out.extend(
            self.empty
                .iter()
                .map(|s| EmptyStep::ALL.iter().position(|a| a == s).unwrap_or(0) as u8),
        );
        out
    }

    pub fn parse(bytes: &[u8]) -> Option<Design> {
        let (&checksums, rest) = bytes.split_first()?;
        let (&new_round, rest) = rest.split_first()?;
        let (&n, rest) = rest.split_first()?;
        let (pay, rest) = rest.split_at_checked(usize::from(n))?;
        let (&m, rest) = rest.split_first()?;
        let (empty, rest) = rest.split_at_checked(usize::from(m))?;
        if !rest.is_empty() || checksums > 1 || new_round > 1 {
            return None;
        }
        Some(Design {
            pay: pay
                .iter()
                .map(|&n| PayStep::from_number(n))
                .collect::<Option<_>>()?,
            empty: empty
                .iter()
                .map(|&n| EmptyStep::from_number(n))
                .collect::<Option<_>>()?,
            checksums: checksums == 1,
            new_round: new_round == 1,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Txn {
    Pay {
        from: Name,
        to: Name,
        coins: u32,
    },
    Open {
        from: Name,
        name: Name,
        coins: u32,
    },
    /// Empty the log, as the visitor or a puzzle asks.
    Empty,
}

impl Txn {
    pub fn pay(from: &str, to: &str, coins: u32) -> Txn {
        Txn::Pay {
            from: Name::new(from).expect("a name"),
            to: Name::new(to).expect("a name"),
            coins,
        }
    }

    pub fn open(from: &str, name: &str, coins: u32) -> Txn {
        Txn::Open {
            from: Name::new(from).expect("a name"),
            name: Name::new(name).expect("a name"),
            coins,
        }
    }

    /// As asked for.
    pub fn asked(&self) -> String {
        match self {
            Txn::Pay { from, to, coins } => format!("{from} pays {to} {coins}"),
            Txn::Open { from, name, coins } => {
                format!("{from} opens an account for {name} with {coins}")
            }
            Txn::Empty => "Empty the log".into(),
        }
    }

    /// As on a receipt.
    pub fn done(&self) -> String {
        match self {
            Txn::Pay { from, to, coins } => format!("{from} paid {to} {coins}"),
            Txn::Open { from, name, coins } => {
                format!("{from} opened an account for {name} with {coins}")
            }
            Txn::Empty => "The log was emptied".into(),
        }
    }

    /// For when a confirmed one is gone: `Ana's payment of 10 to Ben`.
    pub fn missing(&self) -> String {
        match self {
            Txn::Pay { from, to, coins } => format!("{from}'s payment of {coins} to {to}"),
            Txn::Open { from, name, coins } => format!("{from}'s account for {name} with {coins}"),
            Txn::Empty => "The emptying of the log".into(),
        }
    }

    /// A kind byte, then the names each with its length, then the coins as two bytes.
    pub fn encode(&self) -> Vec<u8> {
        let one = |out: &mut Vec<u8>, name: &Name| {
            out.push(name.as_str().len() as u8);
            out.extend(name.as_str().bytes());
        };
        let mut out = Vec::new();
        match self {
            Txn::Pay { from, to, coins } => {
                out.push(0);
                one(&mut out, from);
                one(&mut out, to);
                out.extend((*coins as u16).to_le_bytes());
            }
            Txn::Open { from, name, coins } => {
                out.push(1);
                one(&mut out, from);
                one(&mut out, name);
                out.extend((*coins as u16).to_le_bytes());
            }
            Txn::Empty => out.push(2),
        }
        out
    }

    /// One transaction from the start of `bytes`, and the rest.
    pub fn parse(bytes: &[u8]) -> Option<(Txn, &[u8])> {
        fn name(bytes: &[u8]) -> Option<(Name, &[u8])> {
            let (&n, rest) = bytes.split_first()?;
            let (text, rest) = rest.split_at_checked(usize::from(n))?;
            Some((Name::from_bytes(text)?, rest))
        }
        let (&kind, rest) = bytes.split_first()?;
        if kind == 2 {
            return Some((Txn::Empty, rest));
        }
        let (a, rest) = name(rest)?;
        let (b, rest) = name(rest)?;
        let (coins, rest) = rest.split_at_checked(2)?;
        let coins = u32::from(u16::from_le_bytes([coins[0], coins[1]]));
        match kind {
            0 => Some((
                Txn::Pay {
                    from: a,
                    to: b,
                    coins,
                },
                rest,
            )),
            1 => Some((
                Txn::Open {
                    from: a,
                    name: b,
                    coins,
                },
                rest,
            )),
            _ => None,
        }
    }

    pub fn parse_list(mut bytes: &[u8]) -> Option<Vec<Txn>> {
        let mut out = Vec::new();
        while !bytes.is_empty() {
            let (txn, rest) = Txn::parse(bytes)?;
            out.push(txn);
            bytes = rest;
        }
        Some(out)
    }
}
