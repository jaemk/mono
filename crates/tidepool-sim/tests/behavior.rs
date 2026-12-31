//! What the animals do and don't do in a year, minute by minute, by the latest simulation.

use std::collections::{HashMap, HashSet};

use tidepool_sim::animal::{Animal, Doing, KINDS, Kind};
use tidepool_sim::chapter::Chapter;
use tidepool_sim::checkpoint::Checkpoint;
use tidepool_sim::log::What;
use tidepool_sim::place::{BAR_HARBOR, MONTEREY, OAHU, PORTHLEVEN, Place, QUONNIE};
use tidepool_sim::pool::Pool;
use tidepool_sim::rules::{Rules, Trait};
use tidepool_sim::simulation::Simulation;
use tidepool_sim::world::World;

/// What is counted over the year.
#[derive(Default)]
struct Year {
    /// Those that were eaten or taken, or that left.
    gone: HashSet<u32>,
    moved: usize,
    chased: usize,
    rested: usize,
    /// For each kind, the days that they all spent in the pool, and how many left.
    days: Vec<f64>,
    left: Vec<usize>,
}

fn of(world: &World, id: u32) -> Option<&Animal> {
    world.find(id).map(|i| &world.animals[i])
}

/// A minute of a pool: what it was before, and what happened.
fn look(pool: &Pool, known: usize, year: &mut Year) {
    let (before, now) = (&pool.before, &pool.world);
    let at = format!("{} at {}", pool.place.key, pool.minute());
    for event in &pool.log[known..] {
        let text = || format!("{at}: {}", event.text_in(pool.place));
        let gone = match event.what {
            What::Ate | What::GullTook => event.other,
            What::Left => event.who,
            _ => None,
        };
        if let Some(who) = gone {
            assert!(year.gone.insert(who.id), "{}, and it was gone", text());
        }
        match (event.what, event.who, event.other) {
            (What::Left, Some(who), _) => year.left[who.kind as usize] += 1,
            (What::Moved, Some(hermit), _) => {
                let shell = |world| of(world, hermit.id).map(|a| a.shell);
                if let (Some(old), Some(new)) = (shell(before), shell(now)) {
                    assert!(new > old, "{}, from {old} mm to {new}", text());
                    year.moved += 1;
                }
            }
            (What::Chased | What::Clawed, _, Some(loser)) => {
                // One that came in this very minute may be chased as well.
                let Some(loser) = of(before, loser.id) else {
                    let new = of(now, loser.id).is_some_and(|b| b.came == now.minute);
                    assert!(new, "{}, and it was not there", text());
                    year.chased += 1;
                    continue;
                };
                assert_eq!(loser.held, 0, "{}, and it was eaten", text());
                assert!(loser.shy <= now.minute, "{}, and it ran already", text());
                year.chased += 1;
            }
            _ => {}
        }
    }
    let level = pool.level((pool.minute() * 60) as f64) as f32;
    // Above this it is not yet time to get back to the deeper water. The sea falls faster in Maine
    // and in Cornwall.
    let high = match pool.place.key {
        "bar-harbor" => 450.0,
        "porthleven" => 500.0,
        _ => 250.0,
    };
    for a in &now.animals {
        year.days[a.kind() as usize] += 1.0 / 1_440.0;
        // With the water still high, and nothing to run from, one that has eaten sits.
        let rests = a.kind().is_crab() || matches!(a.kind(), Kind::Sculpin | Kind::Gunnel);
        if rests
            && level > high
            && let Some(was) = of(before, a.id())
            && was.doing == Doing::Rest
            && now.minute < was.until
            // As a bird may have come in this very minute.
            && now.minute >= a.shy
            && a.doing != Doing::Leave
        {
            // Sculpins and gunnels go home when the tide turns.
            let home = !a.kind().is_crab() && a.at.dist(a.home) < was.at.dist(a.home);
            assert!(
                was.at == a.at || home,
                "{at}: {} can't sit still",
                a.who.full()
            );
            year.rested += 1;
        }
    }
}

fn a_year_in(place: &'static Place) {
    let mut year = Year {
        days: vec![0.0; KINDS.len()],
        left: vec![0; KINDS.len()],
        ..Year::default()
    };
    let simulation = Simulation::LATEST;
    let mut chapter = Chapter::first(place);
    let mut first = Checkpoint::fresh(place, chapter.start, simulation);
    for _ in 0..13 {
        let mut pool = Pool::from(place, chapter, first).unwrap();
        let mut known = pool.log.len();
        for minute in 1..=chapter.minutes() {
            pool.go(minute, 1);
            look(&pool, known, &mut year);
            known = pool.log.len();
        }
        first = Checkpoint::carried(chapter.end, simulation, Some(pool.world));
        chapter = chapter.next(place);
    }
    assert!(year.moved > 10, "{}: {}", place.key, year.moved);
    assert!(year.chased > 30, "{}: {}", place.key, year.chased);
    assert!(year.rested > 200, "{}: {}", place.key, year.rested);

    // The rules say how long they stay.
    let rules = Rules::built_in(place, simulation);
    let mut all = HashMap::new();
    for &kind in place.kinds {
        let rule = f64::from(rules.of(kind, Trait::Stays));
        assert_eq!(rule > 0.0, kind.comes_and_goes(), "{kind:?}");
        if rule > 0.0 {
            let (days, left) = (year.days[kind as usize], year.left[kind as usize]);
            // Rock gobies stay for 3 months, and there are 1 or 2. A Cornish sucker comes a few times
            // a year, which is too few to tell how long they stay.
            let enough = match kind {
                Kind::Goby => 4,
                Kind::Sucker => 1,
                _ => 8,
            };
            assert!(left >= enough, "{}: {left} {kind:?} left", place.key);
            if kind == Kind::Sucker {
                continue;
            }
            let stayed = days / left as f64;
            assert!(
                (0.5..2.0).contains(&(stayed / rule)),
                "{}: {kind:?} stays {stayed:.0} days, not {rule}",
                place.key
            );
            all.insert(kind.key(), stayed / rule);
        }
    }
    let mean = all.values().sum::<f64>() / all.len() as f64;
    assert!((0.8..1.25).contains(&mean), "{}: {all:?}", place.key);
}

#[test]
fn a_year_in_quonnie() {
    a_year_in(&QUONNIE);
}

#[test]
fn a_year_in_monterey() {
    a_year_in(&MONTEREY);
}

#[test]
fn a_year_in_oahu() {
    a_year_in(&OAHU);
}

#[test]
fn a_year_in_bar_harbor() {
    a_year_in(&BAR_HARBOR);
}

#[test]
fn a_year_in_porthleven() {
    a_year_in(&PORTHLEVEN);
}
