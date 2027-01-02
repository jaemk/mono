# Load .env into the make environment and export to all recipe shells.
# The leading - means make won't error if .env doesn't exist.
-include .env
export

.PHONY: fmt test test-rust test-js test-tidepool test-bells test-fireflies test-unplugged test-split-brain test-herring test-drift test-plume test-places test-bin tidepool-wasm unplugged-wasm split-brain-wasm acceptance lint run push \
	db-setup db-setup-spot db-setup-spot-create db-setup-paste db-setup-paste-create \
	db-setup-mapour db-setup-mapour-create db-setup-komino db-setup-komino-create \
	db-setup-nod db-setup-nod-create db-setup-threeway db-setup-threeway-create \
	db-setup-tidepool db-setup-tidepool-create db-setup-herring db-setup-herring-create \
	db-setup-drift db-setup-drift-create db-migrate-drift \
	db-setup-plume db-setup-plume-create db-migrate-plume \
	db-migrate db-migrate-spot db-migrate-paste db-migrate-mapour db-migrate-komino \
	db-migrate-nod db-migrate-threeway db-migrate-tidepool db-migrate-herring \
	migrant db-shell f

fmt:
	cargo fmt --all

# Everything, with no manual setup: test-db.sh brings its own postgres when
# none is reachable, and test-js.sh finds node or runs it in docker.
test: test-rust test-js test-tidepool test-bells test-fireflies test-unplugged test-split-brain test-herring test-drift test-plume test-places test-bin

# TESTS is a part of them: make test-rust TESTS="cargo test -p nod"
test-rust: crates/strata/web/node_modules/.package-lock.json
	./bin/test-db.sh $(TESTS)

# strata's page, from npm
crates/strata/web/node_modules/.package-lock.json: crates/strata/web/package-lock.json
	./bin/strata-page.sh

# komino, tick, and nod client tests (jsdom) with CI's coverage thresholds
test-js:
	./bin/test-js.sh

# tidepool's page, and that its wasm does the same as the native build. Needs node on PATH.
test-tidepool:
	cargo build -p tidepool-sim
	node --test 'crates/tidepool-sim/tests/*.test.mjs'

# The modules of the bells page: notation, rows, the touch, the sound, New Year's Eve. Needs node
# on PATH. The page itself is in bin/bells-e2e.sh.
test-bells:
	node --test 'crates/mono/tests/bells/*.test.mjs'

# The modules of the fireflies page: the kinds, the flights, the evening, the answers, the words.
# Needs node on PATH. The page itself is in bin/fireflies-e2e.sh.
test-fireflies:
	node --test 'crates/mono/tests/fireflies/*.test.mjs'

# The modules of the page of the places API, and that its map has the places of now. Needs node on
# PATH. The page itself is in bin/places-e2e.sh.
test-places:
	node --test 'crates/mono/tests/places/*.test.mjs'

# herring's page: the model, the fish, the seasons. Needs node on PATH.
test-herring:
	node --test 'crates/herring/tests/*.test.mjs'

# drift's steps, maps, and land, against what the server takes from the same files. Needs node on PATH.
test-drift:
	node --test 'crates/drift/tests/*.test.mjs'

# The modules of plume's pages, and that its words are all there in both languages. Needs node on
# PATH. The pages themselves are in bin/plume-e2e.sh.
test-plume:
	node --test 'crates/plume/tests/*.test.mjs'

# The scripts in bin/ that have tests, and the watcher. Needs node on PATH.
test-bin:
	node --test 'bin/*.test.mjs' 'watch/*.test.mjs'

