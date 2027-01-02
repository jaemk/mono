# AI Assistant Notes

## Shell
- `cd` is aliased in this shell — always use `builtin cd` instead

## Project
- Rust workspace with twenty crates: `crates/common`, `crates/spot`, `crates/mono`, `crates/paste`, `crates/mapour`, `crates/komino`, `crates/tick`, `crates/santa-run`, `crates/nod`, `crates/detente`, `crates/strata`, `crates/threeway`, `crates/tidepool`, `crates/tidepool-sim`, `crates/unplugged`, `crates/split-brain`, `crates/herring`, `crates/places`, `crates/drift`, `crates/plume`
- `crates/places` searches places of the United States and its territories by name, state, or ZIP code (`places::search(text, most)`, `spec/places.md`) and names the town of a spot (`places::near(lat, long)`), and other services ask it at `/places?q=TEXT` and `/places?at=LAT,LONG` (`crates/mono/src/places_api.rs`, PLACE-9). Its `build.rs` packs `crates/places/data/places.tsv` and `zips.tsv` (an FST of names plus fixed-size records, under 4 MB) and the crate embeds only that, searching it in place with nothing built at start. The TSVs come from GeoNames (CC BY 4.0, credit with a link to https://www.geonames.org/). To refresh them, download the files named in the header of `bin/places-data.mjs` into a directory and run `node bin/places-data.mjs DIR` and then `node bin/places-dots.mjs`; the output is deterministic. `crates/places/tests/searches.tsv` is the acceptance list, and `cargo test -p places --release --test perf -- --ignored --nocapture` prints timings and heap.
- `crates/drift` moves bottles in the real ocean currents of Open-Meteo's marine API (`spec/drift.md`). The steps are in `crates/drift/src/steps.rs` and `bin/drift-steps.mjs`, which must stay the same: `crates/drift/tests/steps.json` is read by both, and a new formula gets a new `FORMULA` number, as an hour already stored is never worked out again. The calls to the API are counted in the database before they are sent and limited in `limits.rs` (well under Open-Meteo's terms): no test and no debug build may call it, the url is `DRIFT_MARINE_URL` and is empty in a debug build. `bin/drift-maps.mjs` makes `crates/drift/data/*.bin` and `static/drift/map/` from Natural Earth and GeoNames files (its header lists them); `bin/drift-fleet.mjs` makes `crates/drift/fleet/` from Open-Meteo's public archive with a reader (GPL-2.0-only) that is installed outside the repository (the top of the script says how). Its database is `DRIFT_DATABASE_URL`, migrations in `migrations/drift`
- `crates/plume` is a pen pal site for groups that write letters in French, by invitation only (`spec/plume.md`). Its pages are plain modules with no build step in `crates/plume/assets`. What they say, emails and errors included, is in `assets/static/words/en.json` and `fr.json`, which the server reads too: a new key goes in both, and a new language is a file there plus a row in the table `languages`. The interests and levels (`profiles.rs`) and the reasons of a report (`safety.rs`) are listed in the page's modules too, and a test compares them. Nobody but the two partners may read a letter: no log, error, email, or command of `mono plume` may quote one, but for a letter that was reported. Its database is `PLUME_DATABASE_URL`, migrations in `migrations/plume`. Andika and Playwrite France Moderne are under the SIL OFL (`assets/static/fonts/OFL-*.txt`)
- `static/herring` is herring's page, plain modules with no build step. `static/herring/days.json` holds the daily means of the two gauges up to the day `bin/herring-days.mjs` was run (`node bin/herring-days.mjs [YYYY-MM-DD]`); after it the server keeps one row an hour in its own database (`HERRING_DATABASE_URL`, migrations in `migrations/herring`, served at `/herring/api/hours/{year}`), and a row is never changed once written. What a spring that has begun comes to must not change either: a new formula goes in `FORMULAS` in `static/herring/run.js` for later years, and `crates/herring/tests/springs.json` pins the springs that are over (`spec/herring.md`, HERRING-19)
- `static/threeway` is a copy of a page built and tested in its own repository; change it there, then run `bin/side-projects.sh`
- tidepool is at `https://tidepools.earth` in production (`TIDEPOOL_ORIGIN`, `with_tidepool` in `crates/mono/src/lib.rs`; `spec/side-projects.md`, SIDE-16) and at `/tidepool/` without that setting, so its pages and its manifest name everything relative to themselves
- `static/tidepool` is the source of tidepool's page, but for `tidepool.wasm`, which is built from `crates/tidepool-sim`: run `make tidepool-wasm` after a change to the simulation, or CI fails. What an earlier simulation comes to may never change: a change is a new simulation, with a checkpoint that it starts at (`crates/tidepool-sim/README.md`, `spec/tidepool-checkpoints.md`)
- `static/bells` is the source of the bells page (no build step, no server code): ES modules for the ringing, tested by `make test-bells` and `bin/bells-e2e.sh` (`crates/mono/tests/bells`). The spec is `spec/bells.md`. The page is served by `crates/mono` as `/bells/`
- `static/fireflies` is the source of the fireflies page (no build step, no server code): ES modules for the kinds, flights, evening, and answers, tested by `make test-fireflies` and `bin/fireflies-e2e.sh` (`crates/mono/tests/fireflies`). The spec is `spec/fireflies.md`; the numbers about a kind are only in `species.js`. The page is served by `crates/mono` as `/fireflies/`; it asks `/tidepool/api/inputs` for `Tonight`. Rosario (`rosario.woff2`, `rosario-italic.woff2`) is under the SIL OFL (`OFL.txt`)
- `static/places` is the documentation of the places API, served as `/places/` (no build step), tested by `make test-places` and `bin/places-e2e.sh` (`crates/mono/tests/places`; `spec/places.md`, PLACE-11). After a change to the API change it too: `test_the_documentation_is_true` in `places_api.rs` compares the two. `towns.bin`, the dots of its map, is written by `bin/places-dots.mjs`. Overpass (`overpass.woff2`, `overpass-mono.woff2`) is under the SIL OFL (`OFL.txt`)
- `crates/unplugged` (no dependencies, no database) is the engine and checker of `/unplugged/`; `static/unplugged` is its page, but for `unplugged.wasm`: run `make unplugged-wasm` after a change to the crate, or CI fails. `make test-unplugged` runs its Rust and wasm tests, `bin/unplugged-e2e.sh` its page in a browser (`crates/unplugged/e2e`; `spec/unplugged.md`)
- `crates/split-brain` (no dependencies, no database) is the engine and checker of `/split-brain/`; `static/split-brain` is its page, but for `split-brain.wasm`: run `make split-brain-wasm` after a change to the crate, or CI fails. `make test-split-brain` runs its Rust and wasm tests and the node tests of the page's sentences (`crates/split-brain/tests/words.test.mjs`), `bin/split-brain-e2e.sh` its page in a browser (`crates/split-brain/e2e`; `spec/split-brain.md`, SPLIT-14 to 21). `words.js` writes every sentence from the engine's records; a new level or record kind needs its sentence there and a test
- threeway's puzzles are in its database. Never commit one here whose day has not started: this repository is public, and a puzzle has its answer in it. They are written, checked, and added from threeway's own repository (`node refill.mjs`)
- What tidepool's animals go by is in its database, table `rules`, by place. Change it with a migration that adds a row (`spec/side-projects.md`, SIDE-5), never by updating one: everyone's pool is worked out from them again on each visit
- strata's page is the `@jaemk/strata` npm package, built in its own repository. `crates/strata/web/package.json` names the version, `make test-rust` installs it, and `bin/strata-page.sh TARBALL` tries an unpublished build
- Feature specs live in `spec/`; see `spec/README.md` for status
- Main binary is `mono` in `crates/mono`
- Calls to other services go through `common::trace::upstream`, named by host or by what they are to us and never by url, and the background work of a site with a database is begun with `common::trace::spawn`. That way the log says what was slow and whose it was (`spec/watch.md`, WATCH-11). It must not say what a visitor asked for
- What a visitor's page on outside needs from weather.gov is asked through `Visit::get` (`crates/mono/src/outside/pace.rs`), which limits it (`spec/outside.md`, OUT-11), and never with `Kept::get` alone

