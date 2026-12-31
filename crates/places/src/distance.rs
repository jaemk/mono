//! How far a text is from the start of a name (PLACE-6): the edits of one letter wrong, missing,
//! extra, or swapped with the next (the optimal string alignment distance), to any start of the name.
//!
//! The names are the keys of an FST, which is a trie, so they are not compared one by one: the walk
//! goes down the trie with the row of the table of distances for each letter on the way, and leaves a
//! branch when the row cannot lead to a match any more. A key below a start that is near is near too.
//!
//! Letters are compared, not bytes: a letter of the text that is not ASCII is one edit. The keys are
//! ASCII (`build.rs` asserts that they are).

use fst::raw::{Fst, Node};

/// The most edits that the walk is made for.
pub const MOST_EDITS: usize = 2;

struct Frame<'f> {
    node: Node<'f>,
    /// The next transition of the node to go down.
    next: usize,
    /// What the transitions on the way to here add up to, which is the value of a key at its end.
    out: u64,
    depth: usize,
    /// The least distance of a start of the path to the text.
    best: u8,
    /// A letter more can still bring a start nearer to the text: the table has a row to go on from.
    alive: bool,
}

/// Calls `found` with the value and the distance of each key that is at least one edit and at most
/// `edits` (at most `MOST_EDITS`) from `text`. With `starts`, a key counts when any start of it is, and
/// the distance is that of its nearest start; a key that has the whole text as its start is not one,
/// as it is found by looking for it. Without, only the whole key is compared.
/// Gives the number of transitions that it went down.
pub fn near_starts<D: AsRef<[u8]>>(
    fst: &Fst<D>,
    text: &[char],
    edits: usize,
    starts: bool,
    mut found: impl FnMut(u64, usize),
) -> usize {
    let n = text.len();
    if n == 0 || n > 200 || edits == 0 || edits > MOST_EDITS {
        return 0;
    }
    let mut visited = 0;
    let limit = edits as u8;
    // A distance over the limit is not told from another: it is `over`.
    let over = limit + 1;
    // The text as bytes. A letter that is not ASCII is one that no key has.
    let bytes: Vec<u8> = text
        .iter()
        .map(|c| if c.is_ascii() { *c as u8 } else { 0xff })
        .collect();
    // The rows of the table, with the cells that can be at most the limit: the first `j` letters of
    // the text and the first `depth` of the key are at least `|depth - j|` apart. `rows[depth * w + k]`
    // is for `j = depth - edits + k`.
    let w = 2 * edits + 1;
    let deepest = n + edits + 3;
    let mut rows = vec![over; deepest * w];
    let mut mins = vec![0u8; deepest];
    let mut path: Vec<u8> = Vec::with_capacity(deepest);
    for (k, cell) in rows.iter_mut().enumerate().take(w).skip(edits) {
        if k - edits <= n {
            *cell = (k - edits) as u8;
        }
    }

    let mut stack = vec![Frame {
        node: fst.root(),
        next: 0,
        out: 0,
        depth: 0,
        best: if starts && n <= edits { n as u8 } else { over },
        alive: true,
    }];
    while let Some(top) = stack.last_mut() {
        let node = top.node;
        if top.next >= node.len() {
            stack.pop();
            continue;
        }
        top.next += 1;
        let transition = node.transition(top.next - 1);
        visited += 1;
        let (depth, best, out, comparing) = (top.depth, top.best, top.out, top.alive);
        let out = out + transition.out.value();

        let mut child_best = best;
        // how far the whole key is from the whole text
        let mut cell = over;
        let mut alive = false;
        if comparing {
            // still comparing: the row of the child
            let d = depth + 1;
            path.truncate(depth);
            path.push(transition.inp);
            let letter = transition.inp;
            let (before, after) = rows.split_at_mut(d * w);
            let previous = &before[(d - 1) * w..];
            let row = &mut after[..w];
            let mut least = over;
            for k in 0..w {
                // the letters of the text that this cell is for
                let Some(j) = (d + k).checked_sub(edits).filter(|&j| j <= n) else {
                    row[k] = over;
                    continue;
                };
                let v = if j == 0 {
                    d as u8
                } else {
                    let cost = u8::from(bytes[j - 1] != letter);
                    let mut v = previous[k] + cost;
                    if k + 1 < w {
                        v = v.min(previous[k + 1] + 1);
                    }
                    if k >= 1 {
                        v = v.min(row[k - 1] + 1);
                    }
                    // the key has the last two letters in the other order
                    if d >= 2 && j >= 2 && bytes[j - 1] == path[d - 2] && bytes[j - 2] == letter {
                        v = v.min(before[(d - 2) * w + k] + 1);
                    }
                    v.min(over)
                };
                row[k] = v;
                least = least.min(v);
            }
            mins[d] = least;
            // the whole text, if it is in the band
            let last = (n + edits).checked_sub(d).filter(|&k| k < w);
            cell = last.map_or(over, |k| row[k]);
            child_best = if starts { best.min(cell) } else { over };
            // The row after this has a cell at most the limit only if one of this row does, or one
            // of the row before is under it (a swap makes up for one edit).
            alive = least <= limit || mins[depth] < limit;
        }
        // a start that is the text: the key is found by looking for it. And nothing near enough,
        // with no row that can come near: nothing below is.
        if child_best == 0 || (!alive && child_best > limit) {
            continue;
        }
        let child = fst.node(transition.addr);
        if child.is_final() {
            let away = if starts { child_best } else { cell };
            if (1..=limit).contains(&away) {
                found(out + child.final_output().value(), usize::from(away));
            }
        }
        if !child.is_empty() {
            stack.push(Frame {
                node: child,
                next: 0,
                out,
                depth: depth + 1,
                best: child_best,
                alive,
            });
        }
    }
    visited
}

