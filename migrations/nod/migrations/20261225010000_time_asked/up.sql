-- the requester asked for more time on this approval, and the approver
-- hasn't given it yet (NOD-52)
ALTER TABLE requests ADD COLUMN time_asked BOOLEAN NOT NULL DEFAULT false;
