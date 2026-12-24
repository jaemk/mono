-- who paid for a request, when it was the approver and not the requester
-- (NOD-59)
ALTER TABLE requests ADD COLUMN buyer_id BIGINT REFERENCES members(id) ON DELETE SET NULL;
CREATE INDEX requests_buyer ON requests (buyer_id) WHERE buyer_id IS NOT NULL;
