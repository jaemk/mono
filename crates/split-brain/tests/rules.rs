//! SPLIT-5 to SPLIT-8: the moves, what a server does with each message, the ten switches, and the
//! two failures.

mod common;

use common::*;
use split_brain::game::{Effect, Failure, Game, Move};
use split_brain::message::Kind;
use split_brain::rules::{RULE_COUNT, Rules, Setup};
use split_brain::server::{NONE, Role};

fn list_msg(g: &Game, from: u8, to: u8, len: u8) -> u16 {
    g.state
        .msgs
        .iter()
        .find(|m| m.from == from && m.to == to && matches!(m.kind, Kind::List(l) if l.len == len))
        .unwrap_or_else(|| panic!("no list of {len} from {from} to {to}"))
        .id
}

fn deliver_list(g: &mut Game, from: u8, to: u8, len: u8) -> Effect {
    let id = list_msg(g, from, to, len);
    assert!(g.play(Move::Deliver(id)));
    g.records.last().unwrap().effect
}

fn deliver_receipt(g: &mut Game, from: u8, to: u8, count: u8) -> Effect {
    let id = g
        .state
        .msgs
        .iter()
        .find(|m| m.from == from && m.to == to && m.kind == Kind::Receipt(count))
        .unwrap_or_else(|| panic!("no receipt for {count} from {from} to {to}"))
        .id;
    assert!(g.play(Move::Deliver(id)));
    g.records.last().unwrap().effect
}

fn without(rule: usize, on: bool) -> Rules {
    if on {
        Rules::raft()
    } else {
        Rules::without(rule)
    }
}

// SPLIT-5: the moves

#[test]
fn deliver_takes_the_message_off_the_way_and_a_copy_leaves_it() {
    let mut g = raft(3, 0, 0, 1);
    timeout(&mut g, 0);
    assert_eq!(g.state.msgs.len(), 2);
    let id = msg(&g, 0, 1, "request", 1);
    assert!(g.play(Move::Copy(id)));
    assert_eq!(g.state.copies, 0);
    assert!(g.state.find(id).is_some());
    assert!(
        !g.state.legal(&g.setup, Move::Copy(id)),
        "no copies are left"
    );
    assert!(g.play(Move::Deliver(id)));
    assert!(g.state.find(id).is_none());
}

#[test]
fn copies_need_a_level_with_copies() {
    let mut g = raft(3, 0, 0, 0);
    timeout(&mut g, 0);
    let id = msg(&g, 0, 1, "request", 1);
    assert!(!g.play(Move::Copy(id)));
    assert!(
        !g.state
            .moves(&g.setup)
            .iter()
            .any(|m| matches!(m, Move::Copy(_)))
    );
}

#[test]
fn a_leader_can_not_time_out_and_a_follower_can() {
    let mut g = raft(3, 0, 0, 0);
    elect(&mut g, 0, &[1]);
    assert!(!g.state.legal(&g.setup, Move::Timeout(0)));
    assert!(g.state.legal(&g.setup, Move::Timeout(1)));
    assert!(g.state.legal(&g.setup, Move::Timeout(2)));
}

#[test]
fn a_time_out_goes_to_the_next_round_votes_for_itself_and_asks_the_others() {
    let mut g = raft(4, 0, 0, 0);
    let effect = timeout(&mut g, 2);
    assert_eq!(effect, Effect::TimedOut);
    let s = server(&g, 2);
    assert_eq!((s.round, s.voted, s.role), (1, 2, Role::Candidate));
    assert_eq!(g.state.msgs.len(), 3);
    for to in [0, 1, 3] {
        assert!(has(&g, 2, to, "request", 1));
    }
    assert_eq!(g.records[0].sent, 3);
    let r = g.records[0];
    assert_eq!(
        (r.before, r.after),
        ((0, Role::Follower), (1, Role::Candidate))
    );
}

#[test]
fn a_time_out_is_not_possible_above_the_highest_round() {
    let mut g = Game::new(Setup {
        rounds: 2,
        ..setup(Rules::raft(), 3, 0, 0, 0)
    });
    timeout(&mut g, 0);
    timeout(&mut g, 0);
    assert!(!g.state.legal(&g.setup, Move::Timeout(0)));
    assert!(!g.play(Move::Timeout(0)));
    assert_eq!(server(&g, 0).round, 2);
}

