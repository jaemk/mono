//! Finding places for text (PLACE-3 to PLACE-6).
//!
//! The text is read in every way it can be (a name; a name and a state; a state; an unfinished
//! state), and each reading finds places in the store. A place found by several keeps its best
//! score. The score of a place is one rule:
//!
//! ```text
//! score = how the name matches + log10(population + 1) + a penalty of the reading
//! ```
//!
//! where how it matches is `EXACT` for the whole name, `START` for the start of it, and `LATER_WORD`
//! for the start of a later word. The answer is in order of score, then name, state, and county.
//! Misspellings come after the places that have exactly the name, and are mixed with the starts of
//! names by score (see `scan_fuzzy` and `compose`).

use crate::distance;
use crate::shared::states::{COUNTRIES, STATES};
use crate::shared::text;
use crate::state_keys::STATE_KEYS;
use crate::store::Store;
use crate::Place;
use fst::{IntoStreamer, Streamer};
use std::cmp::Ordering;

/// The name is the text.
pub const EXACT: f64 = 3.0;
/// More for the name when a comma ends it: more than the people of any place can make up.
pub const COMMA_EXACT: f64 = 10.0;
/// The name starts with the text.
pub const START: f64 = 0.0;
/// A later word of the name starts with the text (`Vegas`).
pub const LATER_WORD: f64 = -0.7;
/// A state that is only started (`Newport, R`). More than the people of any place and the best
/// match can make up, so that a place in the state that is written out always comes first.
pub const UNFINISHED_STATE: f64 = -11.0;
/// For each edit of a misspelled name.
pub const PER_EDIT: f64 = -1.5;
/// Misspellings are looked for when no place with this many people matched.
pub const BIG: u32 = 1000;
/// Letters of the text that count.
pub const LONGEST: usize = 100;
/// The most places that are given, whatever is asked for.
pub const MOST: usize = 1000;
/// The most ways that one text is read in. A text has a few; this is for the odd one.
pub const READINGS: usize = 32;
/// Misspellings of fewer letters than this are compared as whole names only.
pub const STARTS_FROM: usize = 6;

/// The most entries of lists (and keys) that one search looks at, over all its readings and the
/// second run without the kinds of place. A little above what the largest reading of one letter
/// looks at; a test keeps it so when the data changes.
pub const BUDGET: usize = 50_000;

const NO_ZIP: u32 = u32::MAX;

/// What a search has looked at so far. It is checked before a reading is begun, never in the middle
/// of one, so a reading is always whole.
#[derive(Default)]
struct Budget {
    looked: usize,
}

impl Budget {
    fn spent(&self) -> bool {
        self.looked >= BUDGET
    }
}

#[derive(Clone, Copy, Debug)]
struct Cand {
    score: f64,
    place: u32,
    /// The name is the text.
    exact: bool,
    fuzzy: bool,
    /// The position in the ZIP codes of the code that was searched for.
    zip: u32,
}

/// The best candidates found so far, kept to a few more than are asked for, as a place can be found
/// again by another of its names.
struct Pool {
    cands: Vec<Cand>,
    keep: usize,
    /// What a candidate has to score to be of use, once there are `keep` of them.
    floor: f64,
    /// A place with `BIG` people matched.
    big: bool,
}

impl Pool {
    fn new(keep: usize) -> Pool {
        Pool {
            cands: Vec::new(),
            keep,
            floor: f64::NEG_INFINITY,
            big: false,
        }
    }

    fn offer(&mut self, store: &Store, cand: Cand) {
        if cand.score < self.floor {
            return;
        }
        self.cands.push(cand);
        if self.cands.len() >= self.keep * 2 {
            self.trim(store);
        }
    }

    /// One candidate for each place, the best `keep` of them, in order.
    fn trim(&mut self, store: &Store) {
        self.cands.sort_unstable_by(|a, b| {
            a.place
                .cmp(&b.place)
                .then(b.score.total_cmp(&a.score))
                .then(a.zip.cmp(&b.zip))
        });
        self.cands.dedup_by_key(|c| c.place);
        self.cands.sort_unstable_by(|a, b| store.order(a, b));
        self.cands.truncate(self.keep);
        if self.cands.len() == self.keep {
            self.floor = self.cands[self.keep - 1].score;
        }
    }

    fn finish(mut self, store: &Store) -> Vec<Cand> {
        self.trim(store);
        self.cands
    }
}

fn log_population(population: u32) -> f64 {
    (f64::from(population) + 1.0).log10()
}

/// How a name is matched.
#[derive(Clone, Copy, Debug, PartialEq)]
enum How {
    /// The name, the start of it, or a later word.
    Any,
    /// Only a place with this name, not one that starts with it.
    ExactOnly,
    /// A comma ends the name: places with exactly this name come before the others.
    EndsAtComma,
}

/// One way to read the text.
#[derive(Debug, PartialEq)]
struct Reading {
    /// Normalized. Empty with states is the states alone.
    name: String,
    /// Only places in these states, or anywhere.
    states: Option<Vec<u8>>,
    penalty: f64,
    how: How,
    /// Readings of a tier are only tried when those of the tiers before found nothing.
    tier: u8,
}

#[derive(Default)]
struct Plan {
    readings: Vec<Reading>,
    /// Names that states were split off from, to look for misspellings of in those states, with
    /// the penalty of the states (`UNFINISHED_STATE` for those that are only started).
    with_state: Vec<(String, Vec<u8>, f64)>,
    /// The whole text as a name, to look for misspellings of anywhere.
    whole: Vec<String>,
}

fn add_states(have: &mut Vec<u8>, more: &[u8]) {
    for s in more {
        if !have.contains(s) {
            have.push(*s);
        }
    }
}

impl Plan {
    /// Adds a reading, or the states of it to one that is the same but for them.
    fn read(&mut self, name: &str, states: Option<&[u8]>, penalty: f64, how: How, tier: u8) {
        if let Some(r) = self.readings.iter_mut().find(|r| {
            r.name == name
                && r.penalty == penalty
                && r.how == how
                && r.tier == tier
                && r.states.is_some() == states.is_some()
        }) {
            if let (Some(have), Some(more)) = (&mut r.states, states) {
                add_states(have, more);
            }
            return;
        }
        if self.readings.len() < READINGS {
            self.readings.push(Reading {
                name: name.to_string(),
                states: states.map(<[u8]>::to_vec),
                penalty,
                how,
                tier,
            });
        }
    }

    /// A name and the states that are written after it.
    fn split(&mut self, name: &str, states: &[u8], how: How) {
        self.read(name, Some(states), 0.0, how, 0);
        self.look_for_misspellings_in(name, states, 0.0);
    }

    fn look_for_misspellings_in(&mut self, name: &str, states: &[u8], penalty: f64) {
        if name.is_empty() {
            return;
        }
        if let Some((_, have, _)) = self
            .with_state
            .iter_mut()
            .find(|(n, _, p)| n == name && *p == penalty)
        {
            add_states(have, states);
        } else if self.with_state.len() < READINGS {
            self.with_state
                .push((name.to_string(), states.to_vec(), penalty));
        }
    }
}

// Reading the text

fn is_separator(c: char) -> bool {
    c == ',' || c.is_whitespace() || matches!(c, '(' | ')' | '[' | ']' | ';')
}

/// Where the words of the text are: it is split at spaces, commas, and brackets.
fn spans(text: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut start = None;
    for (i, c) in text.char_indices() {
        if is_separator(c) {
            if let Some(s) = start.take() {
                out.push((s, i));
            }
        } else if start.is_none() {
            start = Some(i);
        }
    }
    if let Some(s) = start {
        out.push((s, text.len()));
    }
    out
}

/// The ZIP code of a word: five digits, and what is written of the four after a dash.
fn zip_word(word: &str) -> Option<&str> {
    let word = word.trim_end_matches('.');
    let bytes = word.as_bytes();
    let digits = |s: &[u8]| s.iter().all(u8::is_ascii_digit);
    match bytes.len() {
        5 if digits(bytes) => Some(word),
        6..=10 if digits(&bytes[..5]) && bytes[5] == b'-' && digits(&bytes[6..]) => {
            Some(&word[..5])
        }
        _ => None,
    }
}

