use tidepool_sim::animal::Kind;
use tidepool_sim::log::What;
use tidepool_sim::place::{BAR_HARBOR, MONTEREY, OAHU, PLACES, PORTHLEVEN, Place, QUONNIE};
use tidepool_sim::pool::Pool;
use tidepool_sim::pose;
use tidepool_sim::readings::Reading;
use tidepool_sim::rules::{Rules, Trait};
use tidepool_sim::simulation::{Simulation, VERSION};

/// One of its own for each new moon, by the simulation that counts now.
fn pool_of(place: &'static Place, time: i64) -> Pool {
    Pool::made(place, time, Simulation::LATEST)
}

/// Noon on 25 December 2026.
const CHRISTMAS: i64 = 1_798_218_000;
const DAY: i64 = 86_400;

#[test]
fn pools_follow_each_other_without_a_gap() {
    for place in PLACES {
        let first = pool_of(place, CHRISTMAS);
        assert_eq!(first.chapter.number(), 1);
        let next = pool_of(place, first.chapter.end * 60);
        assert_eq!(next.chapter.number(), 2);
        assert_eq!(next.chapter.start, first.chapter.end);
        assert_eq!(
            pool_of(place, first.chapter.end * 60 - 1).chapter.number(),
            1
        );
        assert!((28..32).contains(&(i64::from(first.chapter.minutes()) * 60 / DAY)));
        // It takes high water to wash a pool.
        let washed = first.level((first.chapter.start * 60) as f64);
        assert!(washed > 100.0, "{washed} mm");
    }
}

/// In Monterey the lower of two high waters may barely get in, and the higher of two
/// low ones may not leave the pool alone. About half of the time the sea is over it.
#[test]
fn monterey_has_uneven_tides() {
    let (mut covered, mut stays, mut highest) = (0, 0, 0.0_f64);
    let hours = 365 * 24;
    let mut last_out = 0;
    let mut pool = pool_of(&MONTEREY, CHRISTMAS);
    for hour in 0..hours {
        let time = CHRISTMAS + hour * 3600;
        if time >= pool.chapter.end * 60 {
            pool = pool_of(&MONTEREY, time);
        }
        let level = pool.level(time as f64);
        highest = highest.max(level);
        if level > 0.0 {
            covered += 1;
        } else {
            stays += i32::from(hour - last_out > 14);
            last_out = hour;
        }
    }
    let share = covered as f64 / hours as f64;
    assert!((0.42..0.58).contains(&share), "{share}");
    assert!(stays > 30, "covered over a low water {stays} times");
    assert!((900.0..1400.0).contains(&highest), "{highest} mm");
}

/// The sea gets in at every high water, and leaves the pool alone at every low one.
#[test]
fn the_sea_comes_and_goes() {
    for moon in 0..12 {
        let pool = pool_of(&QUONNIE, CHRISTMAS + moon * 30 * DAY);
        let (mut time, end) = (
            (pool.chapter.start * 60) as f64,
            (pool.chapter.end * 60) as f64,
        );
        let (mut low, mut high) = (f64::MAX, f64::MIN);
        while time < end {
            time = pool.tide(time).next(time, false);
            assert_eq!(pool.level(time), 0.0, "pool {}", pool.chapter.number());
            time = pool.tide(time).next(time, true);
            let level = pool.level(time);
            (low, high) = (low.min(level), high.max(level));
        }
        let label = format!("pool {}: {low:.0} to {high:.0} mm", pool.chapter.number());
        assert!(low > 60.0 && high < 600.0, "{label}");
    }
}

#[test]
fn a_moment_is_the_same_however_you_get_there() {
    let mut straight = pool_of(&QUONNIE, CHRISTMAS);
    straight.go(9_000, u32::MAX);
    let texts = |pool: &Pool| -> Vec<String> { pool.log.iter().map(|e| e.text()).collect() };

    let mut detour = pool_of(&QUONNIE, CHRISTMAS + 5 * DAY);
    detour.go(12_345, 7_000);
    assert_eq!(detour.world.minute, 7_000);
    // Also when it stops on the way.
    assert_eq!(detour.before.minute, 6_999);
    detour.go(12_345, u32::MAX);
    assert_eq!(detour.before.minute, 12_344);
    detour.go(400, u32::MAX);
    detour.go(9_000, u32::MAX);
    assert_eq!(detour.world.fingerprint(), straight.world.fingerprint());
    assert_eq!(detour.before.fingerprint(), straight.before.fingerprint());
    assert_eq!(texts(&detour), texts(&straight));

    // On and around a kept copy.
    for minute in [8_999, 8_641, 8_640, 8_639, 1, 0] {
        detour.go(minute, u32::MAX);
        let mut fresh = pool_of(&QUONNIE, CHRISTMAS);
        fresh.go(minute, u32::MAX);
        assert_eq!(detour.world.minute, minute);
        assert_eq!(detour.world.fingerprint(), fresh.world.fingerprint());
        assert_eq!(detour.before.fingerprint(), fresh.before.fingerprint());
    }
}

