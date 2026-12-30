//! UNPLUGGED-13: a design is checked against the list it is given and then against the six lists
//! that every design is checked against, and a payment that is never confirmed fails.

use unplugged::check::{Failure, Status, Suite, check};
use unplugged::design::{Design, PayStep as P, Txn};
use unplugged::machine::Verdict;
use unplugged::puzzles::{lists, puzzles};

fn run(design: &Design, own: &[Txn]) -> (Suite, Status) {
    let mut suite = Suite::new(design, own);
    let status = suite.finish().clone();
    (suite, status)
}

fn two_syncs() -> Design {
    Design {
        pay: vec![
            P::LogPages,
            P::SyncLog,
            P::LogCommit,
            P::SyncLog,
            P::Confirm,
        ],
        checksums: false,
        ..Design::sound()
    }
}

#[test]
fn a_payment_that_is_never_confirmed_fails_without_a_cut() {
    let design = Design {
        pay: vec![P::LogPages, P::LogCommit, P::SyncLog],
        ..Design::sound()
    };
    for (_, list) in lists() {
        let Status::Failed(failed) = check(&design, &list).0 else {
            panic!("a design that never confirms passed {list:?}");
        };
        assert_eq!(failed.way, "silent");
        assert_eq!(failed.text, "The payment was never confirmed.");
        assert!(failed.first.is_empty() && failed.second.is_none());
        // The steps of the first payment, which each list starts with, and no more.
        assert_eq!(failed.steps, design.pay.len());
        let (verdict, text) = failed.play(&design, &list);
        assert_eq!(verdict, Verdict::Silent);
        assert_eq!(text, failed.text);
    }
}

#[test]
fn a_design_that_confirms_in_none_of_its_steps_is_refused_by_the_suite() {
    let design = Design {
        pay: vec![
            P::LogPages,
            P::LogCommit,
            P::SyncLog,
            P::DataPages,
            P::SyncData,
        ],
        ..Design::sound()
    };
    let (suite, status) = run(&design, &[]);
    let Status::Failed(failed) = status else {
        panic!("passed");
    };
    assert_eq!(failed.way, "silent");
    assert!(!suite.list_of(&failed).1);
}

#[test]
fn the_sound_design_and_the_two_sync_design_pass_every_list() {
    let mut own: Vec<Vec<Txn>> = puzzles().into_iter().map(|p| p.list).collect();
    own.push(Vec::new());
    for design in [Design::sound(), two_syncs()] {
        for list in &own {
            let (suite, status) = run(&design, list);
            assert_eq!(status, Status::Passed, "{design:?} on {list:?}");
            assert!(suite.tried() > 0);
        }
    }
}

#[test]
fn the_count_is_over_all_the_lists() {
    let (suite, status) = run(&Design::sound(), &[]);
    assert_eq!(status, Status::Passed);
    let each: u64 = lists()
        .iter()
        .map(|(_, l)| check(&Design::sound(), l).1)
        .sum();
    assert_eq!(suite.tried(), each);
    // The visitor's own list comes first and its ways count too.
    let own = &puzzles()[0].list;
    let (with, _) = run(&Design::sound(), own);
    assert_eq!(with.tried(), each + check(&Design::sound(), own).1);
    assert_eq!(with.progress(), 1.0);
}

#[test]
fn each_broken_design_fails_with_its_own_list_first() {
    for puzzle in puzzles() {
        let (suite, status) = run(&puzzle.design, &puzzle.list);
        let Status::Failed(failed) = status else {
            panic!("{} passed", puzzle.title);
        };
        let (list, own) = suite.list_of(&failed);
        assert!(own, "{}", puzzle.title);
        assert_eq!(list, puzzle.list.as_slice(), "{}", puzzle.title);
        let (verdict, text) = suite.play(&failed);
        assert_eq!(verdict.way(), failed.way, "{}", puzzle.title);
        assert_eq!(text, failed.text, "{}", puzzle.title);
    }
}

#[test]
fn each_broken_design_also_fails_with_no_list_of_its_own() {
    for puzzle in puzzles() {
        let (suite, status) = run(&puzzle.design, &[]);
        let Status::Failed(failed) = status else {
            panic!("{} passed", puzzle.title);
        };
        assert!(!suite.list_of(&failed).1, "{}", puzzle.title);
        let (verdict, text) = suite.play(&failed);
        assert_eq!(verdict.way(), failed.way, "{}", puzzle.title);
        assert_eq!(text, failed.text, "{}", puzzle.title);
    }
}

/// A repair that only fits the payments of the puzzle is refused with one of the others.
#[test]
fn a_repair_that_fits_only_its_own_payments_is_refused() {
    // Payments that nothing empties the log for, so that mistakes in emptying it do not show.
    let own = &puzzles()[0].list;
    let mut refused = 0;
    for puzzle in puzzles() {
        if check(&puzzle.design, own).0 != Status::Passed {
            continue;
        }
        let (suite, status) = run(&puzzle.design, own);
        let Status::Failed(failed) = status else {
            panic!("{} only fits one payment and passed", puzzle.title);
        };
        let Failure { list, .. } = failed;
        assert!(
            list > 0,
            "{} failed with the visitor's own list",
            puzzle.title
        );
        let (with, is_own) = suite.list_of(&failed);
        assert!(!is_own);
        assert_ne!(with, own.as_slice());
        let (verdict, text) = suite.play(&failed);
        assert_eq!(verdict.way(), failed.way, "{}", puzzle.title);
        assert_eq!(text, failed.text, "{}", puzzle.title);
        refused += 1;
    }
    assert!(
        refused > 0,
        "no design fits only the first puzzle's payments"
    );
}

#[test]
fn slices_of_a_suite_give_the_same_count() {
    let (all, _) = run(&Design::sound(), &puzzles()[1].list);
    let mut suite = Suite::new(&Design::sound(), &puzzles()[1].list);
    let mut slices = 0;
    while *suite.run(500) == Status::Running {
        slices += 1;
        assert!(suite.progress() < 1.0);
    }
    assert!(slices > 5);
    assert_eq!(suite.tried(), all.tried());
}
