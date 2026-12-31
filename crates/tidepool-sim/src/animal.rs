use crate::math::V2;
use crate::names::NAMES;
use crate::place::Place;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum Kind {
    Weed,
    Barnacle,
    Mussel,
    Anemone,
    Periwinkle,
    Urchin,
    Whelk,
    Star,
    Crab,
    Hermit,
    Shrimp,
    Fish,
    Slug,
    /// A snail's shell with nobody in it.
    Shell,
    /// The old shell of a crab that outgrew it.
    Husk,
    Limpet,
    Lumpfish,
    ShoreCrab,
    Sandpiper,
    Horseshoe,
    /// From here on, those of Monterey.
    Grass,
    /// Giant green anemones, and the small ones that make copies of themselves.
    Green,
    Cluster,
    Turban,
    Ochre,
    Striped,
    Sculpin,
    Opal,
    Rose,
    Chiton,
    Octopus,
    Oystercatcher,
    /// From here on, those of Oahu. Limu kala, a brown alga.
    Limu,
    Coral,
    Nerite,
    Opihi,
    /// Rock-boring urchins, and helmet urchins.
    Borer,
    Helmet,
    Cowrie,
    Drupe,
    Aama,
    Blenny,
    Tang,
    Brittle,
    Cucumber,
    Moray,
    Turnstone,
    /// From here on, those of Bar Harbor. Irish moss, and sugar kelp.
    Moss,
    Kelp,
    /// A sponge that smells like a struck match.
    Crumb,
    /// Northern red anemones.
    Dahlia,
    /// Smooth periwinkles, yellow, orange, or brown.
    Smooth,
    Dogwhelk,
    GreenUrchin,
    BloodStar,
    Lobster,
    Gunnel,
    /// From here on, those of Porthleven. Pink coral weed, and tuning fork weed.
    Coralweed,
    Fork,
    /// Beadlet and snakelocks anemones.
    Beadlet,
    Snakelocks,
    /// Purple topshells.
    Topshell,
    /// Cushion stars.
    Cushion,
    Shanny,
    /// Rock gobies.
    Goby,
    /// Cornish suckers.
    Sucker,
}

use Kind::*;

pub const KINDS: [Kind; 66] = [
    Weed,
    Barnacle,
    Mussel,
    Anemone,
    Periwinkle,
    Urchin,
    Whelk,
    Star,
    Crab,
    Hermit,
    Shrimp,
    Fish,
    Slug,
    Shell,
    Husk,
    Limpet,
    Lumpfish,
    ShoreCrab,
    Sandpiper,
    Horseshoe,
    Grass,
    Green,
    Cluster,
    Turban,
    Ochre,
    Striped,
    Sculpin,
    Opal,
    Rose,
    Chiton,
    Octopus,
    Oystercatcher,
    Limu,
    Coral,
    Nerite,
    Opihi,
    Borer,
    Helmet,
    Cowrie,
    Drupe,
    Aama,
    Blenny,
    Tang,
    Brittle,
    Cucumber,
    Moray,
    Turnstone,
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
    Coralweed,
    Fork,
    Beadlet,
    Snakelocks,
    Topshell,
    Cushion,
    Shanny,
    Goby,
    Sucker,
];

impl Kind {
    /// What it is called in rules, in lowercase.
    pub fn key(self) -> String {
        format!("{self:?}").to_lowercase()
    }

