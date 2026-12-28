-- someone in several households (NOD-86) is a member of each, and signs in as
-- one of them: account_id is that member, and null on that one itself. The
-- username, password, recovery code, and email are on that one alone, and
-- sessions, locks, emailed codes, and push subscriptions refer to it.
ALTER TABLE members
    ADD COLUMN account_id BIGINT REFERENCES members(id),
    -- whether a partner may make a link that sets their password
    ADD COLUMN partner_resets BOOLEAN NOT NULL DEFAULT true,
    DROP CONSTRAINT members_username_until_left,
    ADD CONSTRAINT members_username_or_account
        CHECK (username IS NOT NULL OR account_id IS NOT NULL OR left_at IS NOT NULL);
CREATE INDEX members_account ON members (account_id) WHERE account_id IS NOT NULL;

-- the member that a session is showing the household of; null for the one that
-- it signed in as
ALTER TABLE sessions ADD COLUMN acting_id BIGINT REFERENCES members(id) ON DELETE SET NULL;
CREATE INDEX sessions_acting ON sessions (acting_id) WHERE acting_id IS NOT NULL;
