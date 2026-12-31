//! SPLIT-11 and SPLIT-12: the checker's slices, limit, ways from any state, and the shortcuts that
//! must never change an answer.

mod common;

use common::*;
use split_brain::check::{Search, Status};
use split_brain::game::Game;
use split_brain::levels::levels;
use split_brain::rules::Rules;

const BIG: usize = 30_000_000;

/// Plays the way on a copy of the game and says whether it ends in a failure at its last move.
fn way_fails(game: &Game, way: &[split_brain::game::Move]) -> bool {
    let mut g = game.clone();
    for &mv in way {
        if g.state.failure.is_some() || !g.play(mv) {
            return false;
        }
    }
    g.state.failure.is_some()
}

fn answer(game: &Game, symmetric: bool) -> (Status, usize) {
    let mut s = Search::with_symmetry(game, BIG, symmetric);
    let status = s.finish();
    (status, s.way().len())
}

#[test]
fn slices_give_the_same_answer_as_one_run() {
    for (i, level) in levels().iter().enumerate() {
        if i == 10 {
            continue;
        }
        let g = Game::new(level.setup);
        let mut whole = Search::new(&g, BIG);
        whole.finish();
        let mut sliced = Search::new(&g, BIG);
        let mut calls = 0;
        while sliced.run(61) == Status::Running {
            calls += 1;
            assert!(sliced.tried() > 0);
        }
        assert_eq!(sliced.status(), whole.status(), "{}", level.name);
        assert_eq!(sliced.way(), whole.way(), "{}", level.name);
        assert_eq!(sliced.tried(), whole.tried(), "{}", level.name);
        assert_eq!(sliced.depth(), whole.depth(), "{}", level.name);
        if i >= 5 {
            assert!(calls > 0, "{}: found in one slice", level.name);
        }
    }
}

#[test]
fn a_search_stays_running_until_it_has_an_answer_and_counts_what_it_has_tried() {
    let g = Game::new(levels()[9].setup);
    let mut s = Search::new(&g, BIG);
    assert_eq!(s.status(), Status::Running);
    assert_eq!(s.tried(), 1);
    assert_eq!(s.depth(), 0);
    s.run(10);
    assert_eq!(s.status(), Status::Running);
    let a = s.tried();
    assert!(a > 1);
    s.run(10);
    assert!(s.tried() > a);
    assert!(s.memory() > 0);
}

#[test]
fn the_depth_counts_up_while_it_runs() {
    let g = Game::new(levels()[9].setup);
    let mut s = Search::new(&g, BIG);
    let mut last = 0;
    while s.run(5000) == Status::Running {
        assert!(s.depth() >= last);
        last = s.depth();
    }
    assert!(last > 5);
    assert_eq!(s.depth(), 18);
}

#[test]
fn the_state_limit_ends_the_search_as_limit() {
    let g = Game::new(levels()[9].setup);
    let mut s = Search::new(&g, 5000);
    assert_eq!(s.finish(), Status::Limit);
    assert!(s.tried() >= 5000 && s.tried() < 20_000, "{}", s.tried());
    assert!(s.way().is_empty());
    // It stays that way.
    assert_eq!(s.run(100), Status::Limit);
}

#[test]
fn a_failed_game_is_found_with_no_moves() {
    for level in levels().iter().take(10) {
        let mut g = Game::new(level.setup);
        for &mv in level.way.unwrap() {
            g.play(mv);
        }
        let mut s = Search::new(&g, BIG);
        assert_eq!(s.status(), Status::Found, "{}", level.name);
        assert_eq!(s.finish(), Status::Found);
        assert!(s.way().is_empty());
        assert_eq!(s.depth(), 0);
    }
}

#[test]
fn a_search_with_nothing_to_find_is_exhausted() {
    let mut setup = setup(Rules::raft(), 3, 0, 0, 0);
    setup.rounds = 2;
    let mut s = Search::new(&Game::new(setup), BIG);
    assert_eq!(s.finish(), Status::Exhausted);
    assert!(s.tried() > 10);
    assert!(s.way().is_empty());
    assert_eq!(s.failure_kinds(), 0);
}

#[test]
fn from_any_move_of_the_pinned_way_the_rest_of_it_is_the_least() {
    for (i, level) in levels().iter().take(10).enumerate() {
        let way = level.way.unwrap();
        let steps: Vec<usize> = if i == 9 {
            vec![3, 9, 14, 17]
        } else {
            (0..way.len()).collect()
        };
        for k in steps {
            let mut g = Game::new(level.setup);
            for &mv in &way[..k] {
                g.play(mv);
            }
            let mut s = Search::new(&g, BIG);
            assert_eq!(s.finish(), Status::Found, "{} after {k}", level.name);
            assert_eq!(s.way().len(), way.len() - k, "{} after {k}", level.name);
            assert!(way_fails(&g, s.way()), "{} after {k}", level.name);
        }
    }
}

