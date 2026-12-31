//! The places that have a pool: what the tide, the sun, the rock, and the list of
//! animals of each are. Everything else is the same everywhere.

use crate::animal::{KINDS, Kind};
use crate::simulation::Simulation;
use crate::tide::{self, Constituent};
use Kind::*;

/// What the basin is made of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ground {
    /// Granite boulders with cobbles between them.
    Boulders,
    /// Bedrock with joints that the surf has opened.
    Ledge,
    /// Old lava with round holes that stones have ground into it.
    Lava,
    /// Pink granite that breaks into blocks, with round stones at the bottom.
    Granite,
    /// Dark slate that breaks along its layers into long ridges and gullies.
    Slate,
}

#[derive(Debug)]
pub struct Place {
    /// What the command line and the server call it.
    pub key: &'static str,
    pub zone: &'static str,
    pub latitude: f64,
    pub longitude: f64,
    /// The tide in the sea there, and mean sea level above mean lower low water, in
    /// meters.
    pub(crate) constituents: &'static [Constituent],
    pub(crate) mean: f64,
    /// How long the water around the pool takes to follow the sea, in seconds.
    pub(crate) filling: f64,
    /// The rim of the pool, in meters above mean lower low water. The sea is over it
    /// about half of the time.
    pub rim: f64,
    pub ground: Ground,
    /// Whether the swell of the sea gets in, or only what the wind makes of the water.
    pub open: bool,
    /// Another number here makes other pools, the present one too.
    pub(crate) seed: u64,
    /// The `VERSION` that has all of its animals.
    pub needs: u32,
    /// The simulation that was the latest when the place was added. Its first pool begins by it, and
    /// goes on by later ones from their checkpoints.
    pub began_by: Simulation,
    /// All that can be there. The order decides what comes of the dice, so new ones
    /// go last.
    pub kinds: &'static [Kind],
    /// Those a pool begins with, in this order, as each finds its place among those
    /// before it.
    pub(crate) first: &'static [Kind],
    /// Whose shells lie about: most of them, and some.
    pub(crate) shells: [Kind; 2],
    /// The bird that looks over what the tide leaves bare.
    pub(crate) bird: Kind,
    /// How much faster the sea falls than in the pond.
    pub(crate) haste: f32,
    /// The days of the year when the water is cold, as long as nobody measures it.
    /// Around the new year when the first is larger than the second.
    pub(crate) cold: (f64, f64),
    /// The water, in degrees, in which its animals are as fast as the rules say.
    pub(crate) usual: f32,
    /// Whether gulls live there.
    pub(crate) gulls: bool,
    /// Kinds that go by another word there than `Kind::word`, for the log and the cards.
    pub(crate) words: &'static [(Kind, &'static str)],
    /// How long the snails that drill take.
    pub(crate) drilling: Drilling,
}

/// From how many hours to how many.
#[derive(Debug)]
pub(crate) struct Drilling {
    /// How many times as far one goes for a barnacle as for a mussel.
    pub(crate) farther: f32,
    /// Over a mussel.
    pub(crate) mussel: (u32, u32),
    /// The rest after one, and the rest after anything else.
    pub(crate) after_mussel: (u32, u32),
    pub(crate) after: (u32, u32),
    /// Whether the rest goes on when the tide has left it dry in between.
    pub(crate) through_tides: bool,
}

const DRILLING: Drilling = Drilling {
    farther: 2.2,
    mussel: (28, 48),
    after_mussel: (4, 14),
    after: (4, 14),
    through_tides: false,
};