#[cfg(test)]
mod tests {
    use super::*;
    use fst::Map;

    /// The slow way, that the walk is tested against: the distance of two texts.
    fn distance(a: &[char], b: &[u8]) -> usize {
        let mut t = vec![vec![0usize; b.len() + 1]; a.len() + 1];
        for (i, row) in t.iter_mut().enumerate() {
            row[0] = i;
        }
        for (j, cell) in t[0].iter_mut().enumerate() {
            *cell = j;
        }
        for i in 1..=a.len() {
            for j in 1..=b.len() {
                let cost = usize::from(a[i - 1] != char::from(b[j - 1]));
                let mut v = (t[i - 1][j] + 1)
                    .min(t[i][j - 1] + 1)
                    .min(t[i - 1][j - 1] + cost);
                if i > 1
                    && j > 1
                    && a[i - 1] == char::from(b[j - 2])
                    && a[i - 2] == char::from(b[j - 1])
                {
                    v = v.min(t[i - 2][j - 2] + 1);
                }
                t[i][j] = v;
            }
        }
        t[a.len()][b.len()]
    }

    /// The distance of the text to the nearest start of the name.
    fn nearest_start(text: &[char], name: &[u8]) -> usize {
        (0..=name.len())
            .map(|k| distance(text, &name[..k]))
            .min()
            .unwrap_or(text.len())
    }

    fn chars(s: &str) -> Vec<char> {
        s.chars().collect()
    }

    fn walk_with(names: &[&str], text: &str, edits: usize, starts: bool) -> Vec<(String, usize)> {
        let mut sorted: Vec<&str> = names.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        let map = Map::from_iter(sorted.iter().enumerate().map(|(i, n)| (*n, i as u64))).unwrap();
        let mut out = Vec::new();
        near_starts(map.as_fst(), &chars(text), edits, starts, |value, away| {
            out.push((sorted[value as usize].to_string(), away));
        });
        out.sort();
        out
    }

    fn walk(names: &[&str], text: &str, edits: usize) -> Vec<(String, usize)> {
        walk_with(names, text, edits, true)
    }

    /// What looking at each name finds.
    fn each_with(names: &[&str], text: &str, edits: usize, starts: bool) -> Vec<(String, usize)> {
        let t = chars(text);
        let mut sorted: Vec<&str> = names.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        sorted
            .iter()
            .filter_map(|n| {
                let d = if starts {
                    nearest_start(&t, n.as_bytes())
                } else {
                    distance(&t, n.as_bytes())
                };
                (d >= 1 && d <= edits).then(|| (n.to_string(), d))
            })
            .collect()
    }

    fn each(names: &[&str], text: &str, edits: usize) -> Vec<(String, usize)> {
        each_with(names, text, edits, true)
    }

    #[test]
    fn test_without_starts_only_the_whole_name_is_compared() {
        let names = ["portland", "portsmouth", "port", "pot", "porto"];
        // "portx" is a letter from the start of two names, and from no name as a whole
        let only = ["portland", "portsmouth", "pot"];
        assert_eq!(walk_with(&only, "portx", 1, false), []);
        assert_eq!(
            walk_with(&only, "portx", 1, true),
            [("portland".to_string(), 1), ("portsmouth".to_string(), 1)]
        );
        // a whole name one edit away, longer or shorter
        assert_eq!(
            walk_with(&names, "portn", 1, false),
            [("port".to_string(), 1), ("porto".to_string(), 1)]
        );
        // the name is the text: not here
        assert_eq!(
            walk_with(&names, "port", 1, false),
            [("porto".to_string(), 1), ("pot".to_string(), 1)]
        );
    }