/// Lumpfish are here in summer, sandpipers in winter, and limpets always.
#[test]
fn some_come_with_the_seasons() {
    use tidepool_sim::animal::Doing;
    let mut held_on = 0;
    let mut swallowed = 0;
    for moon in 0..13 {
        let mut pool = pool_of(&QUONNIE, CHRISTMAS + moon * 30 * DAY);
        let label = format!("pool {}", pool.chapter.number());
        let (mut clinging, mut home, mut birds) = (0, 0, 0);
        while pool.world.minute < pool.chapter.minutes() {
            pool.go(pool.world.minute + 7, u32::MAX);
            let level =
                pool.level(((pool.chapter.start + i64::from(pool.world.minute)) * 60) as f64);
            for a in &pool.world.animals {
                match a.kind() {
                    Kind::Lumpfish if a.doing == Doing::Rest => clinging += 1,
                    Kind::Limpet => {
                        assert!(a.at.dist(a.home) < 160.0, "{label}: {}", a.who.full());
                        home += i32::from(a.at.dist(a.home) < 4.0);
                    }
                    Kind::Sandpiper => {
                        birds += 1;
                        assert!(pool.world.minute - a.came < 60, "{label}");
                        let depth = level as f32 - pool.rock().at(a.at);
                        assert!(depth < 60.0, "{label}: a bird {depth} mm deep");
                    }
                    _ => {}
                }
            }
            assert!(pool.world.count(Kind::Sandpiper) <= 1, "{label}");
        }
        assert!(home > 1000, "{label}: limpets are never home");
        // Pool 6 to 11 are from May to October or close to it.
        match pool.chapter.number() {
            7..=10 => assert!(clinging > 100 && birds == 0, "{label}: {clinging} {birds}"),
            1..=4 | 13 => assert!(clinging == 0 && birds > 0, "{label}: {clinging} {birds}"),
            _ => {}
        }
        assert!((1..=8).contains(&pool.world.count(Kind::Limpet)), "{label}");
        held_on += pool.log.iter().filter(|e| e.what == What::HeldOn).count();
        swallowed += pool
            .log
            .iter()
            .filter(|e| e.what == What::Ate && e.who.is_some_and(|w| w.kind == Kind::Sandpiper))
            .count();
    }
    assert!(held_on > 3, "{held_on}");
    assert!(swallowed > 10, "{swallowed}");
}

/// Horseshoe crabs come in pairs around the new and full moons from May to early
/// July, lay eggs, and are off again with the same tide.
#[test]
fn horseshoe_crabs_come_to_lay_eggs() {
    let mut laid = 0;
    for moon in 0..13 {
        let mut pool = pool_of(&QUONNIE, CHRISTMAS + moon * 30 * DAY);
        let mut together = 0;
        while pool.world.minute < pool.chapter.minutes() {
            pool.go(pool.world.minute + 5, u32::MAX);
            let here = |a: &&tidepool_sim::animal::Animal| a.kind() == Kind::Horseshoe;
            let pair: Vec<_> = pool.world.animals.iter().filter(here).collect();
            let label = format!("pool {} at {}", pool.chapter.number(), pool.world.minute);
            assert!(
                pair.is_empty() || pair.len() == 2,
                "{label}: {}",
                pair.len()
            );
            if let [female, male] = pair[..] {
                together += 1;
                assert!(pool.world.minute - female.came < 5 * 60, "{label}: stays");
                assert_eq!(male.target, female.id(), "{label}");
                assert!(male.at.dist(female.at) < 200.0, "{label}: lost her");
            }
        }
        // Pool 6 begins in early May, and pool 8 in early July.
        if !(5..=8).contains(&pool.chapter.number()) {
            assert_eq!(together, 0, "pool {}", pool.chapter.number());
        }
        laid += pool.log.iter().filter(|e| e.what == What::Laid).count();
    }
    assert!((8..60).contains(&laid), "{laid}");
}

/// Runs a few whole moons and checks what has to hold in any of them.
#[test]
fn life_goes_on() {
    for moon in 0..6 {
        let mut pool = pool_of(&QUONNIE, CHRISTMAS + moon * 59 * DAY);
        let mut poses = Vec::new();
        let day = 24 * 60;
        for today in 1..pool.chapter.minutes() / day {
            pool.go(today * day, u32::MAX);
            let world = &pool.world;
            let count = |kind| world.count(kind);
            let label = format!("pool {} on day {today}", pool.chapter.number());
            assert!((20..=70).contains(&count(Kind::Barnacle)), "{label}");
            assert!((8..=40).contains(&count(Kind::Mussel)), "{label}");
            assert!((5..=20).contains(&count(Kind::Periwinkle)), "{label}");
            assert!((1..=8).contains(&count(Kind::Anemone)), "{label}");
            assert!(count(Kind::Hermit) >= 1, "{label}");
            assert!(world.animals.len() < 200, "{label}");
            assert!(world.animals.is_sorted_by_key(|a| a.id()), "{label}");
            pose::frame(&pool, 0.4, true, &mut poses);
            for a in poses.chunks(pose::FIELDS) {
                assert!(a.iter().all(|n| n.is_finite()), "{label}: {a:?}");
                assert!((0.0..=1200.0).contains(&a[2]), "{label}: {a:?}");
                assert!((0.0..=800.0).contains(&a[3]), "{label}: {a:?}");
            }
        }
        let happened = |test: fn(What) -> bool| pool.log.iter().any(|e| test(e.what));
        assert!(happened(|w| w == What::Moved), "nobody changed shells");
        assert!(happened(|w| w == What::Molted), "no crab grew");
        for event in &pool.log {
            let text = event.text();
            assert!(text.ends_with('.') && !text.contains(['"', '\\']), "{text}");
            assert!(text.starts_with(char::is_uppercase), "{text}");
            // "Sheave the green crab", or "A mussel": never both.
            assert!(!text.contains(", a ") && !text.contains("  "), "{text}");
        }
    }
}

/// Those that need water are not left on dry rock for long.
#[test]
fn nobody_is_stranded() {
    // Two in winter, and one in summer.
    for time in [0, 30, 210] {
        for place in PLACES {
            stranded_in(pool_of(place, CHRISTMAS + time * DAY));
        }
    }
}

fn stranded_in(mut pool: Pool) {
    let mut dry = std::collections::HashMap::new();
    for minute in 1..20_000 {
        pool.go(minute, 1);
        let level = pool.level(((pool.chapter.start + i64::from(minute)) * 60) as f64) as f32;
        for a in &pool.world.animals {
            let out = a.kind().needs_water()
                && a.kind() != Kind::Star
                && a.held == 0
                && a.doing != tidepool_sim::animal::Doing::Eat
                && pool.rock().at(a.at) > level;
            let minutes = dry.entry(a.id()).or_insert(0);
            *minutes = if out { *minutes + 1 } else { 0 };
            assert!(*minutes < 90, "{} at {minute}", a.who.full());
        }
    }
}

/// A pool with a reading for every hour of it, by how many hours in it is.
fn measured(time: i64, reading: impl Fn(f64) -> [i32; 4]) -> Pool {
    measured_in(&QUONNIE, time, reading)
}

