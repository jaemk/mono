use std::error::Error;
use std::path::PathBuf;

use clap::{Parser, Subcommand};
use jiff::civil::DateTime;
use jiff::tz::TimeZone;
use jiff::{Timestamp, ZonedDateTime};
use tidepool_sim::animal::{KINDS, Kind};
use tidepool_sim::chapter::Chapter;
use tidepool_sim::checkpoint::Checkpoint;
use tidepool_sim::place::{PLACES, Place};
use tidepool_sim::pool::Pool;
use tidepool_sim::readings::Reading;
use tidepool_sim::rules::Rules;
use tidepool_sim::simulation::Simulation;
use tidepool_sim::world::World;

/// Simulated tide pools, the same for everyone who looks
#[derive(Parser)]
#[command(version)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,

    /// Which pool: quonnie, monterey, oahu, bar-harbor, or porthleven
    #[arg(long, global = true, value_name = "PLACE", default_value = "quonnie", value_parser = place)]
    place: &'static Place,

    /// Look at another time, by the clock there: 2026-12-25 or 2026-12-25T14:30
    #[arg(long, global = true, value_name = "TIME")]
    at: Option<String>,

    /// What was measured, a line for each hour: unix seconds, water in 0.1 C, wind in
    /// 0.1 km/h, cloud in %, the sea above the predicted tide in mm, and the waves in cm, or
    /// - for none
    #[arg(long, global = true, value_name = "FILE")]
    readings: Option<PathBuf>,

    /// Where the pool goes on from, a line for each checkpoint: unix seconds, the number of the
    /// simulation, carried, given, or fresh, and the file with its state, or - for none
    #[arg(long, global = true, value_name = "FILE")]
    checkpoints: Option<PathBuf>,
}

#[derive(Subcommand)]
enum Command {
    /// What happened in the pool since the new moon, the latest last
    Log {
        /// Leave nothing out, not even who ate which barnacle
        #[arg(long)]
        all: bool,
    },
    /// How many of each kind there were, day by day
    Census,
    /// A number that is the same wherever the pool is
    Fingerprint,
    /// The numbers the animals live by when there are no others, as JSON
    Rules,
    /// What is in a state, or in the pool
    State {
        /// The state of a checkpoint, from api/checkpoints
        file: Option<PathBuf>,
        /// Leave only so many of a kind: crab=4
        #[arg(long, value_name = "KIND=COUNT", value_parser = keep)]
        keep: Vec<(Kind, usize)>,
        /// Write it to a file, for a checkpoint
        #[arg(long, value_name = "FILE")]
        out: Option<PathBuf>,
    },
}

fn main() {
    if let Err(error) = run(&Cli::parse()) {
        eprintln!("tidepool: {error}");
        std::process::exit(1);
    }
}

fn run(cli: &Cli) -> Result<(), Box<dyn Error>> {
    let zone = TimeZone::get(cli.place.zone)?;
    let time = match &cli.at {
        Some(at) => at
            .parse::<DateTime>()
            .map_err(|_| format!("`{at}` is not a time like 2026-12-25 or 2026-12-25T14:30"))?
            .to_zoned_datetime(zone.clone())?,
        None => Timestamp::now().to_zoned_datetime(zone.clone()),
    };
    let unix = time.timestamp().as_second();
    let mut pool = open(cli, unix)?;
    let now = pool.chapter.minute_of(unix);
    match &cli.command {
        None => {
            pool.go(now, u32::MAX);
            look(&pool, &time);
        }
        Some(Command::Log { all }) => {
            pool.go(now, u32::MAX);
            for event in &pool.log {
                if *all || event.weight() > 0 {
                    let when = clock(event.minute, &zone)?;
                    println!(
                        "{}  {}",
                        when.strftime("%b %d %H:%M"),
                        event.text_in(pool.place)
                    );
                }
            }
        }
        Some(Command::Census) => {
            print!("{:<6}", "");
            for kind in cli.place.kinds {
                print!(" {:>6.6}", kind.key());
            }
            println!("  film");
            let mut day = 0;
            loop {
                pool.go(day * 24 * 60, u32::MAX);
                let world = &pool.world;
                print!("{}", clock(pool.minute(), &zone)?.strftime("%b %d"));
                for kind in cli.place.kinds {
                    print!(" {:>6}", world.count(*kind));
                }
                let film: u64 = world.film.iter().map(|c| u64::from(*c)).sum();
                println!("  {:>4}", film / world.film.len() as u64);
                day += 1;
                if day * 24 * 60 > now {
                    break;
                }
            }
        }
        Some(Command::Rules) => {
            let rules = Rules::built_in(cli.place, Simulation::LATEST);
            println!("{}", rules.json(cli.place));
        }
        Some(Command::Fingerprint) => {
            pool.go(now, u32::MAX);
            println!("{:016x}", pool.world.fingerprint());
        }
        Some(Command::State { file, keep, out }) => {
            let mut state = match file {
                Some(file) => World::load(cli.place, &std::fs::read(file)?)?,
                None => {
                    pool.go(now, u32::MAX);
                    pool.world
                }
            };
            for (kind, count) in keep {
                state.thin(*kind, *count);
            }
            println!("{} days old", state.minute / (24 * 60));
            list(&state, cli.place);
            if let Some(out) = out {
                std::fs::write(out, state.save(cli.place))?;
            }
        }
    }
    Ok(())
}

