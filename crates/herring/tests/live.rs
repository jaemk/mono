//! Measures an hour once with the live sources: the continuous values of the U.S. Geological Survey
//! and the observations of station KOQU. Not run with the other tests, because it needs the network
//! and the sources' answers change: `cargo test -p herring --test live -- --ignored`. It needs no
//! database: the pool does not connect until it is used.

use herring::{hours::Hour, service, Config};
use jiff::{SignedDuration, Timestamp};

#[tokio::test]
#[ignore = "fetches the live sources"]
async fn live_sources_answer_with_fresh_values() {
    let state = service::init(Config::load()).await.expect("a state");
    let now = Timestamp::now();
    let mut hour = Hour::default();
    state.measure(&mut hour, now).await;
    println!("measured: {hour:?}");

    for (name, reading, limit, low, high) in [
        ("temperature", hour.temp, 6, -1.0, 40.0),
        ("flow", hour.flow, 6, 0.0, 5000.0),
    ] {
        let (at, value) = reading.unwrap_or_else(|| panic!("no fresh {name}"));
        println!("{name}: {value} from {at}");
        assert!(
            at <= now && now.duration_since(at) <= SignedDuration::from_hours(limit),
            "the {name} is from {at}"
        );
        assert!((low..=high).contains(&value), "the {name} is {value}");
    }
    let weather = hour.weather.expect("an observation of KOQU that is fresh");
    println!(
        "weather: {} s ago, sky {:?}, cloud {:?}, precipitation {:?}, wind {:?}",
        now.as_second() - weather.at,
        weather.sky,
        weather.cloud,
        weather.precip,
        weather.wind
    );
    assert!(weather.at <= now.as_second());
    assert!(now.as_second() - weather.at < 3 * 3600);
}
