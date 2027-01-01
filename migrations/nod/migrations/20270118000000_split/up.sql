-- something for both of them, whose cost is split (NOD-99): the percent of it
-- that whoever asked pays, and who pays the rest. Amounts stay whole, and each
-- one's part is made of them as they are read
ALTER TABLE requests
    ADD COLUMN own_share INT CHECK (own_share BETWEEN 1 AND 99),
    ADD COLUMN sharer_id BIGINT REFERENCES members(id) ON DELETE SET NULL,
    ADD CONSTRAINT requests_sharer_has_a_share CHECK (sharer_id IS NULL OR own_share IS NOT NULL);
CREATE INDEX requests_sharer ON requests (sharer_id) WHERE sharer_id IS NOT NULL;
