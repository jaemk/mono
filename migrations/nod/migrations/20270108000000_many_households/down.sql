ALTER TABLE sessions DROP COLUMN acting_id;
DELETE FROM members WHERE account_id IS NOT NULL;
ALTER TABLE members
    DROP CONSTRAINT members_username_or_account,
    DROP COLUMN account_id,
    DROP COLUMN partner_resets,
    ADD CONSTRAINT members_username_until_left CHECK (username IS NOT NULL OR left_at IS NOT NULL);
