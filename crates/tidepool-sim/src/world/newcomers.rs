//! What the animals of Porthleven do that those of the other pools don't: beadlet anemones that
//! wander and fight, snakelocks that stay in deep water and split in two, shannies that feed as the tide comes
//! in, suckers that dash out of their nooks, dogwhelks that rest for days, and the words.

use super::{Weather, World};
use crate::animal::{Doing, Kind, NAMELESS, Who};
use crate::chapter::Chapter;
use crate::log::{Event, What};
use crate::math::V2;
use crate::place::{PORTHLEVEN, QUONNIE};
use crate::simulation::Simulation;
use crate::surroundings::Surroundings;

/// Porthleven by the latest simulation, with nobody in the pool.
struct Bench {
    around: Surroundings,
    world: World,
    log: Vec<Event>,
}

impl Bench {
    fn new() -> Self {
        let mut bench = Self::with_everyone();
        bench.world.animals.clear();
        bench
    }

    fn with_everyone() -> Self {
        let chapter = Chapter::first(&PORTHLEVEN);
        let around = Surroundings::new(&PORTHLEVEN, 1, chapter.start, &chapter);
        let weather = around.weather(Simulation::LATEST.logic(), 5, chapter.start + 1);
        let world = World::new(5, chapter.start, 1, &weather);
        Self {
            around,
            world,
            log: Vec::new(),
        }
    }

    /// What the next minute is like.
    fn weather(&self) -> Weather<'_> {
        let minute = self.world.unix_minute() + 1;
        self.around.weather(Simulation::LATEST.logic(), 5, minute)
    }

    /// Puts one of a kind where it is asked to be.
    fn put(&mut self, kind: Kind, at: V2) -> u32 {
        let weather =
            self.around
                .weather(Simulation::LATEST.logic(), 5, self.world.unix_minute() + 1);
        self.world.add(&weather, kind, at).id
    }

    fn set(&mut self, id: u32, size: f32) {
        let i = self.world.find(id).unwrap();
        self.world.animals[i].size = size;
        self.world.animals[i].doing = Doing::Open;
    }

    fn run(&mut self, minutes: u32, mut each: impl FnMut(&World, &Weather)) {
        for _ in 0..minutes {
            let minute = self.world.unix_minute() + 1;
            let weather = self.around.weather(Simulation::LATEST.logic(), 5, minute);
            self.world.step(&weather, &mut self.log);
            each(&self.world, &weather);
        }
    }
}

/// A point on rock that is wet at low tide.
fn wet_spot(bench: &Bench) -> V2 {
    spot(bench, -130.0..-60.0)
}

/// A point on rock of such a height.
fn spot(bench: &Bench, height: std::ops::Range<f32>) -> V2 {
    let weather = bench.weather();
    (0..)
        .map(|i| {
            V2::new(
                300.0 + (i % 60) as f32 * 10.0,
                200.0 + (i / 60) as f32 * 10.0,
            )
        })
        .find(|p| height.contains(&weather.rock.at(*p)))
        .unwrap()
}

#[test]
fn the_loser_of_a_beadlet_fight_crawls_away() {
    let mut bench = Bench::new();
    let here = wet_spot(&bench);
    let big = bench.put(Kind::Beadlet, here);
    let small = bench.put(Kind::Beadlet, here + V2::new(35.0, 0.0));
    bench.set(big, 45.0);
    bench.set(small, 30.0);
    let mut winner = bench.world.animals[bench.world.find(big).unwrap()];
    let minute = bench.world.unix_minute() + 1;
    let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
    let (world, log) = (&mut bench.world, &mut bench.log);
    assert!(world.fight(&mut winner, &weather, log));
    let fought: Vec<&Event> = log.iter().filter(|e| e.what == What::Fought).collect();
    assert_eq!(fought.len(), 1);
    assert_eq!(fought[0].who.map(|w| w.id), Some(big));
    assert_eq!(fought[0].other.map(|w| w.id), Some(small));
    let mut event = *fought[0];
    let how = "with the blue beads under its tentacles. The smaller one crawled away.";
    let text = event.text_in(&PORTHLEVEN);
    assert!(text.contains(" the beadlet anemone stung "), "{text}");
    assert!(text.ends_with(how), "{text}");
    for who in [&mut event.who, &mut event.other] {
        who.as_mut().unwrap().name = NAMELESS;
    }
    let nameless = format!("A beadlet anemone stung another beadlet anemone {how}");
    assert_eq!(event.text_in(&PORTHLEVEN), nameless);

    // It draws back in the first minutes, and then goes on slowly and over hours, to a spot 80 to
    // 200 mm from where it was.
    let mut loser = world.animals[world.find(small).unwrap()];
    let from = loser.at;
    assert_eq!(loser.doing, Doing::Wander);
    assert!((80.0..=200.0).contains(&loser.home.dist(from)));
    let mut minutes = 0;
    while loser.doing == Doing::Wander && minutes < 20_000 {
        world.minute += 1;
        world.anemone(&mut loser, &weather, log);
        minutes += 1;
        if minutes == 5 {
            let back = loser.at.dist(from);
            assert!((15.0..35.0).contains(&back), "{back} mm in five minutes");
        }
    }
    assert_eq!(loser.doing, Doing::Open);
    let moved = loser.at.dist(from);
    assert!((78.0..=202.0).contains(&moved), "{moved} mm");
    assert!(loser.at.dist(loser.home) <= 2.0);
    assert!((120..2_000).contains(&minutes), "{minutes} minutes");
    // The winner stayed where it was.
    assert_eq!(world.animals[world.find(big).unwrap()].at, here);
}

