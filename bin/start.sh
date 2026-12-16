#!/bin/bash

set -ex

# run migrations for each necessary project
pushd migrations/spot
migrant setup
migrant list
migrant apply
popd

pushd migrations/paste
migrant setup
migrant list
migrant apply
popd

# mapour migrations only run once the site is enabled and its db exists
if [ "${MAPOUR_ENABLED:-false}" = "true" ]; then
    pushd migrations/mapour
    migrant setup
    migrant list
    migrant apply
    popd
fi

# komino migrations only run once the site is enabled and its db exists
if [ "${KOMINO_ENABLED:-false}" = "true" ]; then
    pushd migrations/komino
    migrant setup
    migrant list
    migrant apply
    popd
fi

# nod migrations only run once the site is enabled and its db exists
if [ "${NOD_ENABLED:-false}" = "true" ]; then
    pushd migrations/nod
    migrant setup
    migrant list
    migrant apply
    popd
fi

exec "$@"