# Build the simulation for tidepool's page. CI builds it again and compares, so the compiler is a
# fixed one: rustup toolchain install $(TIDEPOOL_RUST) -t wasm32-unknown-unknown
# Panics name source files. The prefixes keep where they are on this machine out of it, until
# cargo's trim-paths is stable. Those of the standard library depend on whether rust-src is
# installed, so the last one makes them what they are without it.
TIDEPOOL_RUST := 1.101.0
tidepool-wasm: TIDEPOOL_SYSROOT := $(shell RUSTUP_TOOLCHAIN=$(TIDEPOOL_RUST) rustc --print sysroot 2>/dev/null)
tidepool-wasm: TIDEPOOL_COMMIT := $(shell RUSTUP_TOOLCHAIN=$(TIDEPOOL_RUST) rustc -vV 2>/dev/null | awk '/^commit-hash/ { print $$2 }')
tidepool-wasm: export RUSTUP_TOOLCHAIN := $(TIDEPOOL_RUST)
tidepool-wasm: export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS := \
	--remap-path-prefix=$(or $(CARGO_HOME),$(HOME)/.cargo)=/cargo \
	--remap-path-prefix=$(TIDEPOOL_SYSROOT)=/rust \
	--remap-path-prefix=$(TIDEPOOL_SYSROOT)/lib/rustlib/src/rust=/rustc/$(TIDEPOOL_COMMIT) \
	--remap-path-prefix=$(CURDIR)=/mono
tidepool-wasm:
	cargo rustc -p tidepool-sim --profile wasm --lib --crate-type cdylib \
		--target wasm32-unknown-unknown --locked
	install -m 644 target/wasm32-unknown-unknown/wasm/tidepool_sim.wasm static/tidepool/tidepool.wasm

# unplugged's page, and that its wasm does the same as the native build. Needs node on PATH.
test-unplugged:
	cargo test -p unplugged
	cargo build -p unplugged
	node --test 'crates/unplugged/tests/*.test.mjs'

# Build the engine for unplugged's page, with the same compiler and prefixes as tidepool's.
unplugged-wasm: UNPLUGGED_SYSROOT := $(shell RUSTUP_TOOLCHAIN=$(TIDEPOOL_RUST) rustc --print sysroot 2>/dev/null)
unplugged-wasm: UNPLUGGED_COMMIT := $(shell RUSTUP_TOOLCHAIN=$(TIDEPOOL_RUST) rustc -vV 2>/dev/null | awk '/^commit-hash/ { print $$2 }')
unplugged-wasm: export RUSTUP_TOOLCHAIN := $(TIDEPOOL_RUST)
unplugged-wasm: export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS := \
	--remap-path-prefix=$(or $(CARGO_HOME),$(HOME)/.cargo)=/cargo \
	--remap-path-prefix=$(UNPLUGGED_SYSROOT)=/rust \
	--remap-path-prefix=$(UNPLUGGED_SYSROOT)/lib/rustlib/src/rust=/rustc/$(UNPLUGGED_COMMIT) \
	--remap-path-prefix=$(CURDIR)=/mono
unplugged-wasm:
	cargo rustc -p unplugged --profile wasm --lib --crate-type cdylib \
		--target wasm32-unknown-unknown --locked
	install -m 644 target/wasm32-unknown-unknown/wasm/unplugged.wasm static/unplugged/unplugged.wasm

# split-brain's engine and checker, and that its wasm does the same as the native build. Needs node on PATH.
test-split-brain:
	cargo test -p split-brain
	cargo build -p split-brain
	node --test 'crates/split-brain/tests/*.test.mjs'

# Build the engine for split-brain's page, the same way as unplugged's.
split-brain-wasm: SPLIT_BRAIN_SYSROOT := $(shell RUSTUP_TOOLCHAIN=$(TIDEPOOL_RUST) rustc --print sysroot 2>/dev/null)
split-brain-wasm: SPLIT_BRAIN_COMMIT := $(shell RUSTUP_TOOLCHAIN=$(TIDEPOOL_RUST) rustc -vV 2>/dev/null | awk '/^commit-hash/ { print $$2 }')
split-brain-wasm: export RUSTUP_TOOLCHAIN := $(TIDEPOOL_RUST)
split-brain-wasm: export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS := \
	--remap-path-prefix=$(or $(CARGO_HOME),$(HOME)/.cargo)=/cargo \
	--remap-path-prefix=$(SPLIT_BRAIN_SYSROOT)=/rust \
	--remap-path-prefix=$(SPLIT_BRAIN_SYSROOT)/lib/rustlib/src/rust=/rustc/$(SPLIT_BRAIN_COMMIT) \
	--remap-path-prefix=$(CURDIR)=/mono
split-brain-wasm:
	cargo rustc -p split-brain --profile wasm --lib --crate-type cdylib \
		--target wasm32-unknown-unknown --locked
	mkdir -p static/split-brain
	install -m 644 target/wasm32-unknown-unknown/wasm/split_brain.wasm static/split-brain/split-brain.wasm

