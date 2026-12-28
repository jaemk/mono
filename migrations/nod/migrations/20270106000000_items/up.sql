-- what a request for more than one thing is for (NOD-84): an array of
-- { title, price_cents, link }, or null for a request for one thing
ALTER TABLE requests ADD COLUMN items JSONB;
