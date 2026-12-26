UPDATE requests SET state = 'waiting' WHERE state = 'todo';
DROP TABLE todos;
ALTER TABLE requests DROP COLUMN todo_check;
ALTER TABLE requests DROP CONSTRAINT requests_state_check;
ALTER TABLE requests ADD CONSTRAINT requests_state_check CHECK (state IN (
    'cooling', 'waiting', 'parked', 'approved', 'bought', 'returned', 'refused', 'withdrawn', 'expired'
));
