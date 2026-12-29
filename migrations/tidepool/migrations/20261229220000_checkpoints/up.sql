-- Where each pool goes on from, and by which simulation (CHK-13). What happened is worked out from
-- these rows again and again, so they are added, never changed. The server fills in missing states,
-- and adds a row for each new moon.
CREATE TABLE checkpoints (
    place text NOT NULL REFERENCES places (key),
    -- the end of this minute is the state, and the next one is the first that `simulation` works out
    starts timestamptz NOT NULL CHECK (starts = date_trunc('minute', starts, 'UTC')),
    created timestamptz NOT NULL DEFAULT now(),
    -- a row of `LOGIC` in tidepool-sim's src/simulation.rs
    simulation int NOT NULL CHECK (simulation > 0),
    -- the version of the page's simulation that can follow it, `VERSION` in the same file
    needs int NOT NULL CHECK (needs > 0),
    -- carried: the pool goes on from what it was
    -- given: it goes on from `state`
    -- fresh: a new pool on the same rocks
    how text NOT NULL CHECK (how IN ('carried', 'given', 'fresh')),
    state bytea,
    note text NOT NULL DEFAULT '',
    PRIMARY KEY (place, starts),
    CHECK (how <> 'given' OR state IS NOT NULL),
    CHECK (how <> 'fresh' OR state IS NULL),
    -- a page has to hear of it in time, but for a state that it would come to by itself
    CHECK (starts > created + interval '2 hours' OR (how = 'carried' AND state IS NOT NULL))
);

-- From here on the pools go on over the new moon.
INSERT INTO checkpoints (place, starts, simulation, needs, how, note)
SELECT key, date_trunc('minute', now(), 'UTC') + interval '3 hours', 2, 5, 'carried', 'pools go on for good'
FROM places;
