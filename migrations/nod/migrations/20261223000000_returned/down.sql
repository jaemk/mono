UPDATE requests SET state = 'bought' WHERE state = 'returned';
ALTER TABLE requests DROP CONSTRAINT requests_state_check;
ALTER TABLE requests ADD CONSTRAINT requests_state_check CHECK (state IN (
    'cooling', 'waiting', 'parked', 'approved', 'bought', 'refused', 'withdrawn', 'expired'
));
