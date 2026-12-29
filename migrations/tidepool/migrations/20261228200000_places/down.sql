DELETE FROM rules WHERE place <> 'quonnie';
ALTER TABLE rules
    DROP CONSTRAINT rules_pkey,
    ADD PRIMARY KEY (starts),
    DROP COLUMN place;

DELETE FROM readings WHERE place <> 'quonnie';
ALTER TABLE readings
    DROP CONSTRAINT readings_pkey,
    ADD PRIMARY KEY (starts),
    DROP COLUMN place,
    DROP COLUMN waves_at,
    DROP COLUMN waves,
    DROP COLUMN waves_from;

DROP TABLE places;
