DROP INDEX requests_offers;
ALTER TABLE requests
    DROP COLUMN offer_ends,
    DROP COLUMN offer_told;