#[test]
fn symmetry_changes_no_answer_on_the_levels() {
    for (i, level) in levels().iter().take(9).enumerate() {
        let g = Game::new(level.setup);
        let plain = answer(&g, false);
        let sym = answer(&g, true);
        assert_eq!(plain, sym, "{}", level.name);
        assert_eq!(plain.1, level.way.unwrap().len(), "level {}", i + 1);
    }
}

#[test]
fn symmetry_changes_no_answer_from_random_states() {
    // Random starts on each level's setup, and on setups that no level has: any one rule off, and
    // Raft itself.
    let mut setups: Vec<_> = levels().iter().take(9).map(|l| l.setup).collect();
    for rule in 0..10 {
        setups.push(setup(Rules::without(rule), 3, 1, 1, 1));
    }
    let mut small = setup(Rules::raft(), 3, 1, 1, 1);
    small.rounds = 3;
    setups.push(small);
    let mut compared = 0;
    let mut found = 0;
    for (n, s) in setups.iter().enumerate() {
        let mut s = *s;
        s.rounds = s.rounds.min(4);
        for seed in 0..4u64 {
            let mut rng = Rng(9000 + 31 * n as u64 + seed);
            let mut g = Game::new(s);
            random_play(&mut g, &mut rng, 4 + 3 * seed as usize);
            if g.state.failure.is_some() {
                continue;
            }
            let mut plain = Search::with_symmetry(&g, 400_000, false);
            let mut sym = Search::with_symmetry(&g, 400_000, true);
            let (a, b) = (plain.finish(), sym.finish());
            if a == Status::Limit {
                continue;
            }
            assert_eq!(a, b, "setup {n}, seed {seed}");
            assert_eq!(plain.way().len(), sym.way().len(), "setup {n}, seed {seed}");
            if a == Status::Exhausted {
                assert!(sym.tried() <= plain.tried(), "setup {n}, seed {seed}");
            }
            if a == Status::Found {
                assert!(way_fails(&g, sym.way()), "setup {n}, seed {seed}");
                assert!(way_fails(&g, plain.way()), "setup {n}, seed {seed}");
                found += 1;
            }
            compared += 1;
        }
    }
    assert!(compared >= 30, "{compared}");
    assert!(found >= 10, "{found}");
}

#[test]
fn the_ways_found_from_random_states_are_the_least_by_a_plain_search() {
    let mut compared = 0;
    for level in levels().iter().take(6) {
        let mut s = level.setup;
        s.rounds = s.rounds.min(3);
        for seed in 0..6u64 {
            let mut rng = Rng(123_000 + seed);
            let mut g = Game::new(s);
            random_play(&mut g, &mut rng, 5);
            if g.state.failure.is_some() {
                continue;
            }
            let Ok(plain) = naive_least(&g, 60_000) else {
                continue;
            };
            let mut search = Search::new(&g, BIG);
            let status = search.finish();
            match plain {
                Some(n) => {
                    assert_eq!(status, Status::Found, "{}", level.name);
                    assert_eq!(search.way().len(), n, "{}, seed {seed}", level.name);
                }
                None => assert_eq!(status, Status::Exhausted, "{}", level.name),
            }
            compared += 1;
        }
    }
    assert!(compared >= 8, "{compared}");
}

#[test]
fn a_game_reached_by_other_moves_has_the_same_answer() {
    // Two time outs in the other order give the same servers and the same messages, with other
    // numbers and in another order.
    use split_brain::game::Move::Timeout;
    for level in &levels()[..9] {
        let mut a = Game::new(level.setup);
        let mut b = Game::new(level.setup);
        a.play(Timeout(0));
        a.play(Timeout(2));
        b.play(Timeout(2));
        b.play(Timeout(0));
        assert_ne!(a.state.msgs, b.state.msgs, "{}", level.name);
        let (mut sa, mut sb) = (Search::new(&a, BIG), Search::new(&b, BIG));
        assert_eq!(sa.finish(), sb.finish(), "{}", level.name);
        assert_eq!(sa.way().len(), sb.way().len(), "{}", level.name);
        assert_eq!(sa.tried(), sb.tried(), "{}", level.name);
    }
}

#[test]
fn the_exhaustive_search_reports_both_kinds_when_a_setup_has_both() {
    // With majority and confirm_majority both off, with bookings, both failures can happen.
    let mut r = Rules::raft();
    r.majority = false;
    r.confirm_majority = false;
    let mut setup = setup(r, 4, 1, 0, 0);
    setup.rounds = 3;
    let mut s = Search::exhaustive(&Game::new(setup), 8_000_000);
    assert_eq!(s.finish(), Status::Exhausted);
    assert_eq!(s.failure_kinds(), 3);
}
