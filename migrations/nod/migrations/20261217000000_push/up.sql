-- a device's Web Push subscription, tied to its session so signing out
-- removes it (NOD-26); last_note_id is the newest notification the device
-- has fetched, so each device shows each notification once (NOD-28)
CREATE TABLE push_subs (
    id BIGSERIAL PRIMARY KEY,
    member_id BIGINT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    session_id BIGINT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    last_note_id BIGINT NOT NULL DEFAULT 0,
    created TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX push_subs_member ON push_subs (member_id);
