//! What cold water does to a pool (SIDE-11), by the latest simulation.

use std::collections::HashMap;
use std::ops::RangeInclusive;

use tidepool_sim::animal::{Animal, Doing, Kind};
use tidepool_sim::chapter::Chapter;
use tidepool_sim::checkpoint::Checkpoint;
use tidepool_sim::log::What;
use tidepool_sim::place::{BAR_HARBOR, Place, QUONNIE};
use tidepool_sim::pool::Pool;
use tidepool_sim::readings::Reading;
use tidepool_sim::simulation::Simulation;
use tidepool_sim::world::World;

/// Noon on 25 December 2026.
const CHRISTMAS: i64 = 1_798_218_000;
const HOUR: i64 = 3600;
const DAY: u32 = 24 * 60;

/// Measures the water in each hour of a pool, in degrees by unix seconds.
fn measure(pool: &mut Pool, degrees: impl Fn(i64) -> f64) {
    let (start, end) = (pool.chapter.start * 60, pool.chapter.end * 60);
    let first = start.div_euclid(HOUR) * HOUR;
    for from in (first..=end).step_by(HOUR as usize) {
        pool.read(Reading {
            from,
            water: Some((degrees(from) * 10.0).round() as i32),
            wind: Some(100),
            cloud: Some(40),
            surge: Some(0),
            waves: Some(80),
        });
    }
}

/// A pool whose water cools down from 13 degrees to 1 in 12 days, stays like that for a week, and warms
/// up again as fast.
fn cold_snap(place: &'static Place, simulation: Simulation) -> Pool {
    let mut pool = Pool::made(place, CHRISTMAS, simulation);
    let start = pool.chapter.start * 60;
    measure(&mut pool, |unix| {
        let day = (unix - start) as f64 / 86_400.0;
        (13.0 - day).max(day - 18.0).clamp(1.0, 13.0)
    });
    pool
}

fn count(pool: &Pool, what: What) -> usize {
    pool.log.iter().filter(|e| e.what == what).count()
}

fn all(world: &World, kind: Kind) -> impl Iterator<Item = &Animal> {
    world.animals.iter().filter(move |a| a.kind() == kind)
}

#[test]
fn the_pond_gets_ready_for_the_winter() {
    let mut pool = cold_snap(&QUONNIE, Simulation::LATEST);
    pool.go(DAY, u32::MAX);
    assert!(all(&pool.world, Kind::Whelk).all(|a| a.doing != Doing::Winter));
    let before = pool.world.count(Kind::Hermit);
    assert!(before > 1, "{before} hermit crabs");

    // Not all at once, and sea stars not at all.
    pool.go(8 * DAY, u32::MAX);
    assert!(pool.world.count(Kind::Star) > 0);
    pool.go(16 * DAY, u32::MAX);
    let cold = pool.chapter.start + i64::from(8 * DAY);
    assert!(!pool.log.iter().any(|e| {
        e.minute > cold
            && e.who.is_some_and(|w| w.kind == Kind::Star)
            && matches!(e.what, What::Left | What::WentDeeper)
    }));
    let days = pool.log.iter().filter(|e| e.what == What::WentDeeper);
    let mut days: Vec<i64> = days
        .map(|e| (e.minute - pool.chapter.start) / i64::from(DAY))
        .collect();
    days.dedup();
    assert!(days.len() > 2, "they left on {days:?}");
    assert!(days.iter().all(|day| (3..14).contains(day)), "{days:?}");
    for (kind, most) in [
        (Kind::Hermit, 1),
        (Kind::Crab, 1),
        (Kind::ShoreCrab, 0),
        (Kind::Fish, 2),
    ] {
        let here = pool.world.count(kind);
        assert!(here <= most, "{here} {kind:?} in water of 1 degree");
    }
    let drills: Vec<Animal> = all(&pool.world, Kind::Whelk).copied().collect();
    assert!(!drills.is_empty());
    for drill in &drills {
        assert_eq!(drill.doing, Doing::Winter, "{}", drill.who.full());
        assert!(pool.rock().is_sand(drill.at), "{}", drill.who.full());
    }
    let known = World::load(&QUONNIE, &pool.world.save(&QUONNIE)).unwrap();
    assert_eq!(known.fingerprint(), pool.world.fingerprint());

    // They sit there, and nobody else comes.
    let came = count(&pool, What::Came);
    pool.go(18 * DAY, u32::MAX);
    for drill in &drills {
        let now = all(&pool.world, Kind::Whelk).find(|a| a.id() == drill.id());
        let now = now.expect("nobody eats one in the sand");
        assert_eq!((now.at, now.food), (drill.at, drill.food));
    }
    let late = pool.log.iter().filter(|e| e.what == What::Came).skip(came);
    for event in late {
        let kind = event.who.unwrap().kind;
        let minds = [Kind::Hermit, Kind::Crab, Kind::ShoreCrab, Kind::Whelk];
        assert!(!minds.contains(&kind), "{}", event.text());
    }

    pool.go(pool.chapter.minutes(), u32::MAX);
    assert!(all(&pool.world, Kind::Whelk).all(|a| a.doing != Doing::Winter));
    assert!(count(&pool, What::DugIn) >= drills.len());
    assert!(count(&pool, What::WokeUp) >= drills.len());
}