#[test]
fn only_a_leader_books_and_only_while_bookings_are_left() {
    let mut g = raft(3, 1, 0, 0);
    assert!(!g.state.legal(&g.setup, Move::Book(0)));
    elect(&mut g, 0, &[1]);
    assert!(!g.state.legal(&g.setup, Move::Book(1)));
    assert!(g.state.legal(&g.setup, Move::Book(0)));
    let effect = book(&mut g, 0);
    assert!(matches!(effect, Effect::Booked { id: 1, .. }));
    assert!(!g.state.legal(&g.setup, Move::Book(0)));
    assert!(!g.play(Move::Book(0)));
}

#[test]
fn a_booking_goes_on_the_leaders_list_and_is_sent_to_all_others() {
    let mut g = raft(3, 2, 0, 0);
    elect(&mut g, 0, &[1]);
    let before = g.state.msgs.len();
    book(&mut g, 0);
    assert_eq!(list(&g, 0), vec![1]);
    assert_eq!(g.state.msgs.len(), before + 2);
    assert_ne!(list_msg(&g, 0, 1, 1), list_msg(&g, 0, 1, 0));
    assert_eq!(g.state.taken[1].round, 1);
    assert_eq!(g.state.taken[1].by, 0);
    assert_eq!(g.state.used, 1);
}

#[test]
fn restarts_are_counted_and_a_restart_needs_one_left() {
    let mut g = raft(3, 0, 1, 0);
    assert_eq!(restart(&mut g, 1), Effect::Restarted);
    assert_eq!(g.state.restarts, 0);
    assert!(!g.state.legal(&g.setup, Move::Restart(0)));
    assert!(!g.play(Move::Restart(0)));
}

// SPLIT-6: what a server does with a message

#[test]
fn a_later_round_moves_the_server_before_anything_else() {
    let mut g = raft(3, 0, 0, 0);
    timeout(&mut g, 0);
    timeout(&mut g, 1);
    timeout(&mut g, 1);
    assert_eq!(deliver(&mut g, 1, 0, "request", 2), Effect::Granted);
    let s = server(&g, 0);
    assert_eq!(
        (s.round, s.voted, s.role, s.votes),
        (2, 1, Role::Follower, 0)
    );
    let r = g.records.last().unwrap();
    assert_eq!(
        (r.before, r.after),
        ((1, Role::Candidate), (2, Role::Follower))
    );
}

