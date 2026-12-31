//! SPLIT-13 and SPLIT-17: what the page is told.

mod common;

use common::*;
use split_brain::check::Search;
use split_brain::game::{Effect, Game, Move};
use split_brain::levels::levels;
use split_brain::message::Kind;
use split_brain::rules::Rules;
use split_brain::view::{esc, game_json, levels_json, search_json};

fn view(g: &Game) -> J {
    J::parse(&game_json(g))
}

fn deliver_list(g: &mut Game, from: u8, to: u8, len: u8) {
    let id = g
        .state
        .msgs
        .iter()
        .find(|m| m.from == from && m.to == to && matches!(m.kind, Kind::List(l) if l.len == len))
        .unwrap_or_else(|| panic!("no list of {len} from {from} to {to}"))
        .id;
    assert!(g.play(Move::Deliver(id)));
}

fn deliver_receipt(g: &mut Game, from: u8, to: u8, count: u8) {
    let id = g
        .state
        .msgs
        .iter()
        .find(|m| m.from == from && m.to == to && m.kind == Kind::Receipt(count))
        .unwrap_or_else(|| panic!("no receipt for {count} from {from} to {to}"))
        .id;
    assert!(g.play(Move::Deliver(id)));
}

fn message<'a>(v: &'a J, from: &str, to: &str, kind: &str, round: u64) -> &'a J {
    v["messages"]
        .arr()
        .iter()
        .find(|m| {
            m["from"].str() == from
                && m["to"].str() == to
                && m["kind"].str() == kind
                && m["round"].num() == round
        })
        .unwrap_or_else(|| panic!("no {kind} from {from} to {to} in round {round}"))
}

fn level_game(n: usize) -> Game {
    let level = &levels()[n];
    let mut g = Game::new(level.setup);
    for &mv in level.way.unwrap() {
        assert!(g.play(mv));
    }
    g
}

#[test]
fn a_new_game_shows_servers_bookings_and_what_is_left() {
    let g = raft(3, 2, 1, 1);
    let v = view(&g);
    assert_eq!(
        v.keys(),
        [
            "moves", "setup", "servers", "messages", "bookings", "left", "history", "failure"
        ]
    );
    assert_eq!(v["moves"].num(), 0);
    assert_eq!(v["servers"].arr().len(), 3);
    for (i, s) in v["servers"].arr().iter().enumerate() {
        assert_eq!(s["id"].str(), ["A", "B", "C"][i]);
        assert_eq!(s["role"].str(), "follower");
        assert_eq!(s["round"].num(), 0);
        assert!(s["voted"].is_null());
        assert!(s["list"].arr().is_empty());
        assert_eq!(s["commit"].num(), 0);
        assert_eq!(s["votes"].num(), 0);
        assert_eq!(s["needed"].num(), 2);
        // A follower can time out, and restart while restarts are left.
        assert_eq!(s["moves"].strs(), ["timeout", "restart"]);
    }
    assert!(v["messages"].arr().is_empty());
    assert!(v["history"].arr().is_empty());
    assert!(v["failure"].is_null());
    let b = v["bookings"].arr();
    assert_eq!(b.len(), 2);
    assert_eq!((b[0]["id"].num(), b[0]["state"].str()), (1, "waiting"));
    assert_eq!((b[1]["id"].num(), b[1]["state"].str()), (2, "waiting"));
    assert_eq!(v["left"]["bookings"].num(), 2);
    assert_eq!(v["left"]["restarts"].num(), 1);
    assert_eq!(v["left"]["copies"].num(), 1);
    assert_eq!(v["setup"]["servers"].num(), 3);
    assert_eq!(v["setup"]["rules"].arr().len(), 10);
    assert!(
        v["setup"]["rules"]
            .arr()
            .iter()
            .all(|r| *r == J::Bool(true))
    );
}

