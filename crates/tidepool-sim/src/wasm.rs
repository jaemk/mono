//! What the page calls. Numbers go through the arguments, everything else
//! through buffers in memory that the page reads right after the call.

use std::cell::RefCell;
use std::fmt::Write;

use crate::animal::{Doing, Kind, Who};
use crate::place::{PLACES, Place};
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

fn place() -> &'static Place {
    with(|s| s.pool.place)
}

/// Opens the pool of a time in unix seconds, in its first minute. Places count from 0
/// in the order of `PLACES`.
#[unsafe(no_mangle)]
pub extern "C" fn open(unix: f64, place: usize) {
    let place = PLACES[place];
    let site = Site {
        pool: Pool::at(place, unix as i64),
        poses: Vec::new(),
        text: String::new(),
        draft: Rules::first(place),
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
                r#"{{"minute":{},"weight":{},"who":{},"whoIs":{},"other":{},"otherIs":{},"x":{:.0},"y":{:.0},"text":"{}"}}"#,
                event.minute,
                event.weight(),
                event.who.map_or(0, |w| w.id),
                event.who.map_or("null".into(), is),
                event.other.map_or(0, |w| w.id),
                event.other.map_or("null".into(), is),
                event.at.x,
                event.at.y,
                event.text(),
            );
        }
        s.text.push(']');
        s.text.len()
    })
}

/// Who an animal is, also when it is no longer there, as JSON.
fn is(who: Who) -> String {
    format!(
        r#"{{"name":"{}","kind":"{}","is":{}}}"#,
        who.name().unwrap_or(""),
        who.kind.word(),
        who.kind as u8,
    )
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
        let unix = ((s.pool.start + i64::from(world.minute)) * 60) as f64;
        let dry = s.pool.level(unix) as f32 <= s.pool.rock.at(a.at);
        let sunny = sky::sun_altitude(s.pool.place, unix) > 15.0 && s.pool.cloud(unix) < 0.8;
        let word = if a.kind() == Kind::Husk && a.grew_it.kind == Kind::Lobster {
            "shed lobster shell"
        } else {
            a.kind().word()
        };
        let _ = write!(
            s.text,
            r#"{{"name":"{}","kind":"{}","is":{},"size":{:.0},"came":{},"doing":"{}","shell":"{}"}}"#,
            a.who.name().unwrap_or(""),
            word,
            a.kind() as u8,
            a.size,
            a.came,
            doing(&a, target, world.minute, dry, sunny),
            shell(&a),
        );
        s.text.len()
    })
}

