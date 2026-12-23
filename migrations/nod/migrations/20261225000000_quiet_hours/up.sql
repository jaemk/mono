-- a notification written at night by the sweep waits here until morning
-- (NOD-51); null once it may be shown and pushed
ALTER TABLE notifications ADD COLUMN hold_until TIMESTAMPTZ;
CREATE INDEX notifications_held ON notifications (hold_until) WHERE hold_until IS NOT NULL;