#[test]
fn a_later_round_makes_a_leader_a_follower_who_forgets_what_it_knew_as_leader() {
    let mut g = raft(3, 1, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    timeout(&mut g, 1);
    deliver(&mut g, 1, 0, "request", 2);
    let s = server(&g, 0);
    assert_eq!(
        (s.round, s.role, s.commit, s.matched),
        (2, Role::Follower, 0, [0; 4])
    );
    assert_eq!(s.list.as_slice(), &[1]);
}

#[test]
fn a_message_of_an_earlier_round_does_nothing() {
    let mut g = raft(3, 0, 0, 0);
    timeout(&mut g, 0);
    timeout(&mut g, 1);
    timeout(&mut g, 1);
    let before = servers_of(&g.state);
    assert_eq!(deliver(&mut g, 0, 1, "request", 1), Effect::Earlier);
    assert_eq!(servers_of(&g.state), before);
    assert_eq!(g.records.last().unwrap().sent, 0);
}

#[test]
fn a_vote_is_granted_once_in_a_round_and_a_refusal_is_not_answered() {
    let mut g = raft(3, 0, 0, 0);
    timeout(&mut g, 0);
    timeout(&mut g, 2);
    assert_eq!(deliver(&mut g, 0, 1, "request", 1), Effect::Granted);
    assert_eq!(server(&g, 1).voted, 0);
    assert!(has(&g, 1, 0, "vote", 1));
    let effect = deliver(&mut g, 2, 1, "request", 1);
    assert_eq!(effect, Effect::RefusedVoted { voted: 0 });
    assert_eq!(server(&g, 1).voted, 0);
    assert!(!has(&g, 1, 2, "vote", 1));
    assert_eq!(g.records.last().unwrap().sent, 0);
}

#[test]
fn the_same_candidate_gets_its_vote_again() {
    let mut g = raft(3, 0, 0, 1);
    timeout(&mut g, 0);
    assert_eq!(copy(&mut g, 0, 1, "request", 1), Effect::Granted);
    assert_eq!(deliver(&mut g, 0, 1, "request", 1), Effect::Granted);
}

#[test]
fn a_list_that_is_behind_gets_no_vote() {
    let mut g = raft(3, 2, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 2, 0);
    deliver_list(&mut g, 0, 2, 1);
    assert_eq!(list(&g, 2), vec![1]);
    timeout(&mut g, 2);
    // Behind with the same last round and fewer bookings: A has 2, C has 1.
    let effect = deliver(&mut g, 2, 0, "request", 2);
    assert_eq!(effect, Effect::RefusedBehind);
    // A server with a shorter list than the candidate's votes for it.
    assert_eq!(deliver(&mut g, 2, 1, "request", 2), Effect::Granted);
}

#[test]
fn a_list_whose_last_booking_is_from_an_earlier_round_is_behind() {
    // A has two bookings of round 1. B leads round 2 with one booking of its own, which makes
    // its list the later one although it is shorter.
    let mut g = raft(3, 3, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    book(&mut g, 0);
    timeout(&mut g, 1);
    deliver(&mut g, 1, 2, "request", 2);
    assert_eq!(deliver(&mut g, 2, 1, "vote", 2), Effect::Leads);
    book(&mut g, 1);
    deliver_list(&mut g, 1, 0, 0);
    assert_eq!(server(&g, 0).role, Role::Follower);
    timeout(&mut g, 0);
    let effect = deliver(&mut g, 0, 1, "request", 3);
    assert_eq!(effect, Effect::RefusedBehind);
    assert_eq!(list(&g, 0), vec![1, 2]);
    assert_eq!(list(&g, 1), vec![3]);
}

#[test]
fn votes_are_counted_and_more_than_half_lead() {
    let mut g = raft(4, 0, 0, 0);
    timeout(&mut g, 0);
    deliver(&mut g, 0, 1, "request", 1);
    assert_eq!(
        deliver(&mut g, 1, 0, "vote", 1),
        Effect::Counted { have: 2, need: 3 }
    );
    assert_eq!(server(&g, 0).role, Role::Candidate);
    deliver(&mut g, 0, 2, "request", 1);
    assert_eq!(deliver(&mut g, 2, 0, "vote", 1), Effect::Leads);
    assert_eq!(server(&g, 0).role, Role::Leader);
}

#[test]
fn a_new_leader_sends_its_list_to_all_others() {
    let mut g = raft(4, 0, 0, 0);
    elect(&mut g, 0, &[1, 2]);
    for to in [1, 2, 3] {
        assert!(has(&g, 0, to, "list", 1));
    }
    assert_eq!(g.records.last().unwrap().sent, 3);
}

#[test]
fn a_list_makes_a_candidate_a_follower_and_is_answered_with_a_receipt() {
    let mut g = raft(3, 0, 0, 0);
    elect(&mut g, 0, &[1]);
    timeout(&mut g, 2);
    // C is a candidate in round 1 when the list of round 1 arrives.
    assert_eq!(server(&g, 2).role, Role::Candidate);
    let effect = deliver_list(&mut g, 0, 2, 0);
    assert_eq!(
        effect,
        Effect::Took {
            added: 0,
            dropped: 0
        }
    );
    assert_eq!(server(&g, 2).role, Role::Follower);
    assert!(has(&g, 2, 0, "receipt", 1));
}

#[test]
fn a_list_is_compared_from_the_start_and_own_bookings_are_dropped_from_the_first_difference() {
    let mut g = raft(3, 2, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0); // booking 1 in round 1, which nobody else gets
    timeout(&mut g, 1);
    deliver(&mut g, 1, 2, "request", 2);
    assert_eq!(deliver(&mut g, 2, 1, "vote", 2), Effect::Leads);
    book(&mut g, 1); // booking 2 in round 2
    // The list from the election is empty, and nothing in A's list is different from it.
    let first = deliver_list(&mut g, 1, 0, 0);
    assert_eq!(
        first,
        Effect::Took {
            added: 0,
            dropped: 0
        }
    );
    assert_eq!(list(&g, 0), vec![1]);
    let second = deliver_list(&mut g, 1, 0, 1);
    assert_eq!(
        second,
        Effect::Took {
            added: 1,
            dropped: 1
        }
    );
    assert_eq!(list(&g, 0), vec![2]);
}

#[test]
fn what_a_follower_has_beyond_the_end_of_the_list_stays_and_the_receipt_is_for_the_list() {
    let mut g = raft(3, 2, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 1, 2);
    assert_eq!(list(&g, 1), vec![1, 2]);
    let effect = deliver_list(&mut g, 0, 1, 1);
    assert_eq!(
        effect,
        Effect::Took {
            added: 0,
            dropped: 0
        }
    );
    assert_eq!(list(&g, 1), vec![1, 2]);
    let receipt = g
        .state
        .msgs
        .iter()
        .filter(|m| m.from == 1 && m.to == 0)
        .map(|m| m.kind)
        .collect::<Vec<_>>();
    assert_eq!(receipt, vec![Kind::Receipt(2), Kind::Receipt(1)]);
}

#[test]
fn a_leader_notes_the_highest_count_and_confirms_when_more_than_half_have_it() {
    let mut g = raft(4, 2, 0, 0);
    elect(&mut g, 0, &[1, 2]);
    book(&mut g, 0);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 1, 0);
    deliver_list(&mut g, 0, 1, 1);
    deliver_list(&mut g, 0, 1, 2);
    deliver_list(&mut g, 0, 2, 0);
    deliver_list(&mut g, 0, 2, 1);
    deliver_list(&mut g, 0, 2, 2);
    assert_eq!(deliver_receipt(&mut g, 1, 0, 1), Effect::Noted { count: 1 });
    assert_eq!(server(&g, 0).matched[1], 1);
    // A and B have both bookings, which is half of four.
    assert_eq!(deliver_receipt(&mut g, 1, 0, 2), Effect::Noted { count: 2 });
    assert_eq!(server(&g, 0).matched[1], 2);
    assert_eq!(server(&g, 0).commit, 0);
    // A lower count that comes later is no news.
    assert_eq!(deliver_receipt(&mut g, 1, 0, 0), Effect::NoNews);
    assert_eq!(server(&g, 0).matched[1], 2);
    // C has both as well: more than half.
    let effect = deliver_receipt(&mut g, 2, 0, 2);
    let Effect::Confirmed { ids } = effect else {
        panic!("{effect:?}");
    };
    // All bookings before a confirmed one are confirmed too.
    assert_eq!(ids.as_slice(), &[1, 2]);
    assert_eq!(server(&g, 0).commit, 2);
    assert!(g.state.confirmed[1].round == 1 && g.state.confirmed[2].round == 1);
}

#[test]
fn a_late_receipt_for_less_is_no_news() {
    let mut g = raft(3, 2, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 1, 2);
    deliver_list(&mut g, 0, 1, 1);
    let first = deliver(&mut g, 1, 0, "receipt", 1);
    assert!(matches!(first, Effect::Confirmed { .. }));
    assert_eq!(deliver(&mut g, 1, 0, "receipt", 1), Effect::NoNews);
}

#[test]
fn a_booking_of_an_earlier_round_is_confirmed_with_one_of_the_leaders_own_round() {
    for (own_round, first_confirms) in [(true, false), (false, true)] {
        let mut g = game(without(9, own_round), 3, 2, 0, 0);
        elect(&mut g, 0, &[1]);
        book(&mut g, 0); // booking 1, round 1
        deliver_list(&mut g, 0, 2, 0);
        deliver_list(&mut g, 0, 2, 1);
        // C leads round 2 with booking 1 on its list, voted for by B (whose list is empty).
        timeout(&mut g, 2);
        deliver(&mut g, 2, 1, "request", 2);
        assert_eq!(deliver(&mut g, 1, 2, "vote", 2), Effect::Leads);
        deliver_list(&mut g, 2, 1, 1);
        let effect = deliver(&mut g, 1, 2, "receipt", 2);
        if first_confirms {
            assert!(
                matches!(effect, Effect::Confirmed { .. }),
                "rule off: {effect:?}"
            );
            continue;
        }
        assert_eq!(effect, Effect::Noted { count: 1 }, "rule on");
        book(&mut g, 2); // booking 2, round 2
        deliver_list(&mut g, 2, 1, 2);
        let effect = deliver(&mut g, 1, 2, "receipt", 2);
        let Effect::Confirmed { ids } = effect else {
            panic!("{effect:?}");
        };
        assert_eq!(ids.as_slice(), &[1, 2]);
    }
}

#[test]
fn a_restart_keeps_the_round_the_vote_and_the_list_and_loses_the_rest() {
    let mut g = raft(3, 1, 2, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 1, 0);
    deliver_list(&mut g, 0, 1, 1);
    deliver(&mut g, 1, 0, "receipt", 1);
    deliver(&mut g, 1, 0, "receipt", 1);
    assert_eq!(server(&g, 0).commit, 1);
    restart(&mut g, 1);
    let b = server(&g, 1);
    assert_eq!((b.round, b.voted, b.role), (1, 0, Role::Follower));
    assert_eq!(b.list.as_slice(), &[1]);
    restart(&mut g, 0);
    let a = server(&g, 0);
    assert_eq!(
        (a.round, a.voted, a.role, a.commit, a.matched),
        (1, 0, Role::Follower, 0, [0; 4])
    );
    assert_eq!(a.list.as_slice(), &[1]);
    // The booking stays confirmed, as the engine remembers.
    assert_eq!(g.state.confirmed[1].round, 1);
}

#[test]
fn a_candidate_that_restarts_loses_the_votes_it_had() {
    let mut g = raft(4, 0, 1, 0);
    timeout(&mut g, 0);
    deliver(&mut g, 0, 1, "request", 1);
    deliver(&mut g, 1, 0, "vote", 1);
    assert_eq!(server(&g, 0).votes.count_ones(), 2);
    restart(&mut g, 0);
    assert_eq!(
        (server(&g, 0).role, server(&g, 0).votes),
        (Role::Follower, 0)
    );
    // A vote that arrives afterwards is no news for a follower.
    assert_eq!(server(&g, 0).round, 1);
}

// SPLIT-8: failures

#[test]
fn two_leaders_in_the_same_round_fail() {
    let mut g = game(Rules::without(0), 4, 0, 0, 0);
    elect(&mut g, 0, &[1]);
    assert_eq!(g.state.failure, None);
    elect(&mut g, 2, &[3]);
    assert_eq!(
        g.state.failure,
        Some(Failure::TwoLeaders {
            round: 1,
            first: 0,
            second: 2
        })
    );
}

#[test]
fn two_leaders_in_different_rounds_are_no_failure() {
    let mut g = raft(3, 0, 0, 0);
    elect(&mut g, 0, &[1]);
    elect(&mut g, 1, &[2]);
    assert_eq!(g.state.failure, None);
    assert_eq!(&g.state.elected[1..3], &[0, 1]);
}

#[test]
fn the_engine_remembers_a_leader_that_has_stepped_down() {
    let mut g = game(Rules::without(0), 4, 0, 0, 0);
    timeout(&mut g, 0);
    timeout(&mut g, 2);
    deliver(&mut g, 2, 3, "request", 1);
    deliver(&mut g, 0, 1, "request", 1);
    assert_eq!(deliver(&mut g, 1, 0, "vote", 1), Effect::Leads);
    timeout(&mut g, 1);
    deliver(&mut g, 1, 0, "request", 2);
    assert_eq!(server(&g, 0).role, Role::Follower);
    assert_eq!(g.state.failure, None);
    deliver(&mut g, 3, 2, "vote", 1);
    assert_eq!(
        g.state.failure,
        Some(Failure::TwoLeaders {
            round: 1,
            first: 0,
            second: 2
        })
    );
}

#[test]
fn the_engine_remembers_a_leader_that_has_restarted() {
    let mut g = game(Rules::without(2), 3, 0, 1, 0);
    elect(&mut g, 0, &[1]);
    restart(&mut g, 1);
    timeout(&mut g, 2);
    deliver(&mut g, 2, 1, "request", 1);
    // B voted for A in round 1 and forgot it, so it votes for C as well.
    assert!(matches!(deliver(&mut g, 1, 2, "vote", 1), Effect::Leads));
    assert!(matches!(
        g.state.failure,
        Some(Failure::TwoLeaders { round: 1, .. })
    ));
}

#[test]
fn a_leader_without_a_confirmed_booking_of_an_earlier_round_is_lost() {
    // Confirmed too early: the booking is confirmed on the leader's own list alone.
    let mut g = game(Rules::without(5), 3, 1, 0, 0);
    elect(&mut g, 0, &[1]);
    timeout(&mut g, 1);
    deliver(&mut g, 1, 2, "request", 2);
    let confirmed = book(&mut g, 0);
    assert!(matches!(confirmed, Effect::Booked { id: 1, confirmed } if confirmed.len == 1));
    deliver(&mut g, 2, 1, "vote", 2);
    assert_eq!(
        g.state.failure,
        Some(Failure::Lost {
            round: 2,
            leader: 1,
            booking: 1
        })
    );
}

#[test]
fn a_leader_with_the_booking_is_no_failure_and_the_bookings_of_its_own_round_are_not_lost() {
    let mut g = raft(3, 1, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 1, 0);
    deliver_list(&mut g, 0, 1, 1);
    deliver(&mut g, 1, 0, "receipt", 1);
    deliver(&mut g, 1, 0, "receipt", 1);
    assert_eq!(g.state.confirmed[1].round, 1);
    // B leads round 2 with the booking on its list.
    elect(&mut g, 1, &[0]);
    assert_eq!(g.state.failure, None);
    assert_eq!(server(&g, 1).role, Role::Leader);
}

#[test]
fn a_booking_confirmed_in_the_same_round_is_not_lost() {
    // Two leaders are the failure in that case, and nothing is lost: the first leader of the round
    // confirmed the booking, the second leader is elected in the same round and not in a later one.
    let mut g = game(Rules::without(0), 4, 1, 0, 0);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 1, 0);
    deliver_list(&mut g, 0, 1, 1);
    deliver(&mut g, 1, 0, "receipt", 1);
    deliver(&mut g, 1, 0, "receipt", 1);
    assert_eq!(g.state.confirmed[1].round, 1);
    elect(&mut g, 2, &[3]);
    assert!(matches!(g.state.failure, Some(Failure::TwoLeaders { .. })));
}

