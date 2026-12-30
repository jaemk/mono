//! UNPLUGGED-13 and UNPLUGGED-18: the sound design survives every cut, each puzzle's design fails
//! with its own transactions, and each repair passes.

use unplugged::check::{Checker, Status, check};
use unplugged::design::{Design, EmptyStep as E, PayStep as P, Txn};
use unplugged::puzzles::{lists, puzzles};

fn passes(design: &Design, list: &[Txn]) -> u64 {
    let (status, tried) = check(design, list);
    assert_eq!(status, Status::Passed, "{design:?} on {list:?}");
    assert!(tried > 0);
    tried
}

fn failure(design: &Design, list: &[Txn]) -> unplugged::check::Failure {
    match check(design, list).0 {
        Status::Failed(failure) => failure,
        other => panic!("{design:?} on {list:?} did not fail: {other:?}"),
    }
}

#[test]
fn the_sound_design_survives_every_list() {
    let mut total = 0;
    for (name, list) in lists() {
        let tried = passes(&Design::sound(), &list);
        println!("{name}: {tried} ways");
        total += tried;
    }
    println!("all lists: {total} ways");
}

#[test]
fn no_checksums_with_a_sync_before_the_commit_record_and_after_it_survives_too() {
    let design = Design {
        pay: vec![
            P::LogPages,
            P::SyncLog,
            P::LogCommit,
            P::SyncLog,
            P::Confirm,
        ],
        checksums: false,
        ..Design::sound()
    };
    for (_, list) in lists() {
        passes(&design, &list);
    }
}

#[test]
fn the_sound_design_with_any_one_step_taken_out_fails() {
    let sound = Design::sound();
    let mut designs = Vec::new();
    for i in 0..sound.pay.len() {
        let mut design = sound.clone();
        design.pay.remove(i);
        designs.push((format!("without {:?} in a payment", sound.pay[i]), design));
    }
    for i in 0..sound.empty.len() {
        let mut design = sound.clone();
        design.empty.remove(i);
        designs.push((
            format!("without {:?} when emptying", sound.empty[i]),
            design,
        ));
    }
    for (name, design) in designs {
        let failed = lists()
            .iter()
            .any(|(_, list)| matches!(check(&design, list).0, Status::Failed(_)));
        assert!(failed, "{name} passed every list");
    }
}

#[test]
fn the_switches_off_fail() {
    let off = Design {
        checksums: false,
        ..Design::sound()
    };
    assert!(
        lists()
            .iter()
            .any(|(_, l)| matches!(check(&off, l).0, Status::Failed(_)))
    );
    let same = Design {
        new_round: false,
        ..Design::sound()
    };
    assert!(
        lists()
            .iter()
            .any(|(_, l)| matches!(check(&same, l).0, Status::Failed(_)))
    );
}

#[test]
fn every_puzzle_fails_with_its_own_transactions_and_each_repair_passes() {
    let ways = ["half", "lost", "half", "broken", "lost", "lost", "lost"];
    for (puzzle, way) in puzzles().iter().zip(ways) {
        let failed = failure(&puzzle.design, &puzzle.list);
        assert_eq!(failed.way, way, "{}", puzzle.title);
        // The example plays back to the same failure on the machine.
        let (verdict, text) = failed.play(&puzzle.design, &puzzle.list);
        assert_eq!(verdict.way(), way, "{}", puzzle.title);
        assert_eq!(text, failed.text, "{}", puzzle.title);
        // The repair.
        passes(&Design::sound(), &puzzle.list);
    }
}

#[test]
fn other_repairs_pass_too() {
    let puzzles = puzzles();
    // No checksums, with a sync before the commit record and after it.
    let two_syncs = Design {
        pay: vec![
            P::LogPages,
            P::SyncLog,
            P::LogCommit,
            P::SyncLog,
            P::Confirm,
        ],
        checksums: false,
        ..Design::sound()
    };
    passes(&two_syncs, &puzzles[3].list);
    // Straight to the file, with one sync for both pages after the log is thrown away.
    let to_the_log = Design {
        pay: vec![
            P::LogPages,
            P::LogCommit,
            P::SyncLog,
            P::DataPages,
            P::Confirm,
        ],
        ..Design::sound()
    };
    passes(&to_the_log, &puzzles[2].list);
    // The header synced before the next payment, whichever way.
    let synced = Design {
        empty: vec![E::CopyPages, E::SyncData, E::StartOver, E::SyncLog],
        ..Design::sound()
    };
    passes(&synced, &puzzles[6].list);
}

#[test]
fn a_failure_is_a_short_one() {
    // Every puzzle's example is found before the end of its list, with at most a few sectors unsynced.
    for puzzle in puzzles() {
        let failed = failure(&puzzle.design, &puzzle.list);
        let picked = failed.first.iter().filter(|&&p| p > 0).count();
        assert!(
            picked <= 4,
            "{}: {picked} sectors reached the disk",
            puzzle.title
        );
    }
}

#[test]
fn a_design_that_never_empties_the_log_fills_it() {
    let design = Design {
        empty: vec![E::CopyPages, E::SyncData],
        ..Design::sound()
    };
    let list: Vec<Txn> = (0..12)
        .map(|i| {
            if i % 2 == 0 {
                Txn::pay("Ana", "Ben", 1)
            } else {
                Txn::pay("Ben", "Ana", 1)
            }
        })
        .collect();
    let failed = failure(&design, &list);
    assert_eq!(failed.way, "full");
    assert_eq!(failed.text, "The log is full and can't be emptied.");
}

#[test]
fn slices_give_the_same_count_as_all_at_once() {
    let (_, list) = lists().remove(1);
    let all = passes(&Design::sound(), &list);
    let mut checker = Checker::new(&Design::sound(), &list);
    let mut slices = 0;
    while *checker.run(50) == Status::Running {
        slices += 1;
        assert!(checker.progress() < 1.0);
    }
    assert!(slices > 2);
    assert_eq!(checker.tried(), all);
    assert_eq!(checker.progress(), 1.0);
}
