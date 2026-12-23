-- a request for something paid for every month or year (NOD-54); once bought
-- it renews until it is cancelled (NOD-55)
ALTER TABLE requests
    ADD COLUMN every TEXT CHECK (every IN ('month', 'year')),
    -- the next payment: its day where the household is, and what it will be
    ADD COLUMN renews_on DATE,
    ADD COLUMN renew_cents BIGINT,
    -- the day of the month it is paid on, which a short month cuts off
    ADD COLUMN renew_day INTEGER CHECK (renew_day BETWEEN 1 AND 31),
    -- when "still using it?" is asked next, and whether it waits for an
    -- answer (NOD-57)
    ADD COLUMN check_on DATE,
    ADD COLUMN check_due BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN cancelled_at TIMESTAMPTZ;
CREATE INDEX requests_renewing ON requests (renews_on)
    WHERE state = 'bought' AND every IS NOT NULL AND cancelled_at IS NULL;

-- the payments after a subscription's first, which is the request itself
CREATE TABLE renewals (
    id BIGSERIAL PRIMARY KEY,
    request_id BIGINT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    cents BIGINT NOT NULL,
    -- the start of the day it was due where the household is
    at TIMESTAMPTZ NOT NULL,
    -- counted, but cancelled before it was charged (NOD-56)
    voided BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX renewals_request ON renewals (request_id, at DESC);
