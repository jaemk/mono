//! SPLIT-9 to SPLIT-12: the levels, their ways, the checker's least counts, and Raft that never
//! fails.

mod common;

use common::*;
use split_brain::check::{Search, Status};
use split_brain::game::{Failure, Game};
use split_brain::levels::{Level, levels};
use split_brain::rules::{RULE_COUNT, Rules};

fn ways() -> Vec<(usize, Level)> {
    levels()
        .into_iter()
        .enumerate()
        .filter(|(_, l)| l.way.is_some())
        .collect()
}

fn play_way(level: &Level) -> Game {
    let mut g = Game::new(level.setup);
    let way = level.way.unwrap();
    for (i, &mv) in way.iter().enumerate() {
        assert!(
            g.state.failure.is_none(),
            "{}: failed before move {}",
            level.name,
            i + 1
        );
        assert!(
            g.play(mv),
            "{}: {mv:?} is not legal as move {}",
            level.name,
            i + 1
        );
    }
    g
}

/// The setup of the level with no more rounds, restarts, and copies than the way uses.
fn trimmed(level: &Level) -> Game {
    let mut setup = level.setup;
    setup.rounds = top_round(&play_way(level));
    let used = |name: &str| {
        level
            .way
            .unwrap()
            .iter()
            .filter(|m| m.name() == name)
            .count() as u8
    };
    setup.restarts = used("restart");
    setup.copies = used("copy");
    Game::new(setup)
}

#[test]
fn there_are_eleven_levels_and_level_n_turns_off_rule_n() {
    let all = levels();
    assert_eq!(all.len(), 11);
    for (i, level) in all.iter().take(10).enumerate() {
        assert_eq!(level.off, Some(i));
        assert_eq!(level.setup.rules, Rules::without(i));
        assert!(level.setup.valid(), "{}", level.name);
    }
    let last = &all[10];
    assert_eq!(last.off, None);
    assert_eq!(last.setup.rules, Rules::raft());
    assert_eq!(last.fails, "never");
    assert!(last.way.is_none());
    assert_eq!(RULE_COUNT, 10);
}

#[test]
fn the_levels_name_their_failure() {
    let kinds: Vec<&str> = levels().iter().map(|l| l.fails).collect();
    assert_eq!(
        kinds,
        [
            "two-leaders",
            "two-leaders",
            "two-leaders",
            "two-leaders",
            "two-leaders",
            "lost",
            "lost",
            "lost",
            "lost",
            "lost",
            "never"
        ]
    );
}

#[test]
fn each_way_plays_and_fails_at_its_last_move_as_the_level_says() {
    for (_, level) in ways() {
        let g = play_way(&level);
        match (g.state.failure, level.fails) {
            (Some(Failure::TwoLeaders { .. }), "two-leaders") => {}
            (Some(Failure::Lost { .. }), "lost") => {}
            (other, kind) => panic!("{}: {other:?}, wanted {kind}", level.name),
        }
    }
}

#[test]
fn the_least_numbers_of_moves_are_pinned() {
    let counts: Vec<usize> = ways().iter().map(|(_, l)| l.way.unwrap().len()).collect();
    assert_eq!(counts, [6, 6, 7, 8, 7, 7, 9, 10, 10, 18]);
}

#[test]
fn the_checker_finds_the_pinned_least_count_for_every_level() {
    for (_, level) in ways() {
        let g = Game::new(level.setup);
        let mut search = Search::new(&g, 20_000_000);
        assert_eq!(search.finish(), Status::Found, "{}", level.name);
        let way = level.way.unwrap().len();
        assert_eq!(search.way().len(), way, "{}", level.name);
        assert_eq!(search.depth() as usize, way, "{}", level.name);
        // The way that it gives plays and fails at its last move.
        let mut replay = Game::new(level.setup);
        for (i, &mv) in search.way().iter().enumerate() {
            assert!(replay.state.failure.is_none(), "{}", level.name);
            assert!(replay.play(mv), "{}: move {}", level.name, i + 1);
        }
        assert!(replay.state.failure.is_some(), "{}", level.name);
    }
}

#[test]
fn a_plain_search_with_none_of_the_shortcuts_finds_the_same_least_counts() {
    // Each level with no more rounds, restarts, and copies than its way uses, so that the plain
    // search stays small. Levels 8 and 10 are too large for it (about a minute for level 8), and
    // are left to the checks of the checker with and without symmetry.
    for (i, level) in ways() {
        if i == 7 || i == 9 {
            continue;
        }
        let g = trimmed(&level);
        let least = naive_least(&g, 6_000_000)
            .unwrap_or_else(|n| panic!("{}: more than {n} states", level.name));
        assert_eq!(least, Some(level.way.unwrap().len()), "{}", level.name);
        let mut search = Search::new(&g, 20_000_000);
        assert_eq!(search.finish(), Status::Found);
        assert_eq!(Some(search.way().len()), least, "{}", level.name);
    }
}

