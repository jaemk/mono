//! What the page calls. Numbers go through the arguments, everything else
//! through buffers in memory that the page reads right after the call, or fills
//! right before it. Minutes count from the start of the chapter.

use std::cell::RefCell;
use std::fmt::Write;

use crate::animal::{Doing, Kind, Who};
use crate::chapter::Chapter;
use crate::checkpoint::Checkpoint;
use crate::place::{PLACES, Place};
use crate::pool::Pool;
use crate::pose;
use crate::readings::Reading;
use crate::rules::Rules;
use crate::simulation::{Simulation, VERSION};
use crate::sky;
use crate::world::World;

struct Site {
    pool: Pool,
    poses: Vec<f32>,
    text: String,
    /// The rules that are being handed over.
    draft: Rules,
    /// The bytes of a state, and the checkpoint that is being handed over.
    state: Vec<u8>,
    checkpoint: Option<Checkpoint>,
}

thread_local! {
    static SITE: RefCell<Option<Site>> = const { RefCell::new(None) };
}

fn with<T>(f: impl FnOnce(&mut Site) -> T) -> T {
    SITE.with_borrow_mut(|site| f(site.as_mut().expect("open comes first")))
}

fn place() -> &'static Place {
    with(|s| s.pool.place)
}

/// Opens the pool of a place in the chapter that a time in unix seconds is in. Places count
/// from 0 in the order of `PLACES`. The pool begins with the chapter when `from` is 0, with the first
/// chapter of all when it is 1, and else goes on from the checkpoint that was handed over. False when
/// that can't be what it goes on from.
#[unsafe(no_mangle)]
pub extern "C" fn open(unix: f64, place: usize, from: u32) -> bool {
    let (place, unix) = (PLACES[place], unix as i64);
    let pool = match from {
        0 => Some(Pool::at(place, unix)),
        1 => Some(Pool::from_the_first(place, unix)),
        _ => with(|s| s.checkpoint.take())
            .and_then(|first| Pool::from(place, Chapter::at(place, unix), first)),
    };
    let Some(pool) = pool else { return false };
    SITE.set(Some(Site {
        pool,
        poses: Vec::new(),
        text: String::new(),
        draft: Rules::first(place),
        state: Vec::new(),
        checkpoint: None,
    }));
    true
}

/// Where to put the bytes of a state, for `checkpoint`.
#[unsafe(no_mangle)]
pub extern "C" fn state(length: usize) -> *mut u8 {
    with(|s| {
        s.state = vec![0; length];
        s.state.as_mut_ptr()
    })
}

/// Hands over a checkpoint of the place that is open, by the time in unix seconds, the number of
/// its simulation, and how it starts: 0 for carried, 1 for given, 2 for fresh. Its state is what
/// was put in `state` before, if anything. False when this build does not know the simulation, or
/// the state is missing or broken.
#[unsafe(no_mangle)]
pub extern "C" fn checkpoint(from: f64, simulation: u32, how: u32) -> bool {
    with(|s| {
        let (place, at) = (s.pool.place, (from as i64).div_euclid(60));
        let bytes = std::mem::take(&mut s.state);
        let state = (!bytes.is_empty()).then(|| World::load(place, &bytes));
        s.checkpoint = Simulation::numbered(simulation).and_then(|simulation| {
            Some(match (how, state) {
                (0, None) => Checkpoint::carried(at, simulation, None),
                (0, Some(state)) => Checkpoint::carried(at, simulation, Some(state.ok()?)),
                (1, Some(state)) => Checkpoint::given(at, simulation, state.ok()?),
                (2, None) => Checkpoint::fresh(place, at, simulation),
                _ => return None,
            })
        });
        s.checkpoint.is_some()
    })
}

/// Takes in the checkpoint that was handed over, one after the first. True when the pool went back
/// for it.
#[unsafe(no_mangle)]
pub extern "C" fn plan() -> bool {
    with(|s| {
        let checkpoint = s.checkpoint.take();
        checkpoint.is_some_and(|checkpoint| s.pool.plan(checkpoint))
    })
}

/// The number of the latest simulation that this build knows.
#[unsafe(no_mangle)]
pub extern "C" fn simulations() -> u32 {
    Simulation::LATEST.number()
}

#[unsafe(no_mangle)]
pub extern "C" fn number() -> f64 {
    with(|s| s.pool.chapter.number() as f64)
}

