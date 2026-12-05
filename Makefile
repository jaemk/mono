# Load .env into the make environment and export to all recipe shells.
# The leading - means make won't error if .env doesn't exist.
-include .env
export

.PHONY: fmt test test-rust test-js acceptance lint run push \
	db-setup db-setup-spot db-setup-spot-create db-setup-paste db-setup-paste-create \
	db-setup-mapour db-setup-mapour-create db-setup-komino db-setup-komino-create \
	db-setup-tick db-setup-tick-create \
	db-migrate db-migrate-spot db-migrate-paste db-migrate-mapour db-migrate-komino \
	db-migrate-tick \
	migrant db-shell f

fmt:
	cargo fmt --all

# Everything, with no manual setup: test-db.sh brings its own postgres when
# none is reachable, and test-js.sh finds node or runs it in docker.
test: test-rust test-js

test-rust:
	./bin/test-db.sh

# komino and tick client tests (jsdom) with CI's coverage thresholds
test-js:
	./bin/test-js.sh

# post-deploy checks against the live site (node 22+ on PATH); see
# acceptance/live.test.mjs for ACCEPTANCE_BASE and ACCEPTANCE_HOSTS
acceptance: ACCEPTANCE_VERSION ?= $(shell git rev-parse --short=7 HEAD)
acceptance:
	ACCEPTANCE_VERSION=$(ACCEPTANCE_VERSION) node --test acceptance/live.test.mjs

lint:
	cargo clippy --workspace --tests -- -D warnings

f: fmt lint

run:
	./bin/docker.sh run

# Ensure the migrant CLI is installed
migrant:
	@which migrant > /dev/null 2>&1 || cargo install migrant --features postgres

db-migrate-spot: migrant
	cd migrations/spot && \
		migrant setup && \
		(migrant apply -a || echo "ok")

db-setup-spot-create:
	DB_NAME=spot DB_USER=spot DB_PASS=spot DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-spot: db-setup-spot-create db-migrate-spot

db-migrate-paste: migrant
	cd migrations/paste && \
		migrant setup && \
		(migrant apply -a || echo "ok")

db-setup-paste-create:
	DB_NAME=paste DB_USER=paste DB_PASS=paste DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-paste: db-setup-paste-create db-migrate-paste

db-migrate-mapour: migrant
	cd migrations/mapour && \
		migrant setup && \
		(migrant apply -a || echo "ok")

db-setup-mapour-create:
	DB_NAME=mapour DB_USER=mapour DB_PASS=mapour DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-mapour: db-setup-mapour-create db-migrate-mapour

db-migrate-komino: migrant
	cd migrations/komino && \
		migrant setup && \
		(migrant apply -a || echo "ok")

db-setup-komino-create:
	DB_NAME=komino DB_USER=komino DB_PASS=komino DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-komino: db-setup-komino-create db-migrate-komino

db-migrate-tick: migrant
	cd migrations/tick && \
		migrant setup && \
		(migrant apply -a || echo "ok")

db-setup-tick-create:
	DB_NAME=tick DB_USER=tick DB_PASS=tick DB_HOST=localhost DB_PORT=5432 ./bin/setup-dev-db.sh

db-setup-tick: db-setup-tick-create db-migrate-tick

db-setup: db-setup-spot db-setup-paste db-setup-mapour db-setup-komino db-setup-tick
db-migrate: db-migrate-spot db-migrate-paste db-migrate-mapour db-migrate-komino db-migrate-tick

db-shell:
	LOG_LEVEL=info fly pg connect -a kom-db
