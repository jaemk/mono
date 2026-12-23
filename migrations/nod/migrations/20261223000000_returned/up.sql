-- a purchase taken back for its money (NOD-46)
ALTER TABLE requests DROP CONSTRAINT requests_state_check;
ALTER TABLE requests ADD CONSTRAINT requests_state_check CHECK (state IN (
    'cooling', 'waiting', 'parked', 'approved', 'bought', 'returned', 'refused', 'withdrawn', 'expired'
));
