-- when a small buy was logged, as the day it was bought can be an earlier one
-- (NOD-20); null for those from before this
ALTER TABLE small_buys ADD COLUMN logged TIMESTAMPTZ;
ALTER TABLE small_buys ALTER COLUMN logged SET DEFAULT now();
