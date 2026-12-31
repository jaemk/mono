//! Pools that go on from a checkpoint. What a page shows has to be the same whichever one it starts at.

use std::collections::BTreeSet;

use tidepool_sim::animal::{KINDS, Kind};
use tidepool_sim::chapter::Chapter;
use tidepool_sim::checkpoint::Checkpoint;
use tidepool_sim::log::What;
use tidepool_sim::place::{BAR_HARBOR, MONTEREY, OAHU, PLACES, PORTHLEVEN, Place, QUONNIE};
use tidepool_sim::pool::Pool;
use tidepool_sim::readings::Reading;
use tidepool_sim::rules::{Rules, Trait};
use tidepool_sim::simulation::{LOOK_BACK, Simulation};
use tidepool_sim::world::World;
use tidepool_sim::world::state::Broken;

/// Noon on 25 December 2026, in the first chapter.
const CHRISTMAS: i64 = 1_798_218_000;
const DAY: i64 = 1_440;
const NOW: Simulation = Simulation::LATEST;

/// The hours from a unix minute to another, with a hole of 5 days in each chapter, and one of a few
/// hours in each week.
fn readings(from: i64, to: i64) -> impl Iterator<Item = Reading> {
    (from.div_euclid(60)..=to.div_euclid(60))
        .filter(|hour| hour % 700 > 120 && hour % 168 > 4)
        .map(|hour| {
            let slow = (hour as f64 / 29.0).sin();
            let year = (hour as f64 / 1_395.0).cos();
            Reading {
                from: hour * 3600,
                water: Some((130.0 - 80.0 * year) as i32),
                wind: Some((180.0 + 160.0 * slow) as i32),
                cloud: Some((50.0 + 50.0 * slow) as i32),
                surge: (hour % 17 != 0).then_some((150.0 * slow) as i32),
                waves: Some((150.0 + 120.0 * slow) as i32),
            }
        })
}

/// The pool from the start of the first chapter, up to the end of the one that a time is in.
fn from_the_start(place: &'static Place, chapter: Chapter) -> Pool {
    let first = Checkpoint::first(place, &Chapter::at(place, CHRISTMAS));
    let mut pool = Pool::from(place, chapter, first).unwrap();
    let start = pool.minute();
    for reading in readings(start - LOOK_BACK / 60, chapter.end) {
        pool.read(reading);
    }
    pool
}

/// The pool from a checkpoint, with no reading that is too old to count after it.
fn from_there(place: &'static Place, chapter: Chapter, checkpoint: Checkpoint) -> Pool {
    let at = checkpoint.at;
    let mut pool = Pool::from(place, chapter, checkpoint).unwrap();
    let oldest = at * 60 - LOOK_BACK;
    for reading in readings(at - LOOK_BACK / 60, chapter.end) {
        if reading.from >= oldest {
            pool.read(reading);
        }
    }
    pool
}

fn texts(pool: &Pool) -> Vec<(i64, String)> {
    pool.log.iter().map(|e| (e.minute, e.text())).collect()
}

#[track_caller]
fn same(one: &Pool, other: &Pool) {
    assert_eq!(one.minute(), other.minute());
    let states = [one, other].map(|pool| pool.world.save(pool.place));
    assert!(states[0] == states[1], "at {}", one.minute());
    assert_eq!(texts(one), texts(other));
}

/// By way of bytes, as the server hands it over.
fn saved(pool: &Pool) -> World {
    World::load(pool.place, &pool.world.save(pool.place)).unwrap()
}

