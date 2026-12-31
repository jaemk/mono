use crate::animal::{Kind, Who};
use crate::math::V2;
use crate::place::{Place, QUONNIE};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum What {
    Began,
    Came,
    Left,
    Ate,
    /// Moved into the shell that the other one grew.
    Moved,
    Molted,
    Chased,
    /// Chased, and the loser dropped a claw.
    Clawed,
    GullTook,
    GullLooked,
    Split,
    Nibbled,
    Starved,
    /// Eggs, in the sand.
    Laid,
    /// A limpet that a crab could not pry loose.
    HeldOn,
    /// Over dry rock into another hollow.
    Leapt,
    /// All the corals at once.
    Spawned,
    /// Rough water took this many mussels.
    Swept(u8),
    /// Left because of the cold.
    WentDeeper,
    /// Into the sand, or a crevice, for the winter.
    DugIn,
    /// And out of it again.
    WokeUp,
    /// A beadlet anemone stung a smaller one, which crawled away.
    Fought,
}

#[derive(Clone, Copy, Debug)]
pub struct Event {
    /// Unix minutes.
    pub minute: i64,
    pub what: What,
    pub who: Option<Who>,
    pub other: Option<Who>,
    pub at: V2,
}

impl Event {
    /// 0 for daily life, 1 for news, 2 for what the day will be remembered for.
    pub fn weight(&self) -> u8 {
        let small = |who: Option<Who>| {
            who.is_none_or(|w| {
                matches!(
                    w.kind,
                    Kind::Barnacle | Kind::Mussel | Kind::Shrimp | Kind::Cluster
                )
            })
        };
        match self.what {
            What::Ate if small(self.other) => 0,
            What::Came | What::Left if small(self.who) => 0,
            What::Came
                if self.who.is_some_and(|w| {
                    matches!(
                        w.kind,
                        Kind::Periwinkle
                            | Kind::Turban
                            | Kind::Nerite
                            | Kind::Borer
                            | Kind::Smooth
                            | Kind::Topshell
                    )
                }) =>
            {
                0
            }
            // They do little else.
            What::Split | What::Nibbled if small(self.other) => 1,
            What::Came | What::Left if self.who.is_some_and(|w| w.kind == Kind::Slug) => 2,
            What::Came if self.who.is_some_and(|w| w.kind.is_visitor()) => 2,
            What::Left if self.who.is_some_and(|w| w.kind.is_bird()) => 0,
            What::Came | What::Left | What::Ate | What::Chased => 1,
            What::GullLooked | What::Swept(_) | What::Starved | What::HeldOn => 1,
            What::Leapt | What::WentDeeper | What::DugIn | What::WokeUp => 1,
            What::Fought => 2,
            What::Spawned => 2,
            What::Began | What::Moved | What::Molted | What::Clawed => 2,
            What::GullTook | What::Split | What::Nibbled | What::Laid => 2,
        }
    }

    pub fn about(&self, id: u32) -> bool {
        self.who.is_some_and(|w| w.id == id) || self.other.is_some_and(|w| w.id == id)
    }

    /// What happened, in the words of Quonnie.
    pub fn text(&self) -> String {
        self.text_in(&QUONNIE)
    }

