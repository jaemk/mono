//! What the page is told, as JSON written by hand: names are letters and the words are ours, so
//! the only characters that need escaping are the quote and the backslash.

use crate::check::{Failure, Status, Suite};
use crate::design::{Design, EmptyStep, PayStep, Txn};
use crate::disk::{Disk, File, LOG_SECTORS, SECTOR};
use crate::log::{self, Kind};
use crate::machine::{Machine, Seen, Task};
use crate::page::{self, MAX_PAGES};
use crate::puzzles::Puzzle;

pub fn esc(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn list<T>(items: impl IntoIterator<Item = T>, f: impl Fn(T) -> String) -> String {
    let parts: Vec<String> = items.into_iter().map(f).collect();
    format!("[{}]", parts.join(","))
}

pub fn design_json(design: &Design) -> String {
    format!(
        r#"{{"pay":{},"empty":{},"checksums":{},"newRound":{}}}"#,
        list(&design.pay, |s: &PayStep| esc(s.id())),
        list(&design.empty, |s: &EmptyStep| esc(s.id())),
        design.checksums,
        design.new_round,
    )
}

pub fn txn_json(txn: &Txn) -> String {
    match txn {
        Txn::Pay { from, to, coins } => format!(
            r#"{{"kind":"pay","from":{},"to":{},"coins":{coins},"text":{}}}"#,
            esc(from.as_str()),
            esc(to.as_str()),
            esc(&txn.asked())
        ),
        Txn::Open { from, name, coins } => format!(
            r#"{{"kind":"open","from":{},"to":{},"coins":{coins},"text":{}}}"#,
            esc(from.as_str()),
            esc(name.as_str()),
            esc(&txn.asked())
        ),
        Txn::Empty => format!(r#"{{"kind":"empty","text":{}}}"#, esc(&txn.asked())),
    }
}

pub fn puzzles_json(puzzles: &[Puzzle]) -> String {
    let sound = Design::sound();
    let each = |p: &Puzzle| {
        format!(
            r#"{{"title":{},"design":{},"list":{}}}"#,
            esc(p.title),
            design_json(&p.design),
            list(&p.list, txn_json)
        )
    };
    format!(
        r#"{{"sound":{},"puzzles":{}}}"#,
        design_json(&sound),
        list(puzzles, each)
    )
}

fn picks_json(picks: &[usize]) -> String {
    list(picks, |p| p.to_string())
}

/// A failure with the list it was found with: `own` says whether that is the list the check was
/// started with, and `with` is the list, which the page plays it on.
pub fn failure_json(f: &Failure, suite: &Suite) -> String {
    let second = match &f.second {
        Some((steps, picks)) => format!(r#"{{"steps":{steps},"picks":{}}}"#, picks_json(picks)),
        None => "null".into(),
    };
    let (with, own) = suite.list_of(f);
    format!(
        r#"{{"way":{},"text":{},"steps":{},"first":{},"second":{second},"tried":{},"own":{own},"with":{}}}"#,
        esc(f.way),
        esc(&f.text),
        f.steps,
        picks_json(&f.first),
        f.tried,
        list(with, txn_json)
    )
}

pub fn checker_json(suite: &Suite) -> String {
    let (state, extra) = match suite.status() {
        Status::Running => ("running", String::new()),
        Status::Passed => ("passed", String::new()),
        Status::Failed(f) => (
            "failed",
            format!(r#","failure":{}"#, failure_json(f, suite)),
        ),
        Status::TooMany(n) => ("toomany", format!(r#","ways":{n}"#)),
    };
    format!(
        r#"{{"state":"{state}","tried":{},"progress":{:.4}{extra}}}"#,
        suite.tried(),
        suite.progress()
    )
}

/// One sector as a block: what it is, what it holds in words, the round of a record, the page it
/// belongs to and which half of that page it is (0 or 1).
fn sector_json(
    k: &str,
    lines: &[String],
    round: Option<u32>,
    pg: Option<u8>,
    half: Option<usize>,
) -> String {
    let num = |n: Option<u32>| n.map_or("null".to_string(), |r| r.to_string());
    format!(
        r#"{{"k":"{k}","t":{},"round":{},"pg":{},"half":{}}}"#,
        list(lines, |l| esc(l)),
        num(round),
        num(pg.map(u32::from)),
        num(half.map(|h| h as u32)),
    )
}

fn blank(sector: &[u8; SECTOR]) -> bool {
    sector.iter().all(|&b| b == 0)
}

/// The sectors of the data file as blocks, as the disk reads them.
fn data_view(disk: &Disk) -> Vec<String> {
    (0..2 * MAX_PAGES)
        .map(|i| {
            let s = disk.read(File::Data, i);
            if blank(s) {
                return sector_json("-", &[], None, None, None);
            }
            let kind = disk.read(File::Data, i - i % 2)[0];
            let k = match kind {
                1 => "l",
                2 => "b",
                _ => "x",
            };
            sector_json(
                k,
                &page::describe(s, i % 2, kind),
                None,
                Some((i / 2) as u8),
                Some(i % 2),
            )
        })
        .collect()
}

fn log_view(disk: &Disk) -> Vec<String> {
    let kinds = log::kinds(disk);
    let header = log::round_of(disk.read(File::Log, 0));
    (0..LOG_SECTORS)
        .map(|i| {
            let s = disk.read(File::Log, i);
            match kinds[i] {
                _ if blank(s) => sector_json("-", &[], None, None, None),
                Kind::Empty => sector_json("-", &[], None, None, None),
                Kind::Header => sector_json("h", &[], Some(header), None, None),
                Kind::Image(p) => sector_json("i", &[], Some(log::round_of(s)), Some(p), None),
                Kind::Half(p, half) => {
                    let first = disk.read(File::Log, i - half - 1);
                    let page_first = disk.read(File::Log, i - half);
                    sector_json(
                        "p",
                        &page::describe(s, half, page_first[0]),
                        Some(log::round_of(first)),
                        Some(p),
                        Some(half),
                    )
                }
                Kind::Commit => sector_json("c", &[], Some(log::round_of(s)), None, None),
                Kind::Other => sector_json("x", &[], None, None, None),
            }
        })
        .collect()
}

/// A sector's block and, when writes to it have not reached the disk, the block of the latest.
fn with_unsynced(kept: &[String], latest: &[String], file: File, disk: &Disk) -> String {
    let parts: Vec<String> = kept
        .iter()
        .enumerate()
        .map(|(i, k)| {
            let touched = disk.pending.iter().any(|w| w.file == file && w.sector == i);
            let u = if touched && kept[i] != latest[i] {
                latest[i].clone()
            } else {
                "null".into()
            };
            format!(r#"{{"disk":{k},"unsynced":{u}}}"#)
        })
        .collect();
    format!("[{}]", parts.join(","))
}

fn task_name(task: Task) -> &'static str {
    match task {
        Task::Idle => "idle",
        Task::Payment => "payment",
        Task::Emptying => "emptying",
        Task::Recovery => "recovery",
    }
}

/// Where the transaction `i` of the list stands, as a name for the page to style by and the
/// words that say it. Why one was refused is in `why`.
fn fate(m: &Machine, i: usize) -> (&'static str, &'static str) {
    if i >= m.cursor {
        return ("waiting", "waiting");
    }
    let running = m.power && m.task != Task::Idle && i + 1 == m.cursor;
    let mut seen = m.seen.get(i).cloned();
    // While the recovery is still going, what it found is not in the notes yet.
    if let (Some(Seen::Ran(n)), Task::Recovery, Some(_)) = (&seen, m.task, &m.verdict) {
        seen = Some(m.settled(*n));
    }
    match seen {
        None | Some(Seen::Refused(_)) => ("refused", "refused"),
        Some(Seen::Gone) => ("gone", "not confirmed, and not there"),
        Some(Seen::Kept) => ("there", "not confirmed, but there"),
        Some(Seen::Lost) => ("lost", "lost"),
        Some(Seen::Emptying) if running => ("running", "under way"),
        Some(Seen::Emptying) if m.cut_during == Some(i) => ("cut", "interrupted"),
        Some(Seen::Emptying) => ("done", "done"),
        Some(Seen::Ran(n)) if n <= m.ledger.acked => ("confirmed", "confirmed"),
        Some(Seen::Ran(_)) if running => ("running", "under way"),
        Some(Seen::Ran(_)) => ("cut", "not confirmed"),
    }
}

/// Why the transaction `i` of the list was refused.
fn why(m: &Machine, i: usize) -> Option<&str> {
    match m.seen.get(i) {
        Some(Seen::Refused(why)) => Some(why),
        _ => None,
    }
}

/// Everything the page draws of the machine. `text` is what the last step did.
pub fn machine_json(m: &Machine, text: &str, refused: &[String]) -> String {
    let mut kept = m.disk.clone();
    kept.pending.clear();
    let (data, log) = (
        with_unsynced(&data_view(&kept), &data_view(&m.disk), File::Data, &m.disk),
        with_unsynced(&log_view(&kept), &log_view(&m.disk), File::Log, &m.disk),
    );
    let memory = if m.power {
        let pages: Vec<String> = (0..MAX_PAGES)
            .filter(|&p| m.pages.bytes[p].iter().any(|&b| b != 0))
            .map(|p| {
                let b = &m.pages.bytes[p];
                let written = b[..SECTOR] == m.disk.read(File::Data, 2 * p)[..]
                    && b[SECTOR..] == m.disk.read(File::Data, 2 * p + 1)[..];
                let mut lines = page::describe(b[..SECTOR].try_into().expect("a sector"), 0, b[0]);
                lines.extend(page::describe(
                    b[SECTOR..].try_into().expect("a sector"),
                    1,
                    b[0],
                ));
                let kind = match b[0] {
                    1 => "leaf",
                    2 => "branch",
                    _ => "broken",
                };
                format!(
                    r#"{{"page":{p},"kind":"{kind}","lines":{},"dirty":{}}}"#,
                    list(lines, |l| esc(&l)),
                    !written
                )
            })
            .collect();
        format!("[{}]", pages.join(","))
    } else {
        "[]".into()
    };
    let accounts = match (m.power, m.accounts()) {
        (true, Ok(rows)) => list(&rows, |r| {
            format!(r#"{{"name":{},"coins":{}}}"#, esc(r.0.as_str()), r.1)
        }),
        _ => "null".into(),
    };
    let total = m
        .accounts()
        .map_or(0, |rows| rows.iter().map(|r| r.1).sum::<u32>());
    let groups = list(&m.groups, |g| {
        let values: Vec<String> = g
            .values
            .iter()
            .map(|v| {
                // The other sectors as the latest writes left them, and this one with the value.
                let mut one = m.disk.clone();
                let (file, sector) = (g.file, g.sector);
                one.write(file, sector, *v);
                match file {
                    File::Data => data_view(&one)[sector].clone(),
                    File::Log => log_view(&one)[sector].clone(),
                }
            })
            .collect();
        let kept = match g.file {
            File::Data => data_view(&kept)[g.sector].clone(),
            File::Log => log_view(&kept)[g.sector].clone(),
        };
        format!(
            r#"{{"file":"{}","sector":{},"disk":{kept},"values":[{}]}}"#,
            g.file.name(),
            g.sector,
            values.join(",")
        )
    });
    let plan = list(m.plan_ids(), esc);
    let receipts = list(&m.ledger.receipts, |&n| {
        esc(&m.ledger.executed[n - 1].done())
    });
    let verdict = match &m.verdict {
        Some(v) => format!(
            r#"{{"way":"{}","fine":{},"text":{}}}"#,
            v.way(),
            v.is_fine(),
            esc(&v.text(&m.ledger))
        ),
        None => "null".into(),
    };
    let used = if m.power {
        m.end
    } else {
        log::replay(&kept, m.design.checksums).end
    };
    let payments = list(0..m.list.len(), |i| {
        let (state, words) = fate(m, i);
        format!(
            r#"{{"text":{},"state":"{state}","words":{},"why":{}}}"#,
            esc(&m.list[i].asked()),
            esc(words),
            why(m, i).map_or("null".into(), esc)
        )
    });
    format!(
        concat!(
            r#"{{"power":{},"task":"{}","plan":{},"at":{},"text":{},"refused":{},"#,
            r#""memory":{},"log":{},"data":{},"groups":{},"round":{},"end":{},"used":{},"#,
            r#""accounts":{},"total":{},"receipts":{},"verdict":{},"payments":{},"steps":{},"syncs":{}}}"#
        ),
        m.power,
        task_name(m.task),
        plan,
        m.plan_at(),
        esc(text),
        list(refused, |r| esc(r)),
        memory,
        log,
        data,
        groups,
        m.round,
        m.end,
        used,
        accounts,
        total,
        receipts,
        verdict,
        payments,
        m.steps,
        m.design.syncs(),
    )
}

/// A machine and what the page was last told about it.
pub struct Session {
    pub machine: Machine,
    text: String,
    refused: Vec<String>,
}

impl Session {
    pub fn new(design: Design, list: Vec<Txn>) -> Session {
        let mut machine = Machine::boot(design);
        machine.list = list;
        Session {
            machine,
            text: "The database is running.".into(),
            refused: Vec::new(),
        }
    }

    pub fn push(&mut self, txn: Txn) {
        self.machine.list.push(txn);
    }

    /// Does the next step, beginning the next transaction first when none is under way.
    pub fn step(&mut self) {
        self.refused.clear();
        if !self.machine.power {
            self.text = "The power is out.".into();
            return;
        }
        for (txn, why) in self.machine.take() {
            self.refused
                .push(format!("{} is refused. {why}", txn.asked()));
        }
        self.text = match self.machine.step() {
            Some(text) => text,
            None => self
                .refused
                .last()
                .cloned()
                .unwrap_or_else(|| "Nothing is under way.".into()),
        };
    }

    pub fn cut(&mut self) {
        self.refused.clear();
        if self.machine.power {
            self.machine.cut();
            self.text = "The power is out. Everything in memory is gone.".into();
        }
    }

    /// One choice for each sector of the cut, in the order of `groups`.
    pub fn settle(&mut self, picks: &[usize]) {
        let groups = &self.machine.groups;
        if self.machine.power || picks.len() != groups.len() {
            return;
        }
        if groups.iter().zip(picks).any(|(g, &p)| p > g.values.len()) {
            return;
        }
        self.machine.settle(picks);
        self.text = "Every sector holds what reached the disk.".into();
    }

    pub fn plug_in(&mut self) {
        self.refused.clear();
        if !self.machine.power && self.machine.groups.is_empty() {
            self.machine.plug_in();
            self.text = "The power is back. The database starts to read the disk.".into();
        }
    }

    pub fn json(&self) -> String {
        machine_json(&self.machine, &self.text, &self.refused)
    }
}
