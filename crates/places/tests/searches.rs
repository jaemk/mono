//! Runs `searches.tsv`: what a search has to answer, for the text and the place. Every line that
//! fails is reported, not only the first.

const MOST: usize = 8;

#[test]
fn test_no_search_gives_a_place_twice() {
    for line in include_str!("searches.tsv").lines() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let text = line.split('\t').next().unwrap_or("");
        let answer = places::search(text, 50);
        for (i, a) in answer.iter().enumerate() {
            assert!(
                !answer[..i].contains(a),
                "{text:?} gives {a:?} twice: {answer:?}"
            );
        }
    }
}

#[test]
fn test_searches() {
    let mut failures = Vec::new();
    let mut run = 0;
    for (number, line) in include_str!("searches.tsv").lines().enumerate() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        let (text, how) = (fields[0], fields[1]);
        let want = fields.get(2).copied().unwrap_or("");
        let found = places::search(text, MOST);
        let answer: Vec<String> = found.iter().map(|p| p.to_string()).collect();
        let ok = match how {
            "first" => answer.first().map(String::as_str) == Some(want),
            "state" => found.first().map(|p| p.state) == Some(want),
            "zip" => found.first().and_then(|p| p.zip.as_deref()) == Some(want),
            "in 8" => answer.iter().any(|a| a == want),
            "none" => answer.is_empty(),
            other => panic!("line {}: unknown way {other:?}", number + 1),
        };
        run += 1;
        if !ok {
            failures.push(format!(
                "line {}: {text:?} should be {how} {want:?}, got {answer:?}",
                number + 1
            ));
        }
    }
    assert!(run > 90, "only {run} searches ran");
    assert!(
        failures.is_empty(),
        "{} of {run} failed:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