#[test]
fn two_beadlets_far_apart_do_not_fight() {
    let mut bench = Bench::new();
    let here = wet_spot(&bench);
    let big = bench.put(Kind::Beadlet, here);
    bench.put(Kind::Beadlet, here + V2::new(90.0, 0.0));
    let mut winner = bench.world.animals[bench.world.find(big).unwrap()];
    let minute = bench.world.unix_minute() + 1;
    let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
    let (world, log) = (&mut bench.world, &mut bench.log);
    assert!(!world.fight(&mut winner, &weather, log));
    assert!(log.is_empty());
}

/// The smaller one leaves, also when it is the one that came.
#[test]
fn a_small_beadlet_that_comes_to_a_large_one_has_to_go_on() {
    let mut bench = Bench::new();
    let here = wet_spot(&bench);
    let big = bench.put(Kind::Beadlet, here);
    let small = bench.put(Kind::Beadlet, here + V2::new(35.0, 0.0));
    bench.set(big, 45.0);
    bench.set(small, 30.0);
    let mut comer = bench.world.animals[bench.world.find(small).unwrap()];
    let minute = bench.world.unix_minute() + 1;
    let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
    let (world, log) = (&mut bench.world, &mut bench.log);
    assert!(world.fight(&mut comer, &weather, log));
    assert_eq!(log[0].who.map(|w| w.id), Some(big));
    assert_eq!(log[0].other.map(|w| w.id), Some(small));
    assert_eq!(comer.doing, Doing::Wander);
    assert_eq!(world.animals[world.find(big).unwrap()].doing, Doing::Open);
}

/// Of 72 in pools in Brittany, 21 to 64 of 100 were in another square of 20 cm a day later. Those
/// had just been marked, so it is the lower end here.
#[test]
fn beadlets_wander_and_fight_where_they_meet() {
    let mut bench = Bench::new();
    let here = wet_spot(&bench);
    for i in 0..6 {
        let id = bench.put(Kind::Beadlet, here + V2::new(45.0 * i as f32, 0.0));
        bench.set(id, 25.0 + 3.0 * i as f32);
    }
    let squares = |world: &World| -> Vec<(u32, i32, i32)> {
        let beadlets = world.animals.iter().filter(|a| a.kind() == Kind::Beadlet);
        let square = |x: f32| (x / 200.0) as i32;
        beadlets
            .map(|a| (a.id(), square(a.at.x), square(a.at.y)))
            .collect()
    };
    let (mut moved, mut seen) = (0, 0);
    let mut before = squares(&bench.world);
    for _ in 0..90 {
        bench.run(1_440, |_, _| {});
        let now = squares(&bench.world);
        for one in &before {
            if let Some(same) = now.iter().find(|same| same.0 == one.0) {
                seen += 1;
                moved += i32::from(same != one);
            }
        }
        before = now;
    }
    assert!(seen > 300, "{seen}");
    let share = f64::from(moved) / f64::from(seen);
    assert!((0.12..0.35).contains(&share), "{share} moved in a day");
    let fights = bench.log.iter().filter(|e| e.what == What::Fought).count();
    assert!((3..45).contains(&fights), "{fights} fights in three months");
}

#[test]
fn snakelocks_settle_where_the_water_stays() {
    let mut bench = Bench::new();
    let minute = bench.world.unix_minute() + 1;
    let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
    for _ in 0..200 {
        let at = bench.world.find_place(Kind::Snakelocks, &weather).unwrap();
        assert!(weather.rock.at(at) <= -80.0, "{} mm", weather.rock.at(at));
    }
}