/// What the text says of a ZIP code.
enum Zip<'a> {
    None,
    /// A whole code, and what comes before it.
    Code(&'a str, &'a str),
    /// The first three or four digits.
    Start(&'a str),
    /// What comes before the first digits of a code that is not finished: they are left out.
    Unfinished(&'a str),
}

fn read_zip(text: &str) -> Zip<'_> {
    let text = text.trim_matches(is_separator);
    if (3..=4).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit()) {
        return Zip::Start(text);
    }
    let words = spans(text);
    let word = |i: usize| &text[words[i].0..words[i].1];
    let mut end = words.len();
    if end == 0 {
        return Zip::None;
    }
    // a state after the code (`02813 RI`)
    if zip_word(word(end - 1)).is_none() {
        for k in 1..=3usize.min(end - 1) {
            if zip_word(word(end - 1 - k)).is_some()
                && !exact_states(&text[words[end - k].0..words[end - 1].1]).is_empty()
            {
                end -= k;
                break;
            }
        }
    }
    let before = |i: usize| text[..words[i].0].trim_end_matches(is_separator);
    if let Some(code) = zip_word(word(end - 1)) {
        return Zip::Code(code, before(end - 1));
    }
    let last = word(end - 1);
    if end > 1
        && (1..=4).contains(&last.len())
        && last.bytes().all(|b| b.is_ascii_digit())
        && ends_in_state(before(end - 1))
    {
        return Zip::Unfinished(before(end - 1));
    }
    Zip::None
}

/// The ways that the text of a state is normalized: as it is typed, and with single letters joined
/// (`N. J.` is `nj`).
fn state_texts(raw: &str) -> Vec<String> {
    let mut all = text::typed(raw);
    let letters: Vec<&str> = raw
        .split(|c: char| c.is_whitespace() || c == '.')
        .filter(|w| !w.is_empty())
        .collect();
    if letters.len() > 1 && letters.iter().all(|w| w.chars().count() == 1) {
        all.push(text::normalized(&letters.concat()));
    }
    all
}

fn states_exact(text: &str) -> Vec<u8> {
    let mut found: Vec<u8> = Vec::new();
    for (key, state) in STATE_KEYS {
        if !text.is_empty() && *key == text && !found.contains(state) {
            found.push(*state);
        }
    }
    found
}

fn states_prefix(text: &str, not: &[u8]) -> Vec<u8> {
    let mut found: Vec<u8> = Vec::new();
    for (key, state) in STATE_KEYS {
        let longer = key.len() > text.len() && key.starts_with(text);
        if !text.is_empty() && longer && !found.contains(state) && !not.contains(state) {
            found.push(*state);
        }
    }
    found
}

/// The states that `raw` is the whole name or code of.
fn exact_states(raw: &str) -> Vec<u8> {
    let mut found = Vec::new();
    for variant in state_texts(raw) {
        add_states(&mut found, &states_exact(&variant));
    }
    found
}

/// The states that `raw` is the start of, but not those that it is the name of.
fn prefix_states(raw: &str, not: &[u8]) -> Vec<u8> {
    let mut found = Vec::new();
    for variant in state_texts(raw) {
        add_states(&mut found, &states_prefix(&variant, not));
    }
    found
}

/// The text ends in the name or code of a state.
fn ends_in_state(text: &str) -> bool {
    let words = spans(text);
    (1..=3usize.min(words.len())).any(|k| {
        let from = words[words.len() - k].0;
        !exact_states(&text[from..words[words.len() - 1].1]).is_empty()
    })
}

/// The text ends in a state or a ZIP code, where a country can follow.
fn ends_in_state_or_zip(text: &str) -> bool {
    let words = spans(text);
    words
        .last()
        .is_some_and(|&(from, to)| zip_word(&text[from..to]).is_some())
        || ends_in_state(text)
}

/// Whether a normalized text is a country, or the start of one.
fn is_country_or_start(normalized: &str) -> bool {
    !normalized.is_empty() && COUNTRIES.iter().any(|c| c.starts_with(normalized))
}

/// The text before a country that ends it, when what is before that is no state or ZIP code
/// (`Boston, USA`; with a state it is `without_tail`'s).
fn country_head(text: &str) -> Option<&str> {
    let words = spans(text);
    (1..=4usize.min(words.len().saturating_sub(1)))
        .rev()
        .find_map(|k| {
            let from = words[words.len() - k].0;
            let is_country = text::typed(&text[from..])
                .iter()
                .any(|t| COUNTRIES.contains(&t.as_str()));
            let head = text[..from].trim_end_matches(is_separator);
            (is_country && !head.is_empty() && !ends_in_state_or_zip(head)).then_some(head)
        })
}

/// The text without what is left of the end of a line that a state (or a ZIP code) can be followed
/// by: the country, finished or not (`Newport, RI, U`), and a comma.
fn without_tail(text: &str) -> &str {
    let words = spans(text);
    for k in (1..=4usize.min(words.len())).rev() {
        let from = words[words.len() - k].0;
        if text::typed(&text[from..])
            .iter()
            .any(|t| is_country_or_start(t))
        {
            let head = text[..from].trim_end_matches(is_separator);
            if !head.is_empty() && ends_in_state_or_zip(head) {
                return head;
            }
        }
    }
    let head = text.trim_end_matches(is_separator);
    if head.len() < text.len() && ends_in_state_or_zip(head) {
        return head;
    }
    text
}

/// The text without the names of a kind of place that is left out when there is none (`Township`,
/// `City of`), if it has any.
fn without_kinds(text: &str) -> Option<String> {
    const KINDS: [&str; 5] = ["township", "twp", "borough", "boro", "municipality"];
    const BEFORE_OF: [&str; 3] = ["city", "town", "village"];
    let words: Vec<&str> = text.split_whitespace().collect();
    let normal: Vec<String> = words
        .iter()
        .map(|w| text::normalized(w.trim_end_matches(',')))
        .collect();
    let mut kept: Vec<String> = Vec::new();
    let mut dropped = false;
    let mut skip_of = false;
    for (i, raw) in words.iter().enumerate() {
        let word = normal[i].as_str();
        let next = normal.get(i + 1).map(String::as_str);
        if skip_of && word == "of" {
            skip_of = false;
            continue;
        }
        skip_of = false;
        let drop = KINDS.contains(&word)
            || (BEFORE_OF.contains(&word) && next == Some("of"))
            || (word == "charter" && next == Some("township"));
        if !drop {
            kept.push((*raw).to_string());
            continue;
        }
        dropped = true;
        skip_of = next == Some("of");
        if raw.ends_with(',') {
            if let Some(last) = kept.last_mut() {
                last.push(',');
            }
        }
    }
    let result = kept.join(" ");
    (dropped && !result.trim_matches(',').is_empty()).then_some(result)
}

/// The candidates of places that `found` has not, as a place with two names can be both.
fn not_found_yet(mut cands: Vec<Cand>, found: &[Cand]) -> Vec<Cand> {
    cands.retain(|c| !found.iter().any(|f| f.place == c.place));
    cands
}

/// Words in a normalized text.
fn words(text: &[u8]) -> usize {
    1 + text.iter().filter(|&&b| b == b' ').count()
}

/// Whether a place is in one of the ranges of places, if there are any.
fn in_ranges(ranges: Option<&[(u32, u32)]>, place: u32) -> bool {
    ranges.is_none_or(|rs| rs.iter().any(|&(from, to)| place >= from && place < to))
}

impl Store {
    /// Candidates in the order of the answer: score, then name, then place (the number of a place
    /// is in the order of its state and county, which `build.rs` makes sure of).
    fn order(&self, a: &Cand, b: &Cand) -> Ordering {
        b.score
            .total_cmp(&a.score)
            .then_with(|| self.key_of(a.place).cmp(&self.key_of(b.place)))
            .then(a.place.cmp(&b.place))
            .then(a.zip.cmp(&b.zip))
    }

    /// Up to `most` places for `text`.
    pub fn search(&self, text: &str, most: usize) -> Vec<Place> {
        self.search_within(text, most, &mut Budget::default())
    }

    /// `search`, with the budget that it spends given.
    fn search_within(&self, text: &str, most: usize, budget: &mut Budget) -> Vec<Place> {
        let most = most.min(MOST);
        if most == 0 {
            return Vec::new();
        }
        let text: String = text.chars().take(LONGEST).collect();
        let mut text = without_tail(text.trim());
        match read_zip(text) {
            Zip::Start(start) => return self.zip_start(start, most),
            Zip::Code(code, before) => {
                if let Some(place) = self.zip_place_of(code) {
                    return vec![place];
                }
                if before.is_empty() {
                    return Vec::new();
                }
                text = before;
            }
            Zip::Unfinished(before) => text = before,
            Zip::None => {}
        }
        self.search_name(text, most, true, budget)
    }

