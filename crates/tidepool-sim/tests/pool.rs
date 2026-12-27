use tidepool_sim::animal::Kind;
use tidepool_sim::log::What;
use tidepool_sim::pool::Pool;
use tidepool_sim::pose;
use tidepool_sim::readings::Reading;
use tidepool_sim::rules::{Rules, Trait};

/// Noon on 25 December 2026.
const CHRISTMAS: i64 = 1_798_218_000;
const DAY: i64 = 86_400;

#[test]
fn pools_follow_each_other_without_a_gap() {
    let first = Pool::at(CHRISTMAS);
    assert_eq!(first.number, 1);
    let next = Pool::at(first.end * 60);
    assert_eq!(next.number, 2);
    assert_eq!(next.start, first.end);
    assert_eq!(Pool::at(first.end * 60 - 1).number, 1);
    assert!((28..32).contains(&(i64::from(first.minutes()) * 60 / DAY)));
    // It takes high water to wash a pool.
    let washed = first.level((first.start * 60) as f64);
    assert!(washed > 100.0, "{washed} mm");
}

/// The sea gets in at every high water, and leaves the pool alone at every low one.
#[test]
fn the_sea_comes_and_goes() {
    for moon in 0..12 {
        let pool = Pool::at(CHRISTMAS + moon * 30 * DAY);
        let (mut time, end) = ((pool.start * 60) as f64, (pool.end * 60) as f64);
        let (mut low, mut high) = (f64::MAX, f64::MIN);
        while time < end {
            time = pool.tide.next(time, false);
            assert_eq!(pool.level(time), 0.0, "pool {}", pool.number);
            time = pool.tide.next(time, true);
            let level = pool.level(time);
            (low, high) = (low.min(level), high.max(level));
        }
        let label = format!("pool {}: {low:.0} to {high:.0} mm", pool.number);
        assert!(low > 60.0 && high < 600.0, "{label}");
    }
}

#[test]
fn a_moment_is_the_same_however_you_get_there() {
    let mut straight = Pool::at(CHRISTMAS);
    straight.go(9_000, u32::MAX);
    let texts = |pool: &Pool| -> Vec<String> { pool.log.iter().map(|e| e.text()).collect() };

    let mut detour = Pool::at(CHRISTMAS + 5 * DAY);
    detour.go(12_345, 7_000);
    assert_eq!(detour.world.minute, 7_000);
    detour.go(12_345, u32::MAX);
    detour.go(400, u32::MAX);
    detour.go(9_000, u32::MAX);
    assert_eq!(detour.world.fingerprint(), straight.world.fingerprint());
    assert_eq!(detour.before.fingerprint(), straight.before.fingerprint());
    assert_eq!(texts(&detour), texts(&straight));

    // On and around a kept copy.
    for minute in [8_999, 8_641, 8_640, 8_639, 1, 0] {
        detour.go(minute, u32::MAX);
        let mut fresh = Pool::at(CHRISTMAS);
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
        let mut pool = Pool::at(CHRISTMAS + moon * 30 * DAY);
        let label = format!("pool {}", pool.number);
        let (mut clinging, mut home, mut birds) = (0, 0, 0);
        while pool.world.minute < pool.minutes() {
            pool.go(pool.world.minute + 7, u32::MAX);
            let level = pool.level(((pool.start + i64::from(pool.world.minute)) * 60) as f64);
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
                        let depth = level as f32 - pool.rock.at(a.at);
                        assert!(depth < 60.0, "{label}: a bird {depth} mm deep");
                    }
                    _ => {}
                }
            }
            assert!(pool.world.count(Kind::Sandpiper) <= 1, "{label}");
        }
        assert!(home > 1000, "{label}: limpets are never home");
        // Pool 6 to 11 are from May to October or close to it.
        match pool.number {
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
        let mut pool = Pool::at(CHRISTMAS + moon * 30 * DAY);
        let mut together = 0;
        while pool.world.minute < pool.minutes() {
            pool.go(pool.world.minute + 5, u32::MAX);
            let here = |a: &&tidepool_sim::animal::Animal| a.kind() == Kind::Horseshoe;
            let pair: Vec<_> = pool.world.animals.iter().filter(here).collect();
            let label = format!("pool {} at {}", pool.number, pool.world.minute);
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
        if !(5..=8).contains(&pool.number) {
            assert_eq!(together, 0, "pool {}", pool.number);
        }
        laid += pool.log.iter().filter(|e| e.what == What::Laid).count();
    }
    assert!((8..60).contains(&laid), "{laid}");
}

