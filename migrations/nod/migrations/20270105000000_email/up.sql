-- where codes to set a new password go, once a code sent there was typed in (NOD-81)
ALTER TABLE members ADD COLUMN email TEXT;
CREATE INDEX members_email_idx ON members (lower(email)) WHERE email IS NOT NULL;

-- the live emailed code of each kind that a member has: only its sha-256
CREATE TABLE email_codes (
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('confirm', 'reset')),
    address TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    tries INT NOT NULL DEFAULT 0,
    expires TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (member_id, kind)
);

-- what was sent in the last day, for the limits (NOD-83); no reference to the
-- member, so deleting an account doesn't make room for more
CREATE TABLE emails_sent (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    member_id BIGINT NOT NULL,
    kind TEXT NOT NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX emails_sent_at_idx ON emails_sent (at);
