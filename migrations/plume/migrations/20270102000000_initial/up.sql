-- Plume: letters between pen pals in groups (spec/plume.md).

-- PLUME-4: what profiles and letters can be in, and which of them groups can practice
CREATE TABLE languages (
    code text PRIMARY KEY CHECK (code ~ '^[a-z]{2}$'),
    practiced boolean NOT NULL DEFAULT false
);
INSERT INTO languages (code, practiced) VALUES ('fr', true), ('en', false);

CREATE TABLE members (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    recovery_hash text NOT NULL,
    -- the language of the pages and emails (PLUME-6)
    locale text NOT NULL DEFAULT 'en',
    -- when they confirmed that they are 18 or older (PLUME-3)
    adult_since timestamptz NOT NULL DEFAULT now(),
    suspended timestamptz,
    created timestamptz NOT NULL DEFAULT now(),
    last_seen timestamptz NOT NULL DEFAULT now(),
    -- the profile (PLUME-8)
    name text NOT NULL,
    bio text NOT NULL DEFAULT '',
    interests text[] NOT NULL DEFAULT '{}',
    country text,
    region text NOT NULL DEFAULT '',
    -- a confirmed address, and what they want mail about (PLUME-28)
    email text,
    mail_rounds boolean NOT NULL DEFAULT false,
    mail_letters boolean NOT NULL DEFAULT false,
    mail_corrections boolean NOT NULL DEFAULT false,
    mail_invitations boolean NOT NULL DEFAULT false,
    -- what an email's unsubscribe link has; it does nothing else
    unsubscribe text NOT NULL UNIQUE
);

CREATE TABLE member_languages (
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    language text NOT NULL REFERENCES languages,
    level text NOT NULL CHECK (level IN ('A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'native')),
    PRIMARY KEY (member_id, language)
);

CREATE TABLE sessions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash text NOT NULL UNIQUE,
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    agent text NOT NULL DEFAULT '',
    created timestamptz NOT NULL DEFAULT now(),
    last_used timestamptz NOT NULL DEFAULT now(),
    expires timestamptz NOT NULL
);
CREATE INDEX sessions_member ON sessions (member_id);

CREATE TABLE login_locks (
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    addr text NOT NULL,
    failures int NOT NULL DEFAULT 0,
    locked_until timestamptz,
    updated timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (member_id, addr)
);

CREATE TABLE email_codes (
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('confirm', 'reset')),
    address text NOT NULL,
    code_hash text NOT NULL,
    tries int NOT NULL DEFAULT 0,
    expires timestamptz NOT NULL,
    PRIMARY KEY (member_id, kind)
);

-- what members did in the last day, for limits on what leaves nothing else to count (PLUME-39)
CREATE TABLE acts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('group', 'round', 'invitation')),
    at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX acts_member ON acts (member_id, kind, at);

-- what was sent in the last day, for the limits (PLUME-40); it outlives the member
CREATE TABLE emails_sent (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    member_id bigint NOT NULL,
    kind text NOT NULL,
    at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX emails_sent_at ON emails_sent (at);

CREATE TABLE groups (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    language text NOT NULL REFERENCES languages,
    tz text NOT NULL,
    cadence text NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly', 'manual')),
    -- ISO: Monday is 1
    weekday int NOT NULL CHECK (weekday BETWEEN 1 AND 7),
    hour int NOT NULL CHECK (hour BETWEEN 0 AND 23),
    delay_hours int NOT NULL CHECK (delay_hours IN (0, 12, 24, 48)),
    paused boolean NOT NULL DEFAULT false,
    -- when the next scheduled round starts, none while manual or paused
    next_round timestamptz,
    created timestamptz NOT NULL DEFAULT now(),
    -- its threads stay readable, with its name (PLUME-13)
    deleted timestamptz
);
CREATE INDEX groups_next_round ON groups (next_round) WHERE next_round IS NOT NULL;

CREATE TABLE memberships (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    group_id bigint NOT NULL REFERENCES groups ON DELETE CASCADE,
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('owner', 'manager', 'member')),
    sitting_out text NOT NULL DEFAULT 'no' CHECK (sitting_out IN ('no', 'next', 'always')),
    joined timestamptz NOT NULL DEFAULT now(),
    UNIQUE (group_id, member_id)
);
CREATE UNIQUE INDEX memberships_one_owner ON memberships (group_id) WHERE role = 'owner';
CREATE INDEX memberships_member ON memberships (member_id);

CREATE TABLE invitations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- none for one from an operator, which makes an account only (PLUME-17)
    group_id bigint REFERENCES groups ON DELETE CASCADE,
    invited_by bigint REFERENCES members ON DELETE CASCADE,
    -- a link's token, or the member invited by username
    token_hash text UNIQUE,
    member_id bigint REFERENCES members ON DELETE CASCADE,
    note text NOT NULL DEFAULT '',
    created timestamptz NOT NULL DEFAULT now(),
    expires timestamptz NOT NULL,
    CHECK ((token_hash IS NULL) <> (member_id IS NULL)),
    CHECK (token_hash IS NOT NULL OR group_id IS NOT NULL),
    UNIQUE (group_id, member_id)
);
CREATE INDEX invitations_member ON invitations (member_id);

