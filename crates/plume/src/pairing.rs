//! Who writes to whom in a round (PLUME-19, PLUME-21).

use std::collections::{HashMap, HashSet, VecDeque};

/// Two members, the smaller id first.
pub type Pair = (i64, i64);

pub fn pair_of(a: i64, b: i64) -> Pair {
    (a.min(b), a.max(b))
}

/// What came before in a group.
#[derive(Default)]
pub struct History {
    /// The number of the last round that assigned two members to each other.
    pub last: HashMap<Pair, i32>,
    /// Those where either blocked the other.
    pub blocked: HashSet<Pair>,
    /// The number of the last round in which a member had two partners.
    pub doubled: HashMap<i64, i32>,
}

/// How many rounds ago two that never were assigned to each other were.
const NEVER: i32 = i32::MAX;

/// For two members by their seats, how many rounds ago they were last assigned to each other, or none
/// if they can't be.
type Ages = Vec<Vec<Option<i32>>>;

/// The pairs of round `number` among `members`, who are in the order in which they joined. Each has
/// a partner, and with an odd count one has two. Those left without one by blocks become the second
/// partner of somebody who may write to them, or have none.
pub fn pair(members: &[i64], number: i32, history: &History) -> Vec<Pair> {
    let since_two = |id: i64| {
        let last = history.doubled.get(&id);
        last.map_or(NEVER, |last| number - last)
    };
    let mut seats = members.to_vec();
    if members.len() % 2 == 1 {
        // whoever had one partner at a time for the longest, the first of them, has two seats
        let twice = members.iter().rev().max_by_key(|id| since_two(**id));
        seats.extend(twice);
    }
    let ages = ages(&seats, number, history);
    let (turn, other) = (best_turn(&ages), longest_apart(&ages));
    let pairs = match turn {
        // turns go round everyone before a pair repeats, so it takes more than a tie to leave them
        Some(turn) if shortest(&ages, &turn) >= shortest(&ages, &other) => turn,
        _ => other,
    };
    let mut pairs: Vec<Pair> = pairs
        .into_iter()
        .map(|(i, j)| pair_of(seats[i], seats[j]))
        .collect();
    add_those_left(members, number, history, since_two, &mut pairs);
    pairs.sort_unstable();
    pairs
}

/// How many rounds ago `a` and `b` were last assigned to each other, or none if they can't be.
fn age(a: i64, b: i64, number: i32, history: &History) -> Option<i32> {
    let pair = pair_of(a, b);
    if a == b || history.blocked.contains(&pair) {
        return None;
    }
    Some(history.last.get(&pair).map_or(NEVER, |last| number - last))
}

fn ages(seats: &[i64], number: i32, history: &History) -> Ages {
    let row = |a: &i64| {
        let ages = seats.iter().map(|b| age(*a, *b, number, history));
        ages.collect()
    };
    seats.iter().map(row).collect()
}

/// How long ago the pair of `pairs` that wrote last did.
fn shortest(ages: &Ages, pairs: &[(usize, usize)]) -> i32 {
    let age = |&(i, j): &(usize, usize)| ages[i][j].unwrap_or(0);
    pairs.iter().map(age).min().unwrap_or(0)
}

/// The best of the turns of a round robin, in which everyone meets everyone once: the one whose
/// pairs have been apart the longest. None if each of them has two who can't be assigned. The seats
/// are even in number.
fn best_turn(ages: &Ages) -> Option<Vec<(usize, usize)>> {
    let seats = ages.len();
    if seats < 2 {
        return None;
    }
    let turns = (0..seats - 1).filter_map(|turn| {
        let others = (1..seats / 2).map(|k| {
            let (i, j) = (turn + k, turn + seats - 1 - k);
            (i % (seats - 1), j % (seats - 1))
        });
        let pairs: Vec<_> = std::iter::once((turn, seats - 1)).chain(others).collect();
        let mut apart = pairs
            .iter()
            .map(|&(i, j)| ages[i][j])
            .collect::<Option<Vec<i32>>>()?;
        apart.sort_unstable();
        Some((apart, pairs))
    });
    // the first of those that are as good
    turns
        .reduce(|best, next| if next.0 > best.0 { next } else { best })
        .map(|(_, pairs)| pairs)
}