/// The start of a chapter is one of many places to begin at, and so is any other minute.
#[test]
fn it_does_not_matter_which_checkpoint_a_page_starts_at() {
    for place in PLACES {
        let first = Chapter::at(place, CHRISTMAS);
        // As it was: from one simulation to the next, and to the one after it.
        let second_one = Simulation::numbered(2).unwrap();
        let switches = [
            Checkpoint::carried(first.start + 20 * DAY + 13, second_one, None),
            Checkpoint::carried(first.start + 21 * DAY + 77, NOW, None),
        ];
        let second = first.next(place);
        let third = second.next(place);

        // One checkpoint is in the middle of a chapter, at a minute like any other.
        let mut states = Vec::new();
        for (chapter, at) in [
            (first, first.end),
            (second, second.start + 12_345),
            (second, second.end),
        ] {
            let mut pool = from_the_start(place, chapter);
            for switch in &switches {
                pool.plan(switch.clone());
            }
            pool.go((at - chapter.start) as u32, u32::MAX);
            assert_eq!(pool.minute(), at);
            states.push(Checkpoint::carried(at, NOW, Some(saved(&pool))));
        }

        let mut whole = from_the_start(place, third);
        for switch in switches {
            whole.plan(switch);
        }
        assert!(whole.go(5_000, 10) < 0, "it is still on its way");
        whole.go(5_000, u32::MAX);
        for checkpoint in states {
            let mut pool = from_there(place, third, checkpoint);
            pool.go(5_000, u32::MAX);
            same(&whole, &pool);
            // Back and forth over the start of the chapter.
            for minute in [0, 1, 700, 0, 5_000] {
                pool.go(minute, u32::MAX);
            }
            same(&whole, &pool);
        }
        // Many of those that began the first chapter are still there, and nothing was washed out.
        let old = whole.world.animals.iter().filter(|a| a.came == 0).count();
        assert!(old > 20, "{old} in {}", place.key);
        assert!(whole.log.iter().all(|e| e.what != What::Began));
    }
}

/// What a page hears of too late, it makes up for.
#[test]
fn a_late_checkpoint_comes_to_the_same() {
    let chapter = Chapter::at(&QUONNIE, CHRISTMAS);
    let state = {
        let mut pool = from_the_start(&QUONNIE, chapter);
        pool.go(9_000, u32::MAX);
        saved(&pool)
    };
    for at in [14_400, 15_000, 14_401, 14_399].map(|minute| chapter.start + minute) {
        for checkpoint in [
            Checkpoint::carried(at, NOW, None),
            Checkpoint::given(at, NOW, state.clone()),
            Checkpoint::fresh(&QUONNIE, at, NOW),
        ] {
            let mut told = from_the_start(&QUONNIE, chapter);
            assert!(!told.plan(checkpoint.clone()));
            // Known, and one that is not after where the pool was worked out from.
            assert!(!told.plan(checkpoint.clone()));
            assert!(!told.plan(Checkpoint::fresh(&QUONNIE, chapter.start, NOW)));
            told.go(16_000, u32::MAX);
            for heard in [0, 1, 599, 600, 601, 1_600] {
                let mut late = from_the_start(&QUONNIE, chapter);
                late.go((at - chapter.start) as u32 + heard, u32::MAX);
                late.plan(checkpoint.clone());
                late.go(16_000, u32::MAX);
                same(&told, &late);
            }
        }
    }
}

/// Other numbers for the animals from a checkpoint on, as when one kind takes over.
#[test]
fn what_came_before_a_checkpoint_stays() {
    let chapter = Chapter::at(&QUONNIE, CHRISTMAS);
    let at = chapter.start + 20_000;
    let mut plain = from_the_start(&QUONNIE, chapter);
    let mut changed = from_the_start(&QUONNIE, chapter);
    changed.plan(Checkpoint::carried(at, NOW, None));
    let mut rules = Rules::first(&QUONNIE);
    rules.kinds[Kind::Barnacle as usize][Trait::Room as usize] = 5.0;
    changed.rule(at * 60, rules);
    for pool in [&mut plain, &mut changed] {
        pool.go(20_000, u32::MAX);
    }
    same(&plain, &changed);
    let settled = |pool: &mut Pool| {
        pool.go(pool.chapter.minutes(), u32::MAX);
        let came = |e: &&tidepool_sim::log::Event| {
            e.what == What::Came && e.minute > at && e.who.is_some_and(|w| w.kind == Kind::Barnacle)
        };
        pool.log.iter().filter(came).count()
    };
    assert!(settled(&mut plain) > 0);
    assert_eq!(settled(&mut changed), 0);
}

