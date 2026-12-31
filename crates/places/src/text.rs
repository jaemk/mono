//! Comparing names (PLACE-2). `normalize` must give what `normalize` in `bin/places-data.mjs` does,
//! as that script uses it to tell which ZIP code towns are places already.

/// Letters with accents and what they are written as: Latin-1 and Latin Extended-A, which is
/// what the data has. Capitals are lowercased before. Same table as in `bin/places-data.mjs`.
const FOLD: [(&str, &str); 24] = [
    ("a", "àáâãäåāăąǎ"),
    ("c", "çćĉċč"),
    ("d", "ďđð"),
    ("e", "èéêëēĕėęě"),
    ("g", "ĝğġģ"),
    ("h", "ĥħ"),
    ("i", "ìíîïĩīĭįıǐ"),
    ("j", "ĵ"),
    ("k", "ķĸ"),
    ("l", "ĺļľŀł"),
    ("n", "ñńņňŉŋ"),
    ("o", "òóôõöøōŏőǒ"),
    ("r", "ŕŗř"),
    ("s", "śŝşšſ"),
    ("t", "ţťŧ"),
    ("u", "ùúûüũūŭůűųǔ"),
    ("w", "ŵ"),
    ("y", "ýÿŷ"),
    ("z", "źżž"),
    ("ss", "ß"),
    ("ae", "æ"),
    ("oe", "œ"),
    ("th", "þ"),
    ("ij", "ĳ"),
];

fn folded(c: char) -> Option<&'static str> {
    FOLD.iter()
        .find(|(_, from)| from.contains(c))
        .map(|(to, _)| *to)
}

/// The straight and curly apostrophe, the backtick, and the okina of Hawaii.
pub fn is_apostrophe(c: char) -> bool {
    matches!(
        c,
        '\'' | '\u{2019}' | '\u{2018}' | '\u{2bb}' | '\u{2bc}' | '`'
    )
}

#[derive(Clone, Copy, Debug)]
pub struct Options {
    /// `O'Fallon` is `ofallon`; when false it is `o fallon`.
    pub apostrophe_joins: bool,
    /// Write out `St`, `Ft`, and `Mt` when it is the last word. Text that is being typed leaves it
    /// to the caller to try both, as `St` can be the start of `Stamford`.
    pub expand_last: bool,
}

impl Options {
    /// What names in the data are normalized with.
    pub const DATA: Options = Options {
        apostrophe_joins: true,
        expand_last: true,
    };
}

/// Normalizes text, with buffers kept between calls so that the whole data takes few allocations.
#[derive(Default)]
pub struct Normalizer {
    chars: Vec<char>,
    word: String,
    spans: Vec<(usize, usize)>,
}

impl Normalizer {
    /// Writes into `out` the words of `text` without case, accents, and punctuation, a space between
    /// them. `St`, `Ft`, `Mt` are written out and so are `N`, `S`, `E`, `W` at the start when more
    /// follows; `Mc` is one word with the next; a dot after one letter and before another is
    /// dropped (`D.C.` is `dc`).
    pub fn normalize(&mut self, text: &str, options: Options, out: &mut String) {
        out.clear();
        self.word.clear();
        self.spans.clear();
        let mut chars = std::mem::take(&mut self.chars);
        chars.clear();
        for c in text.chars() {
            chars.extend(c.to_lowercase());
        }
        self.words(chars.len(), |i| chars[i], options);
        self.chars = chars;
        self.write(options, out);
    }

    /// Splits the `len` letters that `at` gives into words in `self.word` and `self.spans`.
    fn words(&mut self, len: usize, at: impl Fn(usize) -> char, options: Options) {
        let mut segment = 0;
        let mut start = 0;
        for i in 0..len {
            let c = at(i);
            let separate = if matches!(c, '\u{300}'..='\u{36f}') {
                continue;
            } else if is_apostrophe(c) {
                !options.apostrophe_joins
            } else if c == '.' {
                let joins = segment == 1 && i + 1 < len && at(i + 1).is_alphanumeric();
                if joins {
                    segment = 0;
                }
                !joins
            } else if c.is_ascii_alphanumeric() {
                self.word.push(c);
                segment += 1;
                false
            } else if let Some(base) = folded(c) {
                self.word.push_str(base);
                segment += base.len();
                false
            } else if c.is_alphanumeric() {
                self.word.push(c);
                segment += 1;
                false
            } else {
                true
            };
            if separate {
                if self.word.len() > start {
                    self.spans.push((start, self.word.len()));
                    start = self.word.len();
                }
                segment = 0;
            }
        }
        if self.word.len() > start {
            self.spans.push((start, self.word.len()));
        }
    }

    /// Writes the words with a space between them, and the short ones written out.
    fn write(&self, options: Options, out: &mut String) {
        let count = self.spans.len();
        let mut at = 0;
        while at < count {
            let (a, b) = self.spans[at];
            let word = &self.word[a..b];
            if at > 0 {
                out.push(' ');
            }
            if word.len() > 3 || (word.len() == 3 && word != "ste") {
                out.push_str(word);
                at += 1;
                continue;
            }
            if word == "mc" && at + 1 < count {
                out.push_str(word);
                out.push_str(&self.word[self.spans[at + 1].0..self.spans[at + 1].1]);
                at += 2;
                continue;
            }
            let last = at + 1 == count;
            let first = at == 0 && count > 1;
            let written = match word {
                "st" if options.expand_last || !last => "saint",
                "ste" if options.expand_last || !last => "sainte",
                "ft" if options.expand_last || !last => "fort",
                "mt" if options.expand_last || !last => "mount",
                "n" if first => "north",
                "s" if first => "south",
                "e" if first => "east",
                "w" if first => "west",
                other => other,
            };
            out.push_str(written);
            at += 1;
        }
    }
}