/// Quonochontaug Pond in Charlestown, Rhode Island. The breachway lets through only so
/// much water, so the pond's tide is smaller than the sea's, and later. `filling` makes
/// the mean range 1.8 of the sea's 2.5 feet, as Rhode Island's South Coast feasibility
/// study has it. High water is then about an hour and a half late. That is worked out,
/// not measured.
pub static QUONNIE: Place = Place {
    key: "quonnie",
    zone: "America/New_York",
    latitude: 41.34,
    longitude: -71.72,
    constituents: &tide::WEEKAPAUG,
    mean: 0.418,
    filling: 7_000.0,
    rim: 0.42,
    ground: Ground::Boulders,
    open: false,
    seed: 0x0b0e,
    needs: 1,
    began_by: Simulation::FIRST,
    kinds: KINDS.first_chunk::<20>().unwrap(),
    first: &[
        Weed, Barnacle, Mussel, Anemone, Shell, Urchin, Whelk, Star, Periwinkle, Crab, Hermit,
        Shrimp, Limpet, ShoreCrab, Fish, Slug, Lumpfish,
    ],
    shells: [Periwinkle, Whelk],
    bird: Sandpiper,
    haste: 1.0,
    cold: (304.0, 120.0),
    usual: 12.0,
    gulls: true,
    words: &[],
    drilling: DRILLING,
};

/// Pacific Grove, at the south end of Monterey Bay in California, on the open coast.
/// The water is coldest in spring, when the wind draws it up from the deep.
pub static MONTEREY: Place = Place {
    key: "monterey",
    zone: "America/Los_Angeles",
    latitude: 36.63,
    longitude: -121.93,
    constituents: &tide::MONTEREY,
    mean: 0.862,
    filling: 0.0,
    rim: 0.88,
    ground: Ground::Ledge,
    open: true,
    seed: 0x3a7e,
    needs: 2,
    began_by: Simulation::FIRST,
    kinds: &[
        Weed,
        Barnacle,
        Mussel,
        Urchin,
        Hermit,
        Shrimp,
        Shell,
        Husk,
        Limpet,
        Grass,
        Cluster,
        Green,
        Turban,
        Ochre,
        Striped,
        Sculpin,
        Opal,
        Rose,
        Chiton,
        Octopus,
        Oystercatcher,
    ],
    first: &[
        Grass, Weed, Green, Barnacle, Mussel, Cluster, Shell, Urchin, Ochre, Turban, Striped,
        Hermit, Shrimp, Limpet, Chiton, Sculpin, Opal, Rose,
    ],
    shells: [Turban, Turban],
    bird: Oystercatcher,
    haste: 2.6,
    cold: (60.0, 200.0),
    usual: 12.0,
    gulls: true,
    words: &[],
    drilling: DRILLING,
};

/// Makapuu, the eastern corner of Oahu in Hawaii, where the trade wind blows ashore. The
/// water is between 22 and 28 degrees all year. Gulls only pass through Hawaii.
pub static OAHU: Place = Place {
    key: "oahu",
    zone: "Pacific/Honolulu",
    latitude: 21.31,
    longitude: -157.66,
    constituents: &tide::MOKUOLOE,
    mean: 0.32,
    filling: 0.0,
    rim: 0.32,
    ground: Ground::Lava,
    open: true,
    seed: 0x0a48,
    needs: 3,
    began_by: Simulation::FIRST,
    kinds: &[
        Hermit, Shrimp, Shell, Husk, Limu, Coral, Nerite, Opihi, Borer, Helmet, Cowrie, Drupe,
        Aama, Blenny, Tang, Brittle, Cucumber, Moray, Turnstone,
    ],
    first: &[
        Coral, Limu, Borer, Shell, Helmet, Opihi, Nerite, Cowrie, Drupe, Cucumber, Brittle, Aama,
        Hermit, Shrimp, Blenny, Tang,
    ],
    shells: [Nerite, Drupe],
    bird: Turnstone,
    haste: 1.3,
    cold: (15.0, 105.0),
    usual: 24.0,
    gulls: false,
    words: &[],
    drilling: DRILLING,
};

