//! The database, one step at a time. It has no clock and no random numbers, so the same steps
//! always give the same bytes.

use std::rc::Rc;

use crate::design::{Design, EmptyStep, PayStep, Txn};
use crate::disk::{Disk, File, Group, LOG_SECTORS, Pick, SECTOR};
use crate::log;
use crate::page::{MAX_PAGES, PAGE};
use crate::tree::{self, Accounts, Pages, Refused};

/// The log is emptied after a payment when more sectors than this are in use (UNPLUGGED-9).
pub const EMPTY_ABOVE: usize = 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Do {
    Pay(PayStep),
    Empty(EmptyStep),
    Read,
}

/// What the steps that are left are for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Task {
    Idle,
    /// The steps of a payment.
    Payment,
    /// The steps of emptying the log.
    Emptying,
    /// Reading the log and then emptying it, after the power came back.
    Recovery,
}

/// What was confirmed, and what the accounts were after each transaction. The first state is the
/// start.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Ledger {
    pub states: Vec<Accounts>,
    pub executed: Vec<Txn>,
    /// How many transactions the last confirmed one is, counting from 1.
    pub acked: usize,
    /// The transactions that were confirmed, by number from 1.
    pub receipts: Vec<usize>,
}

/// How the accounts compare with what was confirmed (UNPLUGGED-11).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// As they were after this many transactions, which is allowed.
    Fine(usize),
    /// As they were after this many, which is before a confirmed one.
    Lost(usize),
    /// A total that is not the total. `now` and `should`.
    Coins(u32, u32),
    /// Not as they ever were, with the right total.
    Strange,
    Unreadable,
    /// A payment is refused for lack of room in a log that was not emptied.
    Full,
    /// The steps of a payment end without confirming it.
    Silent,
}

impl Verdict {
    pub fn is_fine(&self) -> bool {
        matches!(self, Verdict::Fine(_))
    }

    /// The way of UNPLUGGED-11 that this is, as the checker names it.
    pub fn way(&self) -> &'static str {
        match self {
            Verdict::Fine(_) => "fine",
            Verdict::Lost(_) => "lost",
            Verdict::Coins(..) | Verdict::Strange => "half",
            Verdict::Unreadable => "broken",
            Verdict::Full => "full",
            Verdict::Silent => "silent",
        }
    }

    pub fn text(&self, ledger: &Ledger) -> String {
        match self {
            Verdict::Fine(_) => "Nothing was lost.".into(),
            Verdict::Lost(k) => format!(
                "{} was confirmed, and it is gone.",
                ledger.executed[*k].missing()
            ),
            Verdict::Coins(now, should) => {
                format!("There are {now} coins now. There should be {should}.")
            }
            Verdict::Strange => "The accounts are not as they were after any payment.".into(),
            Verdict::Unreadable => "The database can't be read any more.".into(),
            Verdict::Full => "The log is full and can't be emptied.".into(),
            Verdict::Silent => "The payment was never confirmed.".into(),
        }
    }
}

/// Compares the accounts in memory with what was confirmed and what was under way.
pub fn judge(pages: &Pages, ledger: &Ledger) -> Verdict {
    let Ok(now) = pages.accounts() else {
        return Verdict::Unreadable;
    };
    let started = ledger.executed.len();
    if let Some(k) = (ledger.acked..=started).find(|&k| ledger.states[k] == now) {
        return Verdict::Fine(k);
    }
    if let Some(k) = (0..ledger.acked).rev().find(|&k| ledger.states[k] == now) {
        return Verdict::Lost(k);
    }
    let total = |a: &Accounts| a.iter().map(|r| r.1).sum::<u32>();
    if total(&now) != total(&ledger.states[0]) {
        return Verdict::Coins(total(&now), total(&ledger.states[0]));
    }
    Verdict::Strange
}