fn measured_in(place: &'static Place, time: i64, reading: impl Fn(f64) -> [i32; 4]) -> Pool {
    let mut pool = pool_of(place, time);
    for hour in 0..=i64::from(pool.chapter.minutes() / 60) {
        let [water, wind, cloud, surge] = reading(hour as f64).map(Some);
        pool.read(Reading {
            from: (pool.chapter.start * 60).div_euclid(3600) * 3600 + hour * 3600,
            water,
            wind,
            cloud,
            surge,
            waves: wind,
        });
    }
    pool
}

/// Wind, clouds, and a sea that stands higher and lower, with a storm in between.
fn mixed(water: i32) -> impl Fn(f64) -> [i32; 4] {
    move |hour| {
        let slow = (hour / 29.0).sin();
        let storm = (-((hour - 300.0) / 18.0).powi(2)).exp();
        [
            water + (8.0 * (hour / 100.0).sin()) as i32,
            (150.0 + 100.0 * slow + 500.0 * storm) as i32,
            (50.0 + 50.0 * slow) as i32,
            (120.0 * slow + 700.0 * storm) as i32,
        ]
    }
}

/// A page that was open all along, and got every reading in its hour or some of
/// them late, shows what one that opens later does.
#[test]
fn late_readings_come_to_the_same() {
    let end = 9_000;
    let mut all = measured(CHRISTMAS, mixed(95));
    all.go(end, u32::MAX);
    let mut known = Vec::new();
    for hour in 0..150 {
        let [water, wind, cloud, surge] = mixed(95)(f64::from(hour)).map(Some);
        known.push(Reading {
            from: (all.chapter.start * 60).div_euclid(3600) * 3600 + i64::from(hour) * 3600,
            water,
            wind,
            cloud,
            surge,
            waves: wind,
        });
    }
    let mut open = pool_of(&QUONNIE, CHRISTMAS);
    let mut went_back = 0;
    for (hour, reading) in known.iter().enumerate() {
        open.go(open.chapter.minute_of(reading.from), u32::MAX);
        // The connection was gone for a while.
        if !(40..50).contains(&hour) {
            went_back += u32::from(open.read(*reading));
        }
        if hour == 60 {
            for late in &known[40..50] {
                went_back += u32::from(open.read(*late));
            }
        }
    }
    assert!((1..=10).contains(&went_back), "{went_back}");
    open.go(end, u32::MAX);
    let mut whole = pool_of(&QUONNIE, CHRISTMAS);
    for reading in &known {
        assert!(!whole.read(*reading));
    }
    whole.go(end, u32::MAX);
    assert_eq!(open.world.fingerprint(), whole.world.fingerprint());
    assert_eq!(open.before.fingerprint(), whole.before.fingerprint());
    assert_eq!(open.log.len(), whole.log.len());
    let mut without = pool_of(&QUONNIE, CHRISTMAS);
    without.go(end, u32::MAX);
    assert_ne!(open.world.fingerprint(), without.world.fingerprint());
}

/// Whatever is measured, the pool lives through it.
#[test]
fn life_goes_on_in_any_weather() {
    for (time, water) in [(0, 10), (30, 40), (60, -10), (150, 130), (210, 240)] {
        let pool = measured(CHRISTMAS + time * DAY, mixed(water));
        let label = format!("pool {} at {water}", pool.chapter.number());
        stranded_in(pool);
        let mut pool = measured(CHRISTMAS + time * DAY, mixed(water));
        pool.go(pool.chapter.minutes(), u32::MAX);
        let world = &pool.world;
        for (kind, least, most) in [
            (Kind::Barnacle, 15, 70),
            (Kind::Mussel, 5, 40),
            (Kind::Periwinkle, 4, 20),
            (Kind::Anemone, 1, 9),
            (Kind::Limpet, 1, 8),
        ] {
            let count = world.count(kind);
            assert!((least..=most).contains(&count), "{label}: {count} {kind:?}");
        }
    }
}

/// A storm holds the sea over the rim, and a sea that stands low leaves the pool
/// alone at high water.
#[test]
fn the_sea_stands_where_it_was_measured() {
    let highs = |surge| {
        let pool = measured(CHRISTMAS, |_| [90, 100, 0, surge]);
        let (mut time, mut dry, mut wet) = ((pool.chapter.start * 60) as f64 + 7_200.0, 0, 0);
        while time < (pool.chapter.end * 60) as f64 {
            if pool.level(time) > 0.0 {
                wet += 1
            } else {
                dry += 1
            }
            time += 600.0;
        }
        f64::from(wet) / f64::from(wet + dry)
    };
    assert!(highs(-500) < 0.02 && (0.4..0.6).contains(&highs(0)) && highs(700) > 0.98);
}

/// The water decides when the visitors of a season come.
#[test]
fn warm_and_cold_years_differ() {
    let came = |time, water, kind| {
        let mut pool = measured(CHRISTMAS + time * DAY, |_| [water, 100, 20, 0]);
        pool.go(pool.chapter.minutes(), u32::MAX);
        let is = |e: &&tidepool_sim::log::Event| {
            e.what == What::Came && e.who.is_some_and(|w| w.kind == kind)
        };
        pool.log.iter().filter(is).count()
    };
    // Horseshoe crabs in the middle of May.
    let may = 145;
    assert_eq!(came(may, 100, Kind::Horseshoe), 0);
    assert!(came(may, 150, Kind::Horseshoe) > 0);
    // Lumpfish stay on in a warm November, and sandpipers come by the calendar.
    let november = 325;
    assert_eq!(came(november, 90, Kind::Lumpfish), 0);
    assert!(came(november, 140, Kind::Lumpfish) > 0);
    assert!(came(november, 140, Kind::Sandpiper) > 0);
    let fish = |water| {
        (0..4)
            .map(|m| came(m * 30, water, Kind::Fish))
            .sum::<usize>()
    };
    assert!(fish(100) > fish(20), "{} {}", fish(100), fish(20));
}

/// Rules without some kinds in them.
fn without(kinds: &[Kind]) -> Rules {
    let mut rules = Rules::built_in(&QUONNIE, Simulation::LATEST);
    for kind in kinds.iter().copied() {
        for what in [Trait::Start, Trait::Come] {
            rules.kinds[kind as usize][what as usize] = 0.0;
        }
    }
    rules
}