    /// What a place calls it, which is `word` unless the place has its own.
    pub fn word_in(self, place: &Place) -> &'static str {
        match place.words.iter().find(|(kind, _)| *kind == self) {
            Some((_, word)) => word,
            None => self.word(),
        }
    }

    pub fn word(self) -> &'static str {
        match self {
            Weed => "rockweed",
            Barnacle => "barnacle",
            Mussel => "mussel",
            Anemone => "anemone",
            Periwinkle => "periwinkle",
            Urchin => "purple sea urchin",
            Whelk => "oyster drill",
            Star => "sea star",
            Crab => "green crab",
            Hermit => "hermit crab",
            Shrimp => "shrimp",
            Fish => "mummichog",
            Slug => "sea slug",
            Shell => "empty shell",
            Husk => "shed crab shell",
            Limpet => "limpet",
            Lumpfish => "lumpfish",
            ShoreCrab => "Asian shore crab",
            Sandpiper => "purple sandpiper",
            Horseshoe => "horseshoe crab",
            Grass => "surfgrass",
            Green => "giant green anemone",
            Cluster => "aggregating anemone",
            Turban => "black turban snail",
            Ochre => "ochre sea star",
            Striped => "striped shore crab",
            Sculpin => "tidepool sculpin",
            Opal => "opalescent sea slug",
            Rose => "Hopkins' rose",
            Chiton => "lined chiton",
            Octopus => "red octopus",
            Oystercatcher => "black oystercatcher",
            Limu => "limu kala",
            Coral => "cauliflower coral",
            Nerite => "black nerite",
            Opihi => "opihi",
            Borer => "rock-boring urchin",
            Helmet => "helmet urchin",
            Cowrie => "snakehead cowrie",
            Drupe => "granulated drupe",
            Aama => "a'ama crab",
            Blenny => "zebra blenny",
            Tang => "convict tang",
            Brittle => "brittle star",
            Cucumber => "black sea cucumber",
            Moray => "snowflake moray",
            Turnstone => "ruddy turnstone",
            Moss => "Irish moss",
            Kelp => "sugar kelp",
            Crumb => "breadcrumb sponge",
            Dahlia => "northern red anemone",
            Smooth => "smooth periwinkle",
            Dogwhelk => "dogwhelk",
            GreenUrchin => "green sea urchin",
            BloodStar => "blood star",
            Lobster => "lobster",
            Gunnel => "rock gunnel",
            Coralweed => "coral weed",
            Fork => "tuning fork weed",
            Beadlet => "beadlet anemone",
            Snakelocks => "snakelocks anemone",
            Topshell => "purple topshell",
            Cushion => "cushion star",
            Shanny => "shanny",
            Goby => "rock goby",
            Sucker => "Cornish sucker",
        }
    }

    /// Kinds with a life worth following get a name.
    pub fn is_named(self) -> bool {
        matches!(
            self,
            Anemone
                | Periwinkle
                | Urchin
                | Whelk
                | Star
                | Crab
                | Hermit
                | Fish
                | Slug
                | Limpet
                | Lumpfish
                | ShoreCrab
                | Horseshoe
                | Green
                | Turban
                | Ochre
                | Striped
                | Sculpin
                | Opal
                | Rose
                | Chiton
                | Octopus
                | Nerite
                | Opihi
                | Helmet
                | Cowrie
                | Drupe
                | Aama
                | Blenny
                | Tang
                | Cucumber
                | Moray
                | Dahlia
                | Smooth
                | Dogwhelk
                | GreenUrchin
                | BloodStar
                | Lobster
                | Gunnel
                | Beadlet
                | Snakelocks
                | Topshell
                | Cushion
                | Shanny
                | Goby
                | Sucker
        )
    }

    /// Kinds that die when the water leaves them behind. A shanny, a cushion star, and a sucker
    /// don't: they wait for the tide under weed or in a nook.
    pub fn needs_water(self) -> bool {
        matches!(
            self,
            Urchin
                | Star
                | Crab
                | Hermit
                | Shrimp
                | Fish
                | Slug
                | Lumpfish
                | ShoreCrab
                | Horseshoe
                | Sculpin
                | Opal
                | Rose
                | Octopus
                | Blenny
                | Tang
                | Brittle
                | Cucumber
                | Moray
                | GreenUrchin
                | BloodStar
                | Lobster
                | Gunnel
                | Goby
        )
    }

    pub fn is_fixed(self) -> bool {
        matches!(
            self,
            Weed | Barnacle
                | Mussel
                | Anemone
                | Shell
                | Husk
                | Grass
                | Green
                | Cluster
                | Limu
                | Coral
                | Borer
                | Brittle
                | Moss
                | Kelp
                | Crumb
                | Dahlia
                | Coralweed
                | Fork
                | Beadlet
                | Snakelocks
        )
    }

    /// Kinds that settle on a spot as young ones. The others walk or swim in.
    pub fn settles(self) -> bool {
        self.is_fixed() || self.has_a_spot() || self == Cucumber
    }

    /// Kinds that graze around one spot and come back to it.
    pub fn has_a_spot(self) -> bool {
        matches!(self, Limpet | Chiton | Opihi | Helmet | Cowrie)
    }

    /// Those with claws, a lobster too.
    pub fn is_crab(self) -> bool {
        matches!(self, Crab | ShoreCrab | Striped | Aama | Lobster)
    }

    /// Those that leave after some days, see `Trait::Stays`.
    pub fn comes_and_goes(self) -> bool {
        matches!(
            self,
            Star | Ochre | BloodStar | Whelk | Drupe | Dogwhelk | Hermit | Rose
        ) || matches!(
            self,
            Fish | Lumpfish | Sculpin | Gunnel | Blenny | Tang | Shanny | Goby | Sucker
        ) || self.is_crab()
    }

    /// Rare enough to be news.
    pub fn is_visitor(self) -> bool {
        self.is_bird()
            || matches!(
                self,
                Lumpfish | Horseshoe | Rose | Octopus | Moray | Lobster | Sucker
            )
    }

    pub fn is_bird(self) -> bool {
        matches!(self, Sandpiper | Oystercatcher | Turnstone)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Doing {
    Rest,
    Wander,
    Graze,
    /// On the way to `target`.
    Seek,
    Eat,
    Hide,
    /// Pulled in, out of the water or after a catch.
    Shut,
    Open,
    /// Trying on a shell.
    Inspect,
    Leave,
    /// Corals, on one morning or a few in a year.
    Spawn,
    /// Dug into the sand or in a crevice, until the water is warmer.
    Winter,
}

/// Enough to talk about an animal after it is gone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Who {
    pub id: u32,
    pub kind: Kind,
    /// Index into `NAMES`, or `NAMELESS`.
    pub name: u8,
}

