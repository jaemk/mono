-- the sha-256 of a member's one recovery code (NOD-75)
ALTER TABLE members ADD COLUMN recovery_hash TEXT;