/// Other numbers for the animals count from their time on, and what happened
/// before it stays.
#[test]
fn rules_leave_the_past_alone() {
    let mut plain = pool_of(&QUONNIE, CHRISTMAS);
    let from = (plain.chapter.start + 6_000) * 60;
    let mut ruled = pool_of(&QUONNIE, CHRISTMAS);
    assert!(!ruled.rule(from, without(&[Kind::Shrimp])));
    for minute in [6_000, 20_000] {
        plain.go(minute, u32::MAX);
        ruled.go(minute, u32::MAX);
        let same = plain.world.fingerprint() == ruled.world.fingerprint();
        assert_eq!(same, minute == 6_000, "{minute}");
    }
    // Nobody writes about shrimp, so count them once the last ones left or got eaten.
    assert!(plain.world.count(Kind::Shrimp) > 0);
    assert_eq!(ruled.world.count(Kind::Shrimp), 0);

    // The same when a page hears of them too late.
    assert!(plain.rule(from, without(&[Kind::Shrimp])));
    assert!(!plain.rule(from, without(&[Kind::Shrimp])));
    plain.go(20_000, u32::MAX);
    assert_eq!(plain.world.fingerprint(), ruled.world.fingerprint());
    assert_eq!(plain.log.len(), ruled.log.len());
}

/// Rules from before a pool decide what it begins with too.
#[test]
fn a_pool_begins_with_the_rules_of_its_time() {
    let mut pool = pool_of(&QUONNIE, CHRISTMAS);
    pool.go(5_000, u32::MAX);
    assert!(pool.world.count(Kind::Crab) > 0);
    assert!(pool.rule(
        pool.chapter.start * 60 - 7_200,
        without(&[Kind::Crab, Kind::ShoreCrab])
    ));
    assert_eq!((pool.world.minute, pool.log.len()), (0, 1));
    for minute in (0..20_000).step_by(500) {
        pool.go(minute, u32::MAX);
        assert_eq!(pool.world.count(Kind::Crab), 0);
    }
    // Before there are any, those of the simulation count.
    let mut same = pool_of(&QUONNIE, CHRISTMAS);
    let mut told = pool_of(&QUONNIE, CHRISTMAS);
    told.rule(told.chapter.start * 60 - 7_200, without(&[]));
    for pool in [&mut same, &mut told] {
        pool.go(5_000, u32::MAX);
    }
    assert_eq!(same.world.fingerprint(), told.world.fingerprint());
}

fn came(pool: &Pool, kind: Kind) -> usize {
    let is = |e: &&tidepool_sim::log::Event| {
        e.what == What::Came && e.who.is_some_and(|w| w.kind == kind)
    };
    pool.log.iter().filter(is).count()
}

/// A year in Monterey: what has to hold at any time, and what happens at some.
#[test]
fn life_goes_on_in_monterey() {
    use tidepool_sim::animal::Doing;
    let mut octopuses = 0;
    let mut happened = std::collections::HashSet::new();
    for moon in 0..12 {
        let mut pool = pool_of(&MONTEREY, CHRISTMAS + moon * 30 * DAY);
        let mut poses = Vec::new();
        let (mut octopus, mut shrimp, mut days) = (0, 0, 0);
        while pool.world.minute < pool.chapter.minutes() {
            pool.go(pool.world.minute + 60, u32::MAX);
            let label = format!("pool {} at {}", pool.chapter.number(), pool.world.minute);
            let world = &pool.world;
            let count = |kind| world.count(kind);
            for (kind, least, most) in [
                (Kind::Grass, 4, 5),
                (Kind::Weed, 3, 5),
                (Kind::Barnacle, 20, 70),
                (Kind::Mussel, 6, 40),
                (Kind::Green, 1, 5),
                (Kind::Cluster, 5, 32),
                (Kind::Turban, 5, 22),
                (Kind::Urchin, 1, 10),
                (Kind::Ochre, 0, 3),
                (Kind::Striped, 0, 6),
                (Kind::Sculpin, 0, 6),
                (Kind::Hermit, 1, 10),
                (Kind::Limpet, 1, 10),
                (Kind::Octopus, 0, 1),
                (Kind::Oystercatcher, 0, 1),
            ] {
                let there = count(kind);
                assert!((least..=most).contains(&there), "{label}: {there} {kind:?}");
            }
            assert!(
                world.animals.iter().all(|a| pool.place.has(a.kind())),
                "{label}"
            );
            octopus += count(Kind::Octopus);
            shrimp += count(Kind::Shrimp);
            days += 1;
            pose::frame(&pool, 0.4, true, &mut poses);
            for a in poses.chunks(pose::FIELDS) {
                assert!(a.iter().all(|n| n.is_finite()), "{label}: {a:?}");
            }
            for a in &world.animals {
                let depth = pool.level(((pool.chapter.start + i64::from(world.minute)) * 60) as f64)
                    as f32
                    - pool.rock().at(a.at);
                match a.kind() {
                    Kind::Oystercatcher => assert!(depth < 90.0, "{label}: {depth} mm deep"),
                    Kind::Sculpin if a.doing == Doing::Hide => {
                        assert!(a.at.dist(a.home) < 12.0, "{label}: hides away from home");
                    }
                    _ => {}
                }
            }
        }
        assert!(
            octopus < days * 2 / 3,
            "pool {}: it never leaves",
            pool.chapter.number()
        );
        assert!(
            shrimp > days,
            "pool {}: {shrimp} shrimp",
            pool.chapter.number()
        );
        octopuses += came(&pool, Kind::Octopus);
        for event in &pool.log {
            let text = event.text();
            assert!(text.ends_with('.') && !text.contains(['"', '\\']), "{text}");
            assert!(text.starts_with(char::is_uppercase), "{text}");
            assert!(!text.contains(", a ") && !text.contains("  "), "{text}");
            happened.insert((
                event.who.map(|w| w.kind as u8),
                std::mem::discriminant(&event.what),
            ));
        }
        // Another place, another pool.
        let pond = pool_of(&QUONNIE, CHRISTMAS + moon * 30 * DAY);
        assert_ne!(pond.rock().heights, pool.rock().heights);
    }
    assert!((6..40).contains(&octopuses), "{octopuses} octopuses");
    for (kind, what) in [
        (Kind::Ochre, What::Ate),
        (Kind::Octopus, What::Ate),
        (Kind::Oystercatcher, What::Ate),
        (Kind::Sculpin, What::Ate),
        (Kind::Opal, What::Nibbled),
        (Kind::Cluster, What::Split),
        (Kind::Rose, What::Laid),
        (Kind::Striped, What::Molted),
        (Kind::Hermit, What::Moved),
    ] {
        let one = (Some(kind as u8), std::mem::discriminant(&what));
        assert!(happened.contains(&one), "{kind:?} never {what:?}");
    }
}

