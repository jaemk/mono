//! The changed files GitHub lists, and which of them a tool wrote (DWEB-128).

use super::*;

/// How many files are asked about in one query: GitHub takes longer than all of them at once do.
const AT_ONCE: usize = 100;

/// How long it is waited for whether they are generated: they can be shown without it.
const WAIT: Duration = Duration::from_secs(1);

/// The changed `files` of the repository, as the page shows them.
pub(super) async fn changed(state: &State, token: &str, named: &Named, files: &Value) -> Value {
    let none = Vec::new();
    let files = files.as_array().unwrap_or(&none);
    let mut shown: Vec<Value> = files.iter().map(shown).collect();
    // One that is gone, or closed as it has no patch to show, is not asked about.
    let left = files.iter().enumerate().filter(|(i, f)| {
        shown[*i]["generated"] == false && f["status"] != "removed" && f["patch"].is_string()
    });
    let left = left.filter_map(|(i, f)| Some((i, f["filename"].as_str()?)));
    let left: Vec<(usize, &str)> = left.collect();
    // GitHub says at which commit in the address of each alone: of one that is gone, at the base's.
    let at = left
        .first()
        .and_then(|(i, _)| files[*i]["contents_url"].as_str());
    let Some(at) = at.and_then(|url| Some(url.rsplit_once("?ref=")?.1)) else {
        return shown.into();
    };
    if !named.ok() || !sha_ok(at) {
        return shown.into();
    }
    let asked = left.chunks(AT_ONCE).map(|some| async move {
        let mut query = format!(
            "{{ repository(owner: \"{}\", name: \"{}\") {{ object(oid: \"{at}\") {{ ... on Commit {{",
            named.owner, named.repo
        );
        for (i, path) in some {
            query += &format!(" f{i}: file(path: {}) {{ isGenerated }}", json!(path));
        }
        query += " } } } }";
        let read = github::graphql(state, token, &query, json!({}));
        let read = tokio::time::timeout(WAIT, read).await;
        read.ok().and_then(Result::ok).unwrap_or_default()
    });
    let said = github::together(asked).await;
    for (some, said) in left.chunks(AT_ONCE).zip(said) {
        for (i, _) in some {
            let file = &said["repository"]["object"][format!("f{i}")];
            shown[*i]["generated"] = (file["isGenerated"] == true).into();
        }
    }
    shown.into()
}

fn shown(f: &Value) -> Value {
    json!({
        "path": f["filename"], "from": f["previous_filename"], "status": f["status"],
        "additions": f["additions"], "deletions": f["deletions"], "patch": f["patch"],
        "generated": f["filename"].as_str().is_some_and(named_so),
    })
}

/// Whether `path` is a lock file, in a directory of what is built or others wrote, or minified: the
/// names detente takes for generated on the desktop too.
fn named_so(path: &str) -> bool {
    const LOCKS: &[&str] = &[
        "Cargo.lock",
        "package-lock.json",
        "npm-shrinkwrap.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "bun.lockb",
        "Gemfile.lock",
        "composer.lock",
        "poetry.lock",
        "Pipfile.lock",
        "uv.lock",
        "go.sum",
        "flake.lock",
        "mix.lock",
        "pubspec.lock",
        "Podfile.lock",
    ];
    const DIRS: &[&str] = &["vendor", "node_modules", "third_party", "dist"];
    let (dirs, name) = path.rsplit_once('/').unwrap_or(("", path));
    LOCKS.contains(&name)
        || name.ends_with(".min.js")
        || name.ends_with(".min.css")
        || dirs.split('/').any(|dir| DIRS.contains(&dir))
}

#[cfg(test)]
mod tests {
    use super::named_so;

    #[test]
    fn lock_files_and_what_others_wrote_are_told_by_name() {
        for path in [
            "Cargo.lock",
            "web/package-lock.json",
            "a/app.min.js",
            "vendor/x/lib.go",
            "a/dist/b.js",
        ] {
            assert!(named_so(path), "{path}");
        }
        for path in [
            "src/lock.rs",
            "Cargo.toml",
            "distance/a.rs",
            "vendor",
            "app.js",
        ] {
            assert!(!named_so(path), "{path}");
        }
    }
}
