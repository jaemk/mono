-- accounts (TACCT-3): a username and a password hash, the page settings
-- (TACCT-18), and whether recordings may be uploaded (TACCT-21)
CREATE TABLE accounts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    recovery_hash TEXT,
    recordings BOOLEAN NOT NULL DEFAULT false,
    settings JSONB,
    created TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- sessions (TACCT-6): only the sha-256 of the cookie token is stored
CREATE TABLE sessions (
    id BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
    token_hash TEXT PRIMARY KEY,
    account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    agent TEXT NOT NULL DEFAULT '',
    created TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires TIMESTAMPTZ NOT NULL,
    last_used TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sessions_account ON sessions (account_id);
CREATE INDEX sessions_expires ON sessions (expires);

-- wrong passwords lock an account per client address (TACCT-8)
CREATE TABLE login_locks (
    account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    addr TEXT NOT NULL,
    failures INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    updated TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, addr)
);
CREATE INDEX login_locks_updated ON login_locks (updated);

-- watches (TACCT-19), named once per account ignoring case
CREATE TABLE watches (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX watches_name ON watches (account_id, lower(name));

-- a positions table saved under a watch (TACCT-20)
CREATE TABLE timings (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    watch_id BIGINT NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
    taken TIMESTAMPTZ NOT NULL DEFAULT now(),
    note TEXT NOT NULL DEFAULT '',
    positions JSONB NOT NULL
);
CREATE INDEX timings_watch ON timings (watch_id, taken DESC);

-- uploaded recordings (TACCT-21); the audio itself is in s3 under s3_key
CREATE TABLE recordings (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    watch_id BIGINT REFERENCES watches(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    s3_key TEXT NOT NULL UNIQUE,
    bytes INT NOT NULL,
    sample_rate INT NOT NULL,
    secs DOUBLE PRECISION NOT NULL,
    created TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX recordings_account ON recordings (account_id, created DESC);
