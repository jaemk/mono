//! What the page calls. Bytes go in through the buffer that `input` returns and out through the
//! one that `text` points to, as JSON, right after a call that returns its length.

use std::cell::RefCell;

use crate::check::Suite;
use crate::design::{Design, Txn};
use crate::puzzles::puzzles;
use crate::view::{Session, checker_json, puzzles_json};

#[derive(Default)]
struct Site {
    input: Vec<u8>,
    out: String,
    session: Option<Session>,
    checker: Option<Suite>,
}

thread_local! {
    static SITE: RefCell<Site> = RefCell::new(Site::default());
}

fn with<T>(f: impl FnOnce(&mut Site) -> T) -> T {
    SITE.with_borrow_mut(f)
}

/// Where to put `length` bytes that the next call reads.
#[unsafe(no_mangle)]
pub extern "C" fn input(length: usize) -> *mut u8 {
    with(|s| {
        s.input = vec![0; length];
        s.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn text() -> *const u8 {
    with(|s| s.out.as_ptr())
}

fn say(s: &mut Site, text: String) -> usize {
    s.out = text;
    s.out.len()
}

/// The puzzles with their designs and transactions, as JSON.
#[unsafe(no_mangle)]
pub extern "C" fn puzzles_list() -> usize {
    with(|s| say(s, puzzles_json(&puzzles())))
}

/// The design and transactions in the input: the design's first `design` bytes, then the list.
fn read(s: &Site, design: usize) -> Option<(Design, Vec<Txn>)> {
    let (d, rest) = s.input.split_at_checked(design)?;
    Some((Design::parse(d)?, Txn::parse_list(rest)?))
}

/// Starts a machine. False when the input is not a design and a list.
#[unsafe(no_mangle)]
pub extern "C" fn machine_new(design: usize) -> bool {
    with(|s| {
        let Some((design, list)) = read(s, design) else {
            return false;
        };
        s.session = Some(Session::new(design, list));
        true
    })
}

/// Adds the transaction in the input to the machine's list.
#[unsafe(no_mangle)]
pub extern "C" fn machine_push() -> bool {
    with(|s| {
        let Some((txn, rest)) = Txn::parse(&s.input) else {
            return false;
        };
        match (&mut s.session, rest.is_empty()) {
            (Some(session), true) => {
                session.push(txn);
                true
            }
            _ => false,
        }
    })
}

fn act(f: impl FnOnce(&mut Session, &[u8])) -> usize {
    with(|s| {
        let input = std::mem::take(&mut s.input);
        let Some(session) = s.session.as_mut() else {
            return say(s, "null".into());
        };
        f(session, &input);
        let json = session.json();
        say(s, json)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn machine_state() -> usize {
    act(|_, _| ())
}

#[unsafe(no_mangle)]
pub extern "C" fn machine_step() -> usize {
    act(|m, _| m.step())
}

#[unsafe(no_mangle)]
pub extern "C" fn machine_cut() -> usize {
    act(|m, _| m.cut())
}

/// Settles the cut with the choices in the input, one byte for each sector.
#[unsafe(no_mangle)]
pub extern "C" fn machine_settle() -> usize {
    act(|m, input| {
        let picks: Vec<usize> = input.iter().map(|&p| usize::from(p)).collect();
        m.settle(&picks);
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn machine_plug_in() -> usize {
    act(|m, _| m.plug_in())
}

/// Starts the checker on the design in the input and the list after it, which can be empty. The
/// checker tries that list first, then the lists that every design is tried with.
#[unsafe(no_mangle)]
pub extern "C" fn check_new(design: usize) -> bool {
    with(|s| {
        let Some((design, list)) = read(s, design) else {
            return false;
        };
        s.checker = Some(Suite::new(&design, &list));
        true
    })
}

/// Tries at least this many more ways, and says how far the checker is.
#[unsafe(no_mangle)]
pub extern "C" fn check_run(ways: u32) -> usize {
    with(|s| {
        let Some(checker) = s.checker.as_mut() else {
            return say(s, "null".into());
        };
        checker.run(u64::from(ways));
        let json = checker_json(checker);
        say(s, json)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn version() -> u32 {
    1
}