#[test]
fn no_level_fails_in_a_way_other_than_the_one_it_names() {
    // Every state within the level's own limits, with the rounds cut to what the way needs and
    // one more, whichever is fewer.
    for (_, level) in ways() {
        let mut setup = level.setup;
        setup.rounds = (top_round(&play_way(&level)) + 1)
            .min(level.setup.rounds)
            .min(4);
        let g = Game::new(setup);
        let mut search = Search::exhaustive(&g, 8_000_000);
        assert_eq!(search.finish(), Status::Exhausted, "{}", level.name);
        let want = if level.fails == "lost" { 2 } else { 1 };
        assert_eq!(search.failure_kinds(), want, "{}", level.name);
    }
}

#[test]
fn level_eleven_is_searched_through_and_has_no_failure() {
    let level = &levels()[10];
    let g = Game::new(level.setup);
    assert_eq!(
        (
            level.setup.servers,
            level.setup.bookings,
            level.setup.restarts
        ),
        (3, 2, 2)
    );
    assert_eq!((level.setup.copies, level.setup.rounds), (1, 3));
    let mut search = Search::new(&g, 20_000_000);
    assert_eq!(search.finish(), Status::Exhausted);
    assert_eq!(search.tried(), 1_295_641);
    assert_eq!(search.failure_kinds(), 0);
    assert!(search.memory() < 300_000_000);
}

#[test]
fn raft_has_no_failure_in_wider_limits_than_level_eleven() {
    // (servers, bookings, restarts, copies, rounds): other shapes than level eleven's.
    for (s, b, r, c, rounds) in [
        (3, 3, 0, 0, 4),
        (3, 2, 0, 1, 4),
        (3, 2, 1, 0, 4),
        (4, 1, 0, 0, 3),
        (4, 1, 1, 0, 3),
    ] {
        let mut setup = setup(Rules::raft(), s, b, r, c);
        setup.rounds = rounds;
        let mut search = Search::new(&Game::new(setup), 20_000_000);
        assert_eq!(
            search.finish(),
            Status::Exhausted,
            "{s},{b},{r},{c},{rounds}"
        );
    }
}

#[test]
fn raft_survives_long_random_games() {
    let mut played = 0;
    for (servers, seed_base) in [(3u8, 1000u64), (4, 2000)] {
        for seed in 0..130 {
            let mut rng = Rng(seed_base + seed);
            let mut g = raft(servers, 4, 3, 3);
            g.setup.rounds = 7;
            played += random_play(&mut g, &mut rng, 400);
            assert!(
                g.state.failure.is_none(),
                "{servers} servers, seed {}: {:?}",
                seed_base + seed,
                g.state.failure
            );
        }
    }
    assert!(played > 10_000, "{played}");
}

#[test]
fn random_games_with_a_rule_off_do_fail() {
    // The random games are strong enough to find the failures of the first four levels, so the
    // test above means something.
    for rule in 0..4 {
        let servers = if rule == 0 || rule == 3 { 4 } else { 3 };
        let mut found = 0;
        for seed in 0..300 {
            let mut rng = Rng(77_000 + seed);
            let mut g = game(Rules::without(rule), servers, 2, 2, 2);
            g.setup.rounds = 5;
            random_play(&mut g, &mut rng, 300);
            if g.state.failure.is_some() {
                found += 1;
            }
        }
        assert!(found > 0, "rule {rule}: no failure in 300 random games");
    }
}

#[test]
fn a_dead_message_does_nothing_now_and_stays_dead() {
    for rules in [
        Rules::raft(),
        Rules::without(3),
        Rules::without(4),
        Rules::without(0),
    ] {
        for seed in 0..60 {
            let mut rng = Rng(5000 + seed);
            let mut g = game(rules, 3, 2, 2, 2);
            g.setup.rounds = 5;
            let mut dead: Vec<u16> = Vec::new();
            for _ in 0..120 {
                if random_play(&mut g, &mut rng, 1) == 0 || g.state.failure.is_some() {
                    break;
                }
                // What was dead before is still dead, when it is still there.
                for &id in &dead {
                    if let Some(i) = g.state.find(id) {
                        assert!(
                            g.state.is_dead(&g.setup, &g.state.msgs[i]),
                            "message {:?} came back to life, seed {seed}, to {:?}, move {:?}",
                            g.state.msgs[i],
                            g.state.servers[usize::from(g.state.msgs[i].to)],
                            g.moves.last()
                        );
                    }
                }
                dead.retain(|&id| g.state.find(id).is_some());
                for m in &g.state.msgs {
                    if g.state.is_dead(&g.setup, m) {
                        assert!(
                            g.state.nothing(&g.setup, m.id).is_some(),
                            "delivering the dead message {m:?} does something, seed {seed}"
                        );
                        if !dead.contains(&m.id) {
                            dead.push(m.id);
                        }
                    }
                }
            }
        }
    }
}
