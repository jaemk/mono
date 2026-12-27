//! What the page calls. Numbers go through the arguments, everything else
//! through buffers in memory that the page reads right after the call.

use std::cell::RefCell;
use std::fmt::Write;

use crate::animal::{Doing, Kind, Who};
use crate::pool::Pool;
use crate::pose;
use crate::readings::Reading;
use crate::rules::{Rules, VERSION};
use crate::sky;

struct Site {
    pool: Pool,
    poses: Vec<f32>,
    text: String,
    /// The rules that are being handed over.
    draft: Rules,
}

thread_local! {
    static SITE: RefCell<Option<Site>> = const { RefCell::new(None) };
}

fn with<T>(f: impl FnOnce(&mut Site) -> T) -> T {
    SITE.with_borrow_mut(|site| f(site.as_mut().expect("open comes first")))
}

/// Opens the pool of a time in unix seconds, in its first minute.
#[unsafe(no_mangle)]
pub extern "C" fn open(unix: f64) {
    let site = Site {
        pool: Pool::at(unix as i64),
        poses: Vec::new(),
        text: String::new(),
        draft: Rules::default(),
    };
    SITE.set(Some(site));
}

#[unsafe(no_mangle)]
pub extern "C" fn number() -> f64 {
    with(|s| s.pool.number as f64)
}

/// Unix seconds of the pool's first and last minute.
#[unsafe(no_mangle)]
pub extern "C" fn start() -> f64 {
    with(|s| (s.pool.start * 60) as f64)
}

#[unsafe(no_mangle)]
pub extern "C" fn end() -> f64 {
    with(|s| (s.pool.end * 60) as f64)
}

