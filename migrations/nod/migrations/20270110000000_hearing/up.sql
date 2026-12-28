-- what someone is notified of, and when, on the member that their account signs
-- in as: quiet hours as minutes of the day where quiet_tz is, all null for
-- none (NOD-51), and the topics turned off (NOD-88)
ALTER TABLE members
    ADD COLUMN quiet_from SMALLINT,
    ADD COLUMN quiet_to SMALLINT,
    ADD COLUMN quiet_tz TEXT,
    ADD COLUMN muted TEXT[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT members_quiet_whole CHECK (
        num_nonnulls(quiet_from, quiet_to, quiet_tz) IN (0, 3)
        AND quiet_from BETWEEN 0 AND 1439 AND quiet_to BETWEEN 0 AND 1439
        AND quiet_from <> quiet_to);
