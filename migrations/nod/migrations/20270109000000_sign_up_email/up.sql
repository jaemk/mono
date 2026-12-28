-- the live code sent to each address that someone is signing up with (NOD-87):
-- they aren't a member yet, so only hashes are kept, of the address in lower
-- case and of the code
CREATE TABLE signup_codes (
    address_hash TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    tries INT NOT NULL DEFAULT 0,
    expires TIMESTAMPTZ NOT NULL
);

-- who an email went to when it was no member yet, who is 0 (NOD-83)
ALTER TABLE emails_sent ADD COLUMN address_hash TEXT;
