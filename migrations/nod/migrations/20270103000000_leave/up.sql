-- when a member deleted their account while a partner stayed (NOD-76): the row
-- is kept for its name, on what they decided and said, with no way to sign in
ALTER TABLE members
    ADD COLUMN left_at TIMESTAMPTZ,
    ALTER COLUMN username DROP NOT NULL,
    ADD CONSTRAINT members_username_until_left CHECK (username IS NOT NULL OR left_at IS NOT NULL);