/// Back to an earlier state, and on from there as if nothing had happened since.
#[test]
fn a_state_can_be_given() {
    let chapter = Chapter::at(&OAHU, CHRISTMAS);
    let mut pool = from_the_start(&OAHU, chapter);
    pool.go(8_000, u32::MAX);
    let earlier = saved(&pool);
    let at = chapter.start + 25_000;
    let mut fewer = earlier.clone();
    fewer.thin(Kind::Nerite, 3);
    assert_eq!(fewer.count(Kind::Nerite), 3);
    assert!(earlier.count(Kind::Nerite) > 10);

    pool.plan(Checkpoint::given(at, NOW, fewer.clone()));
    pool.go(24_999, u32::MAX);
    let last_id = pool.log.iter().filter_map(|e| e.who).map(|w| w.id).max();
    pool.go(25_000, u32::MAX);
    assert_eq!(pool.minute(), at);
    assert_eq!(pool.world.minute, 8_000);
    let ids = |world: &World| -> Vec<u32> { world.animals.iter().map(|a| a.id()).collect() };
    assert_eq!(ids(&pool.world), ids(&fewer));
    assert_eq!(pool.before.fingerprint(), pool.world.fingerprint());

    // Nobody that comes later has the id of one that came in between.
    pool.go(40_000, u32::MAX);
    let later: Vec<_> = pool.log.iter().filter(|e| e.minute > at).collect();
    let came: Vec<u32> = later
        .iter()
        .filter(|e| e.what == What::Came)
        .filter_map(|e| e.who)
        .map(|w| w.id)
        .collect();
    assert!(came.len() > 10);
    assert!(came.iter().all(|id| Some(*id) > last_id), "{last_id:?}");
}

/// Another pool on the same rocks.
#[test]
fn a_pool_can_be_made_afresh() {
    let chapter = Chapter::at(&QUONNIE, CHRISTMAS);
    let at = chapter.start + 25_000;
    let mut pool = from_the_start(&QUONNIE, chapter);
    let rocks = pool.rock().heights.clone();
    pool.plan(Checkpoint::fresh(&QUONNIE, at, NOW));
    pool.go(25_000, u32::MAX);
    assert_eq!(pool.world.minute, 0);
    assert_eq!(pool.rock().heights, rocks);
    let began: Vec<i64> = pool
        .log
        .iter()
        .filter(|e| e.what == What::Began)
        .map(|e| e.minute)
        .collect();
    assert_eq!(began, [chapter.start, at]);
    let first = pool.world.animals[0].id();
    let before = pool.log.iter().filter_map(|e| e.who).map(|w| w.id).max();
    assert!(Some(first) > before);

    // A page without a server shows one that began with the chapter, on these rocks too.
    let next = Pool::at(&QUONNIE, chapter.end * 60);
    assert_eq!(next.chapter.number(), 2);
    assert_eq!(next.rock().heights, rocks);
    assert_eq!(next.log.len(), 1);
    assert_ne!(next.world.seed, pool.world.seed);
}

/// The first chapter goes by the simulation that there was when the place was added, as people saw it.
#[test]
fn the_first_chapter_is_that_of_the_new_moon() {
    let began_by = PLACES.map(|place| place.began_by.number());
    assert_eq!(began_by, [1, 1, 1, 1, 4]);
    for place in PLACES {
        assert!(place.began_by.logic().needs <= place.needs);
        let chapter = Chapter::at(place, CHRISTMAS);
        let mut now = Pool::at(place, CHRISTMAS);
        let mut then = Pool::made(place, CHRISTMAS, place.began_by);
        now.go(10_000, u32::MAX);
        then.go(10_000, u32::MAX);
        same(&now, &then);
        assert_eq!(
            Checkpoint::first(place, &chapter).simulation,
            place.began_by
        );
        let later = Checkpoint::first(place, &chapter.next(place));
        assert_eq!(later.simulation, Simulation::LATEST);
    }
}