/// As many pairs as can be, whose most recent one is as long ago as it can be, and the others too as
/// far as trading partners between two pairs gets them.
fn longest_apart(ages: &Ages) -> Vec<(usize, usize)> {
    let least = |age: i32| {
        let may = |cell: &Option<i32>| cell.is_some_and(|a| a >= age);
        let may: Vec<Vec<bool>> = ages
            .iter()
            .map(|row| row.iter().map(may).collect())
            .collect();
        matching(&may)
    };
    let mut steps: Vec<i32> = ages.iter().flatten().flatten().copied().collect();
    steps.sort_unstable();
    steps.dedup();
    let Some(any) = steps.first().map(|first| least(*first)) else {
        return Vec::new();
    };
    let mut pairs = steps
        .into_iter()
        .rev()
        .map(least)
        .find(|pairs| pairs.len() == any.len())
        .unwrap_or(any);
    while trade(ages, &mut pairs) {}
    pairs
}

/// Trade partners between two of the `pairs` if that makes them longer ago, the more recent one of
/// the two first. False if no two are left where it does, which comes, as each trade makes the
/// whole longer ago in the same sense.
fn trade(ages: &Ages, pairs: &mut [(usize, usize)]) -> bool {
    let both = |p: (usize, usize), q: (usize, usize)| {
        let (p, q) = (ages[p.0][p.1]?, ages[q.0][q.1]?);
        Some((p.min(q), p.max(q)))
    };
    for x in 0..pairs.len() {
        for y in 0..x {
            let ((a, b), (c, d)) = (pairs[x], pairs[y]);
            let now = both((a, b), (c, d));
            for (p, q) in [((a, c), (b, d)), ((a, d), (b, c))] {
                if both(p, q) > now {
                    (pairs[x], pairs[y]) = (p, q);
                    return true;
                }
            }
        }
    }
    false
}

/// Give each member whom blocks left without a partner somebody's second place.
fn add_those_left(
    members: &[i64],
    number: i32,
    history: &History,
    since_two: impl Fn(i64) -> i32,
    pairs: &mut Vec<Pair>,
) {
    for &left in members {
        let partners = |id: i64| pairs.iter().filter(|p| p.0 == id || p.1 == id).count();
        if partners(left) > 0 {
            continue;
        }
        let who = members
            .iter()
            .filter(|id| partners(**id) == 1)
            .filter_map(|&id| age(left, id, number, history).map(|age| (id, age)))
            // not the two of the last round again if it can be helped, then whoever had one partner
            // at a time for the longest, then whoever this one hasn't written to for the longest
            .max_by_key(|&(id, age)| (age > 1, since_two(id), age, std::cmp::Reverse(id)));
        if let Some((id, _)) = who {
            pairs.push(pair_of(left, id));
        }
    }
}

/// The most pairs of which `may` allows each, by Edmonds' blossom algorithm.
fn matching(may: &[Vec<bool>]) -> Vec<(usize, usize)> {
    let n = may.len();
    let mut with: Vec<Option<usize>> = vec![None; n];
    for root in 0..n {
        if with[root].is_none() {
            if let Some((end, from)) = find_path(may, &with, root) {
                // swap along the path
                let mut at = Some(end);
                while let Some(v) = at {
                    let before = from[v].expect("a path leads to the root");
                    let next = with[before];
                    with[v] = Some(before);
                    with[before] = Some(v);
                    at = next;
                }
            }
        }
    }
    (0..n)
        .filter_map(|i| with[i].filter(|j| i < *j).map(|j| (i, j)))
        .collect()
}

/// A path from `root` to somebody else without a partner, whose pairs are in `with` every second
/// step: its end, and where each step on it came from.
fn find_path(
    may: &[Vec<bool>],
    with: &[Option<usize>],
    root: usize,
) -> Option<(usize, Vec<Option<usize>>)> {
    let n = may.len();
    let mut from: Vec<Option<usize>> = vec![None; n];
    let mut base: Vec<usize> = (0..n).collect();
    let mut seen = vec![false; n];
    seen[root] = true;
    let mut queue = VecDeque::from([root]);
    while let Some(v) = queue.pop_front() {
        for to in 0..n {
            if !may[v][to] || base[v] == base[to] || with[v] == Some(to) {
                continue;
            }
            let outer = to == root || with[to].is_some_and(|w| from[w].is_some());
            if outer {
                // an odd ring, which is taken as one from here on
                let top = common_base(with, &from, &base, v, to);
                let mut ring = vec![false; n];
                mark_ring(with, &mut from, &base, &mut ring, v, top, to);
                mark_ring(with, &mut from, &base, &mut ring, to, top, v);
                for i in 0..n {
                    if ring[base[i]] {
                        base[i] = top;
                        if !seen[i] {
                            seen[i] = true;
                            queue.push_back(i);
                        }
                    }
                }
            } else if from[to].is_none() {
                from[to] = Some(v);
                match with[to] {
                    None => return Some((to, from)),
                    Some(next) => {
                        seen[next] = true;
                        queue.push_back(next);
                    }
                }
            }
        }
    }
    None
}