CREATE TABLE rounds (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    group_id bigint NOT NULL REFERENCES groups ON DELETE CASCADE,
    number int NOT NULL,
    started timestamptz NOT NULL DEFAULT now(),
    ended timestamptz,
    UNIQUE (group_id, number)
);
CREATE UNIQUE INDEX rounds_one_running ON rounds (group_id) WHERE ended IS NULL;

-- what two members wrote each other in a group (PLUME-24, PLUME-25)
CREATE TABLE threads (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    group_id bigint NOT NULL REFERENCES groups ON DELETE CASCADE,
    -- none for someone who deleted their account (PLUME-35)
    a_id bigint REFERENCES members ON DELETE SET NULL,
    b_id bigint REFERENCES members ON DELETE SET NULL,
    open boolean NOT NULL DEFAULT true,
    -- the number of the last round that assigned the two to each other (PLUME-21)
    last_round int NOT NULL,
    created timestamptz NOT NULL DEFAULT now(),
    CHECK (a_id < b_id),
    UNIQUE (group_id, a_id, b_id)
);
CREATE INDEX threads_a ON threads (a_id);
CREATE INDEX threads_b ON threads (b_id);

-- who writes to whom in a round: two rows for a thread, one for each of the two
CREATE TABLE assignments (
    round_id bigint NOT NULL REFERENCES rounds ON DELETE CASCADE,
    thread_id bigint NOT NULL REFERENCES threads ON DELETE CASCADE,
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    seen timestamptz,
    -- told that the round ends and they haven't written (PLUME-30)
    reminded timestamptz,
    PRIMARY KEY (round_id, thread_id, member_id)
);
CREATE INDEX assignments_member ON assignments (member_id);
CREATE INDEX assignments_thread ON assignments (thread_id);

CREATE TABLE letters (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    thread_id bigint NOT NULL REFERENCES threads ON DELETE CASCADE,
    author_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    language text NOT NULL REFERENCES languages,
    body text NOT NULL,
    corrections_welcome boolean NOT NULL,
    sent timestamptz NOT NULL DEFAULT now(),
    deliver_at timestamptz NOT NULL,
    -- the recipient was told that it is there
    announced boolean NOT NULL DEFAULT false,
    -- the recipient blocked the writer while it was on its way, who isn't told (PLUME-31)
    withheld boolean NOT NULL DEFAULT false,
    -- when the recipient first opened it, which the writer isn't told (PLUME-2)
    read_at timestamptz
);
CREATE INDEX letters_thread ON letters (thread_id, deliver_at);
CREATE INDEX letters_author ON letters (author_id, sent);
CREATE INDEX letters_to_announce ON letters (deliver_at) WHERE NOT announced;

CREATE TABLE drafts (
    thread_id bigint NOT NULL REFERENCES threads ON DELETE CASCADE,
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    language text NOT NULL REFERENCES languages,
    body text NOT NULL,
    corrections_welcome boolean NOT NULL,
    updated timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (thread_id, member_id)
);

-- PLUME-26. A span counts characters (code points) of the letter's body.
CREATE TABLE corrections (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    letter_id bigint NOT NULL REFERENCES letters ON DELETE CASCADE,
    span_from int NOT NULL CHECK (span_from >= 0),
    span_to int NOT NULL CHECK (span_to > span_from),
    replacement text NOT NULL,
    comment text NOT NULL DEFAULT '',
    sent timestamptz NOT NULL DEFAULT now(),
    seen timestamptz
);
CREATE INDEX corrections_letter ON corrections (letter_id);

CREATE TABLE blocks (
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    blocked_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    created timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (member_id, blocked_id),
    CHECK (member_id <> blocked_id)
);
CREATE INDEX blocks_blocked ON blocks (blocked_id);

-- PLUME-33. It keeps what it is about as it was then, so it outlives both members.
CREATE TABLE reports (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reporter_id bigint REFERENCES members ON DELETE SET NULL,
    member_id bigint REFERENCES members ON DELETE SET NULL,
    group_id bigint REFERENCES groups ON DELETE SET NULL,
    kind text NOT NULL CHECK (kind IN ('letter', 'profile', 'member', 'invitation')),
    reason text NOT NULL CHECK (reason IN ('harassment', 'sexual', 'spam', 'under_18', 'other')),
    note text NOT NULL DEFAULT '',
    item jsonb NOT NULL,
    created timestamptz NOT NULL DEFAULT now(),
    -- the operator had an email since it was filed
    told boolean NOT NULL DEFAULT false,
    closed timestamptz
);
CREATE INDEX reports_group ON reports (group_id, created);

-- notifications to send by email (PLUME-28): one of a kind about a thread or group a day
CREATE TABLE mails (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    member_id bigint NOT NULL REFERENCES members ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('round', 'letter', 'corrections', 'invitation', 'reminder')),
    about bigint NOT NULL,
    -- what the words have in them, such as a name
    fields jsonb NOT NULL DEFAULT '{}',
    day date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
    created timestamptz NOT NULL DEFAULT now(),
    tries int NOT NULL DEFAULT 0,
    sent timestamptz,
    UNIQUE (member_id, kind, about, day)
);
CREATE INDEX mails_to_send ON mails (id) WHERE sent IS NULL;
