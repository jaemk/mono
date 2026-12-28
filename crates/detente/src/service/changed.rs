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
    let Some(at) = left.first().and_then(|(i, _)| at(&files[*i])) else {
        return shown.into();
    };
    if !named.ok() {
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

/// The commit the changes of `f` are of, which GitHub says in the address of it alone. That of one that
/// is gone is the base's.
fn at(f: &Value) -> Option<&str> {
    let (_, at) = f["contents_url"].as_str()?.rsplit_once("?ref=")?;
    (f["status"] != "removed" && sha_ok(at)).then_some(at)
}

fn shown(f: &Value) -> Value {
    let mut shown = json!({
        "path": f["filename"], "from": f["previous_filename"], "status": f["status"],
        "additions": f["additions"], "deletions": f["deletions"], "patch": f["patch"],
        "generated": f["filename"].as_str().is_some_and(named_so),
    });
    if let Some(at) = at(f) {
        shown["at"] = at.into();
    }
    shown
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

#[derive(Deserialize)]
pub(super) struct Of {
    path: String,
}

/// The patch of one file of the pull request, taken from the changes of all of it: GitHub lists a
/// file without its own when it is large (DWEB-139). With the commit it is of, or one pushed since:
/// GitHub gives the changes of the newest whatever the page was read at.
pub(super) async fn patch(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Query(Of { path }): Query<Of>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let pull = format!("{}/pulls/{}", named.repo_path(), named.number);
    let (diff, _held) = match github::get_diff(&state, &session.token, &pull).await {
        Ok(read) => read,
        Err(e) => return refused(&state, jar, e),
    };
    let Some(patch) = patch_of(&diff, &path).map(str::to_owned) else {
        let none = github::Error::Failed("GitHub gives no diff of it".into());
        return refused(&state, jar, none);
    };
    drop(diff);
    // Asked for once the diff is here, so that this is never of a commit before the one the diff is of.
    let now = github::get(&state, &session.token, &pull).await;
    let read = now.map(|now| json!({ "patch": patch, "head": now["head"]["sha"] }));
    answer(&state, jar, read)
}

/// The hunks in `diff` of the file at `path`, or that was there when it is gone, as GitHub lists
/// those of a smaller one.
fn patch_of<'a>(diff: &'a str, path: &str) -> Option<&'a str> {
    // A line of a hunk begins with what it is, so only another file does so.
    diff.split("\ndiff --git ").find_map(|file| {
        let (head, _) = file.split_once("\n@@ ")?;
        let side = |mark: &str| head.lines().find_map(|line| line.strip_prefix(mark));
        let name = side("+++ ").filter(|name| *name != "/dev/null");
        let name = unquoted(name.or_else(|| side("--- "))?);
        // It is under `a/` or `b/`.
        let hunks = file[head.len() + 1..].trim_end_matches('\n');
        (name.split_once('/')?.1 == path).then_some(hunks)
    })
}

/// A path as git writes it in a diff: a tab follows one with a space in it, and one with quotes,
/// control characters, or letters past ASCII is in quotes, those escaped.
fn unquoted(name: &str) -> String {
    let name = name.strip_suffix('\t').unwrap_or(name);
    let quoted = name.strip_prefix('"').and_then(|n| n.strip_suffix('"'));
    let Some(quoted) = quoted else {
        return name.to_owned();
    };
    let mut bytes = Vec::new();
    let mut left = quoted.bytes();
    while let Some(byte) = left.next() {
        if byte != b'\\' {
            bytes.push(byte);
            continue;
        }
        bytes.push(match left.next().unwrap_or(byte) {
            b'a' => 7,
            b'b' => 8,
            b't' => b'\t',
            b'n' => b'\n',
            b'v' => 11,
            b'f' => 12,
            b'r' => b'\r',
            digit @ b'0'..=b'7' => {
                let rest = left.by_ref().take(2);
                rest.fold(digit & 7, |n, digit| (n << 3) | (digit & 7))
            }
            // A quote or a backslash.
            other => other,
        });
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

#[cfg(test)]
mod tests {
    use super::{named_so, patch_of};

    /// What `git diff` writes, with `<tab>` for each tab.
    const DIFF: &str = r#"diff --git a/src/a.rs b/src/a.rs
index 1..2 100644
--- a/src/a.rs
+++ b/src/a.rs
@@ -1,2 +1,2 @@ fn a() {
 one
--- a/no.rs
+++ b/no.rs
@@ -9 +9 @@
-x
\ No newline at end of file
+diff --git a/no.rs b/no.rs
diff --git a/logo.png b/logo.png
index 1..2 100644
Binary files a/logo.png and b/logo.png differ
diff --git a/old name.rs b/new b/name.rs
similarity index 90%
rename from old name.rs
rename to new b/name.rs
--- a/old name.rs<tab>
+++ b/new b/name.rs<tab>
@@ -1 +1 @@
-moved
+here
diff --git "a/caf\303\251 \"q\"\t\\.rs" "b/caf\303\251 \"q\"\t\\.rs"
new file mode 100644
--- /dev/null
+++ "b/caf\303\251 \"q\"\t\\.rs"<tab>
@@ -0,0 +1 @@
+new
diff --git a/gone.rs b/gone.rs
deleted file mode 100644
--- a/gone.rs
+++ /dev/null
@@ -1 +0,0 @@
-last
"#;

    #[test]
    fn a_file_s_hunks_are_found_by_its_name() {
        let diff = DIFF.replace("<tab>", "\t");
        let hunks = "@@ -1,2 +1,2 @@ fn a() {\n one\n--- a/no.rs\n+++ b/no.rs\n@@ -9 +9 @@\n-x\n\\ No newline at end of file\n+diff --git a/no.rs b/no.rs";
        for (path, hunks) in [
            ("src/a.rs", hunks),
            ("new b/name.rs", "@@ -1 +1 @@\n-moved\n+here"),
            ("caf\u{e9} \"q\"\t\\.rs", "@@ -0,0 +1 @@\n+new"),
            ("gone.rs", "@@ -1 +0,0 @@\n-last"),
        ] {
            assert_eq!(patch_of(&diff, path), Some(hunks), "{path}");
        }
        // One renamed is by its new name, and one that is binary has none.
        for none in ["old name.rs", "logo.png", "no.rs", "a.rs", "dev/null", ""] {
            assert_eq!(patch_of(&diff, none), None, "{none}");
        }
    }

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
