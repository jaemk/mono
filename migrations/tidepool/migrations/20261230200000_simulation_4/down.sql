-- The states after it were worked out by it too.
DELETE FROM checkpoints WHERE simulation = 4;
DELETE FROM rules WHERE place = 'quonnie' AND needs = 7;
ALTER TABLE readings DROP COLUMN water_station;
