-- The third simulation: animals leave after as many days as the rules say, and some faults are gone
-- (CHK-9). A minute after what the migration before this one orders in a new database.
INSERT INTO checkpoints (place, starts, simulation, needs, how, note)
SELECT key, date_trunc('minute', now(), 'UTC') + interval '3 hours 1 minute', 3, 6, 'carried',
    'animals stay for as long as the rules say'
FROM places;

-- Most stayed for far longer than the rules said, so these say how long that should be. They start in
-- the hour of the checkpoint, or on it: the second simulation can go by them for so long, and the third
-- one would send most hermit crabs away by the old ones. The other places have no rules of their own
-- and go by those that are built in, which are the same.
INSERT INTO rules (place, starts, needs, note, rules)
SELECT place, date_trunc('hour', now(), 'UTC') + interval '3 hours', 6, 'how long they stay, in days',
    jsonb_set(rules, '{kinds}', (
        SELECT jsonb_object_agg(kind, CASE
            WHEN days ? kind THEN jsonb_set(numbers, '{stays}', days -> kind)
            ELSE numbers
        END)
        FROM jsonb_each(rules -> 'kinds') AS k (kind, numbers),
            jsonb_build_object('whelk', 40, 'crab', 60, 'shorecrab', 50, 'hermit', 60) AS days
    ))
FROM rules WHERE place = 'quonnie' ORDER BY starts DESC LIMIT 1;
