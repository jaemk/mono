-- Which station the temperature of the water is from, when that is not the gauge of the place. All rows
-- until now have it from the gauge.
ALTER TABLE readings ADD COLUMN water_station text;

-- The fourth simulation: animals get ready for the winter (SIDE-11). A minute after what the migration
-- before this one orders in a new database.
INSERT INTO checkpoints (place, starts, simulation, needs, how, note)
SELECT key, date_trunc('minute', now(), 'UTC') + interval '3 hours 2 minutes', 4, 7, 'carried',
    'animals get ready for the winter'
FROM places;

-- At which temperatures they do, and from which one on horseshoe crabs lay eggs now that the water is
-- measured in Wickford and not at Montauk. A new database has a set for the hour that the checkpoint is
-- in, so this one is for the next. The other places go by those that are built in.
INSERT INTO rules (place, starts, needs, note, rules)
SELECT place, date_trunc('hour', now(), 'UTC') + interval '4 hours', 7, 'where they are in cold water',
    jsonb_set(rules, '{general,courting}', '13') || jsonb_build_object('kinds', (
        SELECT jsonb_object_agg(kind, numbers || coalesce(winter -> kind, '{}'))
        FROM jsonb_each(rules -> 'kinds') AS k (kind, numbers),
            (VALUES ('{
                "whelk": {"numb": 4, "lively": 10, "hardy": 0},
                "hermit": {"numb": 4, "lively": 10, "hardy": 0.1},
                "shorecrab": {"numb": 4, "lively": 10, "hardy": 0},
                "shrimp": {"numb": 3, "lively": 10, "hardy": 0.6},
                "fish": {"numb": 3, "lively": 10, "hardy": 0.6}
            }'::jsonb)) AS w (winter)
    ))
FROM rules WHERE place = 'quonnie' ORDER BY starts DESC LIMIT 1;