#[test]
fn the_number_needed_follows_the_majority_rule() {
    let v = view(&game(Rules::raft(), 4, 0, 0, 0));
    assert_eq!(v["servers"][0]["needed"].num(), 3);
    let v = view(&game(Rules::without(0), 4, 0, 0, 0));
    assert_eq!(v["servers"][0]["needed"].num(), 2);
}

#[test]
fn a_time_out_shows_the_candidate_its_votes_and_the_requests() {
    let mut g = raft(3, 1, 0, 0);
    timeout(&mut g, 0);
    let v = view(&g);
    let a = &v["servers"][0];
    assert_eq!(a["role"].str(), "candidate");
    assert_eq!(a["round"].num(), 1);
    assert_eq!(a["voted"].str(), "A");
    assert_eq!(a["votes"].num(), 1);
    assert_eq!(a["moves"].strs(), ["timeout"]);
    let m = message(&v, "A", "B", "request", 1);
    assert_eq!(m["id"].num(), 0);
    assert_eq!(m["len"].num(), 0);
    assert_eq!(m["last"].num(), 0);
    assert_eq!(m["sentAt"].num(), 1);
    assert!(m["nothing"].is_null());
    assert_eq!(message(&v, "A", "C", "request", 1)["id"].num(), 1);
    assert_eq!(v["messages"].arr().len(), 2);
    // The move is in the history, with who did it, what came of it, and what it sent.
    let h = &v["history"][0];
    assert_eq!(h["n"].num(), 1);
    assert_eq!(h["move"].str(), "timeout");
    assert_eq!(h["actor"].str(), "A");
    assert!(h["msg"].is_null());
    assert_eq!(h["effect"]["kind"].str(), "timed-out");
    assert_eq!(h["before"]["round"].num(), 0);
    assert_eq!(h["before"]["role"].str(), "follower");
    assert_eq!(h["after"]["round"].num(), 1);
    assert_eq!(h["after"]["role"].str(), "candidate");
    assert_eq!(h["sent"].nums(), [0, 1]);
}

#[test]
fn a_delivery_shows_the_message_the_effect_and_what_was_sent() {
    let mut g = raft(3, 1, 0, 0);
    timeout(&mut g, 0);
    deliver(&mut g, 0, 1, "request", 1);
    let h = &view(&g)["history"][1];
    assert_eq!(h["n"].num(), 2);
    assert_eq!(h["move"].str(), "deliver");
    assert_eq!(h["actor"].str(), "B");
    assert_eq!(h["msg"]["from"].str(), "A");
    assert_eq!(h["msg"]["to"].str(), "B");
    assert_eq!(h["msg"]["sentAt"].num(), 1);
    assert_eq!(h["effect"]["kind"].str(), "granted");
    assert_eq!(h["after"]["round"].num(), 1);
    assert_eq!(h["sent"].nums(), [2]);
    let v = view(&g);
    assert_eq!(v["servers"][1]["voted"].str(), "A");
    let vote = message(&v, "B", "A", "vote", 1);
    assert_eq!(vote["id"].num(), 2);
    assert_eq!(vote["sentAt"].num(), 2);
    // The delivered request is gone, the other still on the way.
    assert!(v["messages"].arr().iter().all(|m| m["id"].num() != 0));
}

#[test]
fn the_effects_carry_their_numbers() {
    let mut g = raft(4, 0, 0, 0);
    timeout(&mut g, 0);
    deliver(&mut g, 0, 1, "request", 1);
    deliver(&mut g, 1, 0, "vote", 1);
    let h = view(&g)["history"].arr().to_vec();
    assert_eq!(h[2]["effect"]["kind"].str(), "counted");
    assert_eq!(h[2]["effect"]["have"].num(), 2);
    assert_eq!(h[2]["effect"]["need"].num(), 3);
    let v = view(&g);
    assert_eq!(v["servers"][0]["votes"].num(), 2);
    deliver(&mut g, 0, 2, "request", 1);
    deliver(&mut g, 2, 0, "vote", 1);
    let v = view(&g);
    let h = v["history"].arr();
    assert_eq!(h[4]["effect"]["kind"].str(), "leads");
    assert_eq!(v["servers"][0]["role"].str(), "leader");
    // A leader can't time out, and has no bookings or restarts to use.
    assert!(v["servers"][0]["moves"].arr().is_empty());
}