/// Pairs are seen in spring.
#[test]
fn a_large_snakelocks_splits_in_two_in_spring() {
    // How large, how many days after December 9 or so, and whether it does.
    for (size, days, splits) in [(140.0, 100, true), (140.0, 250, false), (90.0, 100, false)] {
        let mut bench = Bench::new();
        let minute = bench.world.unix_minute() + days * 1_440;
        let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
        assert_eq!(weather.spring, days == 100);
        let at = bench.world.find_place(Kind::Snakelocks, &weather).unwrap();
        let (world, log) = (&mut bench.world, &mut bench.log);
        let id = world.add(&weather, Kind::Snakelocks, at).id;
        let mut a = world.animals[world.find(id).unwrap()];
        (a.size, a.until) = (size, 0);
        // Three years of such days, well fed.
        for _ in 0..3 * 365 * 1_440 {
            a.food = 1.0;
            a.size = a.size.min(size);
            world.anemone(&mut a, &weather, log);
            if world.count(Kind::Snakelocks) > 1 {
                break;
            }
        }
        assert_eq!(world.count(Kind::Snakelocks), if splits { 2 } else { 1 });
        if splits {
            let young = world.animals.last().unwrap();
            assert_eq!(young.size, a.size);
            assert!(weather.rock.at(young.at) < -80.0);
            let text = log.last().unwrap().text_in(&PORTHLEVEN);
            assert!(
                text.ends_with(" the snakelocks anemone split in two."),
                "{text}"
            );
        }
    }
}

#[test]
fn a_beadlet_lives_on_what_the_waves_bring() {
    let mut bench = Bench::new();
    let here = wet_spot(&bench);
    let id = bench.put(Kind::Beadlet, here);
    bench.world.animals[0].food = 0.5;
    for _ in 0..12 * 1_440 {
        bench.run(1, |_, _| {});
        // Without a prawn to catch.
        bench.world.animals.retain(|a| a.id() == id);
    }
    // A full stomach would be empty by now.
    let food = bench.world.animals[0].food;
    assert!((0.25..0.6).contains(&food), "{food}");
}

#[test]
fn a_dogwhelk_rests_for_days_after_a_mussel() {
    // From how many hours to how many over a mussel, and then at rest, and how much of it is that
    // after a barnacle.
    for (kind, eats, rests) in [
        (Kind::Mussel, 48..100, 87..112),
        (Kind::Barnacle, 5..10, 25..50),
    ] {
        let mut bench = Bench::new();
        let here = wet_spot(&bench);
        let prey = bench.put(kind, here);
        let id = bench.put(Kind::Dogwhelk, here);
        let minute = bench.world.unix_minute() + 1;
        let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
        let (world, log) = (&mut bench.world, &mut bench.log);
        let mut a = world.animals[world.find(id).unwrap()];
        (a.doing, a.target, a.until) = (Doing::Seek, prey, 60);
        world.slow_hunter(&mut a, &weather, log);
        assert_eq!(a.doing, Doing::Eat);
        assert!(eats.contains(&((a.until - world.minute) / 60)), "{kind:?}");
        world.minute = a.until;
        world.slow_hunter(&mut a, &weather, log);
        assert_eq!(a.doing, Doing::Rest);
        assert!(rests.contains(&((a.until - world.minute) / 60)), "{kind:?}");
    }
}

#[test]
fn a_dogwhelk_rests_through_the_tides() {
    let mut bench = Bench::new();
    // Among barnacles that are dry at low water.
    let here = spot(&bench, 5.0..40.0);
    for i in 0..6 {
        let id = bench.put(Kind::Barnacle, here + V2::new(8.0 * i as f32, 0.0));
        bench.world.animals[i].size = 9.0;
        assert!(id > 0);
    }
    let id = bench.put(Kind::Dogwhelk, here);
    let i = bench.world.find(id).unwrap();
    bench.world.animals[i].food = 0.1;
    let mut ends = Vec::new();
    let mut was = Doing::Rest;
    bench.run(9 * 1_440, |world, _| {
        let Some(i) = world.find(id) else { return };
        let now = world.animals[i].doing;
        if (was == Doing::Eat) != (now == Doing::Eat) {
            ends.push(world.minute);
        }
        was = now;
    });
    // The beginning of a meal, its end, the beginning of the next one, and so on.
    assert!(ends.len() > 3, "{ends:?}");
    for rest in ends[1..].chunks(2).filter(|rest| rest.len() == 2) {
        assert!(rest[1] - rest[0] >= 25 * 60, "{ends:?}");
    }
}

