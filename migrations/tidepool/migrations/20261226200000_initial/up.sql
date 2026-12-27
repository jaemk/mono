-- What was measured near Quonochontaug Pond, a row for each hour (SIDE-3). A row is written before
-- its hour starts and never changes: everyone's pool is worked out from it. What could not be
-- measured is null, and an hour can be missing altogether.
CREATE TABLE readings (
    -- from when the row counts, for an hour or until the next one
    starts timestamptz PRIMARY KEY,
    taken timestamptz NOT NULL DEFAULT now(),
    -- the version of the page's simulation that can follow it, `VERSION` in tidepool's src/rules.rs
    needs int NOT NULL CHECK (needs > 0),

    -- Westerly airport
    weather_at timestamptz,
    sky text,
    air int,            -- 0.1 C
    wind int,           -- 0.1 km/h
    gust int,           -- 0.1 km/h
    wind_from int,      -- degrees
    cloud int,          -- percent
    humidity int,       -- percent
    pressure int,       -- 0.1 hPa, at sea level

    -- the tide gauge at Montauk
    water_at timestamptz,
    water int,          -- 0.1 C
    sea_at timestamptz,
    sea int,            -- mm above mean lower low water
    predicted int,      -- mm, the tide without weather
    CHECK ((sea IS NULL) = (predicted IS NULL))
);

-- The rules for the animals (SIDE-5): how large they get, how many there is room for, how often they
-- come and eat, and what the cold does to them. A set counts from its time on, until the next one.
-- What has happened by then stays as it was, so a set can't begin in the past, or so soon that a
-- page would not have heard of it. Sets are added, never changed.
CREATE TABLE rules (
    starts timestamptz PRIMARY KEY CHECK (starts = date_trunc('hour', starts, 'UTC')),
    created timestamptz NOT NULL DEFAULT now(),
    -- as in readings
    needs int NOT NULL CHECK (needs > 0),
    -- what `tidepool rules` prints, without `needs`
    rules jsonb NOT NULL CHECK (rules ?& ARRAY['general', 'kinds']),
    note text NOT NULL DEFAULT '',
    CHECK (starts > created + interval '1 hour')
);

-- The ones that are built into the page.
INSERT INTO rules (starts, needs, note, rules)
VALUES (date_trunc('hour', now(), 'UTC') + interval '2 hours', 1, 'the first ones', '{
  "general": {"cold": 11, "courting": 12, "storm": 45},
  "kinds": {
    "weed": {"small": 70, "large": 130, "start": 12, "room": 12, "come": 0, "eats": 0, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "barnacle": {"small": 7, "large": 15, "start": 46, "room": 60, "come": 0.008, "eats": 0, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "mussel": {"small": 24, "large": 52, "start": 28, "room": 34, "come": 0.012, "eats": 0, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "anemone": {"small": 32, "large": 62, "start": 3, "room": 4, "come": 0.0004, "eats": 12, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "periwinkle": {"small": 12, "large": 24, "start": 9, "room": 18, "come": 0.006, "eats": 10, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "urchin": {"small": 34, "large": 58, "start": 2, "room": 3, "come": 0.0015, "eats": 12, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "whelk": {"small": 20, "large": 32, "start": 2, "room": 4, "come": 0.003, "eats": 5, "stays": 16, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "star": {"small": 75, "large": 125, "start": 1, "room": 2, "come": 0.002, "eats": 6, "stays": 16, "speed": 1, "numb": 2, "lively": 10, "hardy": 0.3},
    "crab": {"small": 34, "large": 58, "start": 1, "room": 3, "come": 0.003, "eats": 3.5, "stays": 12, "speed": 1, "numb": 2, "lively": 10, "hardy": 0.3},
    "hermit": {"small": 9.5, "large": 17, "start": 3, "room": 6, "come": 0.005, "eats": 0, "stays": 2.5, "speed": 1, "numb": 2, "lively": 10, "hardy": 0.3},
    "shrimp": {"small": 18, "large": 32, "start": 5, "room": 11, "come": 0.03, "eats": 0, "stays": 0, "speed": 1, "numb": 3, "lively": 10, "hardy": 0.15},
    "fish": {"small": 48, "large": 88, "start": 1, "room": 3, "come": 0.004, "eats": 3, "stays": 5, "speed": 1, "numb": 3, "lively": 10, "hardy": 0.15},
    "slug": {"small": 38, "large": 60, "start": 0, "room": 0, "come": 8e-05, "eats": 8, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "shell": {"small": 14, "large": 28, "start": 3, "room": 0, "come": 0, "eats": 0, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "husk": {"small": 14, "large": 28, "start": 0, "room": 0, "come": 0, "eats": 0, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "limpet": {"small": 15, "large": 28, "start": 4, "room": 6, "come": 0.002, "eats": 18, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "lumpfish": {"small": 16, "large": 34, "start": 0, "room": 2, "come": 0.002, "eats": 0, "stays": 7, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "shorecrab": {"small": 20, "large": 34, "start": 1, "room": 3, "come": 0.0025, "eats": 4, "stays": 12, "speed": 1, "numb": 2, "lively": 10, "hardy": 0.3},
    "sandpiper": {"small": 195, "large": 215, "start": 0, "room": 0, "come": 0.002, "eats": 0, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1},
    "horseshoe": {"small": 400, "large": 460, "start": 0, "room": 0, "come": 0.012, "eats": 0, "stays": 0, "speed": 1, "numb": 0, "lively": 0, "hardy": 1}
  }
}');
