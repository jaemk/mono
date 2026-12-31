//! Time and memory of searches, for texts made from the data. Not a test that can fail on a busy
//! machine, so it is ignored:
//!
//! ```text
//! cargo test -p places --release --test perf -- --ignored --nocapture
//! ```
//!
//! For each kind of search it prints the median, the 99th percentile, and the slowest of its texts,
//! with that text.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let now = LIVE.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
        PEAK.fetch_max(now, Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new: usize) -> *mut u8 {
        let now = if new >= layout.size() {
            LIVE.fetch_add(new - layout.size(), Ordering::Relaxed) + new - layout.size()
        } else {
            LIVE.fetch_sub(layout.size() - new, Ordering::Relaxed) - (layout.size() - new)
        };
        PEAK.fetch_max(now, Ordering::Relaxed);
        unsafe { System.realloc(ptr, layout, new) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// A place of the data: its name and state, from every `step`th line.
fn sample(step: usize) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut state = String::new();
    let mut n = 0;
    for line in include_str!("../data/places.tsv").lines() {
        if let Some(header) = line.strip_prefix('@') {
            state = header.split('\t').next().unwrap_or("").to_string();
        } else if !line.starts_with('#') && !line.is_empty() {
            n += 1;
            if n % step == 0 {
                out.push((
                    line.split('\t').next().unwrap_or("").to_string(),
                    state.clone(),
                ));
            }
        }
    }
    out
}

fn swapped(name: &str) -> String {
    let mut letters: Vec<char> = name.chars().collect();
    if letters.len() >= 4 {
        letters.swap(2, 3);
    }
    letters.into_iter().collect()
}

fn dropped(name: &str) -> String {
    let mut letters: Vec<char> = name.chars().collect();
    if letters.len() >= 4 {
        letters.remove(2);
    }
    letters.into_iter().collect()
}

fn typo(name: &str) -> String {
    let mut letters: Vec<char> = name.chars().collect();
    if letters.len() >= 4 {
        letters[3] = 'q';
    }
    letters.into_iter().collect()
}

/// The time of a search: the least of three, so that a pause of the machine is not counted.
fn time(text: &str, most: usize) -> Duration {
    (0..3)
        .map(|_| {
            let start = Instant::now();
            std::hint::black_box(places::search(std::hint::black_box(text), most));
            start.elapsed()
        })
        .min()
        .unwrap_or_default()
}

fn report(what: &str, texts: Vec<String>, most: usize, worst: &mut Duration) {
    let mut times: Vec<(Duration, &String)> = texts.iter().map(|t| (time(t, most), t)).collect();
    times.sort();
    let n = times.len();
    let (slowest, text) = times[n - 1];
    *worst = (*worst).max(slowest);
    let shown: String = text.chars().take(40).collect();
    println!(
        "{what:<30} {n:>5} texts  median {:>9.1?}  p99 {:>9.1?}  slowest {slowest:>9.1?} for {shown:?}",
        times[n / 2].0,
        times[(n * 99 / 100).min(n - 1)].0,
    );
}

#[test]
#[ignore = "measures"]
fn measure_time_and_memory() {
    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    let start = Instant::now();
    std::hint::black_box(places::search("Newport", 8));
    let first = start.elapsed();
    println!("first search: {first:?}");
    println!(
        "kept on the heap after it: {} bytes; most allocated at once: {} bytes",
        LIVE.load(Ordering::Relaxed).saturating_sub(before),
        PEAK.load(Ordering::Relaxed).saturating_sub(before),
    );

    let places = sample(250);
    let few = sample(1500);
    let names = |f: &dyn Fn(&str, &str) -> String| -> Vec<String> {
        places.iter().map(|(n, s)| f(n, s)).collect()
    };
    let mut worst = Duration::ZERO;
    let letters: Vec<String> = ('a'..='z').chain('0'..='9').map(String::from).collect();
    let mut pairs: Vec<String> = places
        .iter()
        .map(|(n, _)| n.to_lowercase().chars().take(2).collect::<String>())
        .filter(|p| p.chars().count() == 2)
        .collect();
    pairs.sort();
    pairs.dedup();
    let states: Vec<String> = places::states().iter().map(|s| s.1.to_string()).collect();
    let codes: Vec<String> = places::states()
        .iter()
        .map(|s| format!(", {}", s.0))
        .collect();
    let zips: Vec<String> = include_str!("../data/zips.tsv")
        .lines()
        .filter(|l| !l.starts_with('@') && !l.starts_with('#') && !l.is_empty())
        .step_by(300)
        .map(|l| l.split('\t').next().unwrap_or("").to_string())
        .collect();
    let zip_starts: Vec<String> = zips.iter().map(|z| z[..3].to_string()).collect();
    let joined: Vec<String> = places
        .chunks(12)
        .map(|c| {
            c.iter()
                .map(|p| p.0.as_str())
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(100)
                .collect()
        })
        .collect();
    let junk = vec![
        "xqzjv".repeat(20),
        "a".repeat(100),
        "z".repeat(100),
        "e ".repeat(50),
    ];

    report("one letter", letters.clone(), 8, &mut worst);
    report("one letter, 100 most", letters, 100, &mut worst);
    report("two letters", pairs, 8, &mut worst);
    // every state could be the one that is started: all of them are scanned for in one pass
    let started: Vec<String> = [
        "s, n",
        "n, n",
        "m, m",
        "new, n",
        "sa, ne",
        "c, a",
        "Newport, N",
        "w v",
    ]
    .iter()
    .map(|t| t.to_string())
    .collect();
    report("a letter, a comma, a letter", started, 8, &mut worst);
    report("a name", names(&|n, _| n.to_string()), 8, &mut worst);
    report(
        "a name and a state",
        names(&|n, s| format!("{n}, {s}")),
        8,
        &mut worst,
    );
    report(
        "a name, a state, no comma",
        names(&|n, s| format!("{n} {s}")),
        8,
        &mut worst,
    );
    report(
        "start of a name",
        names(&|n, _| n.chars().take(4).collect()),
        8,
        &mut worst,
    );
    report(
        "start of a name and a state",
        names(&|n, s| format!("{}, {s}", n.chars().take(3).collect::<String>())),
        8,
        &mut worst,
    );
    report("a state", states, 8, &mut worst);
    report("a state's code", codes, 8, &mut worst);
    report("ZIP code", zips, 8, &mut worst);
    report("start of ZIP codes", zip_starts, 8, &mut worst);
    report(
        "misspelling, swapped",
        names(&|n, _| swapped(n)),
        8,
        &mut worst,
    );
    report(
        "misspelling, dropped",
        names(&|n, _| dropped(n)),
        8,
        &mut worst,
    );
    report(
        "misspelling, a wrong letter",
        names(&|n, _| typo(n)),
        8,
        &mut worst,
    );
    report(
        "misspelling, and a state",
        names(&|n, s| format!("{} {s}", swapped(n))),
        8,
        &mut worst,
    );
    report(
        "misspelling, a state, a comma",
        few.iter()
            .map(|(n, s)| format!("{}, {s}", dropped(n)))
            .collect(),
        8,
        &mut worst,
    );
    report(
        "misspelling, 100 most",
        names(&|n, _| swapped(n)),
        100,
        &mut worst,
    );
    report("names of a hundred letters", joined, 8, &mut worst);
    report("a hundred letters of junk", junk, 8, &mut worst);
    // texts of many short parts: the most that one text may cost is bounded
    let many: Vec<String> = vec![
        "twp c, ".repeat(14),
        "c,".repeat(50),
        "s, n".to_string(),
        "Saginaw Township Marley Mill North West Virginia".to_string(),
        "Saginaw Township oNrth, MI".to_string(),
        "a, ".repeat(33),
    ];
    report("many short parts", many, 8, &mut worst);
    report(
        "a comma and no state",
        names(&|n, _| format!("{n}, France")),
        8,
        &mut worst,
    );
    report(
        "unfinished",
        names(&|n, s| format!("{}, {}", n, s.chars().take(1).collect::<String>())),
        8,
        &mut worst,
    );
    for (what, lat, long) in [
        ("New York", 40.71, -74.01),
        ("Texas", 31.0, -100.0),
        ("the sea", 30.0, -140.0),
    ] {
        let start = Instant::now();
        for _ in 0..100 {
            std::hint::black_box(places::near(std::hint::black_box(lat), long));
        }
        println!("the town of a spot in {what}: {:?}", start.elapsed() / 100);
    }
    println!("slowest of all: {worst:?}");
    println!(
        "most allocated at once: {} bytes",
        PEAK.load(Ordering::Relaxed).saturating_sub(before)
    );
}
