-- A pool in Porthleven, in Cornwall (SIDE-13). It goes by the rules that are built into the page.
INSERT INTO places (key) VALUES ('porthleven');

-- The buoy that measured the waves, where that was not the first one of the place.
ALTER TABLE readings ADD COLUMN waves_station text;

-- When the coastal monitoring programmes were asked for a buoy, and what they answered, so that all
-- servers together ask no more often than they allow (SIDE-14). The row `cco` stands for all buoys.
CREATE TABLE asked (
    what        text PRIMARY KEY,
    asked_at    timestamptz NOT NULL,
    -- It is not asked for again before this.
    again       timestamptz NOT NULL,
    answered_at timestamptz,
    -- The last there was. It stays when a later request gets none.
    answer      jsonb
);
