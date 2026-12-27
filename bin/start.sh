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

# threeway migrations only run once the site is enabled and its db exists. The other
# sites start without it.
if [ "${THREEWAY_ENABLED:-false}" = "true" ]; then
    (builtin cd migrations/threeway && migrant setup && migrant list && migrant apply) \
        || echo "threeway migrations failed"
fi

# the same for the tide pool's readings
if [ "${TIDEPOOL_ENABLED:-false}" = "true" ]; then
    (builtin cd migrations/tidepool && migrant setup && migrant list && migrant apply) \
        || echo "tidepool migrations failed"
fi

exec "$@"
