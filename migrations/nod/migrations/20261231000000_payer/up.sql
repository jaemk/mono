-- what a member paid for lately, theirs or bought for their partner (NOD-22,
-- NOD-39), without going through everyone's
CREATE INDEX requests_payer ON requests ((coalesce(buyer_id, requester_id)), bought_at)
    WHERE state = 'bought';
