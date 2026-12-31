//! What a search gives for the kinds of text that `searches.tsv` does not cover.

fn names(text: &str, most: usize) -> Vec<String> {
    places::search(text, most)
        .iter()
        .map(|p| p.to_string())
        .collect()
}

#[test]
fn test_the_same_text_has_the_same_answer() {
    for text in [
        "Newport",
        "port",
        "Springfield",
        "Pheonix",
        "028",
        "02813",
        "a",
        "RI",
        "!!!",
        "san f",
    ] {
        let first = places::search(text, 8);
        assert_eq!(first, places::search(text, 8), "{text}");
        assert!(first.len() <= 8);
    }
}

#[test]
fn test_a_longer_answer_starts_like_a_shorter_one() {
    for text in [
        "Newport",
        "port",
        "Springfield",
        "Pheonix",
        "028",
        "Rhode Island",
    ] {
        let few = names(text, 3);
        let many = names(text, 12);
        assert_eq!(few[..], many[..few.len()], "{text}");
    }
}

#[test]
fn test_most_of_zero_gives_none() {
    for text in ["Newport", "02813", "028", ""] {
        assert!(places::search(text, 0).is_empty());
    }
}

#[test]
fn test_odd_text_gives_no_panic() {
    let long = "a".repeat(10_000);
    let letters = "Newport ".repeat(2000);
    let combining = "Cafe\u{301} Zu\u{308}rich \u{301}\u{301}";
    let right_to_left =
        "\u{5e9}\u{5dc}\u{5d5}\u{5dd} \u{627}\u{644}\u{639}\u{631}\u{628}\u{64a}\u{629}";
    let controls = "\u{0}\u{1}\u{7}\u{8}\t\n\r\u{1b}[31m\u{7f}\u{9f}";
    let sharp = "ß".repeat(500);
    let marks = "\u{300}".repeat(500);
    let texts = [
        "",
        " ",
        ",",
        ",,,,",
        ", , ,",
        "-",
        "00000-0000",
        "12345-",
        "-12345",
        "\u{1f600}",
        "\u{1f600}\u{1f600} Newport \u{1f680}",
        "\u{200d}\u{200b}\u{feff}",
        "\u{ffff}\u{10ffff}",
        "ǅ ǈ ǋ \u{130} \u{df} \u{1e9e}",
        long.as_str(),
        letters.as_str(),
        combining,
        right_to_left,
        controls,
        "Newport, \u{1f600}",
        "Newport, RI, \u{1f600}, USA",
        "USA",
        "United States",
        ", USA",
        "RI RI RI RI RI",
        "Rhode Island Rhode Island Rhode Island",
        "New New New New New New New New",
        "O'''''",
        "''''",
        "....",
        "a.b.c.d.e.f.g.h",
        sharp.as_str(),
        marks.as_str(),
    ];
    for text in texts {
        for most in [0, 1, 8, 1000, usize::MAX] {
            let found = places::search(text, most);
            assert!(found.len() <= most.min(1000), "{text:?}");
        }
    }
    // each of the first characters of a long text and each split of a ZIP code
    let text = "Charlestown, RI 02813-1234 \u{e9}\u{1f600}";
    for end in 0..=text.len() {
        if text.is_char_boundary(end) {
            places::search(&text[..end], 8);
            places::search(&text[end..], 8);
        }
    }
}

#[test]
fn test_a_token_the_length_of_a_zip_code_with_a_wide_letter_gives_no_panic() {
    for text in [
        "12345\u{f6}fgh",
        "1234\u{f6}-fgh",
        "Newport 12345\u{f6}fgh",
        "\u{f6}2345-6789",
        "02813-\u{1f600}\u{1f600}",
    ] {
        places::search(text, 8);
    }
}

#[test]
fn test_a_text_with_many_readings_or_words_is_answered_at_once() {
    // more words than any name has, and more readings than are tried
    let words = "a ".repeat(60);
    assert!(places::search(&words, 8).is_empty());
    let states = "RI ".repeat(33);
    places::search(&states, 8);
}

#[test]
fn test_the_town_stays_in_the_list_at_every_step_of_typing() {
    for (text, town, from) in [
        (
            "Charlestown, RI 02813-1234",
            "Charlestown, RI",
            "Charlestown".len(),
        ),
        ("Newport, RI, USA", "Newport, RI", "Newport".len()),
        ("Newport RI USA", "Newport, RI", "Newport".len()),
        ("Jackson, MS", "Jackson, MS", "Jackson".len()),
        ("Glendale, AZ", "Glendale, AZ", "Glendale".len()),
        (
            "Newport, Rhode Island, United States",
            "Newport, RI",
            "Newport".len(),
        ),
    ] {
        for end in from..=text.len() {
            let typed = &text[..end];
            let found = names(typed, 8);
            assert!(
                found.iter().any(|n| n == town),
                "{typed:?} gives {found:?}, not {town}"
            );
        }
    }
}

