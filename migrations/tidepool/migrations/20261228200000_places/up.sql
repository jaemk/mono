-- Pools in more than one place (SIDE-9). What there was so far is Quonnie Pond's.
--
-- Rows are written in the eight minutes before an hour, which the release before this one can't do
-- once this is applied, so it should not be deployed then.

-- The keys of `SITES` in tidepool's src/sources.rs. A new place needs a row here.
CREATE TABLE places (
    key text PRIMARY KEY
);
INSERT INTO places (key) VALUES ('quonnie'), ('monterey');

ALTER TABLE readings
    ADD COLUMN place text NOT NULL DEFAULT 'quonnie' REFERENCES places (key),
    -- a buoy, for places on the open coast
    ADD COLUMN waves_at timestamptz,
    ADD COLUMN waves int,           -- cm, the significant wave height
    ADD COLUMN waves_from int,      -- degrees
    DROP CONSTRAINT readings_pkey,
    ADD PRIMARY KEY (place, starts);

-- A place without a set goes by the rules that are built into the page.
ALTER TABLE rules
    ADD COLUMN place text NOT NULL DEFAULT 'quonnie' REFERENCES places (key),
    DROP CONSTRAINT rules_pkey,
    ADD PRIMARY KEY (place, starts);

-- The default was for the rows that were there. From here on each says its place.
ALTER TABLE readings ALTER COLUMN place DROP DEFAULT;
ALTER TABLE rules ALTER COLUMN place DROP DEFAULT;