#[test]
fn a_small_crab_leaves_large_mussels_alone() {
    for (size, eats) in [(16.0, false), (48.0, true)] {
        let mut bench = Bench::new();
        let here = wet_spot(&bench);
        let mussel = bench.put(Kind::Mussel, here);
        bench.set(mussel, 30.0);
        let id = bench.put(Kind::Crab, here);
        let minute = bench.world.unix_minute() + 1;
        let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
        let (world, log) = (&mut bench.world, &mut bench.log);
        let mut crab = world.animals[world.find(id).unwrap()];
        crab.size = size;
        let mut went = false;
        for _ in 0..5_000 {
            (crab.food, crab.doing) = (0.2, Doing::Wander);
            world.crab(&mut crab, &weather, log);
            went |= crab.target == mussel;
        }
        assert_eq!(went, eats, "a crab of {size} mm");
    }
}

#[test]
fn a_turnstone_eats_barnacles() {
    let mut bench = Bench::new();
    // On rock that is dry at low water.
    let here = spot(&bench, 5.0..40.0);
    let barnacle = bench.put(Kind::Barnacle, here);
    let id = bench.put(Kind::Turnstone, here + V2::new(0.0, 60.0));
    // At low water, by day.
    let weather = (1..)
        .map(|minute| {
            let minute = bench.world.unix_minute() + minute;
            bench.around.weather(Simulation::LATEST.logic(), 5, minute)
        })
        .find(|weather| weather.cut_off() && weather.sun > 5.0)
        .unwrap();
    let (world, log) = (&mut bench.world, &mut bench.log);
    let mut bird = world.animals[world.find(id).unwrap()];
    bird.until = 5_000;
    let mut minutes = 0;
    while world.animals.iter().any(|a| a.id() == barnacle && !a.gone) && minutes < 200 {
        world.minute += 1;
        minutes += 1;
        world.wader(&mut bird, &weather, log);
        // It holds on to its prey only as long as it is seen to eat it.
        let i = world.find(id).unwrap();
        world.animals[i] = bird;
    }
    let meal = log.iter().find(|e| e.what == What::Ate);
    let text = meal.expect("it ate").text_in(&PORTHLEVEN);
    assert!(text.ends_with("urnstone ate a barnacle."), "{text}");
}

#[test]
fn a_shanny_in_a_nook_lives_through_low_water() {
    let mut bench = Bench::new();
    let mut low = 0;
    let mut away = 0.0_f32;
    // One after the other, a day each.
    for i in 0..5 {
        let nook = bench.around.rock.nooks[i];
        let id = bench.put(Kind::Shanny, nook);
        bench.run(1_440, |world, weather| {
            let Some(i) = world.find(id) else { return };
            if weather.cut_off() {
                low += 1;
                away = away.max(world.animals[i].at.dist(world.animals[i].home));
            }
        });
        let left = |e: &Event| e.what == What::Left && e.who.is_some_and(|w| w.id == id);
        let there = bench.world.find(id).is_some();
        assert!(there || bench.log.iter().any(left), "it died in nook {i}");
        bench.world.animals.clear();
    }
    assert!(low > 1_500, "{low} minutes of low water");
    assert!(away < 150.0, "{away} mm from its nook at low water");
}

#[test]
fn a_shanny_is_back_in_its_nook_before_low_water() {
    let mut bench = Bench::new();
    let nook = bench.around.rock.nooks[1];
    let id = bench.put(Kind::Shanny, nook);
    let (mut cut_off, mut home) = (0, 0);
    bench.run(1_440, |world, weather| {
        let Some(i) = world.find(id) else { return };
        if weather.cut_off() {
            cut_off += 1;
            home += i32::from(world.animals[i].at.dist(world.animals[i].home) < 12.0);
        }
    });
    assert!(cut_off > 200, "{cut_off}");
    assert!(
        home * 10 >= cut_off * 9,
        "{home} of {cut_off} minutes at home"
    );
}

