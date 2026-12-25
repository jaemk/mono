-- things a member wants and hasn't asked for (NOD-65)
CREATE TABLE wants (
    id BIGSERIAL PRIMARY KEY,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    price_cents BIGINT,
    -- `month` or `year` for a subscription, as a request's (NOD-54)
    every TEXT,
    link TEXT,
    note TEXT,
    -- the partner got it as a gift, which its owner never sees (NOD-25)
    gift BOOLEAN NOT NULL DEFAULT false,
    added TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- off the list since: asked for, logged, or removed
    ended TIMESTAMPTZ
);
CREATE INDEX wants_member ON wants (member_id) WHERE ended IS NULL;
