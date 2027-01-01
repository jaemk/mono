-- what the members of a household save for together (NOD-98), at most one
-- thing at a time; money that neither spent since `started` counts toward it
CREATE TABLE shared_goals (
    household_id BIGINT PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    price_cents BIGINT NOT NULL,
    started TIMESTAMPTZ NOT NULL DEFAULT now()
);
