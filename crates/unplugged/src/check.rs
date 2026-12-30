//! The checker (UNPLUGGED-12): takes a design and a list of transactions, cuts the power at every
//! step in every way the disk allows, and from each of those cuts it again at every step of the
//! recovery. Disks that are the same are tried once.

use std::collections::HashSet;
use std::rc::Rc;

use crate::design::{Design, PayStep, Txn};
use crate::disk::{Disk, Group, Pick};
use crate::machine::{EMPTY_ABOVE, Ledger, Machine, Verdict};
use crate::tree::Refused;

/// A way the design failed, with what is needed to play it again on the machine: the steps to
/// take before the cut, the choice for each sector with unsynced writes, and, when the failure
/// came after a second cut, the steps of the recovery before it and the choices there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    /// One of "lost", "half", "broken", "full", "silent".
    pub way: &'static str,
    /// What is wrong, as a sentence.
    pub text: String,
    /// Steps of the list before the first cut. Every step counts, also those of emptying the log.
    pub steps: usize,
    pub first: Vec<Pick>,
    /// The steps of the recovery before the second cut, and the choices there.
    pub second: Option<(usize, Vec<Pick>)>,
    /// How many ways were tried before this one, and it.
    pub tried: u64,
    /// Which of the lists of a `Suite` it came from, counting from 0 in the order it tries them.
    /// A `Checker` on its own always says 0.
    pub list: usize,
}