#[test]
fn a_message_that_would_do_nothing_says_why() {
    // Earlier and voted: A's request for round 1 reaches C after C went to round 2.
    let mut g = raft(3, 2, 0, 0);
    timeout(&mut g, 0);
    timeout(&mut g, 2);
    let v = view(&g);
    let m = message(&v, "A", "C", "request", 1);
    assert_eq!(m["nothing"].str(), "voted");
    assert_eq!(m["votedFor"].str(), "C");
    timeout(&mut g, 2);
    let v = view(&g);
    let m = message(&v, "A", "C", "request", 1);
    assert_eq!(m["nothing"].str(), "earlier");
    assert!(m["votedFor"].is_null());
    // A request that has not been answered yet does something.
    assert!(message(&v, "A", "B", "request", 1)["nothing"].is_null());
}

#[test]
fn a_request_from_a_server_that_is_behind_says_so() {
    let mut g = raft(3, 2, 0, 1);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 2, 0);
    deliver_list(&mut g, 0, 2, 1);
    deliver_list(&mut g, 0, 1, 2);
    assert_eq!(list(&g, 2), vec![1]);
    assert_eq!(list(&g, 1), vec![1, 2]);
    timeout(&mut g, 2);
    // B takes the new round from a copy and refuses, so the request itself would do nothing.
    assert_eq!(copy(&mut g, 2, 1, "request", 2), Effect::RefusedBehind);
    let v = view(&g);
    assert_eq!(
        message(&v, "C", "B", "request", 2)["nothing"].str(),
        "behind"
    );
    // A leads round 1, so the same request makes it a follower and does something.
    assert!(message(&v, "C", "A", "request", 2)["nothing"].is_null());
}

#[test]
fn a_receipt_that_brings_no_news_says_so() {
    let mut g = raft(3, 1, 0, 1);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    // A copy of the list and then the list itself: B answers twice.
    let id = g
        .state
        .msgs
        .iter()
        .find(|m| m.from == 0 && m.to == 1 && matches!(m.kind, Kind::List(l) if l.len == 1))
        .unwrap()
        .id;
    assert!(g.play(Move::Copy(id)));
    assert!(g.play(Move::Deliver(id)));
    let v = view(&g);
    let receipts: Vec<&J> = v["messages"]
        .arr()
        .iter()
        .filter(|m| m["kind"].str() == "receipt")
        .collect();
    assert_eq!(receipts.len(), 2);
    // The first one counts, so does the second until the first is delivered.
    assert!(receipts.iter().all(|m| m["count"].num() <= 1));
    deliver_receipt(&mut g, 1, 0, 1);
    let v = view(&g);
    let left = v["messages"]
        .arr()
        .iter()
        .find(|m| m["kind"].str() == "receipt" && m["from"].str() == "B")
        .unwrap()
        .clone();
    assert_eq!(left["nothing"].str(), "news");
}