    fn search_name(&self, text: &str, most: usize, kinds: bool, budget: &mut Budget) -> Vec<Place> {
        let plan = self.plan(text);
        // a pool has one candidate for each place, so `most` places are enough; the places that
        // are found are taken from the misspellings, so those need as many more
        let mut pool = Pool::new(most);
        let last_tier = plan.readings.iter().map(|r| r.tier).max().unwrap_or(0);
        'tiers: for tier in 0..=last_tier {
            for reading in plan.readings.iter().filter(|r| r.tier == tier) {
                if budget.spent() {
                    break 'tiers;
                }
                self.read_into(&mut pool, reading, budget);
            }
            if !pool.cands.is_empty() {
                break;
            }
        }
        let big = pool.big;
        let regular = pool.finish(self);
        if regular.is_empty() && kinds && !budget.spent() {
            if let Some(shorter) = without_kinds(text) {
                let found = self.search_name(&shorter, most, false, budget);
                if !found.is_empty() {
                    return found;
                }
            }
        }

        let mut fuzzy = Vec::new();
        if !big {
            let mut pool = Pool::new(most * 2);
            for name in &plan.whole {
                if budget.spent() {
                    break;
                }
                self.scan_fuzzy(&mut pool, name, None, 0.0, budget);
            }
            for (name, states, penalty) in &plan.with_state {
                if budget.spent() {
                    break;
                }
                self.scan_fuzzy(&mut pool, name, Some(states), *penalty, budget);
            }
            fuzzy = not_found_yet(pool.finish(self), &regular);
        }
        self.compose(regular, fuzzy, most)
    }

    fn read_into(&self, pool: &mut Pool, reading: &Reading, budget: &mut Budget) {
        let q = reading.name.as_bytes();
        // no name is longer, or has more words, than the longest there is
        if q.len() > self.longest || words(q) > self.most_words {
            return;
        }
        let ranges: Option<Vec<(u32, u32)>> = reading
            .states
            .as_ref()
            .map(|states| states.iter().map(|&s| self.state_range(s)).collect());
        match (q.is_empty(), &reading.states) {
            (true, Some(states)) => {
                for &state in states {
                    self.scan_state(pool, state, reading.penalty, budget);
                }
            }
            (true, None) => {}
            (false, _) => {
                self.scan_names(
                    pool,
                    q,
                    ranges.as_deref(),
                    reading.penalty,
                    reading.how,
                    budget,
                );
            }
        }
    }

    /// The answer: the places with exactly the name come first, as many as leave room for the
    /// misspellings (up to half of the answer). Then the rest of the places and the misspellings
    /// follow by score.
    fn compose(&self, regular: Vec<Cand>, fuzzy: Vec<Cand>, most: usize) -> Vec<Place> {
        let found: Vec<Cand> = if fuzzy.is_empty() {
            regular.into_iter().take(most).collect()
        } else {
            let room = fuzzy.len().min(most / 2);
            let mut head: Vec<Cand> = Vec::new();
            let mut rest: Vec<Cand> = Vec::new();
            for c in regular {
                if c.exact && head.len() < most - room {
                    head.push(c);
                } else {
                    rest.push(c);
                }
            }
            let tail = self.merge(rest, fuzzy);
            let slots = most - head.len();
            let mut take = vec![false; tail.len()];
            let mut taken = 0;
            for (i, c) in tail.iter().enumerate() {
                if c.fuzzy && taken < room {
                    take[i] = true;
                    taken += 1;
                }
            }
            for flag in take.iter_mut() {
                if taken >= slots {
                    break;
                }
                if !*flag {
                    *flag = true;
                    taken += 1;
                }
            }
            head.extend(
                tail.into_iter()
                    .zip(take)
                    .filter(|(_, t)| *t)
                    .map(|(c, _)| c),
            );
            head
        };
        found.iter().map(|c| self.candidate_place(c)).collect()
    }

    /// Two lists that are in order, in one.
    fn merge(&self, a: Vec<Cand>, b: Vec<Cand>) -> Vec<Cand> {
        let mut out = Vec::with_capacity(a.len() + b.len());
        let (mut a, mut b) = (a.into_iter().peekable(), b.into_iter().peekable());
        loop {
            let from_a = match (a.peek(), b.peek()) {
                (Some(x), Some(y)) => self.order(x, y) != Ordering::Greater,
                (Some(_), None) => true,
                (None, Some(_)) => false,
                (None, None) => break,
            };
            out.extend(if from_a { a.next() } else { b.next() });
        }
        out
    }

    fn candidate_place(&self, cand: &Cand) -> Place {
        if cand.zip == NO_ZIP {
            return self.place(cand.place, None);
        }
        let (_, lat, long) = self.zip_place(cand.zip);
        let code = format!("{:05}", self.zip_code(cand.zip));
        self.place(
            cand.place,
            Some((code, lat, long, self.zip_county(cand.zip))),
        )
    }

    /// A place, with a ZIP code, where it is, and its county, if that was searched for.
    pub fn place(&self, place: u32, zip: Option<(String, f64, f64, &'static str)>) -> Place {
        let county = zip.as_ref().map_or_else(|| self.county_of(place), |z| z.3);
        Place {
            name: self.name(place),
            state: STATES
                .get(usize::from(self.state_of(place)))
                .map_or("", |s| s.0),
            county: (!county.is_empty()).then_some(county),
            lat: zip.as_ref().map_or_else(|| self.lat(place), |z| z.1),
            long: zip.as_ref().map_or_else(|| self.long(place), |z| z.2),
            population: self.population(place),
            zip: zip.map(|z| z.0),
        }
    }

    // Reading the text

    fn plan(&self, text: &str) -> Plan {
        let Some(head) = country_head(text) else {
            return self.plan_text(text);
        };
        // a town and the country, with no state: the whole text is a name first (`Little
        // America`), and when that finds nothing the town is looked for, misspelled too
        let mut plan = Plan::default();
        for name in text::typed(text) {
            plan.read(&name, None, 0.0, How::Any, 0);
        }
        let town = self.plan_text(head);
        for r in &town.readings {
            let tier = r.tier.saturating_add(1);
            plan.read(&r.name, r.states.as_deref(), r.penalty, r.how, tier);
        }
        plan.with_state = town.with_state;
        plan.whole = town.whole;
        plan
    }

    fn plan_text(&self, text: &str) -> Plan {
        let mut plan = Plan::default();
        let parts: Vec<&str> = text.split(',').map(str::trim).collect();
        if parts.len() < 2 {
            self.plan_words(&mut plan, parts[0]);
            return plan;
        }

        // `MT` is a state before it is `Mount`
        let last = parts[parts.len() - 1];
        let exact = exact_states(last);
        let prefix = prefix_states(last, &exact);
        let before = &parts[..parts.len() - 1];
        let names = text::typed(&before.join(" "));
        if exact.is_empty() && prefix.is_empty() {
            // what follows a comma and is no state is part of the name
            for name in text::typed(&parts.join(",")) {
                plan.read(&name, None, 0.0, How::Any, 0);
            }
            // and it is not looked for misspelled: that is for text without a comma
            return plan;
        }
        for name in &names {
            if !exact.is_empty() {
                plan.split(name, &exact, How::EndsAtComma);
            }
            if !prefix.is_empty() && !name.is_empty() {
                // (an exact name here has the bonus of the comma too: it is taken off again, so
                // that a state that is written out still comes first)
                plan.read(
                    name,
                    Some(&prefix),
                    UNFINISHED_STATE - COMMA_EXACT,
                    How::EndsAtComma,
                    0,
                );
                plan.look_for_misspellings_in(name, &prefix, UNFINISHED_STATE);
            }
        }
        if exact.is_empty() {
            // only a state that is started: the whole text could still be a name, but is
            // tried only when the started states give nothing
            for name in text::typed(&parts.join(",")) {
                plan.read(&name, None, 0.0, How::Any, 1);
            }
            return plan;
        }
        // When nothing is found in the state, each part before it, from the first to the last (an
        // address). Only the last is looked for misspelled.
        if before.len() > 1 {
            for (i, part) in before.iter().enumerate() {
                for name in text::typed(part).iter().filter(|n| !n.is_empty()) {
                    let tier = 1u8.saturating_add(i.min(100) as u8);
                    plan.read(name, Some(&exact), 0.0, How::EndsAtComma, tier);
                    if i + 1 == before.len() {
                        plan.look_for_misspellings_in(name, &exact, 0.0);
                    }
                }
            }
        }
        plan
    }

    /// Text with no comma: all of it a name, and with its last words as a state.
    fn plan_words(&self, plan: &mut Plan, text: &str) {
        let words: Vec<&str> = text.split_whitespace().collect();
        if words.is_empty() {
            return;
        }
        for name in text::typed(text) {
            plan.read(&name, None, 0.0, How::Any, 0);
            if !plan.whole.contains(&name) {
                plan.whole.push(name);
            }
        }
        // a state on its own is not split (`West Virginia` is not a place in Virginia)
        let whole_is_state = !exact_states(text).is_empty();
        for k in 1..=words.len().min(4) {
            let (head, tail) = words.split_at(words.len() - k);
            if !head.is_empty() && whole_is_state {
                continue;
            }
            let tail = tail.join(" ");
            let exact = exact_states(&tail);
            let prefix = if head.is_empty() {
                Vec::new()
            } else {
                prefix_states(&tail, &exact)
            };
            if exact.is_empty() && prefix.is_empty() {
                continue;
            }
            let names = if head.is_empty() {
                vec![String::new()]
            } else {
                text::typed(&head.join(" "))
            };
            for name in &names {
                if !exact.is_empty() {
                    plan.split(name, &exact, How::Any);
                }
                if !prefix.is_empty() {
                    plan.read(name, Some(&prefix), UNFINISHED_STATE, How::ExactOnly, 0);
                }
            }
        }
    }

    // Finding places

    /// Places with names that are, start with, or have a word that starts with `q`, in the places
    /// of `ranges` if there are any.
    fn scan_names(
        &self,
        pool: &mut Pool,
        q: &[u8],
        ranges: Option<&[(u32, u32)]>,
        penalty: f64,
        how: How,
        budget: &mut Budget,
    ) {
        if how == How::ExactOnly {
            if let Some(offset) = self.keys.get(q) {
                self.offer_list(pool, offset, q.len(), q, ranges, penalty, how, budget);
            }
            return;
        }
        let mut stream = self.keys.range().ge(q).into_stream();
        while let Some((key, offset)) = stream.next() {
            if !key.starts_with(q) {
                break;
            }
            budget.looked += 1;
            self.offer_list(pool, offset, key.len(), q, ranges, penalty, how, budget);
        }
    }

    /// Offers the places of a key that starts with the text, as a name or as a later word.
    #[allow(clippy::too_many_arguments)]
    fn offer_list(
        &self,
        pool: &mut Pool,
        offset: u64,
        key_len: usize,
        q: &[u8],
        ranges: Option<&[(u32, u32)]>,
        penalty: f64,
        how: How,
        budget: &mut Budget,
    ) {
        let q_len = q.len();
        for (place, word) in self.list(offset) {
            budget.looked += 1;
            if !in_ranges(ranges, place) {
                continue;
            }
            let exact = !word && key_len == q_len;
            if how == How::ExactOnly && !exact {
                continue;
            }
            let population = self.population(place);
            // a large place is a reason to leave the misspellings out, but not one whose later word
            // only starts with the text (`Settle` is not White Settlement), nor one that has the
            // text as a word of another name only (`Washingtn` is an alias of Port Washington)
            if !pool.big && population >= BIG {
                pool.big = !word || (key_len == q_len && self.has_word(place, q));
            }
            let bonus = if exact {
                EXACT
                    + if how == How::EndsAtComma {
                        COMMA_EXACT
                    } else {
                        0.0
                    }
            } else if word {
                LATER_WORD
            } else {
                START
            } + penalty;
            pool.offer(
                self,
                Cand {
                    score: bonus + log_population(population),
                    place,
                    exact,
                    fuzzy: false,
                    zip: NO_ZIP,
                },
            );
        }
    }

    /// Whether the name of `place` has `q` as a word, or as its last words.
    fn has_word(&self, place: u32, q: &[u8]) -> bool {
        let name = format!(" {} ", text::normalized(&self.name(place)));
        let q = format!(" {} ", String::from_utf8_lossy(q));
        name.contains(&q)
    }

    /// The largest places of a state.
    fn scan_state(&self, pool: &mut Pool, state: u8, penalty: f64, budget: &mut Budget) {
        let (from, to) = self.state_range(state);
        let bonus = START + penalty;
        let mut populated = 0;
        self.each_population(from, to, |place, population| {
            populated += 1;
            budget.looked += 1;
            pool.big |= population >= BIG;
            pool.offer(
                self,
                Cand {
                    score: bonus + log_population(population),
                    place: place as u32,
                    exact: false,
                    fuzzy: false,
                    zip: NO_ZIP,
                },
            );
        });
        // so few have people that the rest are needed to fill the answer
        if populated < pool.keep {
            budget.looked += (to - from) as usize;
            for place in from..to {
                if self.population(place) == 0 {
                    pool.offer(
                        self,
                        Cand {
                            score: bonus,
                            place,
                            exact: false,
                            fuzzy: false,
                            zip: NO_ZIP,
                        },
                    );
                }
            }
        }
    }

    /// Names a few edits from `name` (PLACE-6): one edit for 4 to 7 letters, two for more. From
    /// `STARTS_FROM` letters the start of a name counts too. Each is scored by its people and the
    /// edits (`PER_EDIT`).
    fn scan_fuzzy(
        &self,
        pool: &mut Pool,
        name: &str,
        states: Option<&[u8]>,
        penalty: f64,
        budget: &mut Budget,
    ) {
        let letters: Vec<char> = name.chars().take(LONGEST).collect();
        let edits = match letters.len() {
            0..=3 => return,
            4..=7 => 1,
            _ => 2,
        };
        if letters.len() > self.longest + edits {
            return;
        }
        let ranges: Option<Vec<(u32, u32)>> =
            states.map(|ss| ss.iter().map(|&s| self.state_range(s)).collect());
        let starts = letters.len() >= STARTS_FROM;
        let visited = distance::near_starts(
            self.keys.as_fst(),
            &letters,
            edits,
            starts,
            |offset, away| {
                for (place, word) in self.list(offset) {
                    budget.looked += 1;
                    if word || !in_ranges(ranges.as_deref(), place) {
                        continue;
                    }
                    pool.offer(
                        self,
                        Cand {
                            score: log_population(self.population(place))
                                + PER_EDIT * away as f64
                                + penalty,
                            place,
                            exact: false,
                            fuzzy: true,
                            zip: NO_ZIP,
                        },
                    );
                }
            },
        );
        budget.looked += visited;
    }

    // ZIP codes

    fn zip_place_of(&self, code: &str) -> Option<Place> {
        let code: u32 = code.parse().ok()?;
        let position = self.zip_find(code)?;
        Some(self.candidate_place(&Cand {
            score: 0.0,
            place: self.zip_place(position).0,
            exact: true,
            fuzzy: false,
            zip: position,
        }))
    }

    /// The places of the ZIP codes that start with 3 or 4 digits, the largest first.
    fn zip_start(&self, start: &str, most: usize) -> Vec<Place> {
        let Ok(digits) = start.parse::<u32>() else {
            return Vec::new();
        };
        let width = 10u32.pow(5 - start.len() as u32);
        let (from, to) = (digits * width, (digits + 1) * width);
        let mut pool = Pool::new(most);
        for position in self.zip_search(from)..self.zip_search(to) {
            let place = self.zip_place(position).0;
            pool.offer(
                self,
                Cand {
                    score: log_population(self.population(place)),
                    place,
                    exact: false,
                    fuzzy: false,
                    zip: position,
                },
            );
        }
        pool.finish(self)
            .iter()
            .take(most)
            .map(|c| self.candidate_place(c))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        Store::open().expect("the data opens")
    }

    fn found(text: &str, most: usize) -> Vec<String> {
        store()
            .search(text, most)
            .iter()
            .map(ToString::to_string)
            .collect()
    }

    fn code_and_before(text: &str) -> Option<(&str, &str)> {
        match read_zip(text) {
            Zip::Code(code, before) => Some((code, before)),
            _ => None,
        }
    }

    #[test]
    fn test_a_place_found_by_name_is_not_added_as_a_misspelling() {
        let cand = |place: u32, fuzzy: bool| Cand {
            score: 0.0,
            place,
            exact: !fuzzy,
            fuzzy,
            zip: NO_ZIP,
        };
        let left = not_found_yet(
            vec![cand(1, true), cand(2, true), cand(3, true)],
            &[cand(2, false), cand(9, false)],
        );
        assert_eq!(left.iter().map(|c| c.place).collect::<Vec<_>>(), [1, 3]);
    }

    #[test]
    fn test_misspellings_keep_room_in_the_answer_and_names_come_first() {
        let store = store();
        let cand = |place: u32, score: f64, exact: bool, fuzzy: bool| Cand {
            score,
            place,
            exact,
            fuzzy,
            zip: NO_ZIP,
        };
        // two exact names, six starts that score more than the misspellings, four misspellings
        let mut regular = vec![cand(100, 9.0, true, false), cand(101, 8.9, true, false)];
        regular.extend((102..108).map(|p| cand(p, 8.0, false, false)));
        let fuzzy: Vec<Cand> = (200..204).map(|p| cand(p, 1.0, false, true)).collect();
        let ids = |found: Vec<Place>, from: u32, to: u32| {
            (from..to)
                .filter(|&p| found.contains(&store.place(p, None)))
                .count()
        };
        // half of the answer is kept for misspellings
        let found = store.compose(regular.clone(), fuzzy.clone(), 8);
        assert_eq!(found.len(), 8);
        assert_eq!(ids(found.clone(), 200, 204), 4);
        assert_eq!(ids(found.clone(), 100, 102), 2);
        assert_eq!(found[0], store.place(100, None));
        assert_eq!(found[1], store.place(101, None));
        let found = store.compose(regular.clone(), fuzzy.clone(), 4);
        assert_eq!(ids(found.clone(), 200, 204), 2);
        assert_eq!(ids(found, 100, 102), 2);
        // with no misspellings the places that were found fill it
        let found = store.compose(regular, Vec::new(), 8);
        assert_eq!(ids(found, 102, 108), 6);
    }

    // reading a ZIP code

    #[test]
    fn test_a_zip_code_is_read_with_what_follows_and_what_comes_before() {
        assert_eq!(code_and_before("02813"), Some(("02813", "")));
        assert_eq!(code_and_before("02813-1234"), Some(("02813", "")));
        assert_eq!(code_and_before("02813-"), Some(("02813", "")));
        assert_eq!(code_and_before("(02813)"), Some(("02813", "")));
        assert_eq!(code_and_before("02813,"), Some(("02813", "")));
        assert_eq!(code_and_before("02813 RI"), Some(("02813", "")));
        assert_eq!(code_and_before("02813 Rhode Island"), Some(("02813", "")));
        assert_eq!(
            code_and_before("Charlestown, RI 02813-1234"),
            Some(("02813", "Charlestown, RI"))
        );
        assert_eq!(
            code_and_before("350 5th Ave, New York, NY 10118"),
            Some(("10118", "350 5th Ave, New York, NY"))
        );
        assert_eq!(code_and_before("0281"), None);
        assert_eq!(code_and_before("Newport"), None);
        assert_eq!(code_and_before("028133"), None);
        assert_eq!(code_and_before("02813 xyz"), None);
    }

    #[test]
    fn test_the_start_of_a_zip_code_is_three_or_four_digits() {
        assert!(matches!(read_zip("028"), Zip::Start("028")));
        assert!(matches!(read_zip("0281"), Zip::Start("0281")));
        assert!(matches!(read_zip("02"), Zip::None));
        assert!(matches!(read_zip("Newport 028"), Zip::None));
    }

    #[test]
    fn test_digits_after_a_state_are_an_unfinished_code() {
        for text in [
            "Charlestown, RI 0",
            "Charlestown, RI 02",
            "Charlestown RI 0281",
        ] {
            assert!(
                matches!(read_zip(text), Zip::Unfinished(b) if b.starts_with("Charlestown")),
                "{text}"
            );
        }
        // no state, no code
        assert!(matches!(read_zip("Newport 02"), Zip::None));
        assert!(matches!(read_zip("Newport, 02"), Zip::None));
    }

    #[test]
    fn test_a_zip_code_is_found_whatever_is_written_around_it() {
        let want = found("02813", 8);
        assert_eq!(want, ["Charlestown, RI"]);
        for text in [
            "02813 USA",
            "02813,",
            "(02813)",
            "02813 RI",
            "Charlestown, RI 02813, USA",
            "Charlestown, RI, 02813-1234, United States",
            "02813 Rhode Island United States of America",
        ] {
            assert_eq!(found(text, 8), want, "{text}");
        }
        assert_eq!(
            found("350 5th Ave, New York, NY 10118, USA", 8),
            ["New York City, NY"]
        );
    }

    #[test]
    fn test_a_zip_code_has_the_position_and_county_of_the_code() {
        let place = &store().search("02813", 8)[0];
        assert_eq!(place.zip.as_deref(), Some("02813"));
        assert!((place.lat - 41.375).abs() < 0.05, "{}", place.lat);
        assert!((place.long + 71.7).abs() < 0.1, "{}", place.long);
        assert_eq!(place.county, Some("Washington County"));
        // a place in one county has a code in the next: the answer is where the code is
        let place = &store().search("19010", 8)[0];
        assert_eq!(place.name, "Bryn Mawr");
        assert_eq!(place.county, Some("Delaware County"));
        assert!(store()
            .search("Bryn Mawr, PA", 8)
            .iter()
            .any(|p| p.county == Some("Montgomery County")));
    }

    #[test]
    fn test_a_town_of_the_post_office_is_one_place_in_a_state() {
        for (text, name) in [
            ("Atlanta, GA", "Atlanta"),
            ("Orlando, FL", "Orlando"),
            ("Jacksonville, FL", "Jacksonville"),
            ("Kansas City, MO", "Kansas City"),
            ("Aurora, CO", "Aurora"),
            ("Roanoke, VA", "Roanoke"),
            ("Sedona, AZ", "Sedona"),
            ("Barrington, IL", "Barrington"),
        ] {
            let all = store().search(text, 20);
            let same = all.iter().filter(|p| p.name == name).count();
            assert_eq!(same, 1, "{text}: {all:?}");
        }
        // a town that only the codes name has the people that are given it, and all its codes
        let henrico = &store().search("Henrico, VA", 1)[0];
        assert!(henrico.population > 100_000, "{henrico:?}");
        assert_eq!(henrico.county, Some("Henrico County"));
        // (the other Henrico of the state is a hamlet far from all of its codes)
        let all = store().search("Henrico, VA", 20);
        assert!(all.iter().filter(|p| p.name == "Henrico").count() >= 2);
        assert_eq!(all.iter().filter(|p| p.population > 0).count(), 1);
        for text in ["Voorhees, NJ", "Whitehall, PA"] {
            assert!(store().search(text, 1)[0].population > 20_000, "{text}");
        }
    }

    #[test]
    fn test_a_zip_code_far_from_its_namesake_goes_to_the_one_of_the_towns_other_codes() {
        // the codes of Atlanta are one place, and the code keeps its own position
        let atlanta = store().search("Atlanta, GA", 1)[0].clone();
        assert!(atlanta.population > 400_000);
        for code in ["30301", "30309", "30345"] {
            let place = &store().search(code, 1)[0];
            assert_eq!(place.name, "Atlanta", "{code}");
            assert_eq!(place.population, atlanta.population, "{code}");
        }
    }

    #[test]
    fn test_a_township_that_moved_has_its_people_and_its_codes() {
        let jackson = store().search("08527", 1);
        assert_eq!(jackson[0].name, "Jackson");
        assert_eq!(jackson[0].county, Some("Ocean County"));
        assert_eq!(jackson[0].population, 58_000);
        let place = &store().search("Jackson, NJ", 1)[0];
        assert_eq!(
            (place.county, place.population),
            (Some("Ocean County"), 58_000)
        );
        assert!((place.lat - 40.098).abs() < 0.001 && (place.long + 74.358).abs() < 0.001);
        assert_eq!(found("45069", 1), ["West Chester, OH"]);
        assert_eq!(store().search("West Chester, OH", 1)[0].population, 62_000);
    }

    #[test]
    fn test_the_post_office_way_of_writing_a_town_is_found_as_a_name() {
        for (text, want) in [
            ("Rio Medina, TX", "Riomedina, TX"),
            ("La Place, LA", "Laplace, LA"),
            ("La Fayette, GA", "LaFayette, GA"),
            ("Du Bois, PA", "DuBois, PA"),
        ] {
            let all = found(text, 3);
            assert_eq!(all[0], want, "{text}: {all:?}");
        }
        // and while it is typed
        assert!(found("Rio Medi", 5).iter().any(|n| n == "Riomedina, TX"));
    }

    // the country and the kinds of place

    #[test]
    fn test_a_country_is_taken_off_after_a_state_or_a_code() {
        assert_eq!(without_tail("Newport, RI, USA"), "Newport, RI");
        assert_eq!(without_tail("Newport, RI, U"), "Newport, RI");
        assert_eq!(without_tail("Newport RI U"), "Newport RI");
        assert_eq!(without_tail("Newport, RI,"), "Newport, RI");
        assert_eq!(without_tail("Billings MT USA"), "Billings MT");
        assert_eq!(
            without_tail("Newport, Rhode Island, United States"),
            "Newport, Rhode Island"
        );
        assert_eq!(without_tail("02813 USA"), "02813");
        assert_eq!(without_tail("02813,"), "02813");
    }

    #[test]
    fn test_a_country_is_left_where_no_state_comes_before_it() {
        for text in [
            "United States",
            "Paris, France",
            "USA",
            "Newport, U",
            "Newport U",
        ] {
            assert_eq!(without_tail(text), text);
        }
    }

    #[test]
    fn test_a_state_with_a_country_is_not_read_as_a_mount() {
        assert_eq!(found("Billings MT USA", 1), ["Billings, MT"]);
        assert_eq!(found("Billings, MT, USA", 1), ["Billings, MT"]);
    }

    #[test]
    fn test_kinds_of_place_are_left_out() {
        assert_eq!(without_kinds("Edison Township").as_deref(), Some("Edison"));
        assert_eq!(
            without_kinds("Cherry Hill Township NJ").as_deref(),
            Some("Cherry Hill NJ")
        );
        assert_eq!(
            without_kinds("Cherry Hill Twp, NJ").as_deref(),
            Some("Cherry Hill, NJ")
        );
        assert_eq!(without_kinds("City of Boston").as_deref(), Some("Boston"));
        assert_eq!(
            without_kinds("Town of Foxborough, MA").as_deref(),
            Some("Foxborough, MA")
        );
        assert_eq!(
            without_kinds("Village of Oak Park IL").as_deref(),
            Some("Oak Park IL")
        );
        assert_eq!(
            without_kinds("Charter Township of Lyon").as_deref(),
            Some("Lyon")
        );
        assert_eq!(
            without_kinds("Lock Haven Borough PA").as_deref(),
            Some("Lock Haven PA")
        );
        assert_eq!(without_kinds("Newport"), None);
        assert_eq!(without_kinds("Township"), None);
        assert_eq!(without_kinds("City Island"), None);
    }

    #[test]
    fn test_a_kind_of_place_is_left_out_only_when_nothing_is_found() {
        assert_eq!(found("Cherry Hill Township NJ", 1), ["Cherry Hill, NJ"]);
        assert_eq!(found("Edison Township", 1)[0], "Edison, NJ");
        assert_eq!(found("City of Boston", 1), ["Boston, MA"]);
        // a name that has the word is found as it is
        assert_eq!(found("Clinton Township, MI", 1)[0], "Clinton Township, MI");
        assert_eq!(
            found("Oak Park Township, IL", 1)[0],
            "Oak Park Township, IL"
        );
    }

    // states

    #[test]
    fn test_a_state_that_is_written_out_comes_before_one_that_is_started() {
        for (text, want) in [
            ("Jackson, MI", "Jackson, MI"),
            ("Jackson, MS", "Jackson, MS"),
            ("Highland, PA", "Highland, PA"),
            ("Newport, RI", "Newport, RI"),
        ] {
            let all = found(text, 8);
            assert_eq!(all[0], want, "{text}: {all:?}");
        }
        // MI is a state, and not the start of Mississippi: the places in Michigan come first
        let all = store().search("Jackson, MI", 40);
        let last_mi = all.iter().rposition(|p| p.state == "MI").expect("some");
        assert!(all[..=last_mi].iter().all(|p| p.state == "MI"), "{all:?}");
    }

    #[test]
    fn test_without_a_comma_a_started_state_is_for_the_whole_name_only() {
        let all = found("Orange P", 50);
        assert!(all.iter().any(|n| n == "Orange, PA"), "{all:?}");
        assert!(!all.iter().any(|n| n == "Orangeville, PA"), "{all:?}");
        // with a comma, a name that is started is allowed
        let all = found("Orange, P", 50);
        assert!(all.iter().any(|n| n == "Orangeville, PA"), "{all:?}");
    }

    #[test]
    fn test_a_state_that_is_started_gives_the_places_of_all_the_states_that_start_so() {
        // eight states start with M, and each can have a Newport
        let all = store().search("Newport, M", 8);
        assert!(
            all.iter()
                .all(|p| p.name.starts_with("Newport") && p.state.starts_with('M')),
            "{all:?}"
        );
        let states: std::collections::HashSet<&str> = all.iter().map(|p| p.state).collect();
        assert!(states.len() > 2, "{all:?}");
        // the places with exactly the name come first
        let exact = all.iter().take_while(|p| p.name == "Newport").count();
        assert!(exact > 0 && all[exact..].iter().all(|p| p.name != "Newport"));
    }

    #[test]
    fn test_a_country_after_a_town_with_no_state_is_taken_off() {
        for (text, head) in [
            ("Boston, USA", "Boston"),
            ("Boston, US", "Boston"),
            ("Boston USA", "Boston"),
            ("Denver, United States", "Denver"),
            ("Springfield, United States of America", "Springfield"),
            ("Bostn, USA", "Bostn"),
        ] {
            assert_eq!(country_head(text), Some(head), "{text}");
        }
        // a state or a ZIP code before it is `without_tail`'s, an unfinished country, another
        // country, and a country on its own are not taken off
        for text in [
            "Boston, MA, USA",
            "Boston 02108 USA",
            "Newport, U",
            "Newport, Un",
            "Paris, France",
            "USA",
            "United States",
            "Boston",
        ] {
            assert_eq!(country_head(text), None, "{text}");
        }
    }

    #[test]
    fn test_a_town_and_a_country_find_the_town_unless_the_whole_is_a_name() {
        assert_eq!(found("Boston, USA", 1), ["Boston, MA"]);
        assert_eq!(found("Charlotte, US", 1), ["Charlotte, NC"]);
        assert_eq!(found("Denver, United States", 1), ["Denver, CO"]);
        assert_eq!(found("Bostn, USA", 1), ["Boston, MA"]);
        // `America` is part of the name
        assert_eq!(found("Little America", 1), ["Little America, WY"]);
        // the whole is tried first, the town after it
        let plan = store().plan("Boston, USA");
        assert!(plan
            .readings
            .iter()
            .any(|r| r.tier == 0 && r.name == "boston usa"));
        assert!(plan
            .readings
            .iter()
            .any(|r| r.tier == 1 && r.name == "boston"));
        // an unfinished country stays as it was: a state that is started
        assert_eq!(found("Newport, U", 1)[0], "Newport, UT");
    }

    #[test]
    fn test_a_state_on_its_own_is_not_split() {
        for (text, state) in [
            ("West Virginia", "WV"),
            ("North Dakota", "ND"),
            ("New Mexico", "NM"),
            ("New York", "NY"),
        ] {
            let all = store().search(text, 5);
            assert_eq!(all[0].state, state, "{text}");
        }
        // no place of the name `West` in the state `Virginia`
        let plan = store().plan("West Virginia");
        assert!(
            plan.readings.iter().all(|r| r.name != "west"),
            "{:?}",
            plan.readings
        );
        assert!(store()
            .search("West Virginia", 8)
            .iter()
            .all(|p| p.state == "WV"));
        assert!(store()
            .search("North Dakota", 8)
            .iter()
            .all(|p| p.state == "ND"));
    }

    #[test]
    fn test_the_traditional_abbreviations_of_states_are_states() {
        for (text, state) in [
            ("Orlando, Fla.", "FL"),
            ("Pittsburgh, Penna", "PA"),
            ("Charleston, W. Va.", "WV"),
            ("Santa Fe, N. Mex.", "NM"),
            ("Buffalo, N. Y.", "NY"),
            ("Newark, N. J.", "NJ"),
            ("Newport, R. I.", "RI"),
            ("Fargo, N Dakota", "ND"),
            ("Raleigh, N Carolina", "NC"),
            ("Denver, Colo.", "CO"),
            ("Phoenix Ariz", "AZ"),
        ] {
            let all = store().search(text, 3);
            assert!(!all.is_empty(), "{text}");
            assert_eq!(all[0].state, state, "{text}: {all:?}");
        }
    }

    #[test]
    fn test_every_older_abbreviation_of_a_state_is_that_state() {
        let table = [
            ("Ala.", "AL"),
            ("Alas.", "AK"),
            ("Amer. Samoa", "AS"),
            ("Ariz.", "AZ"),
            ("Ark.", "AR"),
            ("Calif.", "CA"),
            ("Cal.", "CA"),
            ("Colo.", "CO"),
            ("Col.", "CO"),
            ("Conn.", "CT"),
            ("Del.", "DE"),
            ("Fla.", "FL"),
            ("Ill.", "IL"),
            ("Ind.", "IN"),
            ("Kans.", "KS"),
            ("Kan.", "KS"),
            ("Mass.", "MA"),
            ("Mich.", "MI"),
            ("Minn.", "MN"),
            ("Miss.", "MS"),
            ("Northern Marianas", "MP"),
            ("N. Mariana Islands", "MP"),
            ("Mont.", "MT"),
            ("N. Car.", "NC"),
            ("N. Dak.", "ND"),
            ("Neb.", "NE"),
            ("Nebr.", "NE"),
            ("N. Mex.", "NM"),
            ("Nev.", "NV"),
            ("Okla.", "OK"),
            ("Okl.", "OK"),
            ("Ore.", "OR"),
            ("Oreg.", "OR"),
            ("Penn.", "PA"),
            ("Penna.", "PA"),
            ("S. Car.", "SC"),
            ("S. Dak.", "SD"),
            ("Tenn.", "TN"),
            ("Tex.", "TX"),
            ("Virgin Islands", "VI"),
            ("United States Virgin Islands", "VI"),
            ("US Virgin Islands", "VI"),
            ("USVI", "VI"),
            ("Wash.", "WA"),
            ("Wis.", "WI"),
            ("Wisc.", "WI"),
            ("W. Va.", "WV"),
            ("Wyo.", "WY"),
        ];
        // a new one has a row here
        assert_eq!(table.len(), crate::shared::states::OTHER_NAMES.len());
        for (text, code) in table {
            let state = crate::shared::states::position(code).expect("a state") as u8;
            assert_eq!(exact_states(text), [state], "{text}");
            // without the dot, as it is often typed, and as the state of a search
            let plain = text.replace('.', "");
            assert_eq!(exact_states(&plain), [state], "{plain}");
            let all = found(&format!(", {text}"), 1);
            assert_eq!(all.len(), 1, "{text}");
            assert!(all[0].ends_with(&format!(", {code}")), "{text}: {all:?}");
        }
    }

    #[test]
    fn test_a_text_that_ends_in_a_state_is_looked_for_whole_when_it_is_misspelled() {
        assert_eq!(found("Prot Washington", 3)[0], "Port Washington, NY");
        assert_eq!(found("Wst New York", 3)[0], "West New York, NJ");
    }

    // addresses

    #[test]
    fn test_the_parts_before_a_state_are_tried_when_the_whole_finds_nothing() {
        assert_eq!(found("350 5th Ave, New York, NY", 1), ["New York City, NY"]);
        assert_eq!(found("Brooklyn, New York, NY", 1), ["Brooklyn, NY"]);
        assert_eq!(found("Newport, Newport County, RI", 1), ["Newport, RI"]);
    }

    #[test]
    fn test_the_parts_of_an_address_are_tried_from_the_first_to_the_last() {
        let plan = store().plan("Brooklyn, New York, NY");
        let tiers: Vec<(&str, u8)> = plan
            .readings
            .iter()
            .map(|r| (r.name.as_str(), r.tier))
            .collect();
        assert!(tiers.contains(&("brooklyn", 1)), "{tiers:?}");
        assert!(tiers.contains(&("new york", 2)), "{tiers:?}");
        // only the last part is looked for misspelled
        assert!(plan.with_state.iter().any(|(n, _, _)| n == "new york"));
        assert!(!plan.with_state.iter().any(|(n, _, _)| n == "brooklyn"));
    }

    // the budget

    /// What the reading of the letter alone looks at.
    fn looked_at_by_letter(store: &Store, letter: char) -> usize {
        let reading = Reading {
            name: letter.to_string(),
            states: None,
            penalty: 0.0,
            how: How::Any,
            tier: 0,
        };
        let mut budget = Budget::default();
        store.read_into(&mut Pool::new(8), &reading, &mut budget);
        budget.looked
    }

    #[test]
    fn test_the_budget_is_a_little_above_the_largest_reading_of_one_letter() {
        let store = store();
        let largest = ('a'..='z')
            .chain('0'..='9')
            .map(|letter| looked_at_by_letter(&store, letter))
            .max()
            .expect("letters");
        assert!(BUDGET > largest, "{BUDGET} is not above {largest}");
        assert!(BUDGET <= largest * 5 / 4, "{BUDGET} is far above {largest}");
    }

    /// Texts that have many parts, many readings, one-letter parts, and misspellings to look for.
    fn worst_texts() -> Vec<String> {
        let repeat = |part: &str, n: usize, end: &str| format!("{}{end}", [part; 60][..n].join(""));
        vec![
            format!("twp {}", repeat("c,", 47, "AS")),
            format!("twp {}", repeat("c,", 30, "AS")),
            repeat("c,", 49, "AS"),
            repeat("s,", 49, "AS"),
            repeat("a,", 49, "AS"),
            repeat("c, ", 32, "MI"),
            repeat("s, ", 32, "MI"),
            repeat("c, ", 32, "USA"),
            format!("twp {}", repeat("c,", 30, "United States")),
            format!("twp {}", repeat("s,", 45, "AS")),
            format!("twp {}", repeat("m,", 45, "MI")),
            format!("twp {}", repeat("c ", 45, "NJ")),
            format!("twp {}", repeat("sa, ", 23, "NJ")),
            format!("Township, {}", repeat("Township, ", 8, "AS")),
            repeat("Sprngfeld, ", 9, "NY"),
            repeat("Sprngfeld ", 10, ""),
            repeat("c c ", 25, ""),
            repeat("mt ", 33, ""),
            repeat("ne, ", 25, "NJ"),
            "s, n".to_string(),
            "M CO".to_string(),
            "c, c".to_string(),
            "twp c".to_string(),
            "c".to_string(),
            "s".to_string(),
            "Saginaw Township Marley Mill North West Virginia".to_string(),
            "Saginaw Township oNrth, MI".to_string(),
            "Mrley Mill Grdens Etates Mobile Home Park, N".to_string(),
            "Marley Mill Mt N D".to_string(),
        ]
    }

    #[test]
    fn test_the_worst_texts_look_at_about_one_budget() {
        let store = store();
        let largest = ('a'..='z')
            .chain('0'..='9')
            .map(|letter| looked_at_by_letter(&store, letter))
            .max()
            .expect("letters");
        for text in worst_texts() {
            let mut budget = Budget::default();
            store.search_within(&text, 8, &mut budget);
            // a reading that is begun below the budget is finished, and nothing after it; the
            // misspellings add a walk or two
            assert!(
                budget.looked < BUDGET + largest + 20_000,
                "{text:?} looked at {}",
                budget.looked
            );
        }
    }

    // plans

    #[test]
    fn test_a_text_has_few_readings() {
        for text in [
            "Newport",
            "Newport, RI",
            "Newport RI",
            "New York New York",
            "N. J.",
            "Rhode Island",
            "Brooklyn, New York, NY 10118",
            "Newport, R",
            "san francisco, ca",
        ] {
            let plan = store().plan(text);
            assert!(
                (1..=8).contains(&plan.readings.len()),
                "{text}: {:?}",
                plan.readings
            );
        }
        // many readings are cut
        let parts: Vec<String> = (0..40).map(|i| format!("Part{}", "x".repeat(i))).collect();
        let address = format!("{}, RI", parts.join(", "));
        assert_eq!(store().plan(&address).readings.len(), 32);
        assert_eq!(READINGS, 32);
        // an address has more than a few
        assert!(store().plan("Brooklyn, New York, NY").readings.len() >= 2);
    }

    #[test]
    fn test_readings_that_differ_by_states_only_are_one() {
        let plan = store().plan("Newport, M");
        let unfinished: Vec<&Reading> = plan
            .readings
            .iter()
            .filter(|r| r.penalty <= UNFINISHED_STATE)
            .collect();
        assert_eq!(unfinished.len(), 1, "{:?}", plan.readings);
        let states = unfinished[0].states.as_ref().expect("has states");
        assert!(states.len() > 3);
    }

    #[test]
    fn test_a_comma_without_a_state_makes_the_whole_text_the_name() {
        let plan = store().plan("Paris, France");
        assert!(plan.readings.iter().all(|r| r.states.is_none()));
        assert!(plan.with_state.is_empty() && plan.whole.is_empty());
    }

    #[test]
    fn test_the_most_is_cut_to_what_there_is_and_to_1000() {
        assert!(found("Newport", 0).is_empty());
        assert_eq!(found("Newport", 1).len(), 1);
        assert_eq!(found("a", usize::MAX).len(), 1000);
        assert_eq!(found("a", 1001).len(), 1000);
        assert_eq!(found("a", 1000).len(), 1000);
        assert_eq!(found("a", 999).len(), 999);
    }

    // ranking

    #[test]
    fn test_places_with_the_name_come_before_those_that_start_with_it() {
        let all = store().search("Highland, PA", 12);
        assert_eq!(all[0].to_string(), "Highland, PA");
        assert_eq!(all[0].population, 0);
        // a bigger place starts with the name
        assert!(all.iter().any(|p| p.name == "Highland Park"));
        // a comma ends the name: the larger Highland Park does not come before it
        let all = store().search("Highland, MI", 3);
        assert_eq!(all[0].name, "Highland");
        assert!(all.iter().any(|p| p.name == "Highland Park"));
        // without one the people count against the name
        assert_eq!(store().search("Highland MI", 1)[0].name, "Highland Park");
    }

    #[test]
    fn test_a_later_word_comes_after_a_start_of_the_same_people_and_before_none() {
        // exact names, then the start of a name with people (`Highland Park`), then a later word
        // with people (`Brittany Farms-Highlands`), before a start with none (`Highland Corners`)
        let all = store().search("Highland, PA", 12);
        let at = |matches: &dyn Fn(&Place) -> bool| all.iter().position(matches);
        let last_exact = all
            .iter()
            .rposition(|p| p.name == "Highland")
            .expect("some");
        let start = at(&|p| p.name.starts_with("Highland ") && p.population > 0).expect("one");
        let later = at(&|p| !p.name.starts_with("Highland") && p.population > 0).expect("one");
        let none = at(&|p| p.name.starts_with("Highland ") && p.population == 0).expect("one");
        assert!(last_exact < start, "{all:?}");
        assert!(start < later, "{all:?}");
        assert!(later < none, "{all:?}");
    }

    #[test]
    fn test_huston_is_houston_and_what_else() {
        // the places named Huston come first, then misspellings by people (one edit each)
        let all = store().search("Huston", 8);
        let named = all.iter().take_while(|p| p.name == "Huston").count();
        assert!(named >= 2, "{all:?}");
        assert!(all[named..].iter().all(|p| p.name != "Huston"), "{all:?}");
        assert_eq!(all[named].to_string(), "Houston, TX", "{all:?}");
        // the rest are in order of people, though the start of a name goes after
        let rest: Vec<&Place> = all[named..]
            .iter()
            .filter(|p| !p.name.starts_with("Huston"))
            .collect();
        assert!(
            rest.windows(2).all(|w| w[0].population >= w[1].population),
            "{all:?}"
        );
    }

    #[test]
    fn test_names_come_before_misspellings_of_other_names() {
        // `Newprt` has no place of the name, so a misspelling is first
        let all = store().search("Newprt", 8);
        assert!(all.iter().all(|p| p.name.starts_with("New")), "{all:?}");
        // a place with the name is before the misspellings, though they have more people
        let all = store().search("Huston", 8);
        let last_named = all.iter().rposition(|p| p.name == "Huston").expect("some");
        assert!(
            all[..=last_named].iter().all(|p| p.name == "Huston"),
            "{all:?}"
        );
        assert!(all[last_named + 1..]
            .iter()
            .any(|p| p.population > 1_000_000));
        // a misspelling of a big city is the first of the answer
        assert_eq!(found("Boson", 8)[0], "Boston, MA");
        // and none is added to a name that places have
        let all = store().search("Springfield", 8);
        assert!(
            all.iter().all(|p| p.name.starts_with("Springfield")),
            "{all:?}"
        );
    }

    #[test]
    fn test_misspellings_of_four_and_five_letters_are_of_whole_names() {
        // `Bsot` is a swap of `Bost`, the start of `Boston`: four letters are not enough to be
        // compared with a start
        let all = found("Bsot", 8);
        assert!(!all.iter().any(|n| n.starts_with("Boston")), "{all:?}");
        // a whole name is
        assert_eq!(found("Rneo", 8)[0], "Reno, NV");
        assert_eq!(found("Tusla", 8)[0], "Tulsa, OK");
        let all = found("Bosto", 8);
        assert_eq!(all[0], "Boston, MA", "{all:?}");
    }

    #[test]
    fn test_one_edit_is_allowed_up_to_seven_letters_and_two_from_eight() {
        let has = |text: &str, name: &str| found(text, 8).iter().any(|n| n == name);
        assert!(has("Houstxn", "Houston, TX"));
        assert!(!has("Hxustxn", "Houston, TX"));
        assert!(has("Sxracuse", "Syracuse, NY"));
        assert!(has("Sxracusx", "Syracuse, NY"));
        assert!(!has("Sxrxcusx", "Syracuse, NY"));
    }

    #[test]
    fn test_the_start_of_a_name_is_compared_from_six_letters() {
        // `Bsoto` is a swap from `Bosto`, the start of `Boston`: five letters are not enough
        assert!(!found("Bsoto", 8).iter().any(|n| n.starts_with("Boston")));
        // `Chalre` is a swap from `Charle`, the start of `Charleston`
        assert!(found("Chalre", 8).iter().any(|n| n.starts_with("Charle")));
        // and with one letter less it is not
        assert!(!found("Chare", 8)
            .iter()
            .any(|n| n.starts_with("Charleston")));
    }

    #[test]
    fn test_misspellings_of_six_letters_or_more_are_of_names_and_their_starts() {
        let all = found("Bsoton", 8);
        assert!(all.iter().any(|n| n == "Boston, MA"), "{all:?}");
        let all = found("Chrlesto", 8);
        assert!(all.iter().any(|n| n.starts_with("Charleston")), "{all:?}");
    }

    #[test]
    fn test_nothing_is_misspelled_once_a_place_of_1000_people_matched() {
        // `Newport` has places of more than 1000 people: no misspelling is added
        let all = store().search("Newport", 8);
        assert!(all.iter().all(|p| p.name.starts_with("Newport")));
        // `Pheonix` matches nothing by name, so misspellings are looked for
        assert_eq!(found("Pheonix", 3)[0], "Phoenix, AZ");
    }

    #[test]
    fn test_misspellings_are_added_below_1000_people_and_not_from_1000() {
        let store = store();
        // hamlets of the data with just under and just over 1000 people, whose names have
        // misspellings: what a search for the name adds is those
        let (mut under, mut over) = (0, 0);
        for id in 0..store.places {
            let people = store.population(id);
            if !(BIG - 20..BIG + 20).contains(&people) {
                continue;
            }
            let name = store.name(id);
            let key = text::normalized(&name);
            let (mut pool, mut budget) = (Pool::new(8), Budget::default());
            let reading = Reading {
                name: key.clone(),
                states: None,
                penalty: 0.0,
                how: How::Any,
                tier: 0,
            };
            store.read_into(&mut pool, &reading, &mut budget);
            // only a name of one place, so that no other place makes the difference
            if pool.cands.len() != 1 {
                continue;
            }
            let mut near = Pool::new(8);
            store.scan_fuzzy(&mut near, &key, None, 0.0, &mut budget);
            let misspellings = near.finish(&store);
            if misspellings.is_empty() {
                continue;
            }
            let answer = store.search(&name, 8);
            let added = misspellings
                .iter()
                .filter(|c| answer.contains(&store.place(c.place, None)))
                .count();
            if people >= BIG {
                over += 1;
                assert_eq!(added, 0, "{name} with {people}: {answer:?}");
            } else {
                under += 1;
                assert!(added > 0, "{name} with {people}: {answer:?}");
            }
        }
        assert!(
            under >= 2 && over >= 2,
            "{under} under and {over} over 1000"
        );
    }

    #[test]
    fn test_the_100th_letter_counts_and_the_101st_does_not() {
        // 99 characters, then the 100th is the start of the state
        let at_100 = format!("Newport,{}R", " ".repeat(91));
        assert_eq!(at_100.chars().count(), 100);
        assert_eq!(found(&at_100, 8), found("Newport, R", 8));
        assert_ne!(found("Newport,", 8), found("Newport, R", 8));
        // the state starts at the 101st
        let at_101 = format!("Newport,{}R", " ".repeat(92));
        assert_eq!(found(&at_101, 8), found("Newport,", 8));
    }

    #[test]
    fn test_a_state_that_is_started_ranks_by_people_when_alone() {
        let all = store().search(", R", 5);
        assert!(!all.is_empty());
        assert!(all.windows(2).all(|w| w[0].population >= w[1].population));
    }

    #[test]
    fn test_ties_are_in_the_order_of_name_state_and_county() {
        let all = store().search("Springfield", 40);
        let key = |p: &Place| (p.name.clone(), p.state, p.county);
        for w in all.windows(2) {
            if w[0].population == w[1].population {
                assert!(key(&w[0]) <= key(&w[1]), "{w:?}");
            }
        }
    }
}