pub const NAMELESS: u8 = u8::MAX;

impl Who {
    pub fn name(self) -> Option<&'static str> {
        NAMES.get(self.name as usize).copied()
    }

    /// "Grommet the hermit crab", or "a mussel".
    pub fn full(self) -> String {
        self.full_with(self.kind.word())
    }

    /// The same by the words of a place.
    pub fn full_in(self, place: &Place) -> String {
        self.full_with(self.kind.word_in(place))
    }

    fn full_with(self, word: &str) -> String {
        match self.name() {
            Some(name) => format!("{name} the {word}"),
            None if word.starts_with(['a', 'e', 'i', 'o', 'u', 'A']) => format!("an {word}"),
            None => format!("a {word}"),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Animal {
    pub who: Who,
    pub at: V2,
    pub heading: f32,
    pub size: f32,
    /// From 0, starving, to 1, full.
    pub food: f32,
    pub doing: Doing,
    /// The minute `doing` is over.
    pub until: u32,
    /// The id of what it is after, 0 for nothing.
    pub target: u32,
    /// The id of what is eating it, 0 for nothing.
    pub held: u32,
    pub came: u32,
    pub home: V2,
    /// A hermit crab's shell: how long it is, and who grew it. An empty shell
    /// has only the second.
    pub shell: f32,
    pub grew_it: Who,
    /// A crab's way to its next shell, from 0 to 1.
    pub growth: f32,
    /// A crab's missing claw: 1 for left, 2 for right. What a sandpiper has eaten.
    /// How many nests a horseshoe crab has dug, and whether a sea slug has laid eggs.
    pub claw: u8,
    /// Until this minute it does not dare to.
    pub shy: u32,
    pub gone: bool,
}

impl Animal {
    pub fn id(&self) -> u32 {
        self.who.id
    }

    pub fn kind(&self) -> Kind {
        self.who.kind
    }
}