/// The state that a pool began with is saved too, for a place that is new. Pages that start there show
/// what those before it did, with the log's first line.
#[test]
fn a_pool_can_start_at_the_state_it_began_with() {
    for place in PLACES {
        let chapter = Chapter::first(place);
        let mut without = from_the_start(place, chapter);
        let state = saved(&without);
        let first = Checkpoint::carried(chapter.start, place.began_by, Some(state));
        let mut with = from_there(place, chapter, first);
        same(&without, &with);
        assert_eq!(with.log[0].what, What::Began);
        for minute in [1, 12_345, 700, 0, 20_000] {
            without.go(minute, u32::MAX);
            with.go(minute, u32::MAX);
            same(&without, &with);
        }
        let began = with.log.iter().filter(|e| e.what == What::Began).count();
        assert_eq!(began, 1, "{}", place.key);
    }
}

#[test]
fn a_pool_needs_a_state_to_start_from() {
    let first = Chapter::at(&QUONNIE, CHRISTMAS);
    let without = Checkpoint::carried(first.start, NOW, None);
    assert!(Pool::from(&QUONNIE, first, without).is_none());
    let after = Checkpoint::fresh(&QUONNIE, first.start + 1, NOW);
    assert!(Pool::from(&QUONNIE, first, after).is_none());
}

#[test]
fn a_state_that_was_changed_on_the_way_is_refused() {
    let mut pool = Pool::at(&QUONNIE, CHRISTMAS);
    pool.go(3_000, u32::MAX);
    let good = pool.world.save(&QUONNIE);
    assert!((15_000..40_000).contains(&good.len()), "{}", good.len());
    let load = |bytes: &[u8]| World::load(&QUONNIE, bytes).map(|_| ()).unwrap_err();
    assert!(World::load(&QUONNIE, &good).is_ok());
    assert_eq!(World::load(&OAHU, &good).map(|_| ()), Err(Broken::Place));
    for length in [0, 1, 7, 8, 9, 60, 9_700, good.len() - 1] {
        assert_eq!(load(&good[..length]), Broken::Damaged, "{length}");
    }
    assert_eq!(load(&[&good[..], &[0]].concat()), Broken::Damaged);
    for at in (0..good.len()).step_by(97) {
        let mut bad = good.clone();
        bad[at] ^= 0x10;
        let why = if at == 0 {
            Broken::Format
        } else {
            Broken::Damaged
        };
        assert_eq!(load(&bad), why, "{at}");
    }
}

/// Written by an earlier build, as those in the database are: Quonnie at the end of its first chapter,
/// with the second simulation from a minute on 30 December 2026.
#[test]
fn a_state_that_was_saved_can_always_be_read() {
    let state = World::load(&QUONNIE, include_bytes!("state-format-1.bin")).unwrap();
    let mut pool = Pool::at(&QUONNIE, CHRISTMAS);
    let second = Simulation::numbered(2).unwrap();
    pool.plan(Checkpoint::carried(1_798_643_820 / 60, second, None));
    pool.go(pool.chapter.minutes(), u32::MAX);
    assert!(state.save(&QUONNIE) == pool.world.save(&QUONNIE));
}

/// Edited by hand and with a checksum that fits, it still has to be a pool.
#[test]
fn an_impossible_state_is_refused() {
    let mut pool = Pool::at(&QUONNIE, CHRISTMAS);
    pool.go(3_000, u32::MAX);
    let refused = |change: fn(&mut World)| {
        let mut world = pool.world.clone();
        change(&mut world);
        World::load(&QUONNIE, &world.save(&QUONNIE)).is_err()
    };
    assert!(!refused(|_| ()));
    assert!(refused(|w| w.animals[3].at.x = f32::NAN));
    assert!(refused(|w| w.animals[3].at.y = 1_601.0));
    assert!(refused(|w| w.animals[3].size = -1.0));
    assert!(refused(|w| w.animals[3].food = 2.0));
    assert!(refused(|w| w.animals[3].came = 3_001));
    assert!(refused(|w| w.animals[3].target = u32::MAX));
    assert!(refused(|w| w.animals[3].who.name = 200));
    assert!(refused(|w| w.animals[3].who.kind = Kind::Coral));
    assert!(refused(|w| w.animals.swap(3, 4)));
    assert!(refused(|w| w.gull = 3_001));
}