/// Takes in a reading, `i32::MIN` for what is missing. True when the pool went
/// back for it.
#[unsafe(no_mangle)]
pub extern "C" fn read(from: f64, water: i32, wind: i32, cloud: i32, surge: i32) -> bool {
    let known = |n: i32| (n != i32::MIN).then_some(n);
    with(|s| {
        s.pool.read(Reading {
            from: from as i64,
            water: known(water),
            wind: known(wind),
            cloud: known(cloud),
            surge: known(surge),
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn version() -> u32 {
    VERSION
}

/// Writes the rules this was built with, as JSON, in the order that `set` goes
/// by. Returns its length in bytes.
#[unsafe(no_mangle)]
pub extern "C" fn rules() -> usize {
    with(|s| {
        s.text = Rules::default().json();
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

#[unsafe(no_mangle)]
pub extern "C" fn go(minute: u32, steps: u32) -> u32 {
    with(|s| s.pool.go(minute, steps))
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
    with(|s| s.pool.rock.heights.as_ptr())
}

/// The sea in millimeters above the rim, less than 0 when it is below.
#[unsafe(no_mangle)]
pub extern "C" fn sea(unix: f64) -> f64 {
    with(|s| s.pool.sea(unix))
}

#[unsafe(no_mangle)]
pub extern "C" fn next_tide(unix: f64, high: bool) -> f64 {
    with(|s| s.pool.tide.next(unix, high))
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
    sky::sun_altitude(unix)
}

#[unsafe(no_mangle)]
pub extern "C" fn moon(unix: f64) -> f64 {
    sky::moon_altitude(unix)
}

#[unsafe(no_mangle)]
pub extern "C" fn sun_azimuth(unix: f64) -> f64 {
    sky::sun_azimuth(unix)
}

#[unsafe(no_mangle)]
pub extern "C" fn moon_azimuth(unix: f64) -> f64 {
    sky::moon_azimuth(unix)
}

#[unsafe(no_mangle)]
pub extern "C" fn moon_lit(unix: f64) -> f64 {
    sky::moon_lit(unix)
}

/// The minute of the last gull, 0 when there was none yet.
#[unsafe(no_mangle)]
pub extern "C" fn gull() -> u32 {
    with(|s| s.pool.world.gull)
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
                r#"{{"minute":{},"weight":{},"who":{},"other":{},"x":{:.0},"y":{:.0},"text":"{}"}}"#,
                event.minute,
                event.weight(),
                event.who.map_or(0, |w| w.id),
                event.other.map_or(0, |w| w.id),
                event.at.x,
                event.at.y,
                event.text(),
            );
        }
        s.text.push(']');
        s.text.len()
    })
}

/// What there is to say about an animal, as JSON. 0 when it is not there.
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
        let _ = write!(
            s.text,
            r#"{{"name":"{}","kind":"{}","size":{:.0},"came":{},"doing":"{}","shell":"{}"}}"#,
            a.who.name().unwrap_or(""),
            a.kind().word(),
            a.size,
            a.came,
            doing(&a, target, world.minute),
            shell(&a),
        );
        s.text.len()
    })
}

fn doing(a: &crate::animal::Animal, target: Option<Who>, minute: u32) -> String {
    if a.held != 0 {
        return "Being eaten".into();
    }
    let it = target.map_or("something".into(), Who::full);
    match (a.kind(), a.doing) {
        (Kind::Weed, _) => "Holding on".into(),
        (Kind::Shell, _) => "Empty, until a hermit crab moves in".into(),
        (Kind::Husk, _) => "Left behind by a crab that outgrew it".into(),
        (Kind::Barnacle | Kind::Mussel, Doing::Shut) => "Closed until the water comes back".into(),
        (Kind::Barnacle, _) => "Combing the water for food".into(),
        (Kind::Mussel, _) => "Filtering the water for food".into(),
        (Kind::Anemone, Doing::Shut) if a.food > 0.3 => "Closed up, digesting a meal".into(),
        (Kind::Anemone, Doing::Shut) => "Closed up".into(),
        (Kind::Anemone, _) => "Open, waiting for something to touch it".into(),
        (Kind::Crab | Kind::ShoreCrab, Doing::Hide) if a.shy > minute + 60 => {
            "Hiding until its new shell is hard".into()
        }
        (Kind::Shrimp, _) => "Picking at crumbs".into(),
        (Kind::Limpet, Doing::Shut) => "Clamped down on the rock".into(),
        (Kind::Limpet, Doing::Rest) => "Resting on its own spot".into(),
        (Kind::Limpet, Doing::Seek) => "On its way back to its own spot".into(),
        (Kind::Lumpfish, Doing::Rest) => "Holding on with its suction cup".into(),
        (Kind::Lumpfish, Doing::Seek) => "Swimming to another rockweed".into(),
        (Kind::Sandpiper, Doing::Wander) => "Looking for something small to eat".into(),
        (Kind::Horseshoe, _) if a.target != 0 => format!("Holding on to {it}"),
        (Kind::Horseshoe, Doing::Rest) if a.claw < 3 => "Laying eggs in the sand".into(),
        (Kind::Horseshoe, Doing::Seek) => "Looking for a place to lay eggs".into(),
        (_, Doing::Rest) => "Resting".into(),
        (Kind::Periwinkle | Kind::Urchin | Kind::Limpet, _) if a.doing == Doing::Graze => {
            "Grazing on algae".into()
        }
        (_, Doing::Wander | Doing::Graze | Doing::Open) => "Wandering".into(),
        (Kind::Hermit, Doing::Seek) => "On its way to an empty shell".into(),
        (Kind::Hermit, Doing::Inspect) => "Trying an empty shell for size".into(),
        (_, Doing::Seek) => format!("Heading for {it}"),
        (Kind::Whelk, Doing::Eat) => format!("Drilling into {it}"),
        (_, Doing::Eat | Doing::Inspect) => format!("Eating {it}"),
        (_, Doing::Hide) => "Hiding".into(),
        (_, Doing::Shut) => "Pulled into its shell".into(),
        (_, Doing::Leave) => "On its way out to sea".into(),
    }
}

fn shell(a: &crate::animal::Animal) -> String {
    let word = a.grew_it.kind.word();
    match (a.kind(), a.grew_it.name()) {
        (Kind::Hermit, Some(name)) => {
            format!("Its shell used to belong to {name} the {word}.")
        }
        (Kind::Hermit, None) => format!("Lives in a {word} shell."),
        (Kind::Shell, Some(name)) => format!("It used to belong to {name} the {word}."),
        (Kind::Shell, None) => format!("It used to belong to a {word}."),
        _ => String::new(),
    }
}
