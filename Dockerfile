# strata's page
FROM node:24-trixie-slim AS strata-page
WORKDIR /web
COPY crates/strata/web/package.json crates/strata/web/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM rust:1.101.0-trixie AS builder

RUN apt-get update && apt-get install --yes ca-certificates curl pkg-config libssl-dev libpq-dev

WORKDIR /app

COPY bin/install-migrant.sh bin/install-migrant.sh
RUN bin/install-migrant.sh

# Copy manifests, lock file, and the stubbing script to cache dependency compilation
COPY bin/stub_workspace.sh bin/stub_workspace.sh
# Copy each crate's Cargo.toml – add a line here when a new crate is introduced
COPY ./Cargo.toml ./Cargo.toml
# the lock file too, or the cached build resolves different versions and is wasted
COPY ./Cargo.lock ./Cargo.lock
COPY crates/common/Cargo.toml crates/common/Cargo.toml
COPY crates/spot/Cargo.toml crates/spot/Cargo.toml
COPY crates/mono/Cargo.toml crates/mono/Cargo.toml
COPY crates/paste/Cargo.toml crates/paste/Cargo.toml
COPY crates/mapour/Cargo.toml crates/mapour/Cargo.toml
COPY crates/komino/Cargo.toml crates/komino/Cargo.toml
COPY crates/tick/Cargo.toml crates/tick/Cargo.toml
COPY crates/santa-run/Cargo.toml crates/santa-run/Cargo.toml
COPY crates/nod/Cargo.toml crates/nod/Cargo.toml
COPY crates/detente/Cargo.toml crates/detente/Cargo.toml
COPY crates/strata/Cargo.toml crates/strata/Cargo.toml
COPY crates/threeway/Cargo.toml crates/threeway/Cargo.toml
COPY crates/tidepool/Cargo.toml crates/tidepool/Cargo.toml
COPY crates/tidepool-sim/Cargo.toml crates/tidepool-sim/Cargo.toml
COPY crates/unplugged/Cargo.toml crates/unplugged/Cargo.toml
COPY crates/herring/Cargo.toml crates/herring/Cargo.toml
COPY crates/places/Cargo.toml crates/places/Cargo.toml
COPY crates/split-brain/Cargo.toml crates/split-brain/Cargo.toml
COPY crates/drift/Cargo.toml crates/drift/Cargo.toml
COPY crates/plume/Cargo.toml crates/plume/Cargo.toml

# Generate stub source files for every workspace member so cargo can
# compile and cache all third-party dependencies without the real source.
RUN chmod +x bin/stub_workspace.sh && bin/stub_workspace.sh .

RUN cargo build --release --bin mono

# Now copy the real source code and build. It can be older than the stub build,
# and cargo compares file times, so make it newer or the stubs are kept.
COPY . .
RUN find crates -name '*.rs' -exec touch {} + && cargo build --release --bin mono

# A stub exits at once without an error, so fail here if this is still one
RUN grep -q "listening on" target/release/mono

# the first 7 characters, without a newline
RUN git rev-parse HEAD | head -c 7 > commit_hash.txt

# Final stage
FROM debian:trixie-slim
RUN apt-get update && apt-get install --yes ca-certificates curl libssl3t64 libpq5 && rm -rf /var/lib/apt/lists/*

COPY --from=builder /usr/local/cargo/bin/migrant /usr/bin/migrant

WORKDIR /app
COPY --from=builder /app/target/release/mono ./mono
COPY --from=builder /app/static ./static
COPY --from=builder /app/templates ./templates
COPY --from=builder /app/crates/spot/assets ./crates/spot/assets
COPY --from=builder /app/crates/paste/assets ./crates/paste/assets
COPY --from=builder /app/crates/paste/templates ./crates/paste/templates
COPY --from=builder /app/crates/mapour/assets ./crates/mapour/assets
COPY --from=builder /app/crates/komino/assets ./crates/komino/assets
COPY --from=builder /app/crates/tick/assets ./crates/tick/assets
COPY --from=builder /app/crates/santa-run/assets ./crates/santa-run/assets
COPY --from=builder /app/crates/nod/assets ./crates/nod/assets
COPY --from=builder /app/crates/drift/fleet ./crates/drift/fleet
COPY --from=builder /app/crates/plume/assets ./crates/plume/assets
COPY --from=builder /app/crates/strata/assets ./crates/strata/assets
COPY --from=strata-page /web/node_modules/@jaemk/strata/web ./crates/strata/web/node_modules/@jaemk/strata/web
COPY --from=builder /app/commit_hash.txt ./commit_hash.txt
COPY --from=builder /app/migrations ./migrations
COPY --from=builder /app/bin ./bin

# mono applies the sites' migrations before it opens them
ENV MIGRATE=true
CMD ["./mono"]