#[test]
fn the_game_ends_at_a_failure() {
    let mut g = game(Rules::without(0), 4, 0, 0, 0);
    elect(&mut g, 0, &[1]);
    elect(&mut g, 2, &[3]);
    assert!(g.state.failure.is_some());
    assert!(g.state.moves(&g.setup).is_empty());
    let moves = g.moves.len();
    assert!(!g.play(Move::Timeout(1)));
    assert!(!g.play(Move::Deliver(0)));
    assert_eq!(g.moves.len(), moves);
}

// SPLIT-7: the ten switches, each on and off

#[test]
fn more_than_half_to_lead() {
    for on in [true, false] {
        let mut g = game(without(0, on), 4, 0, 0, 0);
        let effect = elect(&mut g, 0, &[1]);
        assert_eq!(effect == Effect::Leads, !on, "{effect:?}");
        assert_eq!(server(&g, 0).role == Role::Leader, !on);
    }
}

#[test]
fn more_than_half_to_confirm() {
    for on in [true, false] {
        let mut g = game(without(0, on), 4, 1, 0, 0);
        elect(&mut g, 0, &[1, 2]);
        book(&mut g, 0);
        deliver_list(&mut g, 0, 1, 0);
        deliver_list(&mut g, 0, 1, 1);
        deliver(&mut g, 1, 0, "receipt", 1);
        let effect = deliver(&mut g, 1, 0, "receipt", 1);
        assert_eq!(
            matches!(effect, Effect::Confirmed { .. }),
            !on,
            "{effect:?}"
        );
    }
}