    /// What happened, in the words of a place, where a green crab is a shore crab and so on.
    pub fn text_in(&self, place: &Place) -> String {
        let who = self.who.map(|w| w.full_in(place)).unwrap_or_default();
        let other = self.other.map(|w| w.full_in(place)).unwrap_or_default();
        let kind = self.who.map(|w| w.kind);
        let small = |who: Option<Who>, kind| who.is_some_and(|w| w.kind == kind);
        let text = match self.what {
            What::Began => "A new pool started.".into(),
            What::Came if kind.is_some_and(Kind::settles) => format!("{who} settled here."),
            What::Came if kind.is_some_and(Kind::is_bird) => {
                format!("{who} landed beside the pool.")
            }
            What::Came if kind == Some(Kind::Horseshoe) => {
                let male = self.other.and_then(Who::name).unwrap_or("a male");
                format!("{who} came in with the tide, towing {male} behind her.")
            }
            What::Came
                if matches!(
                    kind,
                    Some(Kind::Octopus | Kind::Moray | Kind::Lobster | Kind::Sucker)
                ) =>
            {
                format!("{who} came in with the tide after dark.")
            }
            What::Laid if kind == Some(Kind::Rose) => format!("{who} laid a pink ribbon of eggs."),
            What::Laid => format!("{who} laid eggs in the sand."),
            What::Left if kind.is_some_and(Kind::is_bird) => format!("{who} flew off."),
            What::Came => format!("{who} came in with the tide."),
            What::Left => format!("{who} went out with the tide."),
            What::Ate => match kind {
                Some(Kind::Whelk | Kind::Drupe | Kind::Dogwhelk) => {
                    format!("{who} drilled into {other} and ate it.")
                }
                Some(
                    Kind::Star
                    | Kind::Crab
                    | Kind::ShoreCrab
                    | Kind::Ochre
                    | Kind::Striped
                    | Kind::Oystercatcher
                    | Kind::Aama
                    | Kind::Turnstone
                    | Kind::Lobster,
                ) if self.other.is_some_and(|w| {
                    matches!(w.kind, Kind::Limpet | Kind::Chiton | Kind::Opihi)
                }) =>
                {
                    format!("{who} pulled {other} off the rock and ate it.")
                }
                Some(Kind::Ochre) if small(self.other, Kind::Barnacle) => {
                    format!("{who} pulled {other} off the rock and ate it.")
                }
                Some(Kind::Star | Kind::Ochre | Kind::Oystercatcher) => {
                    format!("{who} pried open {other} and ate it.")
                }
                Some(Kind::Sandpiper) => format!("{who} swallowed {other} whole."),
                // Without a shell to crack.
                Some(crab)
                    if crab.is_crab()
                        && self
                            .other
                            .is_some_and(|w| matches!(w.kind, Kind::Lumpfish | Kind::Shrimp)) =>
                {
                    format!("{who} caught and ate {other}.")
                }
                Some(Kind::Crab | Kind::ShoreCrab | Kind::Striped | Kind::Aama | Kind::Lobster) => {
                    format!("{who} cracked open {other} and ate it.")
                }
                Some(Kind::Octopus) if self.other.is_some_and(|w| w.kind == Kind::Turban) => {
                    format!("{who} drilled into {other} and ate it.")
                }
                Some(Kind::Octopus) => format!("{who} pounced on {other} and ate it."),
                Some(Kind::Shanny) if self.other.is_some_and(|w| w.kind == Kind::Barnacle) => {
                    format!("{who} picked {other} off the rock and ate it.")
                }
                Some(
                    Kind::Anemone
                    | Kind::Green
                    | Kind::Cluster
                    | Kind::Moray
                    | Kind::Dahlia
                    | Kind::Gunnel
                    | Kind::Beadlet
                    | Kind::Snakelocks
                    | Kind::Shanny
                    | Kind::Goby,
                ) => {
                    format!("{who} caught and ate {other}.")
                }
                _ => format!("{who} ate {other}."),
            },
            What::Moved => match self.other.and_then(Who::name) {
                Some(name) => {
                    format!("{who} moved into a bigger shell that used to belong to {name}.")
                }
                None => format!("{who} moved into a bigger shell."),
            },
            What::Molted => {
                format!("{who} shed its shell. The new one will be soft for two days.")
            }
            What::Chased => format!("{who} chased {other} away."),
            What::Clawed => format!("{who} fought {other}, who lost a claw and ran."),
            What::GullTook => format!("A gull flew off with {other}."),
            What::GullLooked => "A gull came by but didn't catch anything.".into(),
            What::Split if kind == Some(Kind::Cluster) => format!("{who} split in two."),
            What::Split => {
                format!("{who} left a piece of its foot behind, and it grew into {other}.")
            }
            What::Nibbled => format!("{who} nibbled the arms of {other}."),
            What::HeldOn => {
                format!("{who} tried to pry {other} off the rock but couldn't.")
            }
            What::Leapt => format!("{who} jumped over the rock into another hollow."),
            What::Spawned => {
                "All the cauliflower corals released their eggs at once, soon after sunrise.".into()
            }
            What::Starved => format!("{who} starved."),
            What::WentDeeper => {
                format!("{who} left for deeper water, because it's getting cold here.")
            }
            What::DugIn if kind == Some(Kind::Dogwhelk) => {
                format!("{who} settled in a crevice for the winter.")
            }
            What::DugIn => format!("{who} dug into the sand for the winter."),
            What::WokeUp if kind == Some(Kind::Dogwhelk) => {
                format!("{who} left its crevice, now that the water is warmer.")
            }
            What::WokeUp => {
                format!("{who} came out of the sand, now that the water is warmer.")
            }
            What::Fought => {
                let other = match other.strip_prefix("a ") {
                    Some(nameless) => format!("another {nameless}"),
                    None => other,
                };
                format!(
                    "{who} stung {other} with the blue beads under its tentacles. The smaller one crawled away."
                )
            }
            What::Swept(1) => "Rough water tore a mussel off the rock.".into(),
            What::Swept(n) => format!("Rough water tore {n} mussels off the rock."),
        };
        let mut letters = text.chars();
        letters
            .next()
            .map(|first| first.to_uppercase().chain(letters).collect())
            .unwrap_or_default()
    }
}