/// The disk as it starts, with the database on it and an empty log (UNPLUGGED-6).
pub fn initial_disk() -> Disk {
    let pages = tree::initial();
    let mut disk = Disk::blank();
    for p in 0..MAX_PAGES {
        disk.data[2 * p].copy_from_slice(&pages.bytes[p][..SECTOR]);
        disk.data[2 * p + 1].copy_from_slice(&pages.bytes[p][SECTOR..]);
    }
    disk.log[0] = log::header(1);
    disk
}

#[derive(Clone)]
pub struct Machine {
    pub design: Rc<Design>,
    pub disk: Disk,
    /// What is in memory. Nothing, when the power is out.
    pub pages: Pages,
    pub power: bool,
    pub ledger: Rc<Ledger>,
    /// The transactions that the visitor or a puzzle asked for, and how many have been taken.
    pub list: Vec<Txn>,
    pub cursor: usize,
    /// The pages changed since the log was emptied.
    pub dirty: u32,
    /// The pages the transaction under way changed, and what their images are.
    pub changed: Vec<u8>,
    pub round: u32,
    /// The first sector of the log that is free.
    pub end: usize,
    plan: Vec<Do>,
    at: usize,
    pub task: Task,
    /// What the last recovery found.
    pub verdict: Option<Verdict>,
    /// The groups of the last cut, until the choices are made.
    pub groups: Vec<Group>,
    /// How many steps have been taken, of any kind.
    pub steps: usize,
    /// What became of each transaction of the list that was taken.
    pub seen: Vec<Seen>,
    /// The transaction of the list that was under way when the power was cut.
    pub cut_during: Option<usize>,
}

/// What became of a transaction of the list that was taken.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Seen {
    Refused(String),
    /// The log was emptied for it.
    Emptying,
    /// It is the transaction of this number, counting from 1, of what was executed.
    Ran(usize),
    /// It was under way when the power went and is not in the database after the recovery.
    Gone,
    /// It was under way when the power went, was not confirmed, and is in the database.
    Kept,
    /// It was confirmed, and is not in the database after the recovery.
    Lost,
}

impl Machine {
    /// The database after a clean start on `disk` at its initial state.
    pub fn boot(design: Design) -> Machine {
        let design = Rc::new(design);
        let disk = initial_disk();
        let pages = tree::initial();
        let states = vec![pages.accounts().expect("the first tree reads")];
        Machine {
            design,
            disk,
            pages,
            power: true,
            ledger: Rc::new(Ledger {
                states,
                ..Ledger::default()
            }),
            list: Vec::new(),
            cursor: 0,
            dirty: 0,
            changed: Vec::new(),
            round: 1,
            end: 1,
            plan: Vec::new(),
            at: 0,
            task: Task::Idle,
            verdict: None,
            groups: Vec::new(),
            steps: 0,
            seen: Vec::new(),
            cut_during: None,
        }
    }

    /// The power comes back to `disk`; `ledger` is what is known of what happened before.
    pub fn power_on(design: Rc<Design>, disk: Disk, ledger: Rc<Ledger>) -> Machine {
        let mut machine = Machine {
            design,
            disk,
            pages: Pages::default(),
            power: true,
            ledger,
            list: Vec::new(),
            cursor: 0,
            dirty: 0,
            changed: Vec::new(),
            round: 0,
            end: 1,
            plan: Vec::new(),
            at: 0,
            task: Task::Recovery,
            verdict: None,
            groups: Vec::new(),
            steps: 0,
            seen: Vec::new(),
            cut_during: None,
        };
        machine.plan = std::iter::once(Do::Read)
            .chain(machine.design.empty.iter().map(|&s| Do::Empty(s)))
            .collect();
        machine
    }