#[test]
fn one_vote_in_a_round() {
    for on in [true, false] {
        let mut g = game(without(1, on), 3, 0, 0, 0);
        timeout(&mut g, 0);
        timeout(&mut g, 2);
        deliver(&mut g, 0, 1, "request", 1);
        let effect = deliver(&mut g, 2, 1, "request", 1);
        let expected = if on {
            Effect::RefusedVoted { voted: 0 }
        } else {
            Effect::Granted
        };
        assert_eq!(effect, expected);
    }
}

#[test]
fn the_vote_is_on_the_disk() {
    for on in [true, false] {
        let mut g = game(without(2, on), 3, 0, 1, 0);
        timeout(&mut g, 0);
        timeout(&mut g, 2);
        deliver(&mut g, 0, 1, "request", 1);
        restart(&mut g, 1);
        assert_eq!(server(&g, 1).voted, if on { 0 } else { NONE });
        let effect = deliver(&mut g, 2, 1, "request", 1);
        let expected = if on {
            Effect::RefusedVoted { voted: 0 }
        } else {
            Effect::Granted
        };
        assert_eq!(effect, expected);
    }
}

#[test]
fn voters_are_counted() {
    for on in [true, false] {
        let mut g = game(without(3, on), 4, 0, 0, 1);
        timeout(&mut g, 0);
        deliver(&mut g, 0, 1, "request", 1);
        assert_eq!(
            copy(&mut g, 1, 0, "vote", 1),
            Effect::Counted { have: 2, need: 3 }
        );
        let effect = deliver(&mut g, 1, 0, "vote", 1);
        assert_eq!(effect, if on { Effect::NoNews } else { Effect::Leads });
    }
}

