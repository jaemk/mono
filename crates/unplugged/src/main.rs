//! The engine on the command line, for the tests of the page's wasm to compare with.
//!
//! - `unplugged puzzles`
//! - `unplugged check DESIGN LIST`
//! - `unplugged play DESIGN LIST STEPS [PICKS]`
//!
//! A design is `sound` or `puzzle:N`, a list is `puzzle:N`, `list:N` or `none`, counting from 1.
//! `check` tries the list first and then the six lists that every design is tried with. `play`
//! takes that many steps and, with PICKS (numbers joined by commas, or `-` for none), cuts the
//! power, settles it that way, and lets the recovery finish. All print what the page is told.

use unplugged::check::Suite;
use unplugged::design::{Design, Txn};
use unplugged::puzzles::{lists, puzzles};
use unplugged::view::{Session, checker_json, puzzles_json};

fn number(spec: &str, what: &str) -> usize {
    spec.strip_prefix(what)
        .and_then(|n| n.parse::<usize>().ok())
        .and_then(|n| n.checked_sub(1))
        .unwrap_or_else(|| usage())
}

fn design(spec: &str) -> Design {
    if spec == "sound" {
        return Design::sound();
    }
    puzzles()
        .into_iter()
        .nth(number(spec, "puzzle:"))
        .unwrap_or_else(|| usage())
        .design
}

fn list(spec: &str) -> Vec<Txn> {
    if spec == "none" {
        return Vec::new();
    }
    if spec.starts_with("list:") {
        return lists()
            .into_iter()
            .nth(number(spec, "list:"))
            .unwrap_or_else(|| usage())
            .1;
    }
    puzzles()
        .into_iter()
        .nth(number(spec, "puzzle:"))
        .unwrap_or_else(|| usage())
        .list
}

fn usage() -> ! {
    eprintln!("usage: unplugged puzzles | check DESIGN LIST | play DESIGN LIST STEPS [PICKS]");
    std::process::exit(2);
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["puzzles"] => println!("{}", puzzles_json(&puzzles())),
        ["check", d, l] => {
            let mut checker = Suite::new(&design(d), &list(l));
            checker.finish();
            println!("{}", checker_json(&checker));
        }
        ["play", d, l, steps, ref rest @ ..] => {
            let mut session = Session::new(design(d), list(l));
            for _ in 0..steps.parse::<usize>().unwrap_or_else(|_| usage()) {
                session.step();
            }
            if let [picks] = rest {
                session.cut();
                let picks: Vec<usize> = picks
                    .split(',')
                    .filter(|p| *p != "-")
                    .map(|p| p.parse().unwrap_or_else(|_| usage()))
                    .collect();
                session.settle(&picks);
                session.plug_in();
                while session.machine.task != unplugged::machine::Task::Idle {
                    session.step();
                }
            }
            println!("{}", session.json());
        }
        _ => usage(),
    }
}
