//! What the animals of Porthleven do that those of the other pools don't: beadlet anemones that
//! fight, snakelocks that stay in deep water, shannies and suckers in their nooks, and the words.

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
    let weather = bench.weather();
    (0..)
        .map(|i| {
            V2::new(
                300.0 + (i % 60) as f32 * 10.0,
                200.0 + (i / 60) as f32 * 10.0,
            )
        })
        .find(|p| (-130.0..-60.0).contains(&weather.rock.at(*p)))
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
    let winner = bench.world.animals[bench.world.find(big).unwrap()];
    let minute = bench.world.unix_minute() + 1;
    let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
    let (world, log) = (&mut bench.world, &mut bench.log);
    assert!(world.fight(&winner, &weather, log));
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

    // Slowly, and over hours, to a spot 80 to 200 mm from where it was.
    let mut loser = world.animals[world.find(small).unwrap()];
    let from = loser.at;
    assert_eq!(loser.doing, Doing::Wander);
    assert!((80.0..=200.0).contains(&loser.home.dist(from)));
    let mut minutes = 0;
    while loser.doing == Doing::Wander && minutes < 20_000 {
        world.anemone(&mut loser, &weather, log);
        minutes += 1;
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
    let winner = bench.world.animals[bench.world.find(big).unwrap()];
    let minute = bench.world.unix_minute() + 1;
    let weather = bench.around.weather(Simulation::LATEST.logic(), 5, minute);
    let (world, log) = (&mut bench.world, &mut bench.log);
    assert!(!world.fight(&winner, &weather, log));
    assert!(log.is_empty());
}

#[test]
fn fights_are_rare() {
    let mut bench = Bench::new();
    let here = wet_spot(&bench);
    for i in 0..3 {
        let id = bench.put(Kind::Beadlet, here + V2::new(25.0 * i as f32, 0.0));
        bench.set(id, 30.0 + 5.0 * i as f32);
    }
    // A month.
    bench.run(30 * 1_440, |_, _| {});
    let fights = bench.log.iter().filter(|e| e.what == What::Fought).count();
    assert!(fights <= 6, "{fights} fights in a month");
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

#[test]
fn a_shanny_in_a_nook_lives_through_low_water() {
    let mut bench = Bench::new();
    let nook = bench.around.rock.nooks[0];
    let id = bench.put(Kind::Shanny, nook);
    let mut low = 0;
    let mut away = 0.0_f32;
    bench.run(2 * 1_440, |world, weather| {
        let Some(i) = world.find(id) else { return };
        if weather.cut_off() {
            low += 1;
            away = away.max(world.animals[i].at.dist(world.animals[i].home));
        }
    });
    let i = bench.world.find(id).expect("it was still there");
    assert!(!bench.world.animals[i].gone);
    assert!(low > 600, "{low} minutes of low water");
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

#[test]
fn a_sucker_stays_hidden_and_goes_out_at_night() {
    let mut bench = Bench::new();
    let nook = bench.around.rock.nooks[2];
    let id = bench.put(Kind::Sucker, nook);
    let (mut present, mut hidden, mut out, mut far) = (0, 0, 0, 0.0_f32);
    let mut was_out = false;
    // Two weeks of nights, or until it goes out with the tide.
    bench.run(14 * 1_440, |world, weather| {
        let Some(i) = world.find(id) else { return };
        let a = &world.animals[i];
        present += 1;
        hidden += i32::from(a.doing == Doing::Hide);
        let is_out = a.doing == Doing::Wander && a.until > world.minute;
        if is_out {
            assert!(was_out || weather.dark(), "it went out by day");
            out += 1;
            far = far.max(a.at.dist(a.home));
        }
        was_out = is_out;
    });
    assert!(present > 3 * 1_440, "it stayed {present} minutes");
    assert!(
        hidden * 10 > present * 9,
        "{hidden} of {present} minutes hidden"
    );
    assert!(
        out > 0 && out * 20 < present,
        "{out} of {present} minutes out"
    );
    assert!(far < 120.0, "{far} mm from its nook");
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
