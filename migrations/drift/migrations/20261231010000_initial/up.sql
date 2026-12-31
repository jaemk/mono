-- The bottles of /drift/ and the water that moves them (spec/drift.md). Hours are whole hours since
-- 1970, days whole days since 1970, positions whole 1e-6 degrees, currents whole mm/s, waves whole
-- cm. -32768 in an array of currents or waves is an hour without a value.

CREATE SEQUENCE bottle_ids START 1001;

CREATE TABLE bottles (
    -- the fleet has 1 to 100; those that visitors drop come after
    id integer PRIMARY KEY DEFAULT nextval('bottle_ids'),
    name text NOT NULL,
    glass text NOT NULL CHECK (glass IN ('green', 'amber', 'blue', 'clear')),
    dropped_at timestamptz NOT NULL,
    dropped_lat integer NOT NULL,
    dropped_lon integer NOT NULL,
    state text NOT NULL DEFAULT 'sea' CHECK (state IN ('sea', 'ashore', 'stuck')),
    -- when and where the trip ended, and in words where that is
    ended_at timestamptz,
    end_place text,
    -- the last full hour that the bottle was moved to, and where it was then (or, for a bottle that
    -- ended, the last place in the water)
    hour bigint NOT NULL,
    lat integer NOT NULL,
    lon integer NOT NULL,
    meters bigint NOT NULL DEFAULT 0,
    -- the highest wave it met, in cm
    crest integer,
    -- hours in a row without a current
    calm integer NOT NULL DEFAULT 0,
    fleet boolean NOT NULL DEFAULT false,
    CHECK ((state = 'sea') = (ended_at IS NULL))
);

CREATE INDEX bottles_at_sea ON bottles (id) WHERE state = 'sea';

-- The hours of a bottle, a row for each UTC day. An hour is added to the end of the arrays and none
-- is ever changed; after three months a row is thinned to 00, 06, 12, and 18 and written once.
CREATE TABLE days (
    bottle integer NOT NULL REFERENCES bottles (id) ON DELETE CASCADE,
    day integer NOT NULL,
    -- the hour of the first entry, and the hours between entries
    first_hour bigint NOT NULL,
    spacing smallint NOT NULL DEFAULT 1 CHECK (spacing IN (1, 6)),
    -- the formula of bin/drift-steps.mjs and crates/drift/src/steps.rs that gave them
    formula smallint NOT NULL,
    lat integer[] NOT NULL,
    lon integer[] NOT NULL,
    -- the current at the place, east and north
    u smallint[] NOT NULL,
    v smallint[] NOT NULL,
    wave smallint[] NOT NULL,
    PRIMARY KEY (bottle, day),
    CHECK (cardinality(lat) >= 1
        AND cardinality(lat) = cardinality(lon)
        AND cardinality(lat) = cardinality(u)
        AND cardinality(lat) = cardinality(v)
        AND cardinality(lat) = cardinality(wave)),
    CHECK (first_hour / 24 = day AND first_hour % spacing = 0),
    CHECK ((first_hour + (cardinality(lat) - 1) * spacing) / 24 = day)
);

CREATE FUNCTION days_only_grow() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    n integer := cardinality(OLD.lat);
    thin_first bigint := ((OLD.first_hour + 5) / 6) * 6;
