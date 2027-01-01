-- how often a purchase turned out to be used, and when that was said (NOD-97)
ALTER TABLE requests
    ADD COLUMN used TEXT CHECK (used IN ('daily', 'weekly', 'monthly', 'rarely', 'never')),
    ADD COLUMN used_at TIMESTAMPTZ,
    ADD COLUMN used_notified BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN used_dismissed BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT requests_used CHECK ((used IS NULL) = (used_at IS NULL));

CREATE INDEX requests_to_use ON requests (bought_at)
    WHERE state = 'bought' AND every IS NULL AND use_freq <> '' AND NOT used_notified;