impl Failure {
    /// Plays the failure on a machine from the start, the way the page does, and says what the
    /// accounts are after the recovery.
    pub fn play(&self, design: &Design, list: &[Txn]) -> (Verdict, String) {
        let mut m = Machine::boot(design.clone());
        m.list = list.to_vec();
        for _ in 0..self.steps {
            m.advance();
        }
        if self.way == "silent" {
            let verdict = Verdict::Silent;
            let text = verdict.text(&m.ledger);
            return (verdict, text);
        }
        if self.way == "full" {
            let refused = m.take();
            let verdict = if refused.iter().any(|(_, why)| *why == Refused::LogFull) {
                Verdict::Full
            } else {
                Verdict::Fine(0)
            };
            let text = verdict.text(&m.ledger);
            return (verdict, text);
        }
        m.cut();
        m.settle(&self.first);
        m.plug_in();
        if let Some((steps, picks)) = &self.second {
            for _ in 0..*steps {
                m.step();
            }
            m.cut();
            m.settle(picks);
            m.plug_in();
        }
        while m.step().is_some() {}
        let verdict = m.verdict.clone().expect("recovery reads");
        let text = verdict.text(&m.ledger);
        (verdict, text)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Status {
    Running,
    /// Every way that there is was tried, and each kept every confirmed payment.
    Passed,
    Failed(Failure),
    /// More ways at one step than can be tried.
    TooMany(u64),
}

struct Cut {
    disk: Disk,
    ledger: Rc<Ledger>,
    steps: usize,
    /// A failure that needs no cut: the log is full here and cannot be emptied, or a payment
    /// ended without being confirmed.
    fail: Option<Verdict>,
}

/// The choices of a cut, those with the fewest sectors that took a write first.
struct Ways {
    sizes: Vec<usize>,
    weight: usize,
    comb: Vec<usize>,
    opts: Vec<usize>,
    started: bool,
    done: bool,
}

impl Ways {
    fn new(groups: &[Group]) -> Ways {
        Ways {
            sizes: groups.iter().map(|g| g.values.len()).collect(),
            weight: 0,
            comb: Vec::new(),
            opts: Vec::new(),
            started: false,
            done: false,
        }
    }

    pub fn total(&self) -> f64 {
        self.sizes.iter().map(|&n| (n + 1) as f64).product()
    }

    fn picks(&self) -> Vec<Pick> {
        let mut picks = vec![0; self.sizes.len()];
        for (&g, &o) in self.comb.iter().zip(&self.opts) {
            picks[g] = o;
        }
        picks
    }

    /// Moves on to the next set of sectors of the same count, false when there is none.
    fn next_comb(&mut self) -> bool {
        let (g, w) = (self.sizes.len(), self.comb.len());
        let Some(i) = (0..w).rev().find(|&i| self.comb[i] < g - (w - i)) else {
            return false;
        };
        self.comb[i] += 1;
        for j in i + 1..w {
            self.comb[j] = self.comb[j - 1] + 1;
        }
        true
    }

    fn next(&mut self) -> Option<Vec<Pick>> {
        if self.done {
            return None;
        }
        if !self.started {
            self.started = true;
            return Some(self.picks());
        }
        // The next value of the sectors in the set, the last one changing first.
        let w = self.comb.len();
        let bumped = (0..w)
            .rev()
            .find(|&i| self.opts[i] < self.sizes[self.comb[i]]);
        match bumped {
            Some(i) if w > 0 => {
                self.opts[i] += 1;
                self.opts[i + 1..].fill(1);
            }
            _ => {
                if w == 0 || !self.next_comb() {
                    self.weight += 1;
                    if self.weight > self.sizes.len() {
                        self.done = true;
                        return None;
                    }
                    self.comb = (0..self.weight).collect();
                }
                self.opts = vec![1; self.weight];
            }
        }
        Some(self.picks())
    }
}

/// More ways than this at one step are not tried.
const MOST: f64 = 33_554_432.0;

pub struct Checker {
    design: Rc<Design>,
    cuts: Vec<Cut>,
    at: usize,
    ways: Option<Ways>,
    groups: Vec<Group>,
    /// The disks that were recovered and cut again, and those whose recovery was looked at.
    expanded: HashSet<(u64, u64, u32)>,
    verified: HashSet<(u64, u64, u32)>,
    tried: u64,
    status: Status,
}

impl Checker {
    pub fn new(design: &Design, list: &[Txn]) -> Checker {
        let mut machine = Machine::boot(design.clone());
        let design = machine.design.clone();
        machine.list = list.to_vec();
        let cut = |m: &Machine, fail: Option<Verdict>| Cut {
            disk: m.disk.clone(),
            ledger: m.ledger.clone(),
            steps: m.steps,
            fail,
        };
        let confirms = design.pay.contains(&PayStep::Confirm);
        let mut cuts = vec![cut(&machine, None)];
        loop {
            let began = machine.ledger.executed.len();
            let refused = machine.take();
            if let Some((_, _)) = refused.iter().find(|(_, why)| *why == Refused::LogFull)
                && machine.end > EMPTY_ABOVE
            {
                cuts.push(cut(&machine, Some(Verdict::Full)));
                break;
            }
            if !confirms && machine.ledger.executed.len() > began {
                // The steps of this payment are all there are, and none of them confirms it.
                let mut end = cut(&machine, Some(Verdict::Silent));
                end.steps += design.pay.len();
                cuts.push(end);
                break;
            }
            if machine.step().is_none() {
                break;
            }
            cuts.push(cut(&machine, None));
        }
        Checker {
            design,
            cuts,
            at: 0,
            ways: None,
            groups: Vec::new(),
            expanded: HashSet::new(),
            verified: HashSet::new(),
            tried: 0,
            status: Status::Running,
        }
    }

    pub fn status(&self) -> &Status {
        &self.status
    }

    pub fn tried(&self) -> u64 {
        self.tried
    }

    /// How far along, from 0 to 1.
    pub fn progress(&self) -> f64 {
        if self.status != Status::Running {
            return 1.0;
        }
        let inner = self.ways.as_ref().map_or(0.0, |w| {
            let done = (w.weight as f64).min(w.sizes.len() as f64);
            done / (w.sizes.len().max(1) as f64)
        });
        (self.at as f64 + inner) / self.cuts.len() as f64
    }

    /// Tries ways until at least `budget` more are tried, or the checker is done.
    pub fn run(&mut self, budget: u64) -> &Status {
        let stop = self.tried + budget;
        while self.status == Status::Running && self.tried < stop {
            self.once();
        }
        &self.status
    }

    /// Tries everything.
    pub fn finish(&mut self) -> &Status {
        while self.status == Status::Running {
            self.once();
        }
        &self.status
    }

    fn once(&mut self) {
        let Some(cut) = self.cuts.get(self.at) else {
            self.status = Status::Passed;
            return;
        };
        if let Some(verdict) = &cut.fail {
            self.status = Status::Failed(Failure {
                way: verdict.way(),
                text: verdict.text(&cut.ledger),
                steps: cut.steps,
                first: Vec::new(),
                second: None,
                tried: self.tried,
                list: 0,
            });
            return;
        }
        if self.ways.is_none() {
            self.groups = cut.disk.groups();
            let ways = Ways::new(&self.groups);
            let total = ways.total();
            if total > MOST {
                self.status = Status::TooMany(total as u64);
                return;
            }
            self.ways = Some(ways);
        }
        let ways = self.ways.as_mut().expect("just set");
        let Some(picks) = ways.next() else {
            self.ways = None;
            self.at += 1;
            return;
        };
        let (disk, ledger, steps) = (
            cut.disk.after_cut(&self.groups, &picks),
            cut.ledger.clone(),
            cut.steps,
        );
        let key = key(&disk, &ledger);
        if !self.expanded.insert(key) {
            return;
        }
        if let Some(failure) = self.recover(disk, ledger, steps, picks) {
            self.status = Status::Failed(failure);
        }
    }

    /// Recovers from a disk after a cut, and cuts again at every step of that.
    fn recover(
        &mut self,
        disk: Disk,
        ledger: Rc<Ledger>,
        steps: usize,
        first: Vec<Pick>,
    ) -> Option<Failure> {
        let mut machine = Machine::power_on(self.design.clone(), disk, ledger.clone());
        machine.step();
        // Another way to this disk can have been tried as the second cut of a recovery.
        if self.verified.insert(key(&machine.disk, &ledger)) {
            self.tried += 1;
            let verdict = machine.verdict.clone().expect("the first step reads");
            if !verdict.is_fine() {
                return Some(self.failure(&verdict, &ledger, steps, first, None));
            }
        }
        let mut taken = 1;
        loop {
            // Cut the power after this many steps of the recovery.
            let groups = machine.disk.groups();
            let mut ways = Ways::new(&groups);
            if ways.total() > MOST {
                self.status = Status::TooMany(ways.total() as u64);
                return None;
            }
            while let Some(picks) = ways.next() {
                if groups.is_empty() {
                    break;
                }
                let disk = machine.disk.after_cut(&groups, &picks);
                if !self.verified.insert(key(&disk, &ledger)) {
                    continue;
                }
                self.tried += 1;
                let mut again = Machine::power_on(self.design.clone(), disk, ledger.clone());
                again.step();
                let verdict = again.verdict.clone().expect("the first step reads");
                if !verdict.is_fine() {
                    return Some(self.failure(
                        &verdict,
                        &ledger,
                        steps,
                        first,
                        Some((taken, picks)),
                    ));
                }
            }
            machine.step()?;
            taken += 1;
        }
    }

    fn failure(
        &self,
        verdict: &Verdict,
        ledger: &Ledger,
        steps: usize,
        first: Vec<Pick>,
        second: Option<(usize, Vec<Pick>)>,
    ) -> Failure {
        Failure {
            way: verdict.way(),
            text: verdict.text(ledger),
            steps,
            first,
            second,
            tried: self.tried,
            list: 0,
        }
    }
}

/// What a disk and what is known of what happened before make of a recovery.
fn key(disk: &Disk, ledger: &Ledger) -> (u64, u64, u32) {
    let (a, b) = disk.fingerprint();
    (a, b, (ledger.acked * 64 + ledger.executed.len()) as u32)
}

/// A design checked against the visitor's own transactions, when there are any, and then against
/// the lists that every design is checked against (UNPLUGGED-13), one `Checker` after the other.
pub struct Suite {
    design: Design,
    /// The lists in the order they are tried.
    lists: Vec<Vec<Txn>>,
    own: bool,
    at: usize,
    checker: Checker,
    /// Ways tried by the checkers that are done.
    before: u64,
    status: Status,
}

impl Suite {
    /// `own` is tried first and left out when it has nothing in it.
    pub fn new(design: &Design, own: &[Txn]) -> Suite {
        let mut lists = Vec::new();
        if !own.is_empty() {
            lists.push(own.to_vec());
        }
        lists.extend(crate::puzzles::lists().into_iter().map(|(_, list)| list));
        let checker = Checker::new(design, &lists[0]);
        Suite {
            design: design.clone(),
            lists,
            own: !own.is_empty(),
            at: 0,
            checker,
            before: 0,
            status: Status::Running,
        }
    }

    pub fn status(&self) -> &Status {
        &self.status
    }

    pub fn tried(&self) -> u64 {
        if self.status == Status::Passed {
            return self.before;
        }
        self.before + self.checker.tried()
    }

    /// How far along, from 0 to 1.
    pub fn progress(&self) -> f64 {
        if self.status != Status::Running {
            return 1.0;
        }
        (self.at as f64 + self.checker.progress()) / self.lists.len() as f64
    }

    /// The list a failure came from, and whether it is the visitor's own and not one of the
    /// lists that every design is tried with.
    pub fn list_of(&self, failure: &Failure) -> (&[Txn], bool) {
        (&self.lists[failure.list], self.own && failure.list == 0)
    }

    /// Plays a failure of this suite the way the page does.
    pub fn play(&self, failure: &Failure) -> (Verdict, String) {
        failure.play(&self.design, &self.lists[failure.list])
    }

    /// Tries ways until at least `budget` more are tried, or the suite is done.
    pub fn run(&mut self, budget: u64) -> &Status {
        let stop = self.tried() + budget;
        while self.status == Status::Running && self.tried() < stop {
            match self.checker.run(stop - self.tried()).clone() {
                Status::Running => {}
                Status::Passed => {
                    self.before += self.checker.tried();
                    self.at += 1;
                    match self.lists.get(self.at) {
                        Some(list) => self.checker = Checker::new(&self.design, list),
                        None => self.status = Status::Passed,
                    }
                }
                Status::Failed(mut failure) => {
                    failure.list = self.at;
                    failure.tried += self.before;
                    self.status = Status::Failed(failure);
                }
                other => self.status = other,
            }
        }
        &self.status
    }

    /// Tries everything.
    pub fn finish(&mut self) -> &Status {
        while self.status == Status::Running {
            self.run(u64::MAX / 2);
        }
        &self.status
    }
}

/// Checks a design against a list, to the end.
pub fn check(design: &Design, list: &[Txn]) -> (Status, u64) {
    let mut checker = Checker::new(design, list);
    let status = checker.finish().clone();
    (status, checker.tried())
}
