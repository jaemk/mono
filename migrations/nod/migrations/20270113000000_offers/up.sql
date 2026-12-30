-- the last day of a sale or offer on what is asked for, and whether whoever acts
-- on it next was told that it's about to end
ALTER TABLE requests
    ADD COLUMN offer_ends DATE,
    ADD COLUMN offer_told BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX requests_offers ON requests (offer_ends) WHERE offer_ends IS NOT NULL AND NOT offer_told;
