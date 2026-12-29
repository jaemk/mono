DROP INDEX requests_hidden;
ALTER TABLE requests DROP CONSTRAINT requests_hidden_apart;
UPDATE requests SET
    title = hidden->>'title', category = hidden->>'category', link = hidden->>'link',
    why = coalesce(hidden->>'why', ''), replaces = hidden->>'replaces',
    use_freq = coalesce(hidden->>'use', ''), checked_used = coalesce(hidden->>'checked', ''),
    items = nullif(hidden->'items', 'null')
WHERE hidden IS NOT NULL;
ALTER TABLE requests
    DROP COLUMN hidden,
    DROP COLUMN hidden_until,
    DROP COLUMN hidden_told;
