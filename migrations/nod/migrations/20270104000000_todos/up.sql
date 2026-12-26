-- what a requester has to do before a yes counts (NOD-79)
ALTER TABLE requests DROP CONSTRAINT requests_state_check;
ALTER TABLE requests ADD CONSTRAINT requests_state_check CHECK (state IN (
    'cooling', 'waiting', 'todo', 'parked', 'approved', 'bought', 'returned', 'refused', 'withdrawn', 'expired'
));
-- whether the approver checks what was done, or it gets their yes by itself
ALTER TABLE requests ADD COLUMN todo_check BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE todos (
    id BIGSERIAL PRIMARY KEY,
    request_id BIGINT NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
    what TEXT NOT NULL,
    done_at TIMESTAMPTZ
);
CREATE INDEX todos_request ON todos (request_id);