/// A year on Oahu: what has to hold at any time, and what happens at some.
#[test]
fn life_goes_on_on_oahu() {
    use tidepool_sim::animal::Doing;
    let mut happened = std::collections::HashSet::new();
    let (mut morays, mut leaps, mut birds) = (0, 0, 0);
    let (mut covered, mut hours, mut highest) = (0, 0, 0.0_f64);
    let mut spawned = std::collections::BTreeSet::new();
    for moon in 0..12 {
        let mut pool = pool_of(&OAHU, CHRISTMAS + moon * 30 * DAY);
        let mut poses = Vec::new();
        let (mut apart, mut schools) = (0.0, 0);
        while pool.world.minute < pool.chapter.minutes() {
            pool.go(pool.world.minute + 60, u32::MAX);
            let label = format!("pool {} at {}", pool.chapter.number(), pool.world.minute);
            let world = &pool.world;
            let unix = ((pool.chapter.start + i64::from(world.minute)) * 60) as f64;
            let level = pool.level(unix);
            hours += 1;
            covered += i32::from(level > 0.0);
            highest = highest.max(level);
            assert_eq!(world.gull, 0, "{label}: a gull in Hawaii");
            for (kind, least, most) in [
                (Kind::Limu, 4, 6),
                (Kind::Coral, 2, 4),
                (Kind::Nerite, 5, 30),
                (Kind::Opihi, 1, 9),
                (Kind::Borer, 5, 13),
                (Kind::Helmet, 1, 7),
                (Kind::Cowrie, 1, 4),
                (Kind::Drupe, 0, 3),
                (Kind::Aama, 0, 6),
                (Kind::Blenny, 0, 5),
                (Kind::Tang, 0, 7),
                (Kind::Brittle, 2, 5),
                (Kind::Cucumber, 1, 2),
                (Kind::Hermit, 1, 11),
                (Kind::Moray, 0, 1),
                (Kind::Turnstone, 0, 1),
            ] {
                let there = world.count(kind);
                assert!((least..=most).contains(&there), "{label}: {there} {kind:?}");
            }
            pose::frame(&pool, 0.4, true, &mut poses);
            for a in poses.chunks(pose::FIELDS) {
                assert!(a.iter().all(|n| n.is_finite()), "{label}: {a:?}");
            }
            let mut school = Vec::new();
            for a in &world.animals {
                assert!(pool.place.has(a.kind()), "{label}");
                match a.kind() {
                    Kind::Cucumber => {
                        let ground = pool.rock().at(a.at);
                        assert!(ground < -80.0, "{label}: a sea cucumber at {ground} mm");
                    }
                    Kind::Turnstone => {
                        let depth = level as f32 - pool.rock().at(a.at);
                        assert!(depth < 60.0, "{label}: a bird {depth} mm deep");
                    }
                    Kind::Tang if a.doing == Doing::Graze => school.push(a.at),
                    _ => {}
                }
            }
            if let [first, others @ ..] = &school[..] {
                for other in others {
                    apart += first.dist(*other);
                    schools += 1;
                }
            }
        }
        let apart = apart / schools as f32;
        assert!(
            apart < 130.0,
            "pool {}: {apart} mm apart",
            pool.chapter.number()
        );
        morays += came(&pool, Kind::Moray);
        for event in &pool.log {
            let text = event.text();
            assert!(text.ends_with('.') && !text.contains(['"', '\\']), "{text}");
            assert!(text.starts_with(char::is_uppercase), "{text}");
            assert!(!text.contains(", a ") && !text.contains("  "), "{text}");
            leaps += i32::from(event.what == What::Leapt);
            birds += i32::from(
                event.what == What::Came && event.who.is_some_and(|w| w.kind == Kind::Turnstone),
            );
            if event.what == What::Spawned {
                spawned.insert(pool.chapter.number());
            }
            happened.insert((
                event.who.map(|w| w.kind as u8),
                std::mem::discriminant(&event.what),
            ));
        }
    }
    let share = f64::from(covered) / f64::from(hours);
    assert!((0.42..0.58).contains(&share), "{share}");
    assert!((450.0..750.0).contains(&highest), "{highest} mm");
    assert!((5..40).contains(&morays), "{morays} morays");
    assert!((60..700).contains(&leaps), "{leaps} leaps");
    assert!((10..120).contains(&birds), "{birds} turnstones");
    // After the full moons of April, May, and perhaps June.
    assert!((1..=3).contains(&spawned.len()), "{spawned:?}");
    assert!(spawned.iter().all(|n| (4..=7).contains(n)), "{spawned:?}");
    for (kind, what) in [
        (Kind::Drupe, What::Ate),
        (Kind::Aama, What::Ate),
        (Kind::Aama, What::Molted),
        (Kind::Moray, What::Ate),
        (Kind::Turnstone, What::Ate),
        (Kind::Hermit, What::Moved),
        (Kind::Tang, What::Left),
    ] {
        let one = (Some(kind as u8), std::mem::discriminant(&what));
        assert!(happened.contains(&one), "{kind:?} never {what:?}");
    }
}

