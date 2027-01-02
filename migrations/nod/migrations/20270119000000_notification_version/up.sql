-- which version of the request it is about a notification was written for, so that its
-- buttons are to that one (NOD-43); null on one written before there was this, which has none
ALTER TABLE notifications ADD COLUMN request_version BIGINT;