/// Runs a few whole moons and checks what has to hold in any of them.
#[test]
fn life_goes_on() {
    for moon in 0..6 {
        let mut pool = Pool::at(CHRISTMAS + moon * 59 * DAY);
        let mut poses = Vec::new();
        let day = 24 * 60;
        for today in 1..pool.minutes() / day {
            pool.go(today * day, u32::MAX);
            let world = &pool.world;
            let count = |kind| world.count(kind);
            let label = format!("pool {} on day {today}", pool.number);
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
        stranded_in(Pool::at(CHRISTMAS + time * DAY));
    }
}

fn stranded_in(mut pool: Pool) {
    let mut dry = std::collections::HashMap::new();
    for minute in 1..20_000 {
        pool.go(minute, 1);
        let level = pool.level(((pool.start + i64::from(minute)) * 60) as f64) as f32;
        for a in &pool.world.animals {
            let out = a.kind().needs_water()
                && a.kind() != Kind::Star
                && a.held == 0
                && a.doing != tidepool_sim::animal::Doing::Eat
                && pool.rock.at(a.at) > level;
            let minutes = dry.entry(a.id()).or_insert(0);
            *minutes = if out { *minutes + 1 } else { 0 };
            assert!(*minutes < 90, "{} at {minute}", a.who.full());
        }
    }
}

/// A pool with a reading for every hour of it, by how many hours in it is.
fn measured(time: i64, reading: impl Fn(f64) -> [i32; 4]) -> Pool {
    let mut pool = Pool::at(time);
    for hour in 0..=i64::from(pool.minutes() / 60) {
        let [water, wind, cloud, surge] = reading(hour as f64).map(Some);
        pool.read(Reading {
            from: (pool.start * 60).div_euclid(3600) * 3600 + hour * 3600,
            water,
            wind,
            cloud,
            surge,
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

/// The pools as they were before there were readings.
#[test]
fn a_pool_without_readings_is_as_it_was() {
    for (time, known) in [
        (1_798_304_400, 0xd610_e387_3f06_1354),
        (1_813_507_200, 0x7dd0_d428_d3c5_5dd6),
    ] {
        let mut pool = Pool::at(time);
        pool.go(pool.minute_of(time), u32::MAX);
        assert_eq!(pool.world.fingerprint(), known);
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
            from: (all.start * 60).div_euclid(3600) * 3600 + i64::from(hour) * 3600,
            water,
            wind,
            cloud,
            surge,
        });
    }
    let mut open = Pool::at(CHRISTMAS);
    let mut went_back = 0;
    for (hour, reading) in known.iter().enumerate() {
        open.go(open.minute_of(reading.from), u32::MAX);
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
    let mut whole = Pool::at(CHRISTMAS);
    for reading in &known {
        assert!(!whole.read(*reading));
    }
    whole.go(end, u32::MAX);
    assert_eq!(open.world.fingerprint(), whole.world.fingerprint());
    assert_eq!(open.before.fingerprint(), whole.before.fingerprint());
    assert_eq!(open.log.len(), whole.log.len());
    let mut without = Pool::at(CHRISTMAS);
    without.go(end, u32::MAX);
    assert_ne!(open.world.fingerprint(), without.world.fingerprint());
}

/// Whatever is measured, the pool lives through it.
#[test]
fn life_goes_on_in_any_weather() {
    for (time, water) in [(0, 10), (30, 40), (60, -10), (150, 130), (210, 240)] {
        let pool = measured(CHRISTMAS + time * DAY, mixed(water));
        let label = format!("pool {} at {water}", pool.number);
        stranded_in(pool);
        let mut pool = measured(CHRISTMAS + time * DAY, mixed(water));
        pool.go(pool.minutes(), u32::MAX);
        let world = &pool.world;
        for (kind, least, most) in [
            (Kind::Barnacle, 20, 70),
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
        let (mut time, mut dry, mut wet) = ((pool.start * 60) as f64 + 7_200.0, 0, 0);
        while time < (pool.end * 60) as f64 {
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
        pool.go(pool.minutes(), u32::MAX);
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
    let mut rules = Rules::default();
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
    let mut plain = Pool::at(CHRISTMAS);
    let from = (plain.start + 6_000) * 60;
    let mut ruled = Pool::at(CHRISTMAS);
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
    let mut pool = Pool::at(CHRISTMAS);
    pool.go(5_000, u32::MAX);
    assert!(pool.world.count(Kind::Crab) > 0);
    assert!(pool.rule(
        pool.start * 60 - 7_200,
        without(&[Kind::Crab, Kind::ShoreCrab])
    ));
    assert_eq!((pool.world.minute, pool.log.len()), (0, 1));
    for minute in (0..20_000).step_by(500) {
        pool.go(minute, u32::MAX);
        assert_eq!(pool.world.count(Kind::Crab), 0);
    }
    // The first set is the one that was built in.
    let mut same = Pool::at(CHRISTMAS);
    let mut told = Pool::at(CHRISTMAS);
    told.rule(told.start * 60 - 7_200, Rules::default());
    for pool in [&mut same, &mut told] {
        pool.go(5_000, u32::MAX);
    }
    assert_eq!(same.world.fingerprint(), told.world.fingerprint());
}