#[test]
fn dogwhelks_gather_in_crevices() {
    let mut pool = cold_snap(&BAR_HARBOR, Simulation::LATEST);
    pool.go(17 * DAY, u32::MAX);
    let waits: Vec<&Animal> = all(&pool.world, Kind::Dogwhelk)
        .filter(|a| a.doing == Doing::Winter)
        .collect();
    assert!(waits.len() > 1, "{}", waits.len());
    for snail in waits {
        let nooks = pool.rock().nooks.iter();
        let near = nooks
            .map(|nook| nook.dist(snail.at))
            .fold(f32::MAX, f32::min);
        assert!(near < 40.0, "{} is {near} mm away", snail.who.full());
    }
    pool.go(pool.chapter.minutes(), u32::MAX);
    assert!(all(&pool.world, Kind::Dogwhelk).all(|a| a.doing != Doing::Winter));
}

/// Near Bar Harbor all rock gunnels and young lobsters do, and some shrimp stay.
#[test]
fn rock_gunnels_leave_for_the_winter() {
    let mut pool = cold_snap(&BAR_HARBOR, Simulation::LATEST);
    pool.go(2 * DAY, u32::MAX);
    assert!(pool.world.count(Kind::Gunnel) > 0);
    // Below 6 degrees since the eighth day.
    pool.go(14 * DAY, u32::MAX);
    assert_eq!(pool.world.count(Kind::Gunnel), 0);
    assert_eq!(pool.world.count(Kind::Lobster), 0);
    assert!(pool.world.count(Kind::Shrimp) > 0);
    let before = pool.log.len();
    pool.go(20 * DAY, u32::MAX);
    for event in &pool.log[before..] {
        let kind = event.who.map(|who| who.kind);
        let gone = [Some(Kind::Gunnel), Some(Kind::Lobster)].contains(&kind);
        assert!(event.what != What::Came || !gone, "{}", event.text());
    }
}

/// They come to the pond in spring and fall, and none of them is there in a warm summer.
#[test]
fn lumpfish_leave_warm_water() {
    let lumpfish = |simulation, degrees: f64| {
        let mut pool = Pool::made(&QUONNIE, CHRISTMAS, simulation);
        let start = pool.chapter.start * 60;
        // As in May for ten days, and then as warm as it gets.
        measure(&mut pool, |unix| {
            let day = (unix - start) as f64 / 86_400.0;
            (14.0 + (day - 10.0).max(0.0)).min(degrees)
        });
        pool.go(10 * DAY, u32::MAX);
        let before = pool.world.count(Kind::Lumpfish);
        pool.go(pool.chapter.minutes(), u32::MAX);
        (before, pool.world.count(Kind::Lumpfish))
    };
    let (before, after) = lumpfish(Simulation::LATEST, 25.0);
    assert!(before > 0);
    assert_eq!(after, 0);
    assert!(lumpfish(Simulation::LATEST, 15.0).1 > 0);
    assert!(lumpfish(Simulation::numbered(3).unwrap(), 25.0).1 > 0);
}

/// Neither before the fourth simulation, nor in water that is warm enough or was not measured.
#[test]
fn none_of_it_without_the_cold() {
    let third = Simulation::numbered(3).unwrap();
    let mut mild = Pool::made(&QUONNIE, CHRISTMAS, Simulation::LATEST);
    measure(&mut mild, |_| 12.0);
    let unknown = Pool::made(&QUONNIE, CHRISTMAS, Simulation::LATEST);
    for mut pool in [cold_snap(&QUONNIE, third), mild, unknown] {
        pool.go(pool.chapter.minutes(), u32::MAX);
        for what in [What::WentDeeper, What::DugIn, What::WokeUp] {
            assert_eq!(count(&pool, what), 0, "{what:?}");
        }
    }
}

