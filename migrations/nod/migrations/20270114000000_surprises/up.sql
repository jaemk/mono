-- a gift for the partner (NOD-94): until the day of hidden_until, the request
-- itself says only that it's a gift, and hidden has what it is, for whoever
-- asked. The check refuses to write what it is over that.
ALTER TABLE requests
    ADD COLUMN hidden JSONB,
    ADD COLUMN hidden_until DATE,
    ADD COLUMN hidden_told BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT requests_hidden_apart CHECK (
        (hidden IS NULL) = (hidden_until IS NULL)
        AND (hidden IS NULL OR (title = 'A gift for you' AND link IS NULL AND items IS NULL
            AND why = '' AND replaces IS NULL AND use_freq = '' AND checked_used = ''
            AND every IS NULL)));
CREATE INDEX requests_hidden ON requests (hidden_until) WHERE hidden IS NOT NULL;
