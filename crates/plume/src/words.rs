//! The words of the pages and emails, one catalog for each language (PLUME-6). The page reads the
//! same files.

use std::collections::BTreeMap;
use std::sync::LazyLock;

type Catalog = BTreeMap<String, String>;

/// The languages that the pages and emails are in.
pub const LOCALES: [&str; 2] = ["en", "fr"];

static CATALOGS: LazyLock<[Catalog; 2]> = LazyLock::new(|| {
    [
        include_str!("../assets/static/words/en.json"),
        include_str!("../assets/static/words/fr.json"),
    ]
    .map(|json| serde_json::from_str(json).expect("a catalog of strings"))
});

fn catalog(locale: &str) -> &'static Catalog {
    let at = LOCALES.iter().position(|l| *l == locale).unwrap_or(0);
    &CATALOGS[at]
}

/// The words for `key` in `locale`, with each `{name}` in `fields` replaced. The key itself if there
/// are none, which a test keeps from happening.
pub fn say(locale: &str, key: &str, fields: &[(&str, &str)]) -> String {
    let Some(words) = catalog(locale).get(key) else {
        tracing::error!("plume has no words for {key}");
        return key.to_string();
    };
    // put together in one go, so a field with braces in it stays as it is
    let mut said = String::with_capacity(words.len());
    let mut rest = words.as_str();
    while let Some(at) = rest.find('{') {
        said.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest.find('}').map_or(rest.len(), |end| end + 1);
        let name = rest[..end].trim_matches(['{', '}']);
        match fields.iter().find(|(field, _)| *field == name) {
            Some((_, value)) => said.push_str(value),
            None => said.push_str(&rest[..end]),
        }
        rest = &rest[end..];
    }
    said + rest
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn placeholders(words: &str) -> BTreeSet<&str> {
        words
            .split('{')
            .skip(1)
            .filter_map(|part| part.split('}').next())
            .collect()
    }

    #[test]
    fn the_catalogs_have_the_same_keys_and_placeholders() {
        let [en, fr] = &*CATALOGS;
        assert_eq!(en.keys().collect::<Vec<_>>(), fr.keys().collect::<Vec<_>>());
        for (key, words) in en {
            assert_eq!(placeholders(words), placeholders(&fr[key]), "{key}");
            assert!(
                !words.trim().is_empty() && !fr[key].trim().is_empty(),
                "{key}"
            );
        }
    }

    /// The codes in the source of this crate: the strings given to an [`crate::error::ApiError`], and to
    /// what makes one of them.
    fn codes() -> BTreeSet<String> {
        let mut codes = BTreeSet::new();
        let src = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
        for file in std::fs::read_dir(src).unwrap() {
            let path = file.unwrap().path();
            if path.ends_with("words.rs") {
                continue;
            }
            let source = std::fs::read_to_string(path).unwrap();
            let source = source.split("#[cfg(test)]").next().unwrap();
            let source: String = source.split_whitespace().collect::<Vec<_>>().join(" ");
            for call in [
                "invalid(",
                "forbidden(",
                "conflict(",
                "slow_down(",
                "ApiError::new(",
                "Self::new(",
                "lines(",
                "one_line(",
            ] {
                for after in source.split(call).skip(1) {
                    let call = after.split(')').next().unwrap();
                    codes.extend(call.split('"').skip(1).step_by(2).map(str::to_string));
                }
            }
        }
        codes
    }

    #[test]
    fn every_error_has_words() {
        let codes = codes();
        // the search finds them
        for known in [
            "signed_out",
            "failed",
            "try_again",
            "bio_long",
            "group_name_empty",
        ] {
            assert!(codes.contains(known), "{known} in {codes:?}");
        }
        for code in codes {
            let key = format!("error.{code}");
            assert!(CATALOGS[0].contains_key(&key), "no words for {key}");
        }
    }

    #[test]
    fn fields_are_put_in_once() {
        let fields = [("name", "{group}"), ("group", "Les amis")];
        let said = say("en", "mail.letter.subject", &fields);
        assert!(said.contains("{group}"), "{said}");
        assert_eq!(say("en", "no.such.key", &[]), "no.such.key");
        // an unknown language is English
        assert_eq!(
            say("xx", "error.failed", &[]),
            say("en", "error.failed", &[])
        );
        assert_ne!(
            say("fr", "error.failed", &[]),
            say("en", "error.failed", &[])
        );
    }
}
