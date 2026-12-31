//! What each simulation comes to, for good. When one of these fails, a pool that people have seen
//! would have another past: make what changed a field of `Logic` that only a new simulation has.

use tidepool_sim::animal::Who;
use tidepool_sim::math::hash;
use tidepool_sim::place::{BAR_HARBOR, MONTEREY, OAHU, PLACES, PORTHLEVEN, Place, QUONNIE};
use tidepool_sim::pool::Pool;
use tidepool_sim::readings::Reading;
use tidepool_sim::simulation::{Simulation, VERSION};

/// Late in a pool of December 2026, one of June 2027, and one with readings.
const TIMES: [i64; 3] = [1_798_992_000, 1_813_507_200, 1_798_304_400];

/// For each simulation, from the first one on, what it comes to at `TIMES` in each place that was
/// there before the next one.
#[rustfmt::skip]
const PINS: &[&[(&Place, [u64; 3])]] = &[
    &[
        (&QUONNIE, [0xcbbc_c4d4_5593_3161, 0x7dd0_d428_d3c5_5dd6, 0xd6d5_4b98_0474_be4d]),
        (&MONTEREY, [0x0311_0690_957f_cedf, 0xd9d6_29bb_d1cb_e1b5, 0xd5c7_b815_a858_5c68]),
        (&OAHU, [0x343a_dd53_8298_c3e5, 0x5767_5537_5a3a_5f21, 0x8538_5d18_edf1_3b0e]),
        (&BAR_HARBOR, [0xa776_4cea_5485_909a, 0xda53_1081_6677_dbe8, 0x091d_45af_a3cb_c059]),
    ],
    &[
        (&QUONNIE, [0xb5e8_54fc_3649_9101, 0x015c_4b77_a72d_77af, 0xbb5d_8ad5_09b6_688e]),
        (&MONTEREY, [0x6eb1_f1d9_3037_d109, 0xba42_b856_ad6b_1882, 0x151c_0290_ed6a_58ad]),
        (&OAHU, [0x60fb_d138_2058_15d8, 0xe966_c859_68b0_1fa7, 0x4dab_5d15_8191_0b10]),
        (&BAR_HARBOR, [0x17b8_231a_1dbd_5778, 0xed82_219e_8975_b7cf, 0xaa18_89c3_81b0_ea50]),
    ],
    &[
        (&QUONNIE, [0x5e9b_7907_ad2c_6341, 0x35d6_d479_0dc8_301e, 0xc941_3e1b_1a16_76ce]),
        (&MONTEREY, [0x18d8_df68_1ea6_f592, 0xb75f_76bd_f2af_7741, 0xd93c_b989_2213_365a]),
        (&OAHU, [0xaa16_b9ea_4b8b_5d27, 0x652a_9220_a55e_18c3, 0x6e7b_1b8f_82cd_b6f8]),
        (&BAR_HARBOR, [0xc303_30e1_ff9c_adac, 0x5343_672a_8c60_1a5b, 0xbd74_71bf_2a79_de65]),
    ],
    &[
        (&QUONNIE, [0x5e9b_7907_ad2c_6341, 0x35d6_d479_0dc8_301e, 0x42e3_2423_014d_19b2]),
        (&MONTEREY, [0x18d8_df68_1ea6_f592, 0xb75f_76bd_f2af_7741, 0xd93c_b989_2213_365a]),
        (&OAHU, [0xaa16_b9ea_4b8b_5d27, 0x652a_9220_a55e_18c3, 0x6e7b_1b8f_82cd_b6f8]),
        (&BAR_HARBOR, [0xc303_30e1_ff9c_adac, 0x5343_672a_8c60_1a5b, 0x2e5d_2352_6eff_b179]),
        (&PORTHLEVEN, [0x9a16_3ec8_3bce_fb82, 0x8120_abad_66b0_f211, 0xe825_b3c6_5447_6fea]),
    ],
];