/// `dry` when it is out of the water, and `sunny` when the sun is well up.
fn doing(
    a: &crate::animal::Animal,
    target: Option<Who>,
    minute: u32,
    dry: bool,
    sunny: bool,
) -> String {
    if a.held != 0 {
        return "Being eaten".into();
    }
    let it = target.map_or("something".into(), Who::full);
    match (a.kind(), a.doing) {
        (Kind::Weed | Kind::Grass | Kind::Limu | Kind::Moss | Kind::Kelp, _) => "Holding on".into(),
        (Kind::Shell, _) => "Empty, until a hermit crab moves in".into(),
        (Kind::Husk, _) if a.grew_it.kind == Kind::Lobster => {
            "Left behind by a lobster that outgrew it".into()
        }
        (Kind::Husk, _) => "Left behind by a crab that outgrew it".into(),
        (Kind::Crumb, Doing::Shut) => "Waiting for the water to come back".into(),
        (Kind::Crumb, _) => "Pumping water through its holes, and eating what is in it".into(),
        (Kind::Barnacle | Kind::Mussel, Doing::Shut) => "Closed until the water comes back".into(),
        (Kind::Barnacle, _) => "Combing the water for food".into(),
        (Kind::Mussel, _) => "Filtering the water for food".into(),
        (Kind::Cluster | Kind::Green, Doing::Open) if sunny => {
            "Open, and living off the sun".into()
        }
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
            "Open, waiting for something to touch it".into()
        }
        (kind, Doing::Hide) if kind.is_crab() && a.shy > minute + 60 => {
            "Hiding until its new shell is hard".into()
        }
        (Kind::Lobster, Doing::Hide) => "In a hole between the rocks until it gets dark".into(),
        (Kind::Lobster, Doing::Wander) => "Feeling around for crabs and snails".into(),
        (Kind::BloodStar, Doing::Graze) => "Picking specks of food off a sponge".into(),
        (Kind::Gunnel, Doing::Rest) => "Lying still, like a piece of weed".into(),
        (Kind::Gunnel, Doing::Hide) => "Under a stone, waiting for the tide".into(),
        (Kind::Shrimp, _) => "Picking at crumbs".into(),
        (Kind::Ochre, Doing::Shut) => "Holding tight until the water comes back".into(),
        (Kind::Striped | Kind::Aama, Doing::Wander) => "Scraping algae off the rock".into(),
        (Kind::Sculpin, Doing::Rest) => "Sitting still, looking like the rock".into(),
        (Kind::Sculpin, Doing::Leave) => "On its way out to sea".into(),
        (Kind::Sculpin, Doing::Hide) => "At home, waiting for the tide".into(),
        (Kind::Rose, Doing::Graze) => "Eating a pink crust that grows on the rock".into(),
        (Kind::Octopus, Doing::Hide) => "Hiding in a crevice, the color of the rock".into(),
        (Kind::Octopus, Doing::Wander) => "Feeling under the rocks for crabs".into(),
        (Kind::Oystercatcher, Doing::Wander) => "Looking for mussels and limpets".into(),
        (Kind::Coral, Doing::Spawn) => "Letting go of its eggs".into(),
        (Kind::Coral, Doing::Open) => "Catching specks of food with its polyps out".into(),
        (Kind::Coral, _) if sunny => "Living off the sun, with its polyps pulled in".into(),
        (Kind::Coral, _) => "Resting, with its polyps pulled in".into(),
        (Kind::Borer, Doing::Graze) => "Scraping algae around its hole".into(),
        (Kind::Borer, _) => "Sitting in the hole it ground into the rock".into(),
        (Kind::Brittle, Doing::Open) => "Feeling for food with its arms".into(),
        (Kind::Brittle, _) => "Under a piece of coral until it gets dark".into(),
        (Kind::Cucumber, Doing::Graze) => "Eating sand, and leaving it clean".into(),
        (Kind::Cowrie, Doing::Rest) => "Waiting for the dark".into(),
        (Kind::Blenny, Doing::Rest) => "Propped up on its fins, looking around".into(),
        (Kind::Blenny, Doing::Hide) => "In its hollow".into(),
        (Kind::Tang, Doing::Hide) => "In a corner with the others".into(),
        (Kind::Moray, Doing::Hide) => "In a hole, with its head out".into(),
        (Kind::Moray, Doing::Wander) => "Sniffing for crabs".into(),
        (Kind::Turnstone, Doing::Wander) => "Turning things over to see what is under them".into(),
        (_, Doing::Shut) if a.kind().has_a_spot() => "Clamped down on the rock".into(),
        (_, Doing::Rest) if a.kind().has_a_spot() => "Resting on its own spot".into(),
        (_, Doing::Seek) if a.kind().has_a_spot() => "On its way back to its own spot".into(),
        (Kind::Lumpfish, Doing::Rest) => "Holding on with its suction cup".into(),
        (Kind::Lumpfish, Doing::Seek) => "Swimming to another rockweed".into(),
        (Kind::Sandpiper, Doing::Wander) => "Looking for something small to eat".into(),
        (Kind::Horseshoe, _) if a.target != 0 => format!("Holding on to {it}"),
        (Kind::Horseshoe, Doing::Rest) if a.claw < 3 => "Laying eggs in the sand".into(),
        (Kind::Horseshoe, Doing::Seek) => "Looking for a place to lay eggs".into(),
        (_, Doing::Rest) => "Resting".into(),
        (_, Doing::Graze) => "Grazing on algae".into(),
        (_, Doing::Wander | Doing::Open | Doing::Spawn) => "Wandering".into(),
        (Kind::Hermit, Doing::Seek) => "On its way to an empty shell".into(),
        (Kind::Hermit, Doing::Inspect) => "Trying an empty shell for size".into(),
        (_, Doing::Seek) => format!("Heading for {it}"),
        (Kind::Whelk | Kind::Drupe | Kind::Dogwhelk, Doing::Eat) => format!("Drilling into {it}"),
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
