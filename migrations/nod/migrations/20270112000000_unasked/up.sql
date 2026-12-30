-- something bought without asking for it (NOD-91), or a subscription they
-- already had (NOD-92): bought, and never decided on
ALTER TABLE requests ADD COLUMN unasked BOOLEAN NOT NULL DEFAULT false;
