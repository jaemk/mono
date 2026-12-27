use crate::math::V2;
use crate::names::NAMES;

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
}

use Kind::*;

pub const KINDS: [Kind; 20] = [
    Weed, Barnacle, Mussel, Anemone, Periwinkle, Urchin, Whelk, Star, Crab, Hermit, Shrimp, Fish,
    Slug, Shell, Husk, Limpet, Lumpfish, ShoreCrab, Sandpiper, Horseshoe,
];

impl Kind {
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
        )
    }

    /// Kinds that die when the water leaves them behind.
    pub fn needs_water(self) -> bool {
        matches!(
            self,
            Urchin | Star | Crab | Hermit | Shrimp | Fish | Slug | Lumpfish | ShoreCrab | Horseshoe
        )
    }

    pub fn is_fixed(self) -> bool {
        matches!(self, Weed | Barnacle | Mussel | Anemone | Shell | Husk)
    }

    /// Kinds that settle on a spot as young ones. The others walk or swim in.
    pub fn settles(self) -> bool {
        self.is_fixed() || self == Limpet
    }

    pub fn is_crab(self) -> bool {
        matches!(self, Crab | ShoreCrab)
    }

    /// Rare enough to be news.
    pub fn is_visitor(self) -> bool {
        matches!(self, Lumpfish | Sandpiper | Horseshoe)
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
        let word = self.kind.word();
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
    /// How many nests a horseshoe crab has dug.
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