#[test]
fn test_only_the_first_100_letters_count() {
    let name = "Newport";
    let junk = "x".repeat(100 - name.len());
    let many = format!("{name}{junk}{}", "zzzzzzzz".repeat(50));
    assert_eq!(places::search(&many, 8), places::search(&many[..100], 8));
    assert!(places::search(&many, 8).is_empty());
    // 100 letters of space and then a name is no text
    assert!(places::search(&format!("{}Newport", " ".repeat(100)), 8).is_empty());
}

#[test]
fn test_places_have_what_they_are_said_to() {
    let newport = &places::search("Newport, RI", 1)[0];
    assert_eq!(newport.name, "Newport");
    assert_eq!(newport.state, "RI");
    assert_eq!(newport.county, Some("Newport County"));
    assert!(newport.population > 20_000);
    assert!((newport.lat - 41.49).abs() < 0.1 && (newport.long + 71.31).abs() < 0.1);
    assert_eq!(newport.zip, None);
    assert_eq!(newport.to_string(), "Newport, RI");
}

#[test]
fn test_places_of_one_name_in_a_state_are_told_apart_by_county() {
    let found = places::search("Saint Paul TX", 8);
    let mut counties: Vec<_> = found
        .iter()
        .filter(|p| p.to_string() == "Saint Paul, TX")
        .map(|p| p.county)
        .collect();
    assert!(counties.len() >= 2, "{found:?}");
    let all = counties.len();
    counties.sort();
    counties.dedup();
    assert_eq!(counties.len(), all, "{found:?}");
}

#[test]
fn test_a_zip_code_gives_one_place_where_the_code_is() {
    let found = places::search("02813", 8);
    assert_eq!(found.len(), 1);
    let place = &found[0];
    assert_eq!(
        (place.to_string().as_str(), place.zip.as_deref()),
        ("Charlestown, RI", Some("02813"))
    );
    let town = &places::search("Charlestown, RI", 1)[0];
    assert!(town.population > 0 && place.population == town.population);
    assert_eq!(places::search("02813-0000", 8), found);
    assert_eq!(places::search("Charlestown, RI 02813", 8), found);
    assert_eq!(places::search("whatever 02813", 8), found);
}

#[test]
fn test_the_start_of_a_zip_code_gives_the_places_largest_first() {
    let found = places::search("028", 8);
    assert!(found.len() > 3);
    assert!(
        found
            .iter()
            .all(|p| p.zip.as_deref().is_some_and(|z| z.starts_with("028"))),
        "{found:?}"
    );
    assert!(
        found.windows(2).all(|w| w[0].population >= w[1].population),
        "{found:?}"
    );
    let four = places::search("0281", 8);
    assert!(
        four.iter()
            .all(|p| p.zip.as_deref().is_some_and(|z| z.starts_with("0281"))),
        "{four:?}"
    );
    // no place twice
    let mut all = names("028", 100);
    all.sort();
    all.dedup();
    assert_eq!(all.len(), names("028", 100).len());
}

#[test]
fn test_the_start_of_a_zip_code_gives_the_town_the_lowest_code_that_starts_so() {
    // Holtsville has 00501 and 00544; New York City has many
    for (start, code) in [("005", "00501"), ("100", "10001"), ("606", "60601")] {
        let found = places::search(start, 1);
        assert_eq!(found[0].zip.as_deref(), Some(code), "{start}");
    }
    // each town of the answer once, with the lowest code of those in the data that start so
    let lowest = |name: &str, state: &str, start: &str| -> Option<String> {
        let mut at = String::new();
        let mut best: Option<String> = None;
        for line in include_str!("../data/zips.tsv").lines() {
            if let Some(code) = line.strip_prefix('@') {
                at = code.to_string();
            } else if at == state && line.starts_with(start) {
                let f: Vec<&str> = line.split('\t').collect();
                if f[1] == name && best.as_ref().is_none_or(|b| f[0] < b.as_str()) {
                    best = Some(f[0].to_string());
                }
            }
        }
        best
    };
    for start in ["028", "0281", "900", "100"] {
        for place in places::search(start, 8) {
            // (no line, when the post office writes the name another way)
            if let Some(want) = lowest(place.name.as_str(), place.state, start) {
                assert_eq!(place.zip, Some(want), "{start}: {place:?}");
            }
        }
    }
}