# post-deploy checks against the live site (node 22+ on PATH, and chrome or
# firefox for the browser checks); see acceptance/live.test.mjs for
# ACCEPTANCE_BASE and ACCEPTANCE_HOSTS, acceptance/browser.mjs for
# ACCEPTANCE_BROWSER
acceptance: ACCEPTANCE_VERSION ?= $(shell git rev-parse --short=7 HEAD)
acceptance:
	npm ci --prefix acceptance --no-audit --no-fund --loglevel=error
	ACCEPTANCE_VERSION=$(ACCEPTANCE_VERSION) node --test acceptance/live.test.mjs acceptance/santa-run.test.mjs \
		acceptance/outside.test.mjs acceptance/flip.test.mjs

lint:
	cargo clippy --workspace --tests -- -D warnings

f: fmt lint

run:
	./bin/docker.sh run

# Ensure the migrant CLI is installed
migrant:
	@which migrant > /dev/null 2>&1 || ./bin/install-migrant.sh

db-migrate-spot: migrant
	cd migrations/spot && \
		migrant setup && \
		migrant apply

db-setup-spot-create:
	DB_NAME=spot DB_USER=spot DB_PASS=spot DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-spot: db-setup-spot-create db-migrate-spot

db-migrate-paste: migrant
	cd migrations/paste && \
		migrant setup && \
		migrant apply

db-setup-paste-create:
	DB_NAME=paste DB_USER=paste DB_PASS=paste DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-paste: db-setup-paste-create db-migrate-paste

db-migrate-mapour: migrant
	cd migrations/mapour && \
		migrant setup && \
		migrant apply

db-setup-mapour-create:
	DB_NAME=mapour DB_USER=mapour DB_PASS=mapour DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-mapour: db-setup-mapour-create db-migrate-mapour

db-migrate-komino: migrant
	cd migrations/komino && \
		migrant setup && \
		migrant apply

db-setup-komino-create:
	DB_NAME=komino DB_USER=komino DB_PASS=komino DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-komino: db-setup-komino-create db-migrate-komino

db-migrate-nod: migrant
	cd migrations/nod && \
		migrant setup && \
		migrant apply

db-setup-nod-create:
	DB_NAME=nod DB_USER=nod DB_PASS=nod DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-nod: db-setup-nod-create db-migrate-nod

db-migrate-threeway: migrant
	cd migrations/threeway && \
		migrant setup && \
		migrant apply

db-setup-threeway-create:
	DB_NAME=threeway DB_USER=threeway DB_PASS=threeway DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-threeway: db-setup-threeway-create db-migrate-threeway

db-migrate-tidepool: migrant
	cd migrations/tidepool && \
		migrant setup && \
		migrant apply

db-setup-tidepool-create:
	DB_NAME=tidepool DB_USER=tidepool DB_PASS=tidepool DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-tidepool: db-setup-tidepool-create db-migrate-tidepool

db-migrate-herring: migrant
	cd migrations/herring && \
		migrant setup && \
		migrant apply

db-setup-herring-create:
	DB_NAME=herring DB_USER=herring DB_PASS=herring DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-herring: db-setup-herring-create db-migrate-herring

db-migrate-drift: migrant
	cd migrations/drift && \
		migrant setup && \
		migrant apply

db-setup-drift-create:
	DB_NAME=drift DB_USER=drift DB_PASS=drift DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-drift: db-setup-drift-create db-migrate-drift

db-migrate-plume: migrant
	cd migrations/plume && \
		migrant setup && \
		migrant apply

db-setup-plume-create:
	DB_NAME=plume DB_USER=plume DB_PASS=plume DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-plume: db-setup-plume-create db-migrate-plume

db-setup: db-setup-spot db-setup-paste db-setup-mapour db-setup-komino db-setup-nod db-setup-threeway \
	db-setup-tidepool db-setup-herring db-setup-drift db-setup-plume
db-migrate: db-migrate-spot db-migrate-paste db-migrate-mapour db-migrate-komino db-migrate-nod \
	db-migrate-threeway db-migrate-tidepool db-migrate-herring db-migrate-drift db-migrate-plume

db-shell:
	fly mpg connect kyzl60x3ekl0pj9g