## Build & Check
```bash
# type-check a crate
cargo check -p spot

# build the release binary
cargo build --release --bin mono

# run tests
cargo test
```
- Do **not** use `sqlx::query!` / `sqlx::query_as!` macros; use the regular `sqlx::query()` / `sqlx::query_as::<_, T>()` functions with `.bind()` chains instead — this avoids needing `SQLX_OFFLINE` or `sqlx-data.json`

## After Every Change
Always run these three in order before considering a task complete:
```bash
make fmt
make lint
make test
```
`make test` needs no setup beyond docker and cargo: `bin/test-db.sh` uses a postgres
reachable without a password (as in CI) or starts a throwaway `postgres:18` container, and
`bin/test-js.sh` runs the client tests (`crates/{komino,tick,spot,paste,nod,detente}/web`) with node
from PATH or nvm, or in a `node:24` container. `make test-tidepool` tests tidepool's page with node from PATH, and
`make test-bells` the modules of the bells page, `make test-fireflies` those of the fireflies page, `make test-unplugged` the engine and the wasm of unplugged, `make test-split-brain` the same for split brain and its sentences,
`make test-herring` herring's model, fish, and seasons (`crates/herring/tests/*.test.mjs`),
`make test-drift` drift's steps, land, and maps (`crates/drift/tests/*.test.mjs`),
`make test-plume` the modules and the words of plume's pages (`crates/plume/tests/*.test.mjs`),
`make test-places` the modules and the map of the places API's page (`crates/mono/tests/places/*.test.mjs`), and
`make test-bin` the scripts in `bin/` that have tests and the watcher in `watch/`. The twelve can be run apart.

Rust tests run side by side. One that uses a database gets its URL from `common::test_utils::own_database`: a copy
made by `bin/test-db.sh` that no other test uses until it ends. It has what tests before left in it, so a
test empties the tables it needs first. `crates/mono`'s tests take turns instead (`set_workspace_root`), as they
change settings in the environment and use every site's database.