#[test]
fn old_votes_do_not_count() {
    for on in [true, false] {
        let mut g = game(without(4, on), 3, 0, 0, 0);
        timeout(&mut g, 0);
        deliver(&mut g, 0, 1, "request", 1);
        timeout(&mut g, 0);
        let effect = deliver(&mut g, 1, 0, "vote", 1);
        assert_eq!(effect, if on { Effect::Earlier } else { Effect::Leads });
    }
}

#[test]
fn confirm_once_more_than_half_have_it() {
    for on in [true, false] {
        let mut g = game(without(5, on), 3, 1, 0, 0);
        elect(&mut g, 0, &[1]);
        let effect = book(&mut g, 0);
        let Effect::Booked { confirmed, .. } = effect else {
            panic!("{effect:?}");
        };
        assert_eq!(confirmed.len, if on { 0 } else { 1 });
        assert_eq!(g.state.confirmed[1].round, if on { 0 } else { 1 });
    }
}

#[test]
fn compare_lists_before_voting() {
    for on in [true, false] {
        let mut g = game(without(6, on), 3, 1, 0, 0);
        elect(&mut g, 0, &[1]);
        book(&mut g, 0);
        timeout(&mut g, 2);
        timeout(&mut g, 2);
        let effect = deliver(&mut g, 2, 0, "request", 2);
        assert_eq!(
            effect,
            if on {
                Effect::RefusedBehind
            } else {
                Effect::Granted
            }
        );
    }
}

