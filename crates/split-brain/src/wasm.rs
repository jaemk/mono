//! What the page calls. Bytes go in through the buffer that `input` returns and out through the
//! one that `text` points to, as JSON, right after a call that returns its length.

use std::cell::RefCell;

use crate::check::Search;
use crate::game::{Game, Move};
use crate::levels::levels;
use crate::rules::Setup;
use crate::view::{game_json, levels_json, search_json};

#[derive(Default)]
struct Site {
    input: Vec<u8>,
    out: String,
    game: Option<Game>,
    search: Option<Search>,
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

fn start(s: &mut Site, setup: Setup) -> usize {
    let game = Game::new(setup);
    let json = game_json(&game);
    s.game = Some(game);
    s.search = None;
    say(s, json)
}

/// The levels with their rules and setups, and the way of each, as JSON.
#[unsafe(no_mangle)]
pub extern "C" fn levels_list() -> usize {
    with(|s| say(s, levels_json(&levels())))
}

/// A game on level `n`, counting from 1. Nothing, and 0, when there is no such level.
#[unsafe(no_mangle)]
pub extern "C" fn game_level(n: u32) -> usize {
    with(|s| {
        match (n as usize)
            .checked_sub(1)
            .and_then(|i| levels().into_iter().nth(i))
        {
            Some(level) => start(s, level.setup),
            None => 0,
        }
    })
}

/// A game on the setup in the input, as `Setup::parse` reads it. 0 when it is not one.
#[unsafe(no_mangle)]
pub extern "C" fn game_new() -> usize {
    with(|s| match Setup::parse(&s.input) {
        Some(setup) => start(s, setup),
        None => 0,
    })
}

fn act(f: impl FnOnce(&mut Game) -> bool) -> usize {
    with(|s| {
        let Some(game) = s.game.as_mut() else {
            return 0;
        };
        if !f(game) {
            return 0;
        }
        s.search = None;
        let json = game_json(game);
        say(s, json)
    })
}

/// A move: 0 delivers message `arg`, 1 delivers a copy of it, 2 times out, 3 restarts, and 4 books
/// at server `arg`. 0 when the move can't be made.
#[unsafe(no_mangle)]
pub extern "C" fn game_move(kind: u32, arg: u32) -> usize {
    let name = ["deliver", "copy", "timeout", "restart", "book"].get(kind as usize);
    let mv = name.and_then(|name| Move::from_parts(name, u16::try_from(arg).ok()?));
    act(|g| mv.is_some_and(|mv| g.play(mv)))
}

/// Takes back every move after the first `n`.
#[unsafe(no_mangle)]
pub extern "C" fn game_back(n: u32) -> usize {
    act(|g| {
        g.back(n as usize);
        true
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn game_state() -> usize {
    with(|s| {
        let Some(game) = s.game.as_ref() else {
            return 0;
        };
        let json = game_json(game);
        say(s, json)
    })
}

/// Starts a search for the shortest way to a failure from the game's state, which tries up to
/// `limit` states. False when there is no game.
#[unsafe(no_mangle)]
pub extern "C" fn check_new(limit: u32) -> bool {
    with(|s| {
        let Some(game) = s.game.as_ref() else {
            return false;
        };
        s.search = Some(Search::new(game, limit as usize));
        true
    })
}

/// Tries this many more states, and says how far the search is. 0 when there is none.
#[unsafe(no_mangle)]
pub extern "C" fn check_run(states: u32) -> usize {
    with(|s| {
        let Some(search) = s.search.as_mut() else {
            return 0;
        };
        search.run(states as usize);
        let json = search_json(search);
        say(s, json)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn version() -> u32 {
    1
}
