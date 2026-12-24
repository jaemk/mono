-- the last day a purchase can be taken back to the shop (NOD-61)
ALTER TABLE requests
    ADD COLUMN return_by DATE,
    -- when to ask whether it's kept, until that was asked
    ADD COLUMN return_ask_on DATE,
    -- asked, and waiting for an answer
    ADD COLUMN return_due BOOLEAN NOT NULL DEFAULT false;

-- what a member is saving for (NOD-62), at most one thing at a time; money
-- not spent since `started` counts toward it
CREATE TABLE goals (
    member_id BIGINT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    price_cents BIGINT NOT NULL,
    started TIMESTAMPTZ NOT NULL DEFAULT now()
);
