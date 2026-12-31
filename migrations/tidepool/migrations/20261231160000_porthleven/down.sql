DROP TABLE asked;
ALTER TABLE readings DROP COLUMN waves_station;
DELETE FROM checkpoints WHERE place = 'porthleven';
DELETE FROM rules WHERE place = 'porthleven';
DELETE FROM readings WHERE place = 'porthleven';
DELETE FROM places WHERE key = 'porthleven';
