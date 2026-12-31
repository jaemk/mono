//! What the page is told, as JSON written by hand: the words in it are ours, so the only
//! characters that need escaping are the quote and the backslash. Servers are letters, moves are
//! numbered from 1, and what happened is named and left to the page to say.

use crate::check::{Search, Status};
use crate::game::{Effect, Failure, Game, Move, Nothing, Record};
use crate::levels::Level;
use crate::message::{Kind, Msg};
use crate::rules::{RULE_COUNT, RULE_IDS, RULE_NAMES, Setup};
use crate::server::{Log, NONE, Role};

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

/// A server's letter as JSON, or null for none.
fn letter(i: u8) -> String {
    if i == NONE {
        "null".into()
    } else {
        format!("\"{}\"", char::from(b'A' + i))
    }
}

fn ids_json(log: &Log) -> String {
    list(log.as_slice(), |id| id.to_string())
}

pub fn move_json(mv: &Move) -> String {
    format!(r#"{{"move":"{}","arg":{}}}"#, mv.name(), mv.arg())
}

pub fn setup_json(setup: &Setup) -> String {
    let rules = setup.rules.bits();
    format!(
        r#"{{"servers":{},"bookings":{},"restarts":{},"copies":{},"rounds":{},"rules":{}}}"#,
        setup.servers,
        setup.bookings,
        setup.restarts,
        setup.copies,
        setup.rounds,
        list(0..RULE_COUNT, |i| (rules & (1 << i) != 0).to_string())
    )
}

pub fn levels_json(levels: &[Level]) -> String {
    let each = |l: &Level| {
        let off = l.off.map_or("null".to_string(), |i| i.to_string());
        let way = match l.way {
            Some(way) => list(way, move_json),
            None => "null".into(),
        };
        let least = l.way.map_or("null".to_string(), |w| w.len().to_string());
        format!(
            r#"{{"name":{},"off":{off},"fails":{},"setup":{},"least":{least},"way":{way}}}"#,
            esc(l.name),
            esc(l.fails),
            setup_json(&l.setup)
        )
    };
    format!(
        r#"{{"rules":{},"names":{},"levels":{}}}"#,
        list(RULE_IDS, esc),
        list(RULE_NAMES, esc),
        list(levels, each)
    )
}

fn payload_json(m: &Msg, game: &Game) -> String {
    match m.kind {
        Kind::Request { len, last } => format!(r#""len":{len},"last":{last}"#),
        Kind::Vote => r#""vote":true"#.into(),
        Kind::List(log) => format!(
            r#""list":{}"#,
            list(log.as_slice(), |&id| format!(
                r#"{{"id":{id},"round":{}}}"#,
                game.state.round_of(id)
            ))
        ),
        Kind::Receipt(count) => format!(r#""count":{count}"#),
    }
}

fn msg_json(m: &Msg, game: &Game, nothing: Option<Option<Nothing>>) -> String {
    let extra = match nothing {
        None => String::new(),
        Some(None) => r#","nothing":null"#.into(),
        Some(Some(why)) => {
            let (word, voted) = match why {
                Nothing::Earlier => ("earlier", "null".to_string()),
                Nothing::Voted(v) => ("voted", letter(v)),
                Nothing::Behind => ("behind", "null".to_string()),
                Nothing::NoNews => ("news", "null".to_string()),
            };
            format!(r#","nothing":"{word}","votedFor":{voted}"#)
        }
    };
    format!(
        r#"{{"id":{},"from":{},"to":{},"kind":"{}","round":{},{},"sentAt":{}{extra}}}"#,
        m.id,
        letter(m.from),
        letter(m.to),
        m.kind.name(),
        m.round,
        payload_json(m, game),
        m.sent_at
    )
}

fn effect_json(e: &Effect) -> String {
    let (kind, rest) = match e {
        Effect::TimedOut => ("timed-out", String::new()),
        Effect::Restarted => ("restarted", String::new()),
        Effect::Booked { id, confirmed } => (
            "booked",
            format!(r#","booking":{id},"confirmed":{}"#, ids_json(confirmed)),
        ),
        Effect::Granted => ("granted", String::new()),
        Effect::RefusedVoted { voted } => (
            "refused-voted",
            format!(r#","votedFor":{}"#, letter(*voted)),
        ),
        Effect::RefusedBehind => ("refused-behind", String::new()),
        Effect::Earlier => ("earlier", String::new()),
        Effect::Counted { have, need } => ("counted", format!(r#","have":{have},"need":{need}"#)),
        Effect::Leads => ("leads", String::new()),
        Effect::Took { added, dropped } => {
            ("took", format!(r#","added":{added},"dropped":{dropped}"#))
        }
        Effect::Confirmed { ids } => ("confirmed", format!(r#","bookings":{}"#, ids_json(ids))),
        Effect::Noted { count } => ("noted", format!(r#","count":{count}"#)),
        Effect::NoNews => ("no-news", String::new()),
    };
    format!(r#"{{"kind":"{kind}"{rest}}}"#)
}

fn role_json(round: u8, role: Role) -> String {
    format!(r#"{{"round":{round},"role":"{}"}}"#, role.name())
}

fn record_json(n: usize, r: &Record, game: &Game) -> String {
    let msg = r
        .msg
        .map_or("null".to_string(), |m| msg_json(&m, game, None));
    let sent = list(r.first..r.first + u16::from(r.sent), |id| id.to_string());
    format!(
        r#"{{"n":{n},"move":"{}","actor":{},"msg":{msg},"effect":{},"before":{},"after":{},"sent":{sent}}}"#,
        r.mv.name(),
        letter(r.actor),
        effect_json(&r.effect),
        role_json(r.before.0, r.before.1),
        role_json(r.after.0, r.after.1),
    )
}

/// The number of the move whose effect is the first to match.
fn first_move(game: &Game, f: impl Fn(&Record) -> bool) -> Option<usize> {
    game.records.iter().position(f).map(|i| i + 1)
}

/// How a server came to lead a round: the move that started the round and the moves of the votes
/// that counted, each with the move that granted it.
struct Chain {
    server: u8,
    round: u8,
    timeout: usize,
    elected: usize,
    votes: Vec<(u8, usize, usize)>,
}

impl Chain {
    fn moves(&self) -> Vec<usize> {
        let mut out = vec![self.timeout, self.elected];
        for &(_, at, granted) in &self.votes {
            out.extend([at, granted]);
        }
        out
    }

    fn json(&self) -> String {
        let votes = list(&self.votes, |&(from, at, granted)| {
            format!(
                r#"{{"from":{},"at":{at},"granted":{granted}}}"#,
                letter(from)
            )
        });
        format!(
            r#"{{"server":{},"round":{},"timeout":{},"elected":{},"votes":{votes}}}"#,
            letter(self.server),
            self.round,
            self.timeout,
            self.elected
        )
    }
}

fn chain(game: &Game, server: u8, round: u8) -> Option<Chain> {
    let elected = first_move(game, |r| {
        r.effect == Effect::Leads && r.actor == server && r.after.0 == round
    })?;
    let timeout = game.records[..elected]
        .iter()
        .rposition(|r| r.mv == Move::Timeout(server) && r.after.0 == round)?
        + 1;
    let votes = (timeout..elected)
        .filter_map(|i| {
            let r = &game.records[i];
            let counted = matches!(r.effect, Effect::Counted { .. } | Effect::Leads);
            match r.msg {
                Some(m) if r.actor == server && m.kind == Kind::Vote && counted => {
                    Some((m.from, i + 1, usize::from(m.sent_at)))
                }
                _ => None,
            }
        })
        .collect();
    Some(Chain {
        server,
        round,
        timeout,
        elected,
        votes,
    })
}

fn confirmed_at(game: &Game, id: u8) -> Option<usize> {
    first_move(game, |r| match r.effect {
        Effect::Booked { confirmed, .. } => confirmed.contains(id),
        Effect::Confirmed { ids } => ids.contains(id),
        _ => false,
    })
}

fn taken_at(game: &Game, id: u8) -> Option<usize> {
    first_move(
        game,
        |r| matches!(r.effect, Effect::Booked { id: b, .. } if b == id),
    )
}

fn failure_json(game: &Game) -> String {
    let Some(failure) = game.state.failure else {
        return "null".into();
    };
    let mut moves: Vec<usize> = Vec::new();
    let body = match failure {
        Failure::TwoLeaders {
            round,
            first,
            second,
        } => {
            let chains: Vec<Chain> = [first, second]
                .iter()
                .filter_map(|&s| chain(game, s, round))
                .collect();
            for c in &chains {
                moves.extend(c.moves());
            }
            format!(
                r#""kind":"two-leaders","round":{round},"leaders":{}"#,
                list(&chains, Chain::json)
            )
        }
        Failure::Lost {
            round,
            leader,
            booking,
        } => {
            let taken = game.state.taken[usize::from(booking)];
            let kept = game.state.confirmed[usize::from(booking)];
            let at = taken_at(game, booking).unwrap_or(0);
            let confirmed = confirmed_at(game, booking).unwrap_or(0);
            moves.extend([at, confirmed]);
            if let Some(m) = confirmed.checked_sub(1).and_then(|i| game.records[i].msg) {
                moves.push(usize::from(m.sent_at));
            }
            let c = chain(game, leader, round);
            if let Some(c) = &c {
                moves.extend(c.moves());
            }
            format!(
                r#""kind":"lost","round":{round},"booking":{booking},"takenBy":{},"takenRound":{},"takenAt":{at},"confirmedBy":{},"confirmedRound":{},"confirmedAt":{confirmed},"leader":{}"#,
                letter(taken.by),
                taken.round,
                letter(kept.by),
                kept.round,
                c.map_or("null".to_string(), |c| c.json())
            )
        }
    };
    moves.retain(|&n| n > 0);
    moves.sort_unstable();
    moves.dedup();
    format!(r#"{{{body},"moves":{}}}"#, list(&moves, |n| n.to_string()))
}

pub fn game_json(game: &Game) -> String {
    let (setup, st) = (&game.setup, &game.state);
    let servers = list(0..setup.servers, |i| {
        let s = &st.servers[usize::from(i)];
        let have = if setup.rules.count_voters {
            s.votes.count_ones() as u8
        } else {
            s.votes
        };
        let have = if s.role == Role::Candidate { have } else { 0 };
        let entries = list(s.list.as_slice(), |&id| {
            format!(
                r#"{{"id":{id},"round":{},"confirmed":{}}}"#,
                st.round_of(id),
                st.confirmed[usize::from(id)].round > 0
            )
        });
        let moves = list(
            [Move::Timeout(i), Move::Restart(i), Move::Book(i)]
                .into_iter()
                .filter(|&mv| st.legal(setup, mv)),
            |mv| format!("\"{}\"", mv.name()),
        );
        format!(
            r#"{{"id":{},"role":"{}","round":{},"voted":{},"list":{entries},"commit":{},"votes":{have},"needed":{},"moves":{moves}}}"#,
            letter(i),
            s.role.name(),
            s.round,
            letter(s.voted),
            s.commit,
            setup.quorum()
        )
    });
    let messages = list(&st.msgs, |m| {
        let nothing = st.nothing(setup, m.id);
        msg_json(m, game, Some(nothing))
    });
    let bookings = list(1..=setup.bookings, |id| {
        let lost = matches!(st.failure, Some(Failure::Lost { booking, .. }) if booking == id);
        let taken = st.taken[usize::from(id)];
        let kept = st.confirmed[usize::from(id)];
        let (state, rest) = if lost {
            ("lost", String::new())
        } else if kept.round > 0 {
            (
                "confirmed",
                format!(
                    r#","confirmedBy":{},"confirmedRound":{},"confirmedAt":{}"#,
                    letter(kept.by),
                    kept.round,
                    confirmed_at(game, id).unwrap_or(0)
                ),
            )
        } else if id <= st.used {
            ("listed", String::new())
        } else {
            ("waiting", String::new())
        };
        let by = if id <= st.used {
            format!(
                r#","takenBy":{},"takenRound":{}"#,
                letter(taken.by),
                taken.round
            )
        } else {
            String::new()
        };
        format!(r#"{{"id":{id},"state":"{state}"{by}{rest}}}"#)
    });
    format!(
        r#"{{"moves":{},"setup":{},"servers":{servers},"messages":{messages},"bookings":{bookings},"left":{{"bookings":{},"restarts":{},"copies":{}}},"history":{},"failure":{}}}"#,
        game.moves.len(),
        setup_json(setup),
        setup.bookings - st.used,
        st.restarts,
        st.copies,
        list(game.records.iter().enumerate(), |(i, r)| record_json(
            i + 1,
            r,
            game
        )),
        failure_json(game)
    )
}

pub fn search_json(search: &Search) -> String {
    let state = match search.status() {
        Status::Running => "running",
        Status::Found => "found",
        Status::Exhausted => "none",
        Status::Limit => "limit",
    };
    let way = if search.status() == Status::Found {
        format!(r#","moves":{}"#, list(search.way(), move_json))
    } else {
        String::new()
    };
    format!(
        r#"{{"state":"{state}","tried":{},"depth":{},"memory":{}{way}}}"#,
        search.tried(),
        search.depth(),
        search.memory()
    )
}