/// Two years without a new pool: nobody takes over, nobody that should be there is gone, and every
/// state can be put away and taken out again.
fn life_goes_on(place: &'static Place) {
    let rules = Rules::first(place);
    let mut chapter = Chapter::at(place, CHRISTMAS);
    let mut first = Checkpoint::first(place, &chapter);
    let mut seen = vec![0; KINDS.len()];
    let chapters = 25;
    for number in 1..=chapters {
        let mut pool = from_there(place, chapter, first);
        for tenth in 1..=10 {
            pool.go(chapter.minutes() * tenth / 10, u32::MAX);
            let label = format!("{} in chapter {number}", place.key);
            let world = &pool.world;
            assert!((60..260).contains(&world.animals.len()), "{label}");
            for &kind in place.kinds {
                let (count, room) = (world.count(kind), rules.count(kind, Trait::Room));
                if !matches!(kind, Kind::Shell | Kind::Husk | Kind::Horseshoe) && !kind.is_bird() {
                    // Anemones that split, and slugs that come as they like.
                    assert!(count <= room + 8, "{label}: {count} {kind:?}");
                }
                if number > chapters - 13 {
                    seen[kind as usize] += count;
                }
            }
            let all = world.animals.iter().filter(|a| a.who.name().is_some());
            let names: BTreeSet<u8> = all.clone().map(|a| a.who.name).collect();
            if number > 1 && number % 12 == 0 {
                // Those of the first chapter had names twice, and some of them live long.
                assert!(names.len() + 3 > all.count(), "{label}: names twice");
            }
            for a in world.animals.iter().filter(|a| a.came > 60 * DAY as u32) {
                let p = a.at;
                let inside = (0.0..=1_200.0).contains(&p.x) && (0.0..=800.0).contains(&p.y);
                assert!(inside, "{label}: {} at {p:?}", a.who.full());
                // A husk is as large as the crab was, and a snail's shell as the snail.
                if !matches!(a.kind(), Kind::Shell | Kind::Husk) {
                    let most = rules.of(a.kind(), Trait::Large) * 1.11;
                    assert!(a.size <= most, "{label}: {} of {} mm", a.who.full(), a.size);
                }
            }
            // There are always fewer ids than minutes.
            let most = world.animals.last().map_or(0, |a| a.id());
            assert!(
                i64::from(most) < pool.minute() - 1_796_083_200 / 60,
                "{label}"
            );
        }
        assert_eq!(pool.minute(), chapter.end);
        if number > chapters - 13 {
            // A bird stays for less than an hour.
            for who in pool.log.iter().filter_map(|event| event.who) {
                seen[who.kind as usize] += 1;
            }
        }
        first = Checkpoint::carried(chapter.end, NOW, Some(saved(&pool)));
        chapter = chapter.next(place);
    }
    for &kind in place.kinds {
        assert!(
            seen[kind as usize] > 0 || kind == Kind::Horseshoe,
            "{kind:?} died out"
        );
    }
}

#[test]
fn life_goes_on_in_quonnie() {
    life_goes_on(&QUONNIE);
}

#[test]
fn life_goes_on_in_monterey() {
    life_goes_on(&MONTEREY);
}

#[test]
fn life_goes_on_in_oahu() {
    life_goes_on(&OAHU);
}

#[test]
fn life_goes_on_in_bar_harbor() {
    life_goes_on(&BAR_HARBOR);
}

#[test]
fn life_goes_on_in_porthleven() {
    life_goes_on(&PORTHLEVEN);
}