    #[test]
    fn test_the_whole_name_walk_finds_what_looking_at_each_name_does() {
        let mut seed = 777u64;
        let mut next = |most: u64| {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) % most
        };
        let mut word = |min: u64, max: u64| -> String {
            (0..min + next(max - min + 1))
                .map(|_| char::from(b'a' + next(4) as u8))
                .collect()
        };
        let names: Vec<String> = (0..400).map(|_| word(1, 8)).collect();
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        for _ in 0..300 {
            let text = word(2, 8);
            for edits in 1..=MOST_EDITS {
                assert_eq!(
                    walk_with(&refs, &text, edits, false),
                    each_with(&refs, &text, edits, false),
                    "{text} with {edits}"
                );
            }
        }
    }

    #[test]
    fn test_one_letter_wrong_missing_extra_or_swapped_is_one_edit() {
        let names = ["tucson", "tulsa", "newport", "newport news", "austin"];
        assert_eq!(walk(&names, "tuscon", 1), [("tucson".to_string(), 1)]);
        assert_eq!(walk(&names, "tucsn", 1), [("tucson".to_string(), 1)]);
        assert_eq!(walk(&names, "tucsoon", 1), [("tucson".to_string(), 1)]);
        assert_eq!(walk(&names, "tucxon", 1), [("tucson".to_string(), 1)]);
        assert_eq!(
            walk(&names, "newprt", 1),
            [("newport".to_string(), 1), ("newport news".to_string(), 1)]
        );
    }

    #[test]
    fn test_a_name_that_starts_with_the_text_is_not_found_here() {
        let names = ["newport", "newport news", "newton"];
        // "newton" is a letter away from the text, "newport" is the text and more
        assert_eq!(walk(&names, "newp", 1), [("newton".to_string(), 1)]);
        assert_eq!(walk(&names, "newport", 1), []);
    }

    #[test]
    fn test_the_start_of_a_name_counts_so_a_longer_name_is_found() {
        let names = ["portland", "portsmouth"];
        // "porland" is a letter from "portland", and from the start of "portsmouth" too
        let found = walk(&names, "porland", 1);
        assert_eq!(found, [("portland".to_string(), 1)]);
        assert_eq!(walk(&names, "portlnd", 1), [("portland".to_string(), 1)]);
    }

    #[test]
    fn test_a_letter_that_is_not_ascii_is_one_edit() {
        let names = ["tucson"];
        assert_eq!(walk(&names, "tucs\u{f6}n", 1), [("tucson".to_string(), 1)]);
        assert_eq!(
            walk(&names, "tucs\u{1f600}n", 1),
            [("tucson".to_string(), 1)]
        );
    }

    #[test]
    fn test_the_walk_finds_what_looking_at_each_name_does() {
        let names = [
            "aberdeen",
            "abilene",
            "abington",
            "boston",
            "bostwick",
            "bost",
            "las vegas",
            "las cruces",
            "lake charles",
            "lakeland",
            "lake city",
            "new york",
            "newark",
            "newport",
            "newport beach",
            "newport news",
            "saint paul",
            "salem",
            "salt lake city",
            "st",
            "x",
        ];
        let texts = [
            "aberdn",
            "abilne",
            "bostn",
            "bostonn",
            "lasvegas",
            "las vegs",
            "las cruses",
            "lake charls",
            "lkeland",
            "lake ctiy",
            "new yrok",
            "newrak",
            "nwport",
            "newpor",
            "saint pual",
            "slaem",
            "salt lak city",
            "salt lake",
            "xyz",
            "abington",
            "bost",
            "las vegas",
            "newport newss",
            "ne",
        ];
        for text in texts {
            for edits in 1..=MOST_EDITS {
                assert_eq!(
                    walk(&names, text, edits),
                    each(&names, text, edits),
                    "{text} with {edits}"
                );
            }
        }
    }

    /// Names and texts of a few letters, so that nearly every text is near many names and every
    /// kind of edit happens at every depth.
    #[test]
    fn test_the_walk_finds_what_looking_at_each_name_does_for_many_short_names() {
        let mut seed = 12345u64;
        let mut next = |most: u64| {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) % most
        };
        let word = |next: &mut dyn FnMut(u64) -> u64, min: u64, max: u64| -> String {
            (0..min + next(max - min + 1))
                .map(|_| char::from(b'a' + next(4) as u8))
                .collect()
        };
        let names: Vec<String> = (0..400).map(|_| word(&mut next, 1, 8)).collect();
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        for _ in 0..300 {
            let text = word(&mut next, 2, 8);
            for edits in 1..=MOST_EDITS {
                assert_eq!(
                    walk(&refs, &text, edits),
                    each(&refs, &text, edits),
                    "{text} with {edits}"
                );
            }
        }
    }

    #[test]
    fn test_texts_that_cannot_be_walked_find_nothing() {
        let names = ["tucson"];
        assert_eq!(walk(&names, "", 1), []);
        assert_eq!(walk(&names, "tuscon", 0), []);
        assert_eq!(walk(&names, "tuscon", MOST_EDITS + 1), []);
        assert_eq!(walk(&names, &"x".repeat(500), 2), []);
    }
}