/// `text` as the data is normalized.
pub fn normalized(text: &str) -> String {
    let mut out = String::new();
    Normalizer::default().normalize(text, Options::DATA, &mut out);
    out
}

/// The ways to normalize text that is being typed: with its last word as it is, too, when that
/// could be the start of a longer one (`St`).
pub fn typed(text: &str) -> Vec<String> {
    let mut normalizer = Normalizer::default();
    let mut all = String::new();
    normalizer.normalize(text, Options::DATA, &mut all);
    let mut some = String::new();
    normalizer.normalize(
        text,
        Options {
            expand_last: false,
            ..Options::DATA
        },
        &mut some,
    );
    if some != all && !some.is_empty() {
        vec![all, some]
    } else {
        vec![all]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_case_accents_and_punctuation_do_not_matter() {
        for (text, want) in [
            ("Newport", "newport"),
            ("  NEWPORT ,  ", "newport"),
            ("San José", "san jose"),
            ("Cañon City", "canon city"),
            ("Winston-Salem", "winston salem"),
            ("Coeur d'Alene", "coeur dalene"),
            ("coeur dalene", "coeur dalene"),
            ("O\u{2019}Fallon", "ofallon"),
            ("OFallon", "ofallon"),
            ("Hawai\u{2bb}i", "hawaii"),
            ("Ælfred Straße", "aelfred strasse"),
            ("Łódź", "lodz"),
            ("Nuuk!!!", "nuuk"),
            ("route 66", "route 66"),
            ("", ""),
            ("...", ""),
        ] {
            assert_eq!(normalized(text), want, "{text:?}");
        }
    }

    /// The examples that `bin/places-data.test.mjs` is tested with too.
    #[test]
    fn test_the_shared_examples_are_normalized_as_they_say() {
        let examples = include_str!("../tests/normalized.tsv");
        let mut count = 0;
        for line in examples.lines().filter(|l| !l.starts_with('#')) {
            let (text, want) = line.split_once('\t').expect("a tab in each example");
            assert_eq!(normalized(text), want, "{text:?}");
            count += 1;
        }
        assert!(count > 40);
    }

    #[test]
    fn test_sainte_is_written_out_and_stays_short_while_it_is_typed() {
        assert_eq!(normalized("Ste. Genevieve"), "sainte genevieve");
        assert_eq!(typed("Ste"), ["sainte", "ste"]);
        assert_eq!(typed("Ste Gen"), ["sainte gen"]);
        assert_eq!(normalized("Stephens"), "stephens");
    }

    #[test]
    fn test_combining_accents_are_dropped() {
        assert_eq!(normalized("Jose\u{301}"), "jose");
        assert_eq!(normalized("San Jose\u{301} ok"), "san jose ok");
        assert_eq!(normalized("\u{301}\u{301}"), "");
    }

    #[test]
    fn test_what_is_shortened_is_written_out() {
        for (text, want) in [
            ("St. Louis", "saint louis"),
            ("St Louis", "saint louis"),
            ("Saint Louis", "saint louis"),
            ("Ft. Lauderdale", "fort lauderdale"),
            ("Mt Vernon", "mount vernon"),
            ("Port St Lucie", "port saint lucie"),
            ("W Palm Beach", "west palm beach"),
            ("N Platte", "north platte"),
            ("S. Bend", "south bend"),
            ("E Lansing", "east lansing"),
            // only at the start, and when more follows
            ("Palm W", "palm w"),
            ("W", "w"),
            ("Mc Allen", "mcallen"),
            ("McAllen", "mcallen"),
            ("Mc", "mc"),
        ] {
            assert_eq!(normalized(text), want, "{text:?}");
        }
    }

    #[test]
    fn test_dots_between_single_letters_join() {
        assert_eq!(normalized("Washington D.C."), "washington dc");
        assert_eq!(normalized("Washington D. C."), "washington d c");
        assert_eq!(normalized("U.S.A."), "usa");
        assert_eq!(normalized("L.A."), "la");
        assert_eq!(normalized("St.Louis"), "saint louis");
    }

    #[test]
    fn test_apostrophe_can_split_instead() {
        let mut out = String::new();
        let options = Options {
            apostrophe_joins: false,
            ..Options::DATA
        };
        Normalizer::default().normalize("Coeur d'Alene", options, &mut out);
        assert_eq!(out, "coeur d alene");
    }

    #[test]
    fn test_the_last_word_typed_can_stay_short() {
        assert_eq!(typed("Port St"), ["port saint", "port st"]);
        assert_eq!(typed("St"), ["saint", "st"]);
        assert_eq!(typed("Port"), ["port"]);
        assert_eq!(typed("St Louis"), ["saint louis"]);
    }

    #[test]
    fn test_other_alphabets_and_odd_text_are_kept_or_dropped() {
        assert_eq!(normalized("Москва"), "москва");
        assert_eq!(normalized("שלום עולם"), "שלום עולם");
        assert_eq!(normalized("\u{1f600}\u{1f600}"), "");
        assert_eq!(normalized("a\u{0}b\tc\nd"), "a b c d");
        assert_eq!(normalized("İstanbul"), "istanbul");
    }
}
