//! What a workflow file says of starting it by hand (DWEB-152): whether it can be, and its inputs.

use std::fmt;
use std::marker::PhantomData;

use serde::de::{IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

/// A mapping in the order it is written in.
struct Ordered<T>(Vec<(String, T)>);

impl<T> Default for Ordered<T> {
    fn default() -> Self {
        Ordered(Vec::new())
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Ordered<T> {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        struct Pairs<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for Pairs<T> {
            type Value = Ordered<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a mapping")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut pairs = Vec::new();
                while let Some(pair) = map.next_entry()? {
                    pairs.push(pair);
                }
                Ok(Ordered(pairs))
            }
        }
        from.deserialize_map(Pairs(PhantomData))
    }
}

/// An input to fill in, its values as they are written in the file.
#[derive(Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct Input {
    #[serde(skip_deserializing)]
    pub name: String,
    pub description: Option<String>,
    pub required: bool,
    /// `string`, `boolean`, `choice`, `number`, or `environment`: a string when it does not say.
    #[serde(rename(deserialize = "type", serialize = "kind"))]
    pub kind: Option<String>,
    pub default: Option<String>,
    pub options: Vec<String>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Dispatch {
    inputs: Option<Ordered<Option<Input>>>,
}

/// The inputs of `workflow_dispatch` among what starts a workflow, if it is there.
#[derive(Default)]
struct On(Option<Vec<Input>>);

impl<'de> Deserialize<'de> for On {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        const BY_HAND: &str = "workflow_dispatch";
        struct Events;
        impl<'de> Visitor<'de> for Events {
            type Value = On;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("events")
            }
            fn visit_str<E>(self, event: &str) -> Result<On, E> {
                Ok(On((event == BY_HAND).then(Vec::new)))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<On, A::Error> {
                let mut on = On(None);
                while let Some(event) = seq.next_element::<String>()? {
                    if event == BY_HAND {
                        on = On(Some(Vec::new()));
                    }
                }
                Ok(on)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<On, A::Error> {
                let mut on = On(None);
                while let Some(event) = map.next_key::<String>()? {
                    if event != BY_HAND {
                        map.next_value::<IgnoredAny>()?;
                        continue;
                    }
                    let dispatch: Option<Dispatch> = map.next_value()?;
                    let inputs = dispatch.and_then(|d| d.inputs).unwrap_or_default();
                    let named = |(name, input): (String, Option<Input>)| Input {
                        name,
                        ..input.unwrap_or_default()
                    };
                    on = On(Some(inputs.0.into_iter().map(named).collect()));
                }
                Ok(on)
            }
        }
        from.deserialize_any(Events)
    }
}

#[derive(Deserialize)]
struct File {
    name: Option<String>,
    #[serde(default)]
    on: On,
}

/// A workflow that can be started by hand.
#[derive(Debug, PartialEq, Serialize)]
pub struct Startable {
    /// Its name, else its file's path as GitHub calls it.
    pub name: String,
    /// The name of its file, which GitHub takes for its id.
    pub file: String,
    pub inputs: Vec<Input>,
}

/// The workflow in `file`, whose text is `text`, when it can be started by hand. One that cannot
/// be read is not one.
pub fn startable(file: &str, text: &str) -> Option<Startable> {
    let read: File = serde_saphyr::from_str(text).ok()?;
    Some(Startable {
        name: read
            .name
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| format!(".github/workflows/{file}")),
        file: file.to_owned(),
        inputs: read.on.0?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_workflow_started_by_hand_says_its_inputs_in_their_order() {
        let text = r#"
name: Release
on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      version:
        description: "What to release"
        required: true
        default: 1.10
      dry-run:
        type: boolean
        default: true
      level:
        type: choice
        options: [patch, minor, 2]
      at: { type: environment }
      bare:
jobs:
  a: { runs-on: ubuntu-latest, steps: [{ run: "echo ${{ inputs.version }}" }] }
"#;
        let found = startable("release.yml", text).unwrap();
        assert_eq!((&*found.name, &*found.file), ("Release", "release.yml"));
        let input = |name: &str, kind: Option<&str>| Input {
            name: name.into(),
            kind: kind.map(Into::into),
            ..Input::default()
        };
        assert_eq!(
            found.inputs,
            [
                Input {
                    description: Some("What to release".into()),
                    required: true,
                    // Not the number 1.1.
                    default: Some("1.10".into()),
                    ..input("version", None)
                },
                Input {
                    default: Some("true".into()),
                    ..input("dry-run", Some("boolean"))
                },
                Input {
                    options: vec!["patch".into(), "minor".into(), "2".into()],
                    ..input("level", Some("choice"))
                },
                input("at", Some("environment")),
                input("bare", None),
            ]
        );
    }

    #[test]
    fn only_one_with_the_event_can_be_started() {
        for (on, starts) in [
            ("on: workflow_dispatch", true),
            ("on: [push, workflow_dispatch]", true),
            ("\"on\":\n  workflow_dispatch:\n", true),
            ("on:\n  workflow_dispatch: {}\n  push:\n", true),
            ("on:\n  workflow_dispatch:\n    inputs:\n", true),
            ("on: push", false),
            ("on: [push, pull_request]", false),
            (
                "on:\n  workflow_call:\n    inputs: { a: { type: string } }\n",
                false,
            ),
            ("jobs: {}", false),
            ("on: [workflow_dispatch", false),
            ("", false),
        ] {
            let found = startable("a.yml", on);
            assert_eq!(found.is_some(), starts, "{on}");
            if let Some(found) = found {
                assert_eq!(found.name, ".github/workflows/a.yml");
                assert_eq!(found.inputs, []);
            }
        }
    }
}
