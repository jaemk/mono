-- approved as it was asked for, at a price that needs no approval (NOD-96)
ALTER TABLE requests ADD COLUMN auto_approved BOOLEAN NOT NULL DEFAULT false;
