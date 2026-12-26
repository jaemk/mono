DELETE FROM members WHERE left_at IS NOT NULL;
ALTER TABLE members
    DROP CONSTRAINT members_username_until_left,
    DROP COLUMN left_at,
    ALTER COLUMN username SET NOT NULL;