/// Where the paths of `a` and `b` to the root meet.
fn common_base(
    with: &[Option<usize>],
    from: &[Option<usize>],
    base: &[usize],
    a: usize,
    b: usize,
) -> usize {
    let up = |v: usize| with[v].and_then(|w| from[w]);
    let mut passed = vec![false; base.len()];
    let mut at = Some(a);
    while let Some(v) = at {
        passed[base[v]] = true;
        at = up(base[v]);
    }
    let mut at = base[b];
    while !passed[at] {
        at = base[up(at).expect("both lead to the root")];
    }
    at
}

fn mark_ring(
    with: &[Option<usize>],
    from: &mut [Option<usize>],
    base: &[usize],
    ring: &mut [bool],
    start: usize,
    top: usize,
    child: usize,
) {
    let (mut v, mut child) = (start, child);
    while base[v] != top {
        let partner = with[v].expect("a step inside a ring has a partner");
        ring[base[v]] = true;
        ring[base[partner]] = true;
        from[v] = Some(child);
        child = partner;
        v = from[partner].expect("a path leads to the root");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Pair `members` as round `number`, and write it into the history.
    fn play(members: &[i64], number: i32, history: &mut History) -> Vec<Pair> {
        let pairs = pair(members, number, history);
        for p in &pairs {
            assert!(!history.blocked.contains(p), "{p:?} is blocked");
            history.last.insert(*p, number);
        }
        for (member, n) in counts(&pairs) {
            assert!(n <= 2, "{member} has {n} partners");
            if n == 2 {
                history.doubled.insert(member, number);
            }
        }
        pairs
    }

    fn counts(pairs: &[Pair]) -> HashMap<i64, i32> {
        let mut counts = HashMap::new();
        for member in pairs.iter().flat_map(|p| [p.0, p.1]) {
            *counts.entry(member).or_insert(0) += 1;
        }
        counts
    }

    #[test]
    fn everyone_meets_everyone_before_a_pair_repeats() {
        for n in (2..=14).step_by(2) {
            let members: Vec<i64> = (1..=n).map(|i| i * 10).collect();
            let mut history = History::default();
            let mut number = 0;
            for _ in 0..3 {
                let mut met = HashSet::new();
                for _ in 1..n {
                    number += 1;
                    let pairs = play(&members, number, &mut history);
                    assert_eq!(pairs.len() as i64, n / 2);
                    assert!(counts(&pairs).values().all(|c| *c == 1));
                    for p in pairs {
                        assert!(met.insert(p), "{p:?} again of {n} in round {number}");
                    }
                }
                assert_eq!(met.len() as i64, n * (n - 1) / 2);
            }
        }
    }

    #[test]
    fn with_an_odd_count_one_has_two_partners_and_it_rotates() {
        for n in (3..=13).step_by(2) {
            let members: Vec<i64> = (1..=n).collect();
            let mut history = History::default();
            let (mut met, mut doubled) = (HashSet::new(), HashMap::new());
            let rounds = 4 * n as i32;
            let mut before: Vec<Pair> = Vec::new();
            for number in 1..=rounds {
                let pairs = play(&members, number, &mut history);
                let counts = counts(&pairs);
                assert_eq!(counts.len() as i64, n, "everyone writes");
                let two: Vec<_> = counts.iter().filter(|(_, c)| **c == 2).collect();
                assert_eq!(two.len(), 1);
                *doubled.entry(*two[0].0).or_insert(0) += 1;
                // three have three pairs and use two a round, so one is there again each time
                if n > 3 {
                    assert!(pairs.iter().all(|p| !before.contains(p)), "{n}: {pairs:?}");
                }
                if number <= 2 * n as i32 {
                    met.extend(pairs.iter().copied());
                }
                before = pairs;
            }
            assert_eq!(met.len() as i64, n * (n - 1) / 2, "all meet in {n}");
            assert_eq!(doubled.len() as i64, n);
            let most = *doubled.values().max().unwrap();
            let least = *doubled.values().min().unwrap();
            assert_eq!((most, least), (4, 4), "{n}: {doubled:?}");
        }
    }

    #[test]
    fn too_few_have_no_pairs() {
        assert_eq!(pair(&[], 1, &History::default()), []);
        assert_eq!(pair(&[7], 1, &History::default()), []);
        assert_eq!(pair(&[9, 7], 1, &History::default()), [(7, 9)]);
    }

    #[test]
    fn who_blocked_each_other_never_meet() {
        // 1 and 2 can't, so in a group of four there are two ways to pair them
        let mut history = History::default();
        history.blocked.insert((1, 2));
        let mut met = HashSet::new();
        for number in 1..=8 {
            met.extend(play(&[1, 2, 3, 4], number, &mut history));
        }
        assert_eq!(met.len(), 4, "{met:?}");
        // alone with each other, they have nobody
        assert_eq!(pair(&[1, 2], 1, &history), []);
    }

    #[test]
    fn who_is_left_by_blocks_is_somebodys_second_partner() {
        // 3 blocked everyone but 1, and 4 did too
        let mut history = History::default();
        for p in [(2, 3), (3, 4), (2, 4)] {
            history.blocked.insert(p);
        }
        let pairs = play(&[1, 2, 3, 4], 1, &mut history);
        // all may write to 1 alone, who has at most two partners
        assert_eq!(pairs.len(), 2);
        assert_eq!(counts(&pairs)[&1], 2);
    }

    #[test]
    fn newcomers_write_to_someone_soon_and_old_pairs_wait() {
        let mut history = History::default();
        for number in 1..=3 {
            play(&[1, 2, 3, 4], number, &mut history);
        }
        // everyone met; two join, and nobody has to write to the partner they just had
        for number in 4..=12 {
            let before = history.last.clone();
            let pairs = play(&[1, 2, 3, 4, 5, 6], number, &mut history);
            for p in pairs {
                let apart = before.get(&p).map_or(NEVER, |last| number - last);
                assert!(apart > 1, "{p:?} again in round {number}");
            }
        }
        let new = history.last.keys().filter(|p| p.1 >= 5).count();
        assert_eq!(new, 9, "5 and 6 met everyone");
    }

    #[test]
    fn the_matching_is_the_largest() {
        // against every way there is, for small groups with pairs left out
        fn most(may: &[Vec<bool>], left: &[usize]) -> usize {
            let Some((&i, rest)) = left.split_first() else {
                return 0;
            };
            let with = |&j: &usize| {
                may[i][j].then(|| {
                    let others: Vec<_> = rest.iter().copied().filter(|k| *k != j).collect();
                    1 + most(may, &others)
                })
            };
            rest.iter()
                .filter_map(with)
                .max()
                .unwrap_or(0)
                .max(most(may, rest))
        }
        let mut seed: u32 = 7;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            seed >> 16
        };
        for _ in 0..600 {
            let n = (next() % 9) as usize;
            let share = next() % 100;
            let mut may = vec![vec![false; n]; n];
            for i in 0..n {
                for j in 0..i {
                    let yes = next() % 100 < share;
                    (may[i][j], may[j][i]) = (yes, yes);
                }
            }
            let pairs = matching(&may);
            let in_pairs: HashSet<_> = pairs.iter().flat_map(|p| [p.0, p.1]).collect();
            assert_eq!(in_pairs.len(), 2 * pairs.len());
            assert!(pairs.iter().all(|&(i, j)| may[i][j]));
            assert_eq!(
                pairs.len(),
                most(&may, &(0..n).collect::<Vec<_>>()),
                "{may:?}"
            );
        }
    }

    #[test]
    fn a_full_group_is_paired() {
        let members: Vec<i64> = (1..=50).collect();
        let mut history = History::default();
        for i in 1..50 {
            history.blocked.insert((i, i + 1));
        }
        for number in 1..=60 {
            assert_eq!(play(&members, number, &mut history).len(), 25);
        }
    }
}
