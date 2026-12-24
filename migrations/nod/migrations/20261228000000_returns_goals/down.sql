DROP TABLE goals;
ALTER TABLE requests
    DROP COLUMN return_by,
    DROP COLUMN return_ask_on,
    DROP COLUMN return_due;