#[test]
fn the_list_is_on_the_disk() {
    for on in [true, false] {
        let mut g = game(without(7, on), 3, 1, 1, 0);
        elect(&mut g, 0, &[1]);
        book(&mut g, 0);
        restart(&mut g, 0);
        assert_eq!(list(&g, 0), if on { vec![1] } else { vec![] });
    }
}

#[test]
fn only_drop_what_is_different() {
    for on in [true, false] {
        let mut g = game(without(8, on), 3, 2, 0, 0);
        elect(&mut g, 0, &[1]);
        book(&mut g, 0);
        book(&mut g, 0);
        deliver_list(&mut g, 0, 1, 2);
        let effect = deliver_list(&mut g, 0, 1, 1);
        if on {
            assert_eq!(
                effect,
                Effect::Took {
                    added: 0,
                    dropped: 0
                }
            );
            assert_eq!(list(&g, 1), vec![1, 2]);
        } else {
            assert_eq!(
                effect,
                Effect::Took {
                    added: 1,
                    dropped: 2
                }
            );
            assert_eq!(list(&g, 1), vec![1]);
        }
    }
}

#[test]
fn the_rules_are_numbered_as_in_the_table() {
    assert_eq!(RULE_COUNT, 10);
    assert_eq!(Rules::raft().bits(), 1023);
    for rule in 0..RULE_COUNT {
        let rules = Rules::without(rule);
        assert_eq!(rules.bits(), 1023 & !(1 << rule));
        assert_eq!(Rules::from_bits(rules.bits()), rules);
    }
}