#[test]
fn test_a_zip_code_is_where_the_code_is_and_not_where_its_town_is() {
    let line = include_str!("../data/zips.tsv")
        .lines()
        .find(|l| l.starts_with("90001\t"))
        .expect("90001 is in the data");
    let f: Vec<&str> = line.split('\t').collect();
    let (lat, long): (f64, f64) = (f[2].parse().unwrap(), f[3].parse().unwrap());
    let zip = &places::search("90001", 1)[0];
    assert_eq!(zip.to_string(), "Los Angeles, CA");
    assert_eq!(zip.zip.as_deref(), Some("90001"));
    assert!((zip.lat - lat).abs() < 0.0006, "{} against {lat}", zip.lat);
    assert!(
        (zip.long - long).abs() < 0.0006,
        "{} against {long}",
        zip.long
    );
    // and the town is somewhere else
    let town = &places::search("Los Angeles, CA", 1)[0];
    assert_eq!(town.name, "Los Angeles");
    assert!(
        (town.lat - zip.lat).abs() > 0.05,
        "{} and {}",
        town.lat,
        zip.lat
    );
}

#[test]
fn test_a_place_with_no_county_has_none() {
    let found = places::search("Pago Pago, AS", 1);
    assert_eq!(found[0].to_string(), "Pago Pago, AS");
    assert_eq!(found[0].county, None);
}

#[test]
fn test_a_zip_code_that_is_not_one_with_a_town_is_searched_for_as_the_town() {
    assert_eq!(names("Newport, RI 99999", 1), ["Newport, RI"]);
    assert!(names("99999", 8).is_empty());
}

#[test]
fn test_a_state_gives_its_largest_places() {
    let found = places::search("Rhode Island", 5);
    assert_eq!(found[0].to_string(), "Providence, RI");
    assert!(found.iter().all(|p| p.state == "RI"));
    assert!(found.windows(2).all(|w| w[0].population >= w[1].population));
    let guam = places::search("Guam", 3);
    assert!(guam.iter().all(|p| p.state == "GU"), "{guam:?}");
    assert!(places::search(", RI", 3).iter().all(|p| p.state == "RI"));
}

#[test]
fn test_every_state_and_territory_is_found_by_code_and_name() {
    assert_eq!(places::states().len(), 56);
    for (code, name) in places::states() {
        for text in [*code, *name] {
            let found = places::search(text, 3);
            assert!(!found.is_empty(), "{text}");
        }
        // some places of the state, and only of it
        let by_name = places::search(&format!(", {name}"), 3);
        assert!(!by_name.is_empty(), "{name}");
        assert!(
            by_name.iter().all(|p| p.state == *code),
            "{name}: {by_name:?}"
        );
        let by_code = places::search(&format!(", {code}"), 3);
        assert!(!by_code.is_empty(), "{code}");
        assert!(
            by_code.iter().all(|p| p.state == *code),
            "{code}: {by_code:?}"
        );
    }
}

#[test]
fn test_a_comma_that_is_no_state_is_part_of_the_name_and_not_misspelled() {
    assert!(names("Paris, France", 8).is_empty());
    assert!(names("Newprt, France", 8).is_empty());
    assert!(!names("Newprt", 8).is_empty());
    assert!(!names("Newprt, RI", 8).is_empty());
}

#[test]
fn test_misspelled_names_come_after_places_with_that_name_but_stay_in_the_answer() {
    // "Charleston" has big places; misspelling it matches none by name.
    let found = names("Charelston", 8);
    assert!(found.contains(&"Charleston, SC".to_string()), "{found:?}");
    // text that starts a name is not a misspelling, and 1000 people stop the search for them
    let found = names("Charlest", 8);
    assert_eq!(found[0], "Charleston, SC");
    // too short to have one letter wrong
    assert!(names("Qxz", 8).is_empty());
}

#[test]
fn test_the_text_is_compared_without_case_accents_and_punctuation() {
    let want = names("Coeur d'Alene, ID", 1);
    assert_eq!(want, ["Coeur d'Alene, ID"]);
    for text in [
        "COEUR D'ALENE ID",
        "coeur dalene id",
        "Coeur d Alene, ID",
        "Coeur d\u{2019}Al\u{e8}ne ID",
    ] {
        assert_eq!(names(text, 1), want, "{text}");
    }
    assert_eq!(names("O'Fallon MO", 1), names("OFallon, MO", 1));
    assert_eq!(names("O'Fallon MO", 1), ["O'Fallon, MO"]);
    assert_eq!(names("Hawai\u{2bb}i", 1).len(), 1);
}