/// About what the gauge in Wickford Harbor measures, on average in the middle of each month.
const WICKFORD: [f64; 12] = [
    1.2, -0.1, 5.5, 11.2, 16.0, 21.5, 25.0, 24.5, 21.0, 15.8, 12.0, 6.0,
];

/// The same for the gauge in Bar Harbor.
const FRENCHMAN_BAY: [f64; 12] = [
    1.6, -0.4, 1.5, 4.5, 8.0, 11.1, 13.1, 14.6, 14.5, 12.7, 9.5, 4.8,
];

/// How many of each kind are about in a pool, on average, in winter (true) and in summer (false) of
/// two years.
fn two_years(
    place: &'static Place,
    water: &[f64; 12],
    simulation: Simulation,
) -> HashMap<(String, bool), f64> {
    let mut chapter = Chapter::first(place);
    let mut first = Checkpoint::fresh(place, chapter.start, simulation);
    let mut found: HashMap<(String, bool), Vec<usize>> = HashMap::new();
    for _ in 0..25 {
        let mut pool = Pool::from(place, chapter, first).unwrap();
        measure(&mut pool, |unix| {
            let month = (unix as f64 / 86_400.0 % 365.2425) / 30.44 + 11.5;
            let (from, part) = (month as usize, month.fract());
            water[from % 12] * (1.0 - part) + water[(from + 1) % 12] * part
        });
        pool.go(pool.chapter.minutes(), u32::MAX);
        let day = (chapter.end as f64 / 1_440.0) % 365.2425;
        let season = match day {
            15.0..75.0 => Some(true),
            150.0..300.0 => Some(false),
            _ => None,
        };
        if let Some(winter) = season {
            for &kind in place.kinds {
                let here = all(&pool.world, kind).filter(|a| a.doing != Doing::Winter);
                let counts = found.entry((kind.key(), winter)).or_default();
                counts.push(here.count());
            }
        }
        first = Checkpoint::carried(chapter.end, simulation, Some(pool.world));
        chapter = chapter.next(place);
    }
    let mean = |counts: Vec<usize>| counts.iter().sum::<usize>() as f64 / counts.len() as f64;
    found
        .into_iter()
        .map(|(of, counts)| (of, mean(counts)))
        .collect()
}

/// Runs two years by the third simulation and the latest. In winter there are as many as given, and in
/// summer about as many as ever.
fn come_back(place: &'static Place, water: &[f64; 12], winters: &[(Kind, RangeInclusive<f64>)]) {
    let before = two_years(place, water, Simulation::numbered(3).unwrap());
    let now = two_years(place, water, Simulation::LATEST);
    for (kind, winter) in winters {
        let [cold, warm] = [true, false].map(|season| (kind.key(), season));
        println!(
            "{kind:?}: {:.1} -> {:.1} in winter, {:.1} -> {:.1} in summer",
            before[&cold], now[&cold], before[&warm], now[&warm]
        );
        let (warm, then, cold) = (now[&warm], before[&warm], now[&cold]);
        assert!(winter.contains(&cold), "{kind:?}: {cold} in winter");
        assert!(
            warm >= then * 0.75,
            "{kind:?}: {warm} in summer, not {then}"
        );
    }
}

/// Crabs and snails are gone from the pond in winter, and most shrimp and sea stars stay.
#[test]
fn they_come_back_to_the_pond_in_spring() {
    come_back(
        &QUONNIE,
        &WICKFORD,
        &[
            (Kind::Hermit, 0.0..=1.0),
            (Kind::Crab, 0.0..=1.0),
            (Kind::ShoreCrab, 0.0..=0.1),
            (Kind::Whelk, 0.0..=0.1),
            (Kind::Fish, 0.0..=1.0),
            (Kind::Shrimp, 2.0..=7.0),
            (Kind::Star, 1.0..=2.0),
        ],
    );
}

/// Near Bar Harbor no fish and no lobster is there in winter.
#[test]
fn they_come_back_to_bar_harbor_in_spring() {
    come_back(
        &BAR_HARBOR,
        &FRENCHMAN_BAY,
        &[
            (Kind::Gunnel, 0.0..=0.0),
            (Kind::Lobster, 0.0..=0.0),
            (Kind::Hermit, 0.0..=3.0),
            (Kind::Crab, 0.0..=1.5),
            (Kind::Shrimp, 1.0..=5.0),
            (Kind::Star, 0.5..=2.0),
        ],
    );
}