/// The animals, the algae, and the log in one number. Not how they are written down.
fn whole(pool: &Pool) -> u64 {
    let who = |sum, who: Who| {
        let sum = hash(sum, u64::from(who.id), who.kind as u64);
        hash(sum, u64::from(who.name), 0)
    };
    let mut sum = pool.world.fingerprint();
    for a in &pool.world.animals {
        sum = who(who(sum, a.who), a.grew_it);
        for n in [
            a.home.x.to_bits(),
            a.home.y.to_bits(),
            a.held,
            a.came,
            a.shy,
        ] {
            sum = hash(sum, u64::from(n), u64::from(a.claw));
        }
    }
    for event in &pool.log {
        sum = hash(sum, event.minute as u64, 0);
        for name in format!("{:?}", event.what).bytes() {
            sum = hash(sum, u64::from(name), 1);
        }
        for other in [event.who, event.other].into_iter().flatten() {
            sum = who(sum, other);
        }
    }
    sum
}

/// Readings with holes in them, the last one of 5 days, and a storm.
fn measured(pool: &mut Pool) {
    let hours = i64::from(pool.chapter.minutes() / 60);
    for hour in (0..hours).filter(|hour| hour % 50 != 7 && !(330..450).contains(hour)) {
        let wave = |every: i64, high: i64| ((hour * every) % high) as i32;
        let storm = if (200..230).contains(&hour) { 500 } else { 0 };
        pool.read(Reading {
            from: (pool.chapter.start * 60).div_euclid(3600) * 3600 + hour * 3600,
            water: (hour % 9 != 0).then(|| 60 + wave(7, 80)),
            wind: Some(wave(37, 300) + storm),
            cloud: Some(wave(13, 101)),
            surge: (hour % 17 != 0).then(|| wave(11, 300) - 150 + storm),
            waves: Some(wave(29, 400) + storm),
        });
    }
}

#[test]
fn each_simulation_comes_to_the_same_for_good() {
    assert_eq!(Simulation::all().count(), PINS.len(), "one has no pins");
    let mut wrong = Vec::new();
    for (simulation, places) in Simulation::all().zip(PINS) {
        assert!(simulation.logic().needs <= VERSION);
        let known = PLACES
            .iter()
            .filter(|place| place.began_by.number() <= simulation.number());
        let pinned = places.iter().map(|(place, _)| place.key);
        assert!(pinned.eq(known.map(|place| place.key)));
        for (place, pins) in *places {
            let place = PLACES.into_iter().find(|p| p.key == place.key).unwrap();
            for (i, (time, pin)) in TIMES.into_iter().zip(pins).enumerate() {
                let mut pool = Pool::made(place, time, simulation);
                if i == 2 {
                    measured(&mut pool);
                }
                let minute = if i == 2 {
                    pool.chapter.minutes()
                } else {
                    pool.chapter.minute_of(time)
                };
                pool.go(minute, u32::MAX);
                // The first ones are from when there was only a fingerprint.
                let old = simulation == Simulation::FIRST && i < 2;
                let got = if old {
                    pool.world.fingerprint()
                } else {
                    whole(&pool)
                };
                if got != *pin {
                    let number = simulation.number();
                    wrong.push(format!("{number} {} {time}: 0x{got:016x}", place.key));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

/// This one had readings from 26 December on, but none are needed for what came before.
#[test]
fn the_first_pool_is_as_it_was() {
    let mut pool = Pool::at(&QUONNIE, 1_798_304_400);
    pool.go(pool.chapter.minute_of(1_798_304_400), u32::MAX);
    assert_eq!(pool.world.fingerprint(), 0xd610_e387_3f06_1354);
}

#[test]
fn others_are_not_known() {
    for number in [0, PINS.len() as u32 + 1, u32::MAX] {
        assert_eq!(Simulation::numbered(number), None);
    }
    for simulation in Simulation::all() {
        assert_eq!(Simulation::numbered(simulation.number()), Some(simulation));
    }
}
