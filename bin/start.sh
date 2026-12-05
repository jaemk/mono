#!/bin/bash

set -ex

# run migrations for each necessary project
pushd migrations/spot
migrant setup
migrant list
migrant apply -a || true
popd

pushd migrations/paste
migrant setup
migrant list
migrant apply -a || true
popd

# mapour migrations only run once the site is enabled and its db exists
if [ "${MAPOUR_ENABLED:-false}" = "true" ]; then
    pushd migrations/mapour
    migrant setup
    migrant list
    migrant apply -a || true
    popd
fi

# komino migrations only run once the site is enabled and its db exists
if [ "${KOMINO_ENABLED:-false}" = "true" ]; then
    pushd migrations/komino
    migrant setup
    migrant list
    migrant apply -a || true
    popd
fi

# tick migrations only run once its accounts are on and its db exists
if [ "${TICK_ACCOUNTS_ENABLED:-false}" = "true" ]; then
    pushd migrations/tick
    migrant setup
    migrant list
    migrant apply -a || true
    popd
fi

exec "$@"
