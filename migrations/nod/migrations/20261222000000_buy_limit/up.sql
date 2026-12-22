-- how many purchases a member may make in a period, or no limit (NOD-39)
ALTER TABLE rules
    ADD COLUMN buy_limit INTEGER CHECK (buy_limit > 0),
    ADD COLUMN buy_period TEXT NOT NULL DEFAULT 'month' CHECK (buy_period IN ('week', 'month', 'year'));
