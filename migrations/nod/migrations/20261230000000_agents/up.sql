-- an app that registered itself so members can connect it (NOD-68); one
-- registered without a secret has none
CREATE TABLE agent_clients (
    id TEXT PRIMARY KEY,
    secret_hash TEXT,
    name TEXT NOT NULL,
    redirects JSONB NOT NULL,
    -- when it was registered, or last got tokens
    used TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX agent_clients_used ON agent_clients (used);

-- an app a member let act for them (NOD-67)
CREATE TABLE agents (
    id BIGSERIAL PRIMARY KEY,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL REFERENCES agent_clients(id) ON DELETE CASCADE,
    created TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (member_id, client_id)
);
CREATE INDEX agents_client ON agents (client_id);

-- what a member allowed, until the app trades it for tokens (NOD-68)
CREATE TABLE agent_codes (
    code_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES agent_clients(id) ON DELETE CASCADE,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL,
    expires TIMESTAMPTZ NOT NULL
);
CREATE INDEX agent_codes_member ON agent_codes (member_id);

-- only the sha-256 of a token is stored
CREATE TABLE agent_tokens (
    token_hash TEXT PRIMARY KEY,
    agent_id BIGINT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
    expires TIMESTAMPTZ NOT NULL,
    -- when a refresh token was first traded for a new one; it's kept, as
    -- using it long after that means that it was copied
    replaced TIMESTAMPTZ
);
CREATE INDEX agent_tokens_agent ON agent_tokens (agent_id);
CREATE INDEX agent_tokens_expires ON agent_tokens (expires);

-- the app that did it for the member, if one did (NOD-67)
ALTER TABLE request_events ADD COLUMN agent TEXT;
