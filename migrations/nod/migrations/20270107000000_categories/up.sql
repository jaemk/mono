-- what a member's purchases are sorted into (NOD-85); null for the list
-- everyone starts with
ALTER TABLE members ADD COLUMN categories TEXT[];