/// Fast and slow by how far the water is from what is usual there, not in the pond.
#[test]
fn life_goes_on_on_oahu_in_any_weather() {
    for (time, water) in [(0, 225), (120, 245), (210, 275)] {
        let pool = measured_in(&OAHU, CHRISTMAS + time * DAY, mixed(water));
        let label = format!("pool {} at {water}", pool.chapter.number());
        stranded_in(pool);
        let mut pool = measured_in(&OAHU, CHRISTMAS + time * DAY, mixed(water));
        pool.go(pool.chapter.minutes(), u32::MAX);
        for (kind, least, most) in [
            (Kind::Nerite, 5, 30),
            (Kind::Opihi, 1, 9),
            (Kind::Helmet, 1, 7),
            (Kind::Borer, 5, 13),
            (Kind::Hermit, 1, 11),
        ] {
            let count = pool.world.count(kind);
            assert!((least..=most).contains(&count), "{label}: {count} {kind:?}");
        }
    }
}

/// A year in Bar Harbor: what has to hold at any time, and what happens at some.
#[test]
fn life_goes_on_in_bar_harbor() {
    use tidepool_sim::animal::Doing;
    let mut happened = std::collections::HashSet::new();
    let (mut lobsters, mut birds, mut on_sponges) = (0, 0, 0);
    let (mut covered, mut hours, mut highest) = (0, 0, 0.0_f64);
    for moon in 0..12 {
        let mut pool = pool_of(&BAR_HARBOR, CHRISTMAS + moon * 30 * DAY);
        let mut poses = Vec::new();
        while pool.world.minute < pool.chapter.minutes() {
            pool.go(pool.world.minute + 60, u32::MAX);
            let label = format!("pool {} at {}", pool.chapter.number(), pool.world.minute);
            let world = &pool.world;
            let unix = ((pool.chapter.start + i64::from(world.minute)) * 60) as f64;
            let level = pool.level(unix);
            hours += 1;
            covered += i32::from(level > 0.0);
            highest = highest.max(level);
            for (kind, least, most) in [
                (Kind::Weed, 6, 8),
                (Kind::Moss, 6, 9),
                (Kind::Kelp, 2, 3),
                (Kind::Crumb, 3, 4),
                (Kind::Barnacle, 15, 70),
                (Kind::Mussel, 5, 40),
                (Kind::Anemone, 1, 8),
                (Kind::Dahlia, 1, 3),
                (Kind::Periwinkle, 5, 20),
                (Kind::Smooth, 3, 16),
                (Kind::Dogwhelk, 0, 9),
                (Kind::GreenUrchin, 1, 7),
                (Kind::Limpet, 1, 8),
                (Kind::Star, 0, 2),
                (Kind::BloodStar, 0, 2),
                (Kind::Crab, 0, 3),
                (Kind::Hermit, 1, 9),
                (Kind::Gunnel, 0, 4),
                (Kind::Lobster, 0, 1),
                (Kind::Sandpiper, 0, 1),
            ] {
                let there = world.count(kind);
                assert!((least..=most).contains(&there), "{label}: {there} {kind:?}");
            }
            pose::frame(&pool, 0.4, true, &mut poses);
            for a in poses.chunks(pose::FIELDS) {
                assert!(a.iter().all(|n| n.is_finite()), "{label}: {a:?}");
            }
            let sun = tidepool_sim::sky::sun_altitude(pool.place, unix);
            for a in &world.animals {
                assert!(pool.place.has(a.kind()), "{label}");
                match a.kind() {
                    // By day it only looks for a hole, or leaves.
                    Kind::Lobster if sun > 0.0 => {
                        assert!(!matches!(a.doing, Doing::Seek), "{label}: out by day");
                    }
                    Kind::BloodStar if a.doing == Doing::Graze => {
                        let near = |b: &&tidepool_sim::animal::Animal| {
                            b.kind() == Kind::Crumb && b.at.dist(a.at) < 90.0
                        };
                        assert!(world.animals.iter().any(|b| near(&b)), "{label}: no sponge");
                        on_sponges += 1;
                    }
                    Kind::Sandpiper => {
                        let depth = level as f32 - pool.rock().at(a.at);
                        assert!(depth < 60.0, "{label}: a bird {depth} mm deep");
                    }
                    _ => {}
                }
            }
        }
        lobsters += came(&pool, Kind::Lobster);
        birds += came(&pool, Kind::Sandpiper);
        for event in &pool.log {
            let text = event.text();
            assert!(text.ends_with('.') && !text.contains(['"', '\\']), "{text}");
            assert!(text.starts_with(char::is_uppercase), "{text}");
            assert!(!text.contains(", a ") && !text.contains("  "), "{text}");
            let soft = text.contains("lumpfish") || text.contains("shrimp");
            assert!(!soft || !text.contains("cracked"), "{text}");
            happened.insert((
                event.who.map(|w| w.kind as u8),
                std::mem::discriminant(&event.what),
            ));
        }
    }
    let share = f64::from(covered) / f64::from(hours);
    assert!((0.45..0.55).contains(&share), "{share}");
    assert!((2_000.0..2_700.0).contains(&highest), "{highest} mm");
    assert!((10..80).contains(&lobsters), "{lobsters} lobsters");
    assert!((10..160).contains(&birds), "{birds} sandpipers");
    assert!(on_sponges > 500, "{on_sponges}");
    for (kind, what) in [
        (Kind::Dogwhelk, What::Ate),
        (Kind::Star, What::Ate),
        (Kind::Lobster, What::Ate),
        (Kind::Gunnel, What::Ate),
        (Kind::Dahlia, What::Ate),
        (Kind::Sandpiper, What::Ate),
        (Kind::Crab, What::Molted),
        (Kind::Hermit, What::Moved),
        (Kind::Lumpfish, What::Came),
        (Kind::BloodStar, What::Left),
    ] {
        let one = (Some(kind as u8), std::mem::discriminant(&what));
        assert!(happened.contains(&one), "{kind:?} never {what:?}");
    }
}