/// Unix seconds of the chapter's first and last minute.
#[unsafe(no_mangle)]
pub extern "C" fn start() -> f64 {
    with(|s| (s.pool.chapter.start * 60) as f64)
}

#[unsafe(no_mangle)]
pub extern "C" fn end() -> f64 {
    with(|s| (s.pool.chapter.end * 60) as f64)
}

/// Takes in a reading, `i32::MIN` for what is missing. True when the pool went
/// back for it.
#[unsafe(no_mangle)]
pub extern "C" fn read(
    from: f64,
    water: i32,
    wind: i32,
    cloud: i32,
    surge: i32,
    waves: i32,
) -> bool {
    let known = |n: i32| (n != i32::MIN).then_some(n);
    with(|s| {
        s.pool.read(Reading {
            from: from as i64,
            water: known(water),
            wind: known(wind),
            cloud: known(cloud),
            surge: known(surge),
            waves: known(waves),
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn version() -> u32 {
    VERSION
}

/// Writes the rules this was built with, as JSON: the kinds of the place by name, and
/// their numbers in the order that `set` goes by. Returns its length in bytes.
#[unsafe(no_mangle)]
pub extern "C" fn rules() -> usize {
    with(|s| {
        s.text = Rules::first(s.pool.place).json(s.pool.place);
        s.text.len()
    })
}

/// Sets a number of the rules to hand over: a kind's, or a general one when the
/// kind is past the last.
#[unsafe(no_mangle)]
pub extern "C" fn set(kind: usize, number: usize, value: f64) {
    with(|s| match s.draft.kinds.get_mut(kind) {
        Some(numbers) => numbers[number] = value,
        None => s.draft.general[number] = value,
    });
}

/// Takes in the rules that were set. True when the pool went back for them.
#[unsafe(no_mangle)]
pub extern "C" fn rule(from: f64, needs: u32) -> bool {
    with(|s| {
        s.draft.needs = needs;
        s.pool.rule(from as i64, s.draft.clone())
    })
}

/// Goes to a minute, in at most so many steps. Returns the one it got to, less than 0 on the way
/// from an earlier checkpoint.
#[unsafe(no_mangle)]
pub extern "C" fn go(minute: u32, steps: u32) -> f64 {
    with(|s| s.pool.go(minute, steps) as f64)
}

/// Writes the animals at a fraction of the current minute. Returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn frame(f: f32, live: bool) -> usize {
    with(|s| {
        pose::frame(&s.pool, f, live, &mut s.poses);
        s.poses.len() / pose::FIELDS
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn poses() -> *const f32 {
    with(|s| s.poses.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn fields() -> usize {
    pose::FIELDS
}

#[unsafe(no_mangle)]
pub extern "C" fn film() -> *const u8 {
    with(|s| s.pool.world.film.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn rock() -> *const f32 {
    with(|s| s.pool.rock().heights.as_ptr())
}

/// The sea in millimeters above the rim, less than 0 when it is below.
#[unsafe(no_mangle)]
pub extern "C" fn sea(unix: f64) -> f64 {
    with(|s| s.pool.sea(unix))
}

#[unsafe(no_mangle)]
pub extern "C" fn next_tide(unix: f64, high: bool) -> f64 {
    with(|s| s.pool.tide(unix).next(unix, high))
}

#[unsafe(no_mangle)]
pub extern "C" fn swell(unix: f64) -> f32 {
    with(|s| s.pool.swell(unix))
}

#[unsafe(no_mangle)]
pub extern "C" fn cloud(unix: f64) -> f64 {
    with(|s| s.pool.cloud(unix))
}

#[unsafe(no_mangle)]
pub extern "C" fn sun(unix: f64) -> f64 {
    sky::sun_altitude(place(), unix)
}

#[unsafe(no_mangle)]
pub extern "C" fn moon(unix: f64) -> f64 {
    sky::moon_altitude(place(), unix)
}

#[unsafe(no_mangle)]
pub extern "C" fn sun_azimuth(unix: f64) -> f64 {
    sky::sun_azimuth(place(), unix)
}

#[unsafe(no_mangle)]
pub extern "C" fn moon_azimuth(unix: f64) -> f64 {
    sky::moon_azimuth(place(), unix)
}

#[unsafe(no_mangle)]
pub extern "C" fn moon_lit(unix: f64) -> f64 {
    sky::moon_lit(unix)
}

/// The minute of the last gull, less than 0 when there was none in this chapter.
#[unsafe(no_mangle)]
pub extern "C" fn gull() -> f64 {
    with(|s| {
        let world = &s.pool.world;
        let minute = world.origin + i64::from(world.gull) - s.pool.chapter.start;
        if world.gull == 0 { -1.0 } else { minute as f64 }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn fingerprint() -> u64 {
    with(|s| s.pool.world.fingerprint())
}

#[unsafe(no_mangle)]
pub extern "C" fn events() -> usize {
    with(|s| s.pool.log.len())
}

#[unsafe(no_mangle)]
pub extern "C" fn text() -> *const u8 {
    with(|s| s.text.as_ptr())
}

/// The log from an event on, as JSON. Returns its length in bytes.
#[unsafe(no_mangle)]
pub extern "C" fn log(from: usize) -> usize {
    with(|s| {
        s.text.clear();
        s.text.push('[');
        let from = from.min(s.pool.log.len());
        for event in &s.pool.log[from..] {
            if s.text.len() > 1 {
                s.text.push(',');
            }
            // No name or word has a character that JSON would escape.
            let _ = write!(
                s.text,
                r#"{{"minute":{},"weight":{},"who":{},"whoIs":{},"other":{},"otherIs":{},"x":{:.0},"y":{:.0},"text":"{}"}}"#,
                event.minute - s.pool.chapter.start,
                event.weight(),
                event.who.map_or(0, |w| w.id),
                event.who.map_or("null".into(), |w| is(s.pool.place, w)),
                event.other.map_or(0, |w| w.id),
                event.other.map_or("null".into(), |w| is(s.pool.place, w)),
                event.at.x,
                event.at.y,
                event.text_in(s.pool.place),
            );
        }
        s.text.push(']');
        s.text.len()
    })
}

/// Who an animal is, also when it is no longer there, as JSON.
fn is(place: &Place, who: Who) -> String {
    format!(
        r#"{{"name":"{}","kind":"{}","is":{}}}"#,
        who.name().unwrap_or(""),
        who.kind.word_in(place),
        who.kind as u8,
    )
}

/// What there is to say about an animal, as JSON. 0 when it is not there. `came` is a time in unix
/// seconds, and 0 for one that the pool was made with.
#[unsafe(no_mangle)]
pub extern "C" fn about(id: u32) -> usize {
    with(|s| {
        s.text.clear();
        // What is drawn is on its way from this one to the next.
        let world = &s.pool.before;
        let Some(a) = world.find(id).map(|i| world.animals[i]) else {
            return 0;
        };
        let target = world.find(a.target).map(|i| world.animals[i].who);
        let unix = (world.unix_minute() * 60) as f64;
        let dry = s.pool.level(unix) as f32 <= s.pool.rock().at(a.at);
        let came = match a.came {
            0 => 0,
            minute => (world.origin + i64::from(minute)) * 60,
        };
        let sunny = sky::sun_altitude(s.pool.place, unix) > 15.0 && s.pool.cloud(unix) < 0.8;
        let word = if a.kind() == Kind::Husk && a.grew_it.kind == Kind::Lobster {
            "shed lobster shell"
        } else {
            a.kind().word_in(s.pool.place)
        };
        let _ = write!(
            s.text,
            r#"{{"name":"{}","kind":"{}","is":{},"size":{:.0},"came":{},"doing":"{}","shell":"{}"}}"#,
            a.who.name().unwrap_or(""),
            word,
            a.kind() as u8,
            a.size,
            came,
            doing(s.pool.place, &a, target, world.minute, dry, sunny),
            shell(s.pool.place, &a),
        );
        s.text.len()
    })
}

/// `dry` when it is out of the water, and `sunny` when the sun is well up.
fn doing(
    place: &Place,
    a: &crate::animal::Animal,
    target: Option<Who>,
    minute: u32,
    dry: bool,
    sunny: bool,
) -> String {
    if a.held != 0 {
        return "Being eaten".into();
    }
    let it = target.map_or("something".into(), |who| who.full_in(place));
    match (a.kind(), a.doing) {
        (
            Kind::Weed
            | Kind::Grass
            | Kind::Limu
            | Kind::Moss
            | Kind::Kelp
            | Kind::Coralweed
            | Kind::Fork,
            _,
        ) => "Holding on to the rock".into(),
        (Kind::Beadlet, Doing::Wander) => "Crawling to a new spot, away from a bigger one".into(),
        (Kind::Snakelocks | Kind::Cluster | Kind::Green, Doing::Open) if sunny => {
            "Open in the sun".into()
        }
        (Kind::Snakelocks, _) => "Waiting for something to touch its tentacles".into(),
        (Kind::Beadlet, Doing::Shut) if dry => "Closed up until the water comes back".into(),
        (Kind::Beadlet, Doing::Shut) => "Closed up".into(),
        (Kind::Beadlet, _) => "Waiting for something to touch its tentacles".into(),
        (Kind::Cushion, Doing::Hide) => "Hiding in a nook until dark".into(),
        (Kind::Cushion, Doing::Graze) => "Grazing on algae, slowly".into(),
        (Kind::Cushion, _) => "Moving slowly to a nook".into(),
        (Kind::Shanny | Kind::Goby, Doing::Rest) => "Sitting still on the rock".into(),
        (Kind::Shanny | Kind::Goby, Doing::Hide) => "In its crevice, waiting for the tide".into(),
        (Kind::Shanny | Kind::Goby, Doing::Leave) => "Heading out to sea".into(),
        (Kind::Sucker, Doing::Hide) => "Holding on in its nook".into(),
        (Kind::Sucker, Doing::Wander) => "Out of its nook for a few minutes".into(),
        (Kind::Shell, _) => "Empty, but a hermit crab could move in".into(),
        (Kind::Husk, _) if a.grew_it.kind == Kind::Lobster => {
            "Left behind by a lobster that outgrew it".into()
        }
        (Kind::Husk, _) => "Left behind by a crab that outgrew it".into(),
        (Kind::Crumb, Doing::Shut) => "Waiting for the water to come back".into(),
        (Kind::Crumb, _) => "Filtering food out of the water".into(),
        (Kind::Barnacle | Kind::Mussel, Doing::Shut) => "Closed until the water comes back".into(),
        (Kind::Barnacle, _) => "Catching food with its feet".into(),
        (Kind::Mussel, _) => "Filtering food out of the water".into(),
        (Kind::Anemone | Kind::Cluster | Kind::Green | Kind::Dahlia, Doing::Shut)
            if a.food > 0.3 && !dry =>
        {
            "Closed up, digesting a meal".into()
        }
        (Kind::Cluster | Kind::Green, Doing::Shut) if dry => {
            "Closed up until the water comes back".into()
        }
        (Kind::Anemone | Kind::Cluster | Kind::Green | Kind::Dahlia, Doing::Shut) => {
            "Closed up".into()
        }
        (Kind::Anemone | Kind::Cluster | Kind::Green | Kind::Dahlia, _) => {
            "Waiting for something to touch its tentacles".into()
        }
        (kind, Doing::Hide) if kind.is_crab() && a.shy > minute + 60 => {
            "Hiding until its new shell hardens".into()
        }
        (Kind::Lobster, Doing::Hide) => "Staying in its hole until dark".into(),
        (Kind::Lobster, Doing::Wander) => "Feeling around for crabs and snails".into(),
        (Kind::BloodStar, Doing::Graze) => "Picking specks of food off a sponge".into(),
        (Kind::Gunnel, Doing::Rest) => "Lying still".into(),
        (Kind::Gunnel, Doing::Hide) => "Under a stone, waiting for the tide".into(),
        (Kind::Shrimp, _) => "Picking at crumbs".into(),
        (Kind::Dogwhelk, Doing::Winter) => "Waiting in a crevice for warmer water".into(),
        (_, Doing::Winter) => "Dug into the sand until the water gets warmer".into(),
        (Kind::Dogwhelk, Doing::Seek) if a.target == 0 => {
            "Looking for a crevice to spend the winter in".into()
        }
        (Kind::Whelk, Doing::Seek) if a.target == 0 => {
            "Looking for sand to dig into for the winter".into()
        }
        (Kind::Ochre, Doing::Shut) => "Holding on until the water comes back".into(),
        (Kind::Striped | Kind::Aama, Doing::Wander) => "Scraping algae off the rock".into(),
        (Kind::Sculpin, Doing::Rest) => "Sitting still, camouflaged against the rock".into(),
        (Kind::Sculpin, Doing::Leave) => "Heading out to sea".into(),
        (Kind::Sculpin, Doing::Hide) => "In its hiding place, waiting for the tide".into(),
        (Kind::Rose, Doing::Graze) => "Eating a pink bryozoan on the rock".into(),
        (Kind::Octopus, Doing::Hide) => "Hiding in a crevice".into(),
        (Kind::Octopus, Doing::Wander) => "Feeling under the rocks for crabs".into(),
        (Kind::Oystercatcher, Doing::Wander) => "Looking for mussels and limpets".into(),
        (Kind::Coral, Doing::Spawn) => "Releasing its eggs".into(),
        (Kind::Coral, Doing::Open) => "Catching specks of food with its polyps".into(),
        (Kind::Coral, _) if sunny => "Getting its food from the sun".into(),
        (Kind::Coral, _) => "Resting with its polyps pulled in".into(),
        (Kind::Borer, Doing::Graze) => "Eating the algae around its hole".into(),
        (Kind::Borer, _) => "Sitting in its hole".into(),
        (Kind::Brittle, Doing::Open) => "Feeling around for food".into(),
        (Kind::Brittle, _) => "Hiding under a piece of coral until dark".into(),
        (Kind::Cucumber, Doing::Graze) => "Eating what it finds in the sand".into(),
        (Kind::Cowrie, Doing::Rest) => "Waiting for dark".into(),
        (Kind::Blenny, Doing::Rest) => "Propped up on its fins, looking around".into(),
        (Kind::Blenny, Doing::Hide) => "Sitting in its hollow".into(),
        (Kind::Tang, Doing::Hide) => "Staying in a corner with the others".into(),
        (Kind::Moray, Doing::Hide) => "Looking out of its hole".into(),
        (Kind::Moray, Doing::Wander) => "Looking for crabs".into(),
        (Kind::Turnstone, Doing::Wander) => "Flipping things over to look for food".into(),
        (_, Doing::Shut) if a.kind().has_a_spot() => "Clamped down on the rock".into(),
        (_, Doing::Rest) if a.kind().has_a_spot() => "Resting in its usual spot".into(),
        (_, Doing::Seek) if a.kind().has_a_spot() => "Going back to its usual spot".into(),
        (Kind::Lumpfish, Doing::Rest) => "Holding on with its suction cup".into(),
        (Kind::Lumpfish, Doing::Seek) => "Swimming to another clump of rockweed".into(),
        (Kind::Sandpiper, Doing::Wander) => "Looking for something small to eat".into(),
        (Kind::Horseshoe, _) if a.target != 0 => format!("Holding on to {it}"),
        (Kind::Horseshoe, Doing::Rest) if a.claw < 3 => "Laying eggs in the sand".into(),
        (Kind::Horseshoe, Doing::Seek) => "Looking for a good spot to lay eggs".into(),
        (_, Doing::Rest) => "Resting".into(),
        (_, Doing::Graze) => "Grazing on algae".into(),
        (_, Doing::Wander | Doing::Open | Doing::Spawn) => "Wandering around".into(),
        (Kind::Hermit, Doing::Seek) => "Going to look at an empty shell".into(),
        (Kind::Hermit, Doing::Inspect) => "Trying on an empty shell".into(),
        (_, Doing::Seek) => format!("Heading for {it}"),
        (Kind::Whelk | Kind::Drupe | Kind::Dogwhelk, Doing::Eat) => format!("Drilling into {it}"),
        (_, Doing::Eat | Doing::Inspect) => format!("Eating {it}"),
        (_, Doing::Hide) => "Hiding".into(),
        (_, Doing::Shut) => "Inside its shell".into(),
        (_, Doing::Leave) => "Heading out to sea".into(),
    }
}

fn shell(place: &Place, a: &crate::animal::Animal) -> String {
    let word = a.grew_it.kind.word_in(place);
    match (a.kind(), a.grew_it.name()) {
        (Kind::Hermit, Some(name)) => {
            format!("Its shell used to belong to {name} the {word}.")
        }
        (Kind::Hermit, None) => format!("It lives in a {word} shell."),
        (Kind::Shell, Some(name)) => format!("It used to belong to {name} the {word}."),
        (Kind::Shell, None) => format!("It used to belong to a {word}."),
        _ => String::new(),
    }
}
