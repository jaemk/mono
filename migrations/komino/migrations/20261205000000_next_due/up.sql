-- what the timer sweep needs to pass over a game without reading its state
-- (RT-14): when a tick could next change it (ms on the game clock; NULL is
-- never), whose presence its tick watches, and the version those were
-- worked out for. A save that leaves due_version behind version (any game
-- here now, or one saved by a build without these columns) is due at once.
ALTER TABLE games
    ADD COLUMN next_due BIGINT,
    ADD COLUMN turn_player TEXT,
    ADD COLUMN turn_away BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN due_version BIGINT;