    /// What the step that comes next is, as the id of a step, for the page.
    pub fn plan_ids(&self) -> Vec<&'static str> {
        self.plan
            .iter()
            .map(|d| match d {
                Do::Pay(s) => s.id(),
                Do::Empty(s) => s.id(),
                Do::Read => "read",
            })
            .collect()
    }

    pub fn plan_at(&self) -> usize {
        self.at
    }

    pub fn idle(&self) -> bool {
        self.power && self.task == Task::Idle
    }

    fn unreadable(&self) -> bool {
        matches!(self.verdict, Some(Verdict::Unreadable))
    }

    /// Starts a transaction. The accounts change in memory at once, and the steps follow.
    pub fn begin(&mut self, txn: &Txn) -> Result<(), Refused> {
        assert!(self.idle(), "begin comes when nothing is under way");
        if self.unreadable() {
            return Err(Refused::Unreadable);
        }
        if *txn == Txn::Empty {
            self.plan = self.design.empty.iter().map(|&s| Do::Empty(s)).collect();
            self.at = 0;
            self.task = if self.plan.is_empty() {
                Task::Idle
            } else {
                Task::Emptying
            };
            return Ok(());
        }
        let before = self.pages.clone();
        let done = match *txn {
            Txn::Pay { from, to, coins } => self.pages.pay(from, to, coins),
            Txn::Open { from, name, coins } => self.pages.open(from, name, coins),
            Txn::Empty => unreachable!("handled above"),
        };
        let changed = self.pages.take_changed();
        let count = |s: PayStep| self.design.pay.iter().filter(|&&p| p == s).count();
        let need = count(PayStep::LogPages) * 3 * changed.len() + count(PayStep::LogCommit);
        let done = done.and_then(|()| {
            if need > 0 && self.end + need > LOG_SECTORS {
                Err(Refused::LogFull)
            } else {
                Ok(())
            }
        });
        if let Err(refused) = done {
            self.pages = before;
            return Err(refused);
        }
        for &p in &changed {
            self.dirty |= 1 << p;
        }
        self.changed = changed;
        let ledger = Rc::make_mut(&mut self.ledger);
        ledger.executed.push(*txn);
        ledger
            .states
            .push(self.pages.accounts().expect("a tree that was just edited"));
        self.plan = self.design.pay.iter().map(|&s| Do::Pay(s)).collect();
        self.at = 0;
        self.task = Task::Payment;
        if self.plan.is_empty() {
            self.finish();
        }
        Ok(())
    }

    /// The number of the next step, or `None` when nothing is under way.
    pub fn next_step(&self) -> Option<&'static str> {
        self.plan_ids().get(self.at).copied().filter(|_| self.power)
    }

    /// Takes the next transaction from the list, if nothing is under way. Returns what was refused.
    pub fn take(&mut self) -> Vec<(Txn, Refused)> {
        let mut refused = Vec::new();
        while self.idle() && self.cursor < self.list.len() {
            let txn = self.list[self.cursor];
            self.cursor += 1;
            match self.begin(&txn) {
                Err(why) => {
                    self.seen.push(Seen::Refused(why.to_string()));
                    refused.push((txn, why));
                }
                Ok(()) if txn == Txn::Empty => self.seen.push(Seen::Emptying),
                Ok(()) => self.seen.push(Seen::Ran(self.ledger.executed.len())),
            }
        }
        refused
    }

    /// Does the next step, beginning the next transaction of the list first if need be. `None`
    /// when there is nothing to do or the power is out.
    pub fn advance(&mut self) -> Option<String> {
        self.take();
        self.step()
    }

    /// Does one step of what is under way.
    pub fn step(&mut self) -> Option<String> {
        if !self.power || self.at >= self.plan.len() {
            return None;
        }
        let what = self.plan[self.at];
        self.at += 1;
        self.steps += 1;
        let text = match what {
            Do::Pay(step) => self.pay_step(step),
            Do::Empty(step) => self.empty_step(step),
            Do::Read => self.read(),
        };
        if self.at >= self.plan.len() {
            self.finish();
        }
        Some(text)
    }

    fn finish(&mut self) {
        match self.task {
            Task::Payment => {
                if !self.design.pay.contains(&PayStep::Confirm)
                    && self.verdict.is_none()
                    && !self.ledger.executed.is_empty()
                {
                    self.verdict = Some(Verdict::Silent);
                }
                if self.end > EMPTY_ABOVE && !self.design.empty.is_empty() {
                    self.plan
                        .extend(self.design.empty.iter().map(|&s| Do::Empty(s)));
                    self.task = Task::Emptying;
                    return;
                }
                self.task = Task::Idle;
            }
            Task::Emptying => {
                self.dirty = 0;
                self.task = Task::Idle;
            }
            Task::Recovery => {
                self.dirty = 0;
                self.task = Task::Idle;
                // Whatever of the transaction under way is not there is forgotten. Until the
                // recovery is done, a cut and a second recovery can still bring it back.
                if let Some(Verdict::Fine(k)) = self.verdict
                    && k < self.ledger.executed.len()
                {
                    let ledger = Rc::make_mut(&mut self.ledger);
                    ledger.executed.truncate(k);
                    ledger.states.truncate(k + 1);
                }
                for i in 0..self.seen.len() {
                    if let Seen::Ran(n) = self.seen[i] {
                        self.seen[i] = self.settled(n);
                    }
                }
            }
            Task::Idle => {}
        }
        self.changed.clear();
    }

    /// What the recovery found makes of the transaction of number `n` that was executed.
    pub fn settled(&self, n: usize) -> Seen {
        let acked = self.ledger.acked;
        match self.verdict {
            Some(Verdict::Fine(k)) if n > k => Seen::Gone,
            Some(Verdict::Fine(k)) if n > acked && n <= k => Seen::Kept,
            Some(Verdict::Lost(k)) if n > k && n <= acked => Seen::Lost,
            Some(Verdict::Lost(_)) if n > acked => Seen::Gone,
            _ => Seen::Ran(n),
        }
    }

    fn pages_text(pages: &[u8]) -> String {
        let list: Vec<String> = pages.iter().map(u8::to_string).collect();
        match list.len() {
            0 => "no pages".into(),
            1 => format!("page {}", list[0]),
            n => format!("pages {} and {}", list[..n - 1].join(", "), list[n - 1]),
        }
    }

    fn images(&self) -> Vec<(u8, [u8; PAGE])> {
        self.changed
            .iter()
            .map(|&p| (p, self.pages.bytes[usize::from(p)]))
            .collect()
    }

    fn pay_step(&mut self, step: PayStep) -> String {
        match step {
            PayStep::LogPages => {
                for (p, bytes) in self.images() {
                    for sector in log::image(self.round, p, &bytes, self.design.checksums) {
                        self.disk.write(File::Log, self.end, sector);
                        self.end += 1;
                    }
                }
                format!(
                    "Wrote {} with the new balances to the log.",
                    Self::pages_text(&self.changed)
                )
            }
            PayStep::LogCommit => {
                let record = log::commit(self.round, &self.images(), self.design.checksums);
                self.disk.write(File::Log, self.end, record);
                self.end += 1;
                "Wrote the commit record to the log.".into()
            }
            PayStep::SyncLog => {
                self.disk.sync(File::Log);
                "Synced the log. Everything written to it is on the disk now.".into()
            }
            PayStep::Confirm => {
                let ledger = Rc::make_mut(&mut self.ledger);
                let n = ledger.executed.len();
                ledger.acked = n;
                ledger.receipts.push(n);
                "Told the customer that the payment is done.".into()
            }
            PayStep::DataPages => {
                self.write_pages(&self.changed.clone());
                format!(
                    "Wrote {} with the new balances to the data file.",
                    Self::pages_text(&self.changed)
                )
            }
            PayStep::SyncData => {
                self.disk.sync(File::Data);
                "Synced the data file. Everything written to it is on the disk now.".into()
            }
        }
    }

    fn write_pages(&mut self, pages: &[u8]) {
        for &p in pages {
            let bytes = self.pages.bytes[usize::from(p)];
            self.disk.write(
                File::Data,
                2 * usize::from(p),
                bytes[..SECTOR].try_into().expect("a sector"),
            );
            self.disk.write(
                File::Data,
                2 * usize::from(p) + 1,
                bytes[SECTOR..].try_into().expect("a sector"),
            );
        }
    }

    fn empty_step(&mut self, step: EmptyStep) -> String {
        match step {
            EmptyStep::CopyPages => {
                let pages: Vec<u8> = (0..MAX_PAGES as u8)
                    .filter(|p| self.dirty & (1 << p) != 0)
                    .collect();
                self.write_pages(&pages);
                if pages.is_empty() {
                    return "Nothing had changed, so nothing was written to the data file.".into();
                }
                format!(
                    "Wrote everything that changed, {}, to the data file.",
                    Self::pages_text(&pages)
                )
            }
            EmptyStep::SyncData => {
                self.disk.sync(File::Data);
                "Synced the data file. Everything written to it is on the disk now.".into()
            }
            EmptyStep::StartOver => {
                if self.design.new_round {
                    self.round = self.round.wrapping_add(1);
                }
                self.disk.write(File::Log, 0, log::header(self.round));
                self.end = 1;
                format!(
                    "Started the log over with a new header, number {}.",
                    self.round
                )
            }
            EmptyStep::SyncLog => {
                self.disk.sync(File::Log);
                "Synced the log. Everything written to it is on the disk now.".into()
            }
        }
    }

    /// The first step after the power is back: the pages from the data file, then the log over them.
    fn read(&mut self) -> String {
        for p in 0..MAX_PAGES {
            let mut bytes = [0; PAGE];
            bytes[..SECTOR].copy_from_slice(self.disk.read(File::Data, 2 * p));
            bytes[SECTOR..].copy_from_slice(self.disk.read(File::Data, 2 * p + 1));
            self.pages.replace(p as u8, bytes);
        }
        let replay = log::replay(&self.disk, self.design.checksums);
        self.round = replay.round;
        self.end = replay.end;
        let mut replaced = Vec::new();
        for (p, bytes) in replay.pages {
            self.pages.replace(p, bytes);
            self.dirty |= 1 << p;
            if !replaced.contains(&p) {
                replaced.push(p);
            }
        }
        let verdict = judge(&self.pages, &self.ledger);
        if verdict == Verdict::Unreadable {
            self.plan.truncate(self.at);
        }
        self.verdict = Some(verdict);
        if replaced.is_empty() {
            "Read the data file and the log. The log had nothing to put back.".into()
        } else {
            replaced.sort_unstable();
            format!(
                "Read the data file and the log, and put back {} from the log.",
                Self::pages_text(&replaced)
            )
        }
    }

    /// The power is cut. Everything in memory is gone. Returns the sectors that can have gone
    /// either way.
    pub fn cut(&mut self) -> &[Group] {
        self.power = false;
        self.cut_during = (self.task != Task::Idle).then(|| self.cursor.saturating_sub(1));
        self.pages = Pages::default();
        self.plan.clear();
        self.at = 0;
        self.task = Task::Idle;
        self.dirty = 0;
        self.changed.clear();
        self.groups = self.disk.groups();
        &self.groups
    }

    /// Settles which of the unsynced writes reached the disk, one choice for each of the groups
    /// of `cut`.
    pub fn settle(&mut self, picks: &[Pick]) {
        self.disk = self.disk.after_cut(&self.groups, picks);
        self.groups.clear();
    }

    /// The power comes back.
    pub fn plug_in(&mut self) {
        assert!(!self.power, "the power is out");
        let disk = std::mem::replace(&mut self.disk, Disk::blank());
        let next = Machine::power_on(self.design.clone(), disk, self.ledger.clone());
        let (list, cursor, steps) = (std::mem::take(&mut self.list), self.cursor, self.steps);
        let (seen, cut_during) = (std::mem::take(&mut self.seen), self.cut_during);
        *self = next;
        self.list = list;
        self.cursor = cursor;
        self.steps = steps;
        self.seen = seen;
        self.cut_during = cut_during;
    }

    /// The accounts in memory.
    pub fn accounts(&self) -> Result<Accounts, tree::Unreadable> {
        self.pages.accounts()
    }
}
