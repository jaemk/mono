use std::error::Error;
use std::path::PathBuf;

use clap::{Parser, Subcommand};
use jiff::civil::DateTime;
use jiff::tz::TimeZone;
use jiff::{Timestamp, ZonedDateTime};
use tidepool_sim::animal::{KINDS, Kind};
use tidepool_sim::place::{PLACES, Place};
use tidepool_sim::pool::Pool;
use tidepool_sim::readings::Reading;
use tidepool_sim::rules::Rules;

/// Simulated tide pools, the same for everyone who looks
#[derive(Parser)]
#[command(version)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,

    /// Which pool: quonnie, monterey, oahu, or bar-harbor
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
}

#[derive(Subcommand)]
enum Command {
    /// What happened in the pool, the latest last
    Log {
        /// Leave nothing out, not even who ate which barnacle
        #[arg(long)]
        all: bool,
    },
    /// How many of each kind there were, day by day
    Census,
    /// A number that is the same wherever the pool is
    Fingerprint,
    /// The numbers the animals live by, as JSON
    Rules,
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
    let mut pool = Pool::at(cli.place, unix);
    if let Some(file) = &cli.readings {
        for line in std::fs::read_to_string(file)?.lines() {
            pool.read(reading(line).ok_or_else(|| format!("`{line}` is not a reading"))?);
        }
    }
    let now = pool.minute_of(unix);
    match &cli.command {
        None => {
            pool.go(now, u32::MAX);
            look(&pool, &time);
        }
        Some(Command::Log { all }) => {
            pool.go(now, u32::MAX);
            for event in &pool.log {
                if *all || event.weight() > 0 {
                    let when = clock(&pool, event.minute, &zone)?;
                    println!("{}  {}", when.strftime("%b %d %H:%M"), event.text());
                }
            }
        }
        Some(Command::Census) => {
            print!("{:<6}", "");
            for kind in cli.place.kinds {
                print!(" {:>6.6}", format!("{kind:?}").to_lowercase());
            }
            println!("  film");
            let mut day = 0;
            loop {
                pool.go(day * 24 * 60, u32::MAX);
                let world = &pool.world;
                let when = clock(&pool, world.minute, &zone)?;
                print!("{}", when.strftime("%b %d"));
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
            println!("{}", Rules::first(cli.place).json(cli.place));
        }
        Some(Command::Fingerprint) => {
            pool.go(now, u32::MAX);
            println!("{:016x}", pool.world.fingerprint());
        }
    }
    Ok(())
}

fn place(key: &str) -> Result<&'static Place, String> {
    let known = PLACES.into_iter().find(|place| place.key == key);
    known.ok_or_else(|| "there is quonnie, monterey, oahu, and bar-harbor".into())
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

fn clock(pool: &Pool, minute: u32, zone: &TimeZone) -> Result<ZonedDateTime, jiff::Error> {
    let unix = (pool.start + i64::from(minute)) * 60;
    Ok(Timestamp::from_second(unix)?.to_zoned_datetime(zone.clone()))
}

fn look(pool: &Pool, time: &ZonedDateTime) {
    let unix = time.timestamp().as_second() as f64;
    let days = pool.world.minute / (24 * 60);
    println!(
        "Pool {}, day {} of {}",
        pool.number,
        days + 1,
        pool.minutes().div_ceil(24 * 60)
    );
    let level = pool.level(unix);
    let rising = pool.tide.at(unix + 60.0) > pool.tide.at(unix);
    let way = if rising { "rising" } else { "falling" };
    if level > 0.0 {
        println!(
            "The tide is {way}, {:.0} cm of water over the rim",
            level / 10.0
        );
    } else {
        println!("The tide is {way}, and the pool is cut off from the sea");
    }
    println!();
    for kind in KINDS {
        let count = pool.world.count(kind);
        if count == 0 || matches!(kind, Kind::Shell | Kind::Husk) {
            continue;
        }
        let names: Vec<&str> = pool
            .world
            .animals
            .iter()
            .filter(|a| a.kind() == kind)
            .filter_map(|a| a.who.name())
            .collect();
        println!("{count:>4} {:<17} {}", kind.word(), names.join(", "));
    }
}