#[test]
fn shannies_eat_more_barnacles_than_anything_else() {
    let mut bench = Bench::with_everyone();
    bench.run(30 * 1_440, |_, _| {});
    let eaten: Vec<&Event> = bench
        .log
        .iter()
        .filter(|e| e.what == What::Ate && e.who.is_some_and(|w| w.kind == Kind::Shanny))
        .collect();
    for event in &eaten {
        let prey = event.other.map(|w| w.kind);
        assert!(
            matches!(
                prey,
                Some(Kind::Barnacle | Kind::Topshell | Kind::Limpet | Kind::Mussel)
            ),
            "{prey:?}"
        );
    }
    let barnacles = |e: &&&Event| e.other.is_some_and(|w| w.kind == Kind::Barnacle);
    let first = eaten.iter().find(barnacles).expect("they ate barnacles");
    let text = first.text_in(&PORTHLEVEN);
    assert!(
        text.ends_with(" the shanny picked a barnacle off the rock and ate it."),
        "{text}"
    );
    let (count, all) = (eaten.iter().filter(barnacles).count(), eaten.len());
    assert!(all > 30, "{all} in a month");
    assert!(count * 2 > all, "{count} of {all} were barnacles");
    // Not all of the barnacles, though.
    let left = |world: &World| {
        let mine = world.animals.iter();
        mine.filter(|a| a.kind() == Kind::Barnacle).count()
    };
    let before = left(&Bench::with_everyone().world);
    assert!(
        left(&bench.world) * 2 > before,
        "{count} of {all}, {} of {before} left",
        left(&bench.world)
    );
}

/// It eats while the tide comes in and around high water, and mostly by day.
#[test]
fn a_shanny_feeds_as_the_tide_comes_in() {
    let mut bench = Bench::with_everyone();
    let mut meals = Vec::new();
    let mut eating = std::collections::HashSet::new();
    bench.run(60 * 1_440, |world, weather| {
        for a in &world.animals {
            if a.kind() != Kind::Shanny || a.doing != Doing::Eat {
                eating.remove(&a.id());
            } else if eating.insert(a.id()) {
                meals.push((weather.ebbing, weather.level, weather.dark()));
            }
        }
    });
    assert!(meals.len() > 40, "{} meals in two months", meals.len());
    for (ebbing, level, _) in &meals {
        assert!(!ebbing || *level > 1_200.0, "a meal on the ebb, at {level}");
    }
    // Just after high water.
    let ebb = meals.iter().filter(|(ebbing, ..)| *ebbing).count();
    assert!(ebb * 3 < meals.len(), "{ebb} of {} on the ebb", meals.len());
    let night = meals.iter().filter(|(.., dark)| *dark).count();
    assert!(
        night * 2 < meals.len(),
        "{night} of {} at night",
        meals.len()
    );
}

#[test]
fn a_sucker_dashes_out_of_its_nook_when_the_tide_is_in() {
    let mut bench = Bench::new();
    let (mut covered, mut out, mut far) = (0, 0, 0.0_f32);
    let mut by_day = 0;
    // One after the other, for a week each, or until it goes out with the tide.
    for i in 0..4 {
        let nook = bench.around.rock.nooks[i];
        let id = bench.put(Kind::Sucker, nook);
        bench.run(7 * 1_440, |world, weather| {
            let Some(i) = world.find(id) else { return };
            let a = &world.animals[i];
            if weather.cut_off() {
                assert_eq!(a.doing, Doing::Hide, "out at low water");
            } else {
                covered += 1;
                if a.doing == Doing::Wander {
                    out += 1;
                    by_day += i32::from(!weather.dark());
                    far = far.max(a.at.dist(a.home));
                }
            }
        });
        bench.world.animals.clear();
    }
    assert!(covered > 3 * 1_440, "{covered} minutes with the tide in");
    // Three quarters of the time or more in its nook.
    assert!(
        (covered / 20..covered / 4).contains(&out),
        "{out} of {covered} minutes out"
    );
    assert!(by_day > 0 && by_day < out, "{by_day} of {out} by day");
    assert!(far < 150.0, "{far} mm from its nook");
}

#[test]
fn words_are_those_of_the_place() {
    let who = |id, kind| Who {
        id,
        kind,
        name: NAMELESS,
    };
    let event = Event {
        minute: 0,
        what: What::Ate,
        who: Some(who(1, Kind::Crab)),
        other: Some(who(2, Kind::Shrimp)),
        at: V2::default(),
    };
    assert_eq!(Kind::Crab.word_in(&PORTHLEVEN), "shore crab");
    assert_eq!(Kind::Shrimp.word_in(&PORTHLEVEN), "prawn");
    assert_eq!(Kind::Crab.word_in(&QUONNIE), "green crab");
    assert_eq!(Kind::Shrimp.word_in(&QUONNIE), "shrimp");
    let text = event.text_in(&PORTHLEVEN);
    assert!(
        text.contains("prawn") && text.contains("shore crab"),
        "{text}"
    );
    let text = event.text();
    assert!(
        text.contains("shrimp") && text.contains("green crab"),
        "{text}"
    );
}
