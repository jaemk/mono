-- days in which a member means to buy nothing (NOD-74): from first_on to
-- last_on, or until it ended, which is when it was over or ended early
CREATE TABLE no_buys (
    id BIGSERIAL PRIMARY KEY,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    set_by BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    first_on DATE NOT NULL,
    last_on DATE NOT NULL,
    -- told that it begins, or set for the day it was set on
    begun BOOLEAN NOT NULL,
    created TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended TIMESTAMPTZ,
    CHECK (last_on >= first_on)
);
-- one at a time, set or running
CREATE UNIQUE INDEX no_buys_one ON no_buys (member_id) WHERE ended IS NULL;
CREATE INDEX no_buys_ended ON no_buys (member_id, ended) WHERE ended IS NOT NULL;

-- what decide_after and approval_ends would be without the no-buy that made
-- them later, to go back to if it ends early
ALTER TABLE requests
    ADD COLUMN own_decide_after TIMESTAMPTZ,
    ADD COLUMN own_approval_ends TIMESTAMPTZ;