#[test]
fn a_quorum_is_more_than_half_or_half() {
    let mut s = setup(Rules::raft(), 3, 0, 0, 0);
    assert_eq!(s.quorum(), 2);
    s.servers = 4;
    assert_eq!(s.quorum(), 3);
    s.rules = Rules::without(0);
    assert_eq!(s.quorum(), 2);
    s.servers = 3;
    assert_eq!(s.quorum(), 2);
}

#[test]
fn a_setup_is_read_from_seven_bytes_and_a_wrong_one_is_refused() {
    let s = Setup::parse(&[3, 2, 1, 1, 4, 255, 1]).unwrap();
    assert_eq!(
        (s.servers, s.bookings, s.restarts, s.copies, s.rounds),
        (3, 2, 1, 1, 4)
    );
    assert_eq!(s.rules.bits(), 511);
    assert!(Setup::parse(&[3, 2, 1, 1, 4, 255]).is_none());
    assert!(
        Setup::parse(&[2, 0, 0, 0, 3, 255, 3]).is_none(),
        "two servers"
    );
    assert!(
        Setup::parse(&[5, 0, 0, 0, 3, 255, 3]).is_none(),
        "five servers"
    );
    assert!(
        Setup::parse(&[3, 5, 0, 0, 3, 255, 3]).is_none(),
        "five bookings"
    );
    assert!(
        Setup::parse(&[3, 0, 0, 0, 0, 255, 3]).is_none(),
        "no rounds"
    );
    assert!(
        Setup::parse(&[3, 0, 0, 0, 8, 255, 3]).is_none(),
        "eight rounds"
    );
}

// What was done is data

#[test]
fn each_move_says_who_did_what_and_which_messages_it_sent() {
    let mut g = raft(3, 1, 0, 0);
    timeout(&mut g, 0);
    deliver(&mut g, 0, 1, "request", 1);
    deliver(&mut g, 1, 0, "vote", 1);
    assert_eq!(g.records.len(), 3);
    let [t, grant, lead] = [g.records[0], g.records[1], g.records[2]];
    assert_eq!(
        (t.mv, t.actor, t.msg.is_none(), t.first, t.sent),
        (Move::Timeout(0), 0, true, 0, 2)
    );
    assert_eq!(grant.effect, Effect::Granted);
    assert_eq!((grant.actor, grant.sent, grant.first), (1, 1, 2));
    let request = grant.msg.unwrap();
    assert_eq!((request.from, request.sent_at), (0, 1));
    assert_eq!(lead.effect, Effect::Leads);
    let vote = lead.msg.unwrap();
    assert_eq!((vote.from, vote.to, vote.sent_at), (1, 0, 2));
    // The lists of the election are the messages that it sent.
    assert_eq!((lead.first, lead.sent), (3, 2));
}

#[test]
fn a_message_keeps_its_number_for_the_whole_game() {
    let mut g = raft(3, 1, 0, 0);
    elect(&mut g, 0, &[1]);
    let id = msg(&g, 0, 2, "list", 1);
    book(&mut g, 0);
    deliver(&mut g, 0, 2, "list", 1);
    let numbers: Vec<u16> = g.state.msgs.iter().map(|m| m.id).collect();
    let mut sorted = numbers.clone();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), numbers.len());
    assert!(g.records.iter().any(|r| r.msg.is_some_and(|m| m.id == id)));
}

#[test]
fn going_back_to_move_n_replays_the_first_n_moves() {
    let mut g = raft(3, 1, 1, 1);
    elect(&mut g, 0, &[1]);
    book(&mut g, 0);
    deliver_list(&mut g, 0, 1, 1);
    let full = g.moves.clone();
    let mut back = g.clone();
    back.back(4);
    assert_eq!(back.moves, full[..4]);
    let mut fresh = raft(3, 1, 1, 1);
    for &mv in &full[..4] {
        assert!(fresh.play(mv));
    }
    assert_eq!(back.state, fresh.state);
    assert_eq!(back.records, fresh.records);
    back.back(0);
    assert_eq!(back.state, raft(3, 1, 1, 1).state);
    // Playing on after going back gives the same numbers as before.
    let mut again = g.clone();
    again.back(4);
    for &mv in &full[4..] {
        assert!(again.play(mv));
    }
    assert_eq!(again.state, g.state);
}
