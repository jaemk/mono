-- a household is two members, each the other's approver (NOD-5)
CREATE TABLE households (
    id BIGSERIAL PRIMARY KEY,
    tz TEXT NOT NULL,
    created TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE members (
    id BIGSERIAL PRIMARY KEY,
    household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    created TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX members_household ON members (household_id);

-- only the sha-256 of the cookie token is stored (NOD-8)
CREATE TABLE sessions (
    id BIGSERIAL PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    created TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires TIMESTAMPTZ NOT NULL,
    last_used TIMESTAMPTZ NOT NULL DEFAULT now(),
    agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX sessions_member ON sessions (member_id);
CREATE INDEX sessions_expires ON sessions (expires);

-- wrong passwords in a row per member and client address (NOD-8)
CREATE TABLE login_locks (
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    addr TEXT NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    updated TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (member_id, addr)
);

-- one-time links: an invite to join a household (NOD-7), or a password
-- reset made by a member for their partner (NOD-38); only the token's
-- sha-256 is stored
CREATE TABLE links (
    token_hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('invite', 'reset')),
    household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    -- the member a reset is for
    member_id BIGINT REFERENCES members(id) ON DELETE CASCADE,
    made_by BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    created TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires TIMESTAMPTZ NOT NULL,
    CHECK ((kind = 'reset') = (member_id IS NOT NULL))
);
CREATE UNIQUE INDEX links_one_invite ON links (household_id) WHERE kind = 'invite';
CREATE UNIQUE INDEX links_one_reset ON links (member_id) WHERE kind = 'reset';

-- the rules a member's purchases are asked under, set by their partner
-- (NOD-10)
CREATE TABLE rules (
    member_id BIGINT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    ask_over_cents BIGINT NOT NULL,
    tiers JSONB NOT NULL,
    allowance_cents BIGINT,
    slack_pct INTEGER NOT NULL,
    approval_days INTEGER NOT NULL,
    updated TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- what changed in a member's rules, and who changed it (NOD-12)
CREATE TABLE rule_changes (
    id BIGSERIAL PRIMARY KEY,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    changed_by BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    what TEXT NOT NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX rule_changes_member ON rule_changes (member_id, id DESC);

CREATE TABLE requests (
    id BIGSERIAL PRIMARY KEY,
    household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    requester_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    price_cents BIGINT NOT NULL,
    category TEXT NOT NULL,
    link TEXT,
    why TEXT NOT NULL,
    replaces TEXT,
    use_freq TEXT NOT NULL,
    checked_used TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN (
        'cooling', 'waiting', 'parked', 'approved', 'bought', 'refused', 'withdrawn', 'expired'
    )),
    asked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    decide_after TIMESTAMPTZ NOT NULL,
    approved_cents BIGINT,
    approval_ends TIMESTAMPTZ,
    ending_notified BOOLEAN NOT NULL DEFAULT false,
    parked_until TIMESTAMPTZ,
    bought_at TIMESTAMPTZ,
    actual_cents BIGINT,
    worth_notified BOOLEAN NOT NULL DEFAULT false,
    worth_dismissed BOOLEAN NOT NULL DEFAULT false,
    worth_rating INTEGER CHECK (worth_rating BETWEEN 1 AND 5),
    worth_note TEXT,
    -- when it reached bought, refused, withdrawn, or expired
    ended_at TIMESTAMPTZ,
    -- the request this one was asked again from (NOD-16)
    prior_id BIGINT REFERENCES requests(id) ON DELETE SET NULL,
    -- marked by the partner, never shown to the requester (NOD-25)
    gift BOOLEAN NOT NULL DEFAULT false,
    updated TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX requests_household_state ON requests (household_id, state);
CREATE INDEX requests_requester ON requests (requester_id, id DESC);
CREATE UNIQUE INDEX requests_prior ON requests (prior_id);
CREATE INDEX requests_cooling ON requests (decide_after) WHERE state = 'cooling';
CREATE INDEX requests_parked ON requests (parked_until) WHERE state = 'parked';
CREATE INDEX requests_approved ON requests (approval_ends) WHERE state = 'approved';
CREATE INDEX requests_bought ON requests (bought_at) WHERE state = 'bought' AND NOT worth_notified;

-- every state change, edit, decision, and comment, never edited (NOD-21)
CREATE TABLE request_events (
    id BIGSERIAL PRIMARY KEY,
    request_id BIGINT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    -- null for a change the sweep made
    member_id BIGINT REFERENCES members(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    data JSONB NOT NULL DEFAULT '{}',
    at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX request_events_request ON request_events (request_id, id);

-- purchases at or under the ask-over amount, logged for the allowance
-- (NOD-20)
CREATE TABLE small_buys (
    id BIGSERIAL PRIMARY KEY,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    price_cents BIGINT NOT NULL,
    category TEXT NOT NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX small_buys_member ON small_buys (member_id, at DESC);

-- what a member is told about (NOD-27); a push only says to come and get
-- these (NOD-28)
CREATE TABLE notifications (
    id BIGSERIAL PRIMARY KEY,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    request_id BIGINT REFERENCES requests(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    url TEXT NOT NULL,
    created TIMESTAMPTZ NOT NULL DEFAULT now(),
    seen BOOLEAN NOT NULL DEFAULT false,
    pushed BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX notifications_unseen ON notifications (member_id, id) WHERE NOT seen;
CREATE INDEX notifications_unpushed ON notifications (id) WHERE NOT pushed;
