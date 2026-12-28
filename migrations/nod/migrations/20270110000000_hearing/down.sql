ALTER TABLE members
    DROP CONSTRAINT members_quiet_whole,
    DROP COLUMN muted,
    DROP COLUMN quiet_tz,
    DROP COLUMN quiet_to,
    DROP COLUMN quiet_from;