/// How many of each there are at any hour of Porthleven's pool, from least to most.
const LIMITS: [(Kind, usize, usize); 15] = [
    (Kind::Barnacle, 20, 100),
    (Kind::Mussel, 1, 20),
    (Kind::Coralweed, 12, 22),
    (Kind::Fork, 2, 8),
    (Kind::Limpet, 2, 10),
    (Kind::Topshell, 1, 12),
    (Kind::Beadlet, 2, 10),
    (Kind::Snakelocks, 1, 6),
    (Kind::Hermit, 1, 9),
    (Kind::Crab, 0, 3),
    (Kind::Shrimp, 0, 14),
    (Kind::Cushion, 0, 5),
    (Kind::Shanny, 0, 6),
    (Kind::Goby, 0, 3),
    (Kind::Sucker, 0, 2),
];

/// Three months in Porthleven, from five different starts: what has to hold at any time, and what
/// happens at some. The counts of each kind after one and after three months are printed.
#[test]
fn life_goes_on_in_porthleven() {
    use tidepool_sim::animal::Doing;
    use tidepool_sim::chapter::Chapter;
    use tidepool_sim::checkpoint::Checkpoint;
    let mut happened = std::collections::HashSet::new();
    let (mut covered, mut hours) = (0, 0);
    let (mut fought, mut suckers) = (0, 0);
    let mut meals = std::collections::BTreeMap::new();
    let mut fed = [(0.0, 0_u32); tidepool_sim::animal::KINDS.len()];
    let mut range = [(usize::MAX, 0); tidepool_sim::animal::KINDS.len()];
    for start in [0, 45, 100, 200, 300] {
        let mut chapter = Chapter::at(&PORTHLEVEN, CHRISTMAS + start * DAY);
        let mut first = Checkpoint::fresh(&PORTHLEVEN, chapter.start, Simulation::LATEST);
        for month in 1..=3 {
            let mut pool = Pool::from(&PORTHLEVEN, chapter, first).unwrap();
            let mut poses = Vec::new();
            for minute in (60..=chapter.minutes()).step_by(60) {
                pool.go(minute, u32::MAX);
                let label = format!("start {start}, month {month}, minute {minute}");
                let world = &pool.world;
                let unix = (pool.minute() * 60) as f64;
                let level = pool.level(unix);
                hours += 1;
                covered += i32::from(level > 0.0);
                for (kind, _, _) in LIMITS {
                    let there = world.count(kind);
                    let (low, high) = &mut range[kind as usize];
                    (*low, *high) = ((*low).min(there), (*high).max(there));
                }
                assert!(world.animals.len() < 220, "{label}");
                pose::frame(&pool, 0.4, true, &mut poses);
                for a in poses.chunks(pose::FIELDS) {
                    assert!(a.iter().all(|n| n.is_finite()), "{label}: {a:?}");
                }
                for a in &world.animals {
                    assert!(pool.place.has(a.kind()), "{label}");
                    match a.kind() {
                        // It settled where water stays, and never closes.
                        Kind::Snakelocks => {
                            let ground = pool.rock().at(a.at);
                            assert!(ground < -79.0, "{label}: snakelocks on rock at {ground}");
                            assert_ne!(a.doing, Doing::Shut, "{label}: a snakelocks closed");
                        }
                        Kind::Topshell | Kind::Cushion => {
                            let (sum, n) = &mut fed[a.kind() as usize];
                            (*sum, *n) = (*sum + f64::from(a.food), *n + 1);
                        }
                        // Not one that is still on its way in from the sea.
                        Kind::Sucker
                            if a.doing == Doing::Wander
                                && a.until > world.minute
                                && a.came + 240 < world.minute =>
                        {
                            assert!(a.at.dist(a.home) < 120.0, "{label}: a sucker is far away");
                        }
                        _ => {}
                    }
                }
            }
            println!(
                "start {start}, after {month} month(s): {}",
                tidepool_sim::animal::KINDS
                    .into_iter()
                    .filter(|kind| pool.world.count(*kind) > 0)
                    .map(|kind| format!("{kind:?}={}", pool.world.count(kind)))
                    .collect::<Vec<_>>()
                    .join(" ")
            );
            for event in &pool.log {
                let text = event.text_in(pool.place);
                assert!(text.ends_with('.') && !text.contains(['"', '\\']), "{text}");
                assert!(text.starts_with(char::is_uppercase), "{text}");
                assert!(!text.contains(", a ") && !text.contains("  "), "{text}");
                assert!(text.is_ascii() && !text.contains(" - "), "{text}");
                // Its own words, and none of Rhode Island's.
                assert!(
                    !text.contains("green crab") && !text.contains("shrimp"),
                    "{text}"
                );
                fought += i32::from(event.what == What::Fought);
                let sucker = event.who.is_some_and(|w| w.kind == Kind::Sucker);
                suckers += i32::from(sucker && event.what == What::Came);
                let hungry = matches!(
                    event.who.map(|w| w.kind),
                    Some(Kind::Topshell | Kind::Cushion)
                );
                assert!(!(hungry && event.what == What::Starved), "{text}");
                if let (What::Ate, Some(who), Some(other)) = (event.what, event.who, event.other) {
                    let meal = format!("{:?} ate {:?}", who.kind, other.kind);
                    *meals.entry(meal).or_insert(0) += 1;
                }
                happened.insert((
                    event.who.map(|w| w.kind as u8),
                    std::mem::discriminant(&event.what),
                ));
            }
            first = Checkpoint::carried(chapter.end, Simulation::LATEST, Some(pool.world));
            chapter = chapter.next(&PORTHLEVEN);
        }
    }
    println!("in fifteen months: {meals:?}, {suckers} suckers came, {fought} fights");
    let ate = |who: Kind, other: Kind| *meals.get(&format!("{who:?} ate {other:?}")).unwrap_or(&0);
    // Prawns are fast, so an anemone doesn't catch many of them.
    for (kind, most) in [(Kind::Snakelocks, 1_000), (Kind::Beadlet, 400)] {
        let prawns = ate(kind, Kind::Shrimp);
        assert!((20..most).contains(&prawns), "{kind:?} ate {prawns} prawns");
    }
    // Barnacles before mussels, and for a shanny before anything else.
    assert!(ate(Kind::Dogwhelk, Kind::Barnacle) > 3 * ate(Kind::Dogwhelk, Kind::Mussel));
    assert_eq!(
        ate(Kind::Shanny, Kind::Shrimp) + ate(Kind::Shanny, Kind::Crab),
        0
    );
    assert!(suckers < 12, "{suckers} suckers came");
    let wrong: Vec<String> = LIMITS
        .into_iter()
        .map(|(kind, least, most)| (kind, least, most, range[kind as usize]))
        .filter(|(_, least, most, (low, high))| low < least || high > most)
        .map(|(kind, least, most, (low, high))| {
            format!("{kind:?} from {low} to {high}, not {least} to {most}")
        })
        .collect();
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
    let share = f64::from(covered) / f64::from(hours);
    assert!(
        (0.4..0.6).contains(&share),
        "the sea is over the rim {share}"
    );
    // One in a few days, up to one in three weeks.
    assert!(
        (20..200).contains(&fought),
        "{fought} fights in fifteen months"
    );
    // Enough to eat: on average the stomach is over a third full.
    for kind in [Kind::Topshell, Kind::Cushion] {
        let (sum, n) = fed[kind as usize];
        assert!(
            sum / f64::from(n) > 0.35,
            "{kind:?} are hungry: {}",
            sum / f64::from(n)
        );
    }
    for (kind, what) in [
        (Kind::Hermit, What::Moved),
        (Kind::Crab, What::Molted),
        (Kind::Topshell, What::Came),
        (Kind::Shanny, What::Ate),
        (Kind::Turnstone, What::Ate),
    ] {
        let one = (Some(kind as u8), std::mem::discriminant(&what));
        assert!(happened.contains(&one), "{kind:?} never {what:?}");
    }
}

