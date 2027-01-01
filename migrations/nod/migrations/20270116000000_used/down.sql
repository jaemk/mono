DROP INDEX requests_to_use;

ALTER TABLE requests
    DROP COLUMN used,
    DROP COLUMN used_at,
    DROP COLUMN used_notified,
    DROP COLUMN used_dismissed;
