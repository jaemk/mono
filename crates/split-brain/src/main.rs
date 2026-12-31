//! The engine on the command line, for the tests of the page's wasm to compare with, and to read
//! a way in words.
//!
//! - `split-brain levels`
//! - `split-brain play SPEC [MOVES]`
//! - `split-brain check SPEC LIMIT [MOVES]`
//! - `split-brain way SPEC [MOVES]`
//!
//! A SPEC is `level:N`, counting from 1, or `setup:SERVERS,BOOKINGS,RESTARTS,COPIES,ROUNDS,RULES`
//! with the rules as the number whose bits are the rules that are on. MOVES is `deliver:ID`,
//! `copy:ID`, `timeout:S`, `restart:S`, and `book:S`, joined by commas. `play` and `check` print what
//! the page is told, and `way` finds the shortest way from there and says what each move does.

use split_brain::check::{Search, Status};
use split_brain::game::{Effect, Game, Move, Record};
use split_brain::levels::levels;
use split_brain::message::Kind;
use split_brain::rules::{Rules, Setup};
use split_brain::server::NONE;
use split_brain::view::{game_json, levels_json, search_json};

fn usage() -> ! {
    eprintln!(
        "usage: split-brain levels | play SPEC [MOVES] | check SPEC LIMIT [MOVES] | way SPEC [MOVES]"
    );
    std::process::exit(2);
}

fn spec(text: &str) -> Setup {
    if let Some(n) = text.strip_prefix("level:") {
        let n: usize = n.parse().unwrap_or_else(|_| usage());
        return levels()
            .into_iter()
            .nth(n.wrapping_sub(1))
            .unwrap_or_else(|| usage())
            .setup;
    }
    let numbers: Vec<u16> = text
        .strip_prefix("setup:")
        .unwrap_or_else(|| usage())
        .split(',')
        .map(|n| n.parse().unwrap_or_else(|_| usage()))
        .collect();
    let [servers, bookings, restarts, copies, rounds, rules] = numbers[..] else {
        usage()
    };
    let setup = Setup {
        rules: Rules::from_bits(rules),
        servers: servers as u8,
        bookings: bookings as u8,
        restarts: restarts as u8,
        copies: copies as u8,
        rounds: rounds as u8,
    };
    if !setup.valid() {
        usage();
    }
    setup
}

fn moves(text: &str) -> Vec<Move> {
    text.split(',')
        .filter(|m| !m.is_empty())
        .map(|m| {
            let (name, arg) = m.split_once(':').unwrap_or_else(|| usage());
            Move::from_parts(name, arg.parse().unwrap_or_else(|_| usage()))
                .unwrap_or_else(|| usage())
        })
        .collect()
}

fn game(args: &[&str]) -> Game {
    let [spec_text, rest @ ..] = args else {
        usage()
    };
    let mut game = Game::new(spec(spec_text));
    for mv in rest.first().map(|m| moves(m)).unwrap_or_default() {
        if !game.play(mv) {
            eprintln!("{mv:?} can't be played");
            std::process::exit(1);
        }
    }
    game
}

fn server(i: u8) -> String {
    if i == NONE {
        "nobody".into()
    } else {
        char::from(b'A' + i).to_string()
    }
}

fn bookings(ids: &[u8]) -> String {
    let parts: Vec<String> = ids.iter().map(|id| format!("#{id}")).collect();
    parts.join(" and ")
}

fn what(r: &Record) -> String {
    let actor = server(r.actor);
    let Some(m) = r.msg else {
        return match r.effect {
            Effect::TimedOut => format!(
                "{actor} times out, goes to round {}, votes for itself, and asks for votes",
                r.after.0
            ),
            Effect::Restarted => {
                format!("{actor} restarts and is a follower in round {}", r.after.0)
            }
            Effect::Booked { id, confirmed } => format!(
                "{actor} takes booking #{id}{}",
                if confirmed.len > 0 {
                    format!(" and confirms {}", bookings(confirmed.as_slice()))
                } else {
                    String::new()
                }
            ),
            _ => String::new(),
        };
    };
    let kind = match m.kind {
        Kind::Request { len, last } => {
            format!("the request for a vote (list of {len}, last round {last})")
        }
        Kind::Vote => "the vote".into(),
        Kind::List(l) => format!("the list {}", bookings(l.as_slice())),
        Kind::Receipt(c) => format!("the receipt for {c}"),
    };
    let moved = if r.after.0 > r.before.0 {
        format!(" goes to round {} and ", r.after.0)
    } else {
        " ".into()
    };
    let result = match r.effect {
        Effect::Granted => "grants the vote".to_string(),
        Effect::RefusedVoted { voted } => format!("refuses, it voted for {}", server(voted)),
        Effect::RefusedBehind => "refuses, the list is behind".into(),
        Effect::Earlier => "ignores it, earlier round".into(),
        Effect::Counted { have, need } => format!("counts it ({have} of {need})"),
        Effect::Leads => "now leads".into(),
        Effect::Took { added, dropped } => format!("takes {added}, drops {dropped}"),
        Effect::Confirmed { ids } => format!("confirms {}", bookings(ids.as_slice())),
        Effect::Noted { count } => format!("notes {count}"),
        Effect::NoNews | Effect::Restarted | Effect::TimedOut | Effect::Booked { .. } => {
            "no news".into()
        }
    };
    format!(
        "{actor}{moved}gets {kind} from {} (round {}, sent at move {}): {result}",
        server(m.from),
        m.round,
        m.sent_at
    )
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["levels"] => println!("{}", levels_json(&levels())),
        ["play", ref rest @ ..] => println!("{}", game_json(&game(rest))),
        ["check", spec_text, limit, ref rest @ ..] => {
            let game = game(&[&[spec_text], rest].concat());
            let mut search = Search::new(&game, limit.parse().unwrap_or_else(|_| usage()));
            search.finish();
            println!("{}", search_json(&search));
            eprintln!("{} moves tried", search.edges());
        }
        ["way", ref rest @ ..] => {
            let mut game = game(rest);
            let mut search = Search::new(&game, usize::MAX);
            if search.finish() != Status::Found {
                println!("none: {} states", search.tried());
                return;
            }
            let way = search.way().to_vec();
            for (n, mv) in way.iter().enumerate() {
                game.play(*mv);
                println!(
                    "{:>2}. {:<18} {}",
                    n + 1,
                    format!("{mv:?}"),
                    what(&game.records[game.records.len() - 1])
                );
            }
            println!(
                "{} moves, {} states, failure {:?}",
                way.len(),
                search.tried(),
                game.state.failure
            );
            println!("{way:?}");
        }
        _ => usage(),
    }
}