BEGIN
    IF NEW.bottle <> OLD.bottle OR NEW.day <> OLD.day OR NEW.formula <> OLD.formula THEN
        RAISE EXCEPTION 'the hours of a bottle are never changed' USING ERRCODE = 'check_violation';
    END IF;
    -- hours added to the end
    IF NEW.spacing = OLD.spacing AND NEW.first_hour = OLD.first_hour
        AND NEW.lat[1:n] = OLD.lat AND NEW.lon[1:n] = OLD.lon AND NEW.u[1:n] = OLD.u
        AND NEW.v[1:n] = OLD.v AND NEW.wave[1:n] = OLD.wave THEN
        RETURN NEW;
    END IF;
    -- thinned to every sixth hour
    IF OLD.spacing = 1 AND NEW.spacing = 6 AND NEW.first_hour = thin_first
        AND NEW.lat = ARRAY(SELECT OLD.lat[i] FROM generate_series(1, n) i
            WHERE (OLD.first_hour + i - 1) % 6 = 0 ORDER BY i)
        AND NEW.lon = ARRAY(SELECT OLD.lon[i] FROM generate_series(1, n) i
            WHERE (OLD.first_hour + i - 1) % 6 = 0 ORDER BY i)
        AND NEW.u = ARRAY(SELECT OLD.u[i] FROM generate_series(1, n) i
            WHERE (OLD.first_hour + i - 1) % 6 = 0 ORDER BY i)
        AND NEW.v = ARRAY(SELECT OLD.v[i] FROM generate_series(1, n) i
            WHERE (OLD.first_hour + i - 1) % 6 = 0 ORDER BY i)
        AND NEW.wave = ARRAY(SELECT OLD.wave[i] FROM generate_series(1, n) i
            WHERE (OLD.first_hour + i - 1) % 6 = 0 ORDER BY i) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'the hours of a bottle are never changed' USING ERRCODE = 'check_violation';
END
$$;

CREATE TRIGGER days_only_grow BEFORE UPDATE ON days
    FOR EACH ROW EXECUTE FUNCTION days_only_grow();

-- Where a bottle is expected to be in the next 7 days, replaced each time it is worked out.
CREATE TABLE forecasts (
    bottle integer PRIMARY KEY REFERENCES bottles (id) ON DELETE CASCADE,
    made_at timestamptz NOT NULL,
    first_hour bigint NOT NULL,
    formula smallint NOT NULL,
    -- the forecast runs into land at its end
    ashore boolean NOT NULL DEFAULT false,
    lat integer[] NOT NULL,
    lon integer[] NOT NULL,
    CHECK (cardinality(lat) = cardinality(lon))
);

-- What Open-Meteo gave for a cell of the grid of 1/12 degree: row from 80 S, column from 180 W.
-- Kept for a day, and deleted after two.
CREATE TABLE cells (
    row integer NOT NULL,
    col integer NOT NULL,
    fetched_at timestamptz NOT NULL,
    first_hour bigint NOT NULL,
    u smallint[] NOT NULL,
    v smallint[] NOT NULL,
    wave smallint[] NOT NULL,
    PRIMARY KEY (row, col),
    CHECK (cardinality(u) = cardinality(v) AND cardinality(u) = cardinality(wave))
);

-- The calls to Open-Meteo, a row for each minute, counted before they are sent. `forecasts` counts
-- those for forecasts and previews. Rows older than 32 days go.
CREATE TABLE calls (
    minute timestamptz PRIMARY KEY CHECK (minute = date_trunc('minute', minute, 'UTC')),
    steps integer NOT NULL DEFAULT 0,
    forecasts integer NOT NULL DEFAULT 0
);

-- Until when nothing is asked of Open-Meteo, and how long the next pause is.
CREATE TABLE pause (
    only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
    until timestamptz NOT NULL DEFAULT 'epoch',
    next_secs integer NOT NULL DEFAULT 600
);
INSERT INTO pause DEFAULT VALUES;

-- What a visitor has done lately, by a salted hash of the address. Deleted after a day.
CREATE TABLE salt (
    only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
    value text NOT NULL DEFAULT gen_random_uuid()::text
);
INSERT INTO salt DEFAULT VALUES;

CREATE TABLE drops (
    visitor bytea NOT NULL,
    kind text NOT NULL CHECK (kind IN ('drop', 'preview')),
    at timestamptz NOT NULL
);
CREATE INDEX drops_by_visitor ON drops (visitor, kind, at);

-- The surface currents of NOAA CoastWatch for a day, 2 bytes for each cell of 1 degree: east and
-- north in steps of 0.02 m/s, -128 where there is none.
CREATE TABLE flow (
    day integer PRIMARY KEY,
    fetched_at timestamptz NOT NULL,
    data bytea NOT NULL
);