#[test]
fn bookings_are_waiting_listed_confirmed_or_lost() {
    let mut g = raft(3, 3, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    book(&mut g, 0);
    let v = view(&g);
    let b = v["bookings"].arr();
    assert_eq!(b[0]["state"].str(), "listed");
    assert_eq!(b[0]["takenBy"].str(), "A");
    assert_eq!(b[0]["takenRound"].num(), 1);
    assert_eq!(b[1]["state"].str(), "listed");
    assert_eq!(b[2]["state"].str(), "waiting");
    assert!(b[2].get("takenBy").is_none());
    assert_eq!(v["left"]["bookings"].num(), 1);
    let at = g.moves.len() as u64 + 1;
    deliver_list(&mut g, 0, 1, 1);
    deliver_receipt(&mut g, 1, 0, 1);
    let v = view(&g);
    let b = &v["bookings"][0];
    assert_eq!(b["state"].str(), "confirmed");
    assert_eq!(b["confirmedBy"].str(), "A");
    assert_eq!(b["confirmedRound"].num(), 1);
    assert_eq!(b["confirmedAt"].num(), at + 1);
    assert_eq!(v["bookings"][1]["state"].str(), "listed");
    assert_eq!(v["servers"][0]["commit"].num(), 1);
    // The leader's list shows what is confirmed and the round of each booking.
    let l = &v["servers"][0]["list"];
    assert_eq!(l[0]["id"].num(), 1);
    assert_eq!(l[0]["round"].num(), 1);
    assert_eq!(l[0]["confirmed"], J::Bool(true));
    assert_eq!(l[1]["confirmed"], J::Bool(false));
    // A lost booking.
    let v = view(&level_game(5));
    assert_eq!(v["bookings"][0]["state"].str(), "lost");
}

#[test]
fn two_leaders_are_explained_with_the_moves_that_made_them() {
    // Level 1: A is elected by B in moves 1 to 3, and C by D in moves 4 to 6.
    let v = view(&level_game(0));
    let f = &v["failure"];
    assert_eq!(f["kind"].str(), "two-leaders");
    assert_eq!(f["round"].num(), 1);
    let leaders = f["leaders"].arr();
    assert_eq!(leaders.len(), 2);
    let a = &leaders[0];
    assert_eq!(a["server"].str(), "A");
    assert_eq!(
        (a["round"].num(), a["timeout"].num(), a["elected"].num()),
        (1, 1, 3)
    );
    assert_eq!(a["votes"].arr().len(), 1);
    assert_eq!(a["votes"][0]["from"].str(), "B");
    assert_eq!(a["votes"][0]["at"].num(), 3);
    assert_eq!(a["votes"][0]["granted"].num(), 2);
    let c = &leaders[1];
    assert_eq!(c["server"].str(), "C");
    assert_eq!((c["timeout"].num(), c["elected"].num()), (4, 6));
    assert_eq!(c["votes"][0]["from"].str(), "D");
    assert_eq!(c["votes"][0]["at"].num(), 6);
    assert_eq!(c["votes"][0]["granted"].num(), 5);
    assert_eq!(f["moves"].nums(), [1, 2, 3, 4, 5, 6]);
    assert_eq!(v["moves"].num(), 6);
}

#[test]
fn a_lost_booking_is_explained_with_who_took_and_confirmed_it_and_the_new_leader() {
    // Level 6: A takes booking 1 in round 1 at move 6 and confirms it at once. B is elected in
    // round 2 by C's vote, with an empty list.
    let v = view(&level_game(5));
    let f = &v["failure"];
    assert_eq!(f["kind"].str(), "lost");
    assert_eq!(f["round"].num(), 2);
    assert_eq!(f["booking"].num(), 1);
    assert_eq!(f["takenBy"].str(), "A");
    assert_eq!(f["takenRound"].num(), 1);
    assert_eq!(f["takenAt"].num(), 6);
    assert_eq!(f["confirmedBy"].str(), "A");
    assert_eq!(f["confirmedRound"].num(), 1);
    assert_eq!(f["confirmedAt"].num(), 6);
    let l = &f["leader"];
    assert_eq!(l["server"].str(), "B");
    assert_eq!(l["round"].num(), 2);
    assert_eq!((l["timeout"].num(), l["elected"].num()), (4, 7));
    assert_eq!(l["votes"][0]["from"].str(), "C");
    assert_eq!(l["votes"][0]["granted"].num(), 5);
    assert_eq!(f["moves"].nums(), [4, 5, 6, 7]);
}

#[test]
fn a_lost_booking_that_was_confirmed_later_names_the_move_that_confirmed_it() {
    // Level 7: A takes the booking at move 6, C takes the list, and A confirms it at move 8.
    let v = view(&level_game(6));
    let f = &v["failure"];
    assert_eq!(f["kind"].str(), "lost");
    let taken = f["takenAt"].num();
    let confirmed = f["confirmedAt"].num();
    assert!(taken < confirmed, "{taken} {confirmed}");
    assert_eq!(
        v["history"][confirmed as usize - 1]["effect"]["kind"].str(),
        "confirmed"
    );
    assert_eq!(
        v["history"][taken as usize - 1]["effect"]["kind"].str(),
        "booked"
    );
    // The moves of the explanation include the delivery of the list that was confirmed.
    let moves = f["moves"].nums();
    assert!(moves.contains(&taken) && moves.contains(&confirmed));
    assert!(moves.windows(2).all(|w| w[0] < w[1]));
    assert!(moves.iter().all(|&n| n >= 1 && n <= v["moves"].num()));
}

#[test]
fn every_level_has_an_explanation_whose_moves_exist() {
    for (i, level) in levels().iter().take(10).enumerate() {
        let v = view(&level_game(i));
        let f = &v["failure"];
        assert_eq!(f["kind"].str(), level.fails, "{}", level.name);
        let moves = f["moves"].nums();
        assert!(!moves.is_empty(), "{}", level.name);
        assert!(
            moves.iter().all(|&n| n >= 1 && n <= v["moves"].num()),
            "{}",
            level.name
        );
        assert!(moves.windows(2).all(|w| w[0] < w[1]), "{}", level.name);
        assert_eq!(*moves.last().unwrap(), v["moves"].num(), "{}", level.name);
    }
}

#[test]
fn what_is_left_counts_down() {
    let mut g = raft(3, 2, 2, 2);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    restart(&mut g, 2);
    copy(&mut g, 0, 1, "list", 1);
    let v = view(&g);
    assert_eq!(v["left"]["bookings"].num(), 1);
    assert_eq!(v["left"]["restarts"].num(), 1);
    assert_eq!(v["left"]["copies"].num(), 1);
    let h = v["history"].arr();
    assert_eq!(h[h.len() - 2]["effect"]["kind"].str(), "restarted");
    assert_eq!(h[h.len() - 3]["effect"]["kind"].str(), "booked");
    assert_eq!(h[h.len() - 3]["effect"]["booking"].num(), 1);
}

#[test]
fn the_view_after_going_back_is_the_view_of_the_shorter_game() {
    let mut g = level_game(2);
    let before = view(&g);
    g.back(3);
    let v = view(&g);
    assert_eq!(v["moves"].num(), 3);
    assert_eq!(v["history"].arr().len(), 3);
    assert!(v["failure"].is_null());
    assert_eq!(v["history"][0], before["history"][0]);
    assert_eq!(v["history"][2], before["history"][2]);
    let mut again = Game::new(g.setup);
    for &mv in &g.moves {
        again.play(mv);
    }
    assert_eq!(game_json(&again), game_json(&g));
}

#[test]
fn the_view_is_json_in_every_state_of_random_games() {
    let mut checked = 0;
    for rule in 0..11 {
        let rules = if rule == 10 {
            Rules::raft()
        } else {
            Rules::without(rule)
        };
        for seed in 0..6 {
            let mut rng = Rng(31_000 + 7 * rule as u64 + seed);
            let mut g = game(rules, 3 + (seed % 2) as u8, 3, 2, 2);
            g.setup.rounds = 5;
            for _ in 0..60 {
                if random_play(&mut g, &mut rng, 1) == 0 {
                    break;
                }
                let v = view(&g);
                checked += 1;
                assert_eq!(v["moves"].num() as usize, g.moves.len());
                assert_eq!(v["history"].arr().len(), g.moves.len());
                assert_eq!(v["messages"].arr().len(), g.state.msgs.len());
                assert_eq!(v["servers"].arr().len(), usize::from(g.setup.servers));
                assert_eq!(v["bookings"].arr().len(), usize::from(g.setup.bookings));
                // The messages that a move sent are on the way or already delivered, and are
                // numbered from the number of the first.
                for (i, h) in v["history"].arr().iter().enumerate() {
                    assert_eq!(h["n"].num() as usize, i + 1);
                    let sent = h["sent"].nums();
                    assert!(sent.windows(2).all(|w| w[1] == w[0] + 1));
                }
                assert_eq!(v["failure"].is_null(), g.state.failure.is_none());
            }
        }
    }
    assert!(checked > 1000, "{checked}");
}

#[test]
fn the_levels_are_listed_with_their_rules_and_ways() {
    let v = J::parse(&levels_json(&levels()));
    assert_eq!(v["rules"].arr().len(), 10);
    assert_eq!(v["names"].arr().len(), 10);
    assert_eq!(v["rules"][0].str(), split_brain::rules::RULE_IDS[0]);
    let l = v["levels"].arr();
    assert_eq!(l.len(), 11);
    assert_eq!(l[0]["name"].str(), "Half the votes");
    assert_eq!(l[0]["off"].num(), 0);
    assert_eq!(l[0]["fails"].str(), "two-leaders");
    assert_eq!(l[0]["least"].num(), 6);
    assert_eq!(l[0]["way"].arr().len(), 6);
    assert_eq!(l[0]["way"][0]["move"].str(), "timeout");
    assert_eq!(l[0]["way"][0]["arg"].num(), 0);
    assert_eq!(l[0]["setup"]["servers"].num(), 4);
    let rules = l[0]["setup"]["rules"].arr();
    assert_eq!(rules[0], J::Bool(false));
    assert!(rules[1..].iter().all(|r| *r == J::Bool(true)));
    assert_eq!(l[9]["least"].num(), 18);
    assert_eq!(l[9]["setup"]["bookings"].num(), 2);
    assert_eq!(l[10]["fails"].str(), "never");
    assert!(l[10]["off"].is_null());
    assert!(l[10]["way"].is_null());
    assert!(l[10]["least"].is_null());
    assert_eq!(l[10]["setup"]["rounds"].num(), 3);
    assert!(
        l[10]["setup"]["rules"]
            .arr()
            .iter()
            .all(|r| *r == J::Bool(true))
    );
}

#[test]
fn a_search_is_reported_as_running_found_none_or_limit() {
    let g = Game::new(levels()[0].setup);
    let mut s = Search::new(&g, 1_000_000);
    let v = J::parse(&search_json(&s));
    assert_eq!(v["state"].str(), "running");
    assert_eq!(v["tried"].num(), 1);
    assert_eq!(v["depth"].num(), 0);
    assert!(v["memory"].num() > 0);
    assert!(v.get("moves").is_none());
    s.finish();
    let v = J::parse(&search_json(&s));
    assert_eq!(v["state"].str(), "found");
    assert_eq!(v["depth"].num(), 6);
    assert_eq!(v["moves"].arr().len(), 6);
    assert_eq!(v["moves"][0]["move"].str(), "timeout");
    // The moves play and fail.
    let mut replay = Game::new(g.setup);
    for m in v["moves"].arr() {
        let mv = Move::from_parts(m["move"].str(), m["arg"].num() as u16).unwrap();
        assert!(replay.play(mv));
    }
    assert!(replay.state.failure.is_some());

    let mut small = setup(Rules::raft(), 3, 0, 0, 0);
    small.rounds = 2;
    let mut s = Search::new(&Game::new(small), 1_000_000);
    s.finish();
    let v = J::parse(&search_json(&s));
    assert_eq!(v["state"].str(), "none");
    assert!(v.get("moves").is_none());

    let mut s = Search::new(&Game::new(levels()[9].setup), 2000);
    s.finish();
    let v = J::parse(&search_json(&s));
    assert_eq!(v["state"].str(), "limit");
}

#[test]
fn text_is_escaped_as_json() {
    assert_eq!(esc("a"), "\"a\"");
    assert_eq!(esc("a\"b\\c"), "\"a\\\"b\\\\c\"");
    assert_eq!(J::parse(&esc("a\"b\\c")), J::Str("a\"b\\c".into()));
}
