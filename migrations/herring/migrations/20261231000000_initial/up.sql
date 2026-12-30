-- What was measured for the herring's stream, a row for each hour (HERRING-18). A row is written
-- before its hour starts and never changes: what a spring comes to is calculated from it. What could
-- not be measured is null, and an hour can be missing altogether.
CREATE TABLE hours (
    -- the hour that the row counts for
    starts timestamptz PRIMARY KEY CHECK (starts = date_trunc('hour', starts, 'UTC')),
    taken timestamptz NOT NULL DEFAULT now(),

    -- Moswansicut Stream near North Scituate (USGS 01115170), the latest reading
    temp_at timestamptz,
    temp double precision,      -- degrees C

    -- Chipuxet River at West Kingston (USGS 01117350), the latest reading
    flow_at timestamptz,
    flow double precision,      -- ft^3/s at the gauge, not yet reduced to the stream

    -- the National Weather Service's station at Quonset (KOQU)
    weather_at timestamptz,
    sky text,
    cloud int,                  -- percent
    precip text CHECK (precip IN ('rain', 'snow')),
    wind int,                   -- km/h

    CHECK ((temp IS NULL) = (temp_at IS NULL)),
    CHECK ((flow IS NULL) = (flow_at IS NULL)),
    CHECK (weather_at IS NOT NULL OR (sky IS NULL AND cloud IS NULL AND precip IS NULL AND wind IS NULL))
);