`bin/santa-css.sh` rebuilds the santa-run page's `page.css` from the Tailwind classes on the page;
run it after changing one.

`bin/detente-e2e.sh` drives detente's server and pages in a browser against a fake GitHub
(`crates/detente/web/e2e`), without a database. It needs a chromium (`CHROME` names one).
`bin/strata-e2e.sh` does the same for strata (`crates/strata/e2e`), with git answering for GitHub, and
`bin/threeway-e2e.sh` for threeway (`crates/threeway/e2e`), on a throwaway database.
`bin/plume-e2e.sh` has several members write to each other on plume (`crates/plume/e2e`), on a throwaway database
and with a stand-in for Resend. Screenshots are in `local/plume-e2e/`.
`bin/tidepool-e2e.sh` uses tidepool's page in a browser (`crates/tidepool/e2e`), with made up answers and no server.
`bin/bells-e2e.sh` does the same for the bells page (`crates/mono/tests/bells/page.cjs`), at a set time.
`bin/fireflies-e2e.sh` does the same for the fireflies page (`crates/mono/tests/fireflies/page.cjs`), with the world stepped by hand and a fixed seed, and writes screenshots to `local/shots/`.
`bin/places-e2e.sh` does the same for the page of the places API (`crates/mono/tests/places/page.cjs`), and writes screenshots to `local/places-e2e/`.
`bin/herring-e2e.sh` does the same for herring's page (`crates/herring/e2e`); it needs `CHROME` and runs with `TZ=UTC` as well.
`bin/outside-e2e.sh` runs `acceptance/outside.test.mjs` (the weather page) and `acceptance/flip.test.mjs` (the coin flip) against the real server, on a throwaway database and
with stand-ins for weather.gov and the radar (`bin/outside-e2e.mjs`); it needs `CHROME`. Those checks must not depend on the stand-ins' numbers, as `make acceptance` runs them against the live site.

## CI
`.github/workflows/ci.yml` runs on every PR and push to main: fmt and clippy, `cargo audit
--deny warnings` (ignores in `.cargo/audit.toml`), the `bin/test-db.sh` suite against
postgres plus a RustFS S3 store (so S3-backed tests run), in one job for nod and one for the other
crates but `tidepool-sim`, `unplugged`, and `split-brain`, which have no database and jobs of their own, the client tests
with coverage thresholds, `bin/detente-e2e.sh`, `bin/strata-e2e.sh`, `bin/threeway-e2e.sh`, `bin/outside-e2e.sh`, `bin/tidepool-e2e.sh`, the `bells` job (`make test-bells` and `bin/bells-e2e.sh`), the `fireflies` job (`make test-fireflies` and `bin/fireflies-e2e.sh`), the `places` job (`make test-places` and `bin/places-e2e.sh`), the `unplugged` job (`make test-unplugged`, and that its wasm is built from the source), `bin/unplugged-e2e.sh`, the `split-brain` job (`make test-split-brain`, and that its wasm is built from the source), `bin/split-brain-e2e.sh`, `make test-herring`, `bin/herring-e2e.sh`, `make test-plume`, `bin/plume-e2e.sh`, and a
Docker image build. `.github/workflows/threeway-stock.yml` runs once a day, and fails when fewer than
14 days of threeway's puzzles are left. `.github/workflows/watch-check.yml` does the same when
the watcher is gone.
Fly deploys every push to main (the app's GitHub integration), so merging a PR is the release.

`watch/` is another Fly app, `kom-watch`, which emails and starts a Claude session when a site or the
database is in trouble (`spec/watch.md`). `.github/workflows/watch-deploy.yml` deploys it when a merge
changes what runs there. A new site with a database goes in `SITES` in `watch/checks.mjs`, and one with its own host
in `PAGES`.

After a deploy, `make acceptance` (or the manual `acceptance` workflow) runs
`acceptance/live.test.mjs` against the live site: every mounted app, a paste round trip,
and a full komino round with sealed reveals and an observer. Writes are short-lived.
Creating a paste needs `PASTE_WRITE_TOKEN` in the `x-paste-token` header (reads don't), so
the paste round trip runs only with `ACCEPTANCE_PASTE_TOKEN` set (a repo secret of the same
name feeds the workflow).
`acceptance/santa-run.test.mjs` drives the santa-run page in a headless chrome or firefox
(puppeteer-core, installed by `npm ci` in `acceptance/`), with its routing services stubbed.
`acceptance/outside.test.mjs` does the same for the weather page's `Use my location`, search with
its list of places (a combobox, `static/outside/search.js`), hours, and radar; the manual workflow
doesn't run it.
Every feature or behavior change extends this suite as part of its test coverage, alongside the
unit, integration, and client tests.

## Docker
- `bin/stub_workspace.sh` generates stub source files from the workspace manifest for dependency-caching Docker builds
- When adding a new crate, add a `COPY crates/<name>/Cargo.toml` line to the Dockerfile builder stage