/// From cold to warm water, with a storm in each.
#[test]
fn life_goes_on_in_porthleven_in_any_weather() {
    for (time, water) in [(0, 80), (60, 50), (120, 120), (210, 180)] {
        let pool = measured_in(&PORTHLEVEN, CHRISTMAS + time * DAY, mixed(water));
        let label = format!("pool {} at {water}", pool.chapter.number());
        stranded_in(pool);
        let mut pool = measured_in(&PORTHLEVEN, CHRISTMAS + time * DAY, mixed(water));
        pool.go(pool.chapter.minutes(), u32::MAX);
        for (kind, least, most) in [
            (Kind::Barnacle, 8, 100),
            (Kind::Mussel, 1, 20),
            (Kind::Coralweed, 12, 22),
            (Kind::Topshell, 1, 12),
            (Kind::Beadlet, 2, 10),
            (Kind::Snakelocks, 1, 6),
            (Kind::Limpet, 1, 10),
        ] {
            let count = pool.world.count(kind);
            assert!((least..=most).contains(&count), "{label}: {count} {kind:?}");
        }
    }
}

/// From ice on the shore to the warmest there is, with a storm in each.
#[test]
fn life_goes_on_in_bar_harbor_in_any_weather() {
    for (time, water) in [(0, 70), (60, 15), (120, 50), (210, 150)] {
        let pool = measured_in(&BAR_HARBOR, CHRISTMAS + time * DAY, mixed(water));
        let label = format!("pool {} at {water}", pool.chapter.number());
        stranded_in(pool);
        let mut pool = measured_in(&BAR_HARBOR, CHRISTMAS + time * DAY, mixed(water));
        pool.go(pool.chapter.minutes(), u32::MAX);
        for (kind, least, most) in [
            (Kind::Barnacle, 15, 70),
            (Kind::Mussel, 5, 40),
            (Kind::Periwinkle, 4, 20),
            (Kind::Smooth, 3, 16),
            (Kind::Anemone, 1, 9),
            (Kind::Limpet, 1, 8),
            (Kind::GreenUrchin, 1, 7),
        ] {
            let count = pool.world.count(kind);
            assert!((least..=most).contains(&count), "{label}: {count} {kind:?}");
        }
    }
}

/// Hopkins' roses go up the coast in warm years, and are gone when it gets cold.
#[test]
fn roses_come_with_warm_water() {
    let roses = |water| {
        let mut pool = measured_in(&MONTEREY, CHRISTMAS, |_| [water, 100, 20, 0]);
        pool.go(pool.chapter.minutes(), u32::MAX);
        (came(&pool, Kind::Rose), pool.world.count(Kind::Rose))
    };
    assert_eq!(roses(115), (0, 0));
    let warm = roses(175);
    assert!(warm.0 > 1 && warm.1 > 0, "{warm:?}");
}

/// On the open coast it is the waves of the sea that count, and in the pond the wind.
#[test]
fn each_place_has_its_own_waves() {
    for (place, wind, waves, rough) in [
        (&QUONNIE, 0, 900, 0.0),
        (&QUONNIE, 450, 0, 1.0),
        (&MONTEREY, 900, 0, 0.0),
        (&MONTEREY, 0, 225, 0.5),
        (&MONTEREY, 0, 900, 1.0),
        (&OAHU, 900, 0, 0.0),
        (&OAHU, 0, 250, 0.5),
        (&BAR_HARBOR, 900, 0, 0.0),
        (&BAR_HARBOR, 0, 200, 0.5),
    ] {
        let mut pool = pool_of(place, CHRISTMAS);
        pool.read(Reading {
            from: CHRISTMAS - 7_200,
            wind: Some(wind),
            waves: Some(waves),
            ..Reading::default()
        });
        assert_eq!(pool.swell(CHRISTMAS as f64), rough, "{}", place.key);
    }
}

/// Those of another place are not in the rules of this one.
#[test]
fn rules_are_for_the_animals_of_a_place() {
    for place in PLACES {
        let rules = Rules::first(place);
        assert!(rules.needs <= VERSION);
        let text = rules.json(place);
        for kind in tidepool_sim::animal::KINDS {
            let name = format!(r#""{}":{{"small""#, format!("{kind:?}").to_lowercase());
            assert_eq!(
                text.contains(&name),
                place.has(kind),
                "{} {kind:?}",
                place.key
            );
            if place.has(kind) {
                assert!(rules.of(kind, Trait::Large) > 0.0, "{} {kind:?}", place.key);
            }
        }
    }
}