/// Otter Point on Mount Desert Island in Maine, a few miles south of Bar Harbor and open
/// to the Gulf of Maine. The tide has a range of 3.5 meters, so the sea stands as high as
/// a person over the pool.
pub static BAR_HARBOR: Place = Place {
    key: "bar-harbor",
    zone: "America/New_York",
    latitude: 44.31,
    longitude: -68.19,
    constituents: &tide::BAR_HARBOR,
    mean: 1.728,
    filling: 0.0,
    rim: 1.72,
    ground: Ground::Granite,
    open: true,
    seed: 0x0b4a,
    needs: 4,
    began_by: Simulation::FIRST,
    kinds: &[
        Weed,
        Barnacle,
        Mussel,
        Anemone,
        Periwinkle,
        Star,
        Crab,
        Hermit,
        Shrimp,
        Slug,
        Shell,
        Husk,
        Limpet,
        Lumpfish,
        Sandpiper,
        Moss,
        Kelp,
        Crumb,
        Dahlia,
        Smooth,
        Dogwhelk,
        GreenUrchin,
        BloodStar,
        Lobster,
        Gunnel,
    ],
    first: &[
        Kelp,
        Weed,
        Moss,
        Crumb,
        Dahlia,
        Anemone,
        Barnacle,
        Mussel,
        Shell,
        GreenUrchin,
        Star,
        BloodStar,
        Dogwhelk,
        Periwinkle,
        Smooth,
        Limpet,
        Crab,
        Hermit,
        Shrimp,
        Gunnel,
        Slug,
        Lumpfish,
    ],
    shells: [Periwinkle, Dogwhelk],
    bird: Sandpiper,
    haste: 5.5,
    cold: (314.0, 145.0),
    usual: 9.0,
    gulls: true,
    words: &[],
    drilling: DRILLING,
};

/// The shelf of slate northwest of the harbor of Porthleven in Cornwall, on a shore that is open
/// to the swell of the Atlantic. The tide has a range of more than 5 meters at the springs, and
/// its zero is chart datum, so the rim is at about mean sea level, which is 3.28 m above it. The
/// water is at 9 to 18 degrees through the year, so all but some of the prawns stay for the winter.
pub static PORTHLEVEN: Place = Place {
    key: "porthleven",
    zone: "Europe/London",
    latitude: 50.083,
    longitude: -5.325,
    constituents: &tide::NEWLYN,
    mean: 3.28,
    filling: 0.0,
    rim: 3.25,
    ground: Ground::Slate,
    open: true,
    seed: 0x0f1c,
    needs: 8,
    began_by: Simulation(4),
    kinds: &[
        Barnacle, Mussel, Limpet, Dogwhelk, Crab, Hermit, Shrimp, Shell, Husk, Crumb, Kelp,
        Turnstone, Coralweed, Fork, Beadlet, Snakelocks, Topshell, Cushion, Shanny, Goby, Sucker,
    ],
    first: &[
        Kelp, Coralweed, Fork, Crumb, Beadlet, Snakelocks, Barnacle, Mussel, Shell, Dogwhelk,
        Topshell, Limpet, Crab, Hermit, Shrimp, Cushion, Shanny, Goby,
    ],
    shells: [Topshell, Dogwhelk],
    bird: Turnstone,
    haste: 6.0,
    cold: (350.0, 130.0),
    usual: 13.0,
    gulls: true,
    words: &[(Crab, "shore crab"), (Shrimp, "prawn")],
    // 7 to 9 tides after a mussel, and 2 to 4 after barnacles.
    drilling: Drilling {
        farther: 6.0,
        mussel: (48, 100),
        after_mussel: (87, 112),
        after: (25, 50),
        through_tides: true,
    },
};

/// In the order that the page counts them. New ones go last.
pub static PLACES: [&Place; 5] = [&QUONNIE, &MONTEREY, &OAHU, &BAR_HARBOR, &PORTHLEVEN];

impl Place {
    pub fn has(&self, kind: Kind) -> bool {
        self.kinds.contains(&kind)
    }

    /// Whether the water is usually cold on a day of the year.
    pub(crate) fn is_cold(&self, day: f64) -> bool {
        let (from, to) = self.cold;
        if from < to {
            (from..to).contains(&day)
        } else {
            !(to..from).contains(&day)
        }
    }
}