/// The pool of a time, by what is in the files.
fn open(cli: &Cli, unix: i64) -> Result<Pool, Box<dyn Error>> {
    let place = cli.place;
    let chapter = Chapter::at(place, unix);
    let mut checkpoints = Vec::new();
    if let Some(file) = &cli.checkpoints {
        for line in std::fs::read_to_string(file)?.lines() {
            checkpoints.push(checkpoint(place, line).map_err(|why| format!("`{line}`: {why}"))?);
        }
    }
    // The last one that is not after the start of the chapter and has all that it takes.
    let first = checkpoints
        .iter()
        .rev()
        .find_map(|c| Pool::from(place, chapter, c.clone()));
    let mut pool = first.unwrap_or_else(|| match checkpoints[..] {
        [] => Pool::at(place, unix),
        _ => Pool::from_the_first(place, unix),
    });
    for checkpoint in checkpoints {
        pool.plan(checkpoint);
    }
    if let Some(file) = &cli.readings {
        for line in std::fs::read_to_string(file)?.lines() {
            pool.read(reading(line).ok_or_else(|| format!("`{line}` is not a reading"))?);
        }
    }
    Ok(pool)
}

fn place(key: &str) -> Result<&'static Place, String> {
    let known = PLACES.into_iter().find(|place| place.key == key);
    known.ok_or_else(|| "there is quonnie, monterey, oahu, bar-harbor, and porthleven".into())
}

fn keep(words: &str) -> Result<(Kind, usize), String> {
    let (name, count) = words.split_once('=').ok_or("it is like crab=4")?;
    let kind = KINDS
        .into_iter()
        .find(|kind| kind.key().eq_ignore_ascii_case(name))
        .ok_or_else(|| format!("there is no {name}"))?;
    let count = count.parse().map_err(|_| "it is like crab=4")?;
    Ok((kind, count))
}

fn reading(line: &str) -> Option<Reading> {
    let mut words = line.split_whitespace();
    let from = words.next()?.parse().ok()?;
    let mut next = || match words.next()? {
        "-" => Some(None),
        word => word.parse().ok().map(Some),
    };
    Some(Reading {
        from,
        water: next()?,
        wind: next()?,
        cloud: next()?,
        surge: next()?,
        // The last column came later.
        waves: next().flatten(),
    })
}

fn checkpoint(place: &Place, line: &str) -> Result<Checkpoint, Box<dyn Error>> {
    let words: Vec<&str> = line.split_whitespace().collect();
    let [unix, simulation, how, state] = words[..] else {
        return Err("it takes a time, a simulation, how, and a state".into());
    };
    let at = unix.parse::<i64>()?.div_euclid(60);
    let simulation =
        Simulation::numbered(simulation.parse()?).ok_or("there is no such simulation")?;
    let state = match state {
        "-" => None,
        file => Some(World::load(place, &std::fs::read(file)?)?),
    };
    match (how, state) {
        ("carried", state) => Ok(Checkpoint::carried(at, simulation, state)),
        ("given", Some(state)) => Ok(Checkpoint::given(at, simulation, state)),
        ("fresh", None) => Ok(Checkpoint::fresh(place, at, simulation)),
        _ => Err("it is carried, given with a state, or fresh without one".into()),
    }
}

fn clock(minute: i64, zone: &TimeZone) -> Result<ZonedDateTime, jiff::Error> {
    Ok(Timestamp::from_second(minute * 60)?.to_zoned_datetime(zone.clone()))
}

fn look(pool: &Pool, time: &ZonedDateTime) {
    let unix = time.timestamp().as_second() as f64;
    let days = (pool.minute() - pool.chapter.start) / (24 * 60);
    println!(
        "Day {} of {} since the new moon, and {} since the pool began",
        days + 1,
        pool.chapter.minutes().div_ceil(24 * 60),
        pool.world.minute / (24 * 60) + 1,
    );
    let level = pool.level(unix);
    let tide = pool.tide(unix);
    let way = if tide.at(unix + 60.0) > tide.at(unix) {
        "rising"
    } else {
        "falling"
    };
    if level > 0.0 {
        println!(
            "The tide is {way}, {:.0} cm of water over the rim",
            level / 10.0
        );
    } else {
        println!("The tide is {way}, and the pool is cut off from the sea");
    }
    println!();
    list(&pool.world, pool.place);
}

fn list(world: &World, place: &Place) {
    for kind in KINDS {
        let count = world.count(kind);
        if count == 0 || matches!(kind, Kind::Shell | Kind::Husk) {
            continue;
        }
        let all = world.animals.iter().filter(|a| a.kind() == kind);
        let names: Vec<&str> = all.clone().filter_map(|a| a.who.name()).collect();
        let mut sizes: Vec<f32> = all.map(|a| a.size).collect();
        sizes.sort_by(f32::total_cmp);
        println!(
            "{count:>4} {:<17} {:>4.0} to {:>3.0} mm  {}",
            kind.word_in(place),
            sizes[0],
            sizes[sizes.len() - 1],
            names.join(", "),
        );
    }
}
