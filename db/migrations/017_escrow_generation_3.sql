-- Escrow generation 3 (policy set vector-mvp-provisional@3) adds status 5, UnresolvedRefunded: a reviewer-authorized
-- refund because verification that could change the outcome stayed unresolved. Only the allowed values widen; every
-- existing row already satisfies the new constraints, and generations 1 and 2 never emit status 5.
ALTER TABLE vector_competitive_chain_observations DROP CONSTRAINT vector_competitive_chain_observations_status_check,
  ADD CONSTRAINT vector_competitive_chain_observations_status_check CHECK (status BETWEEN 0 AND 5);

ALTER TABLE vector_competitive_settlement_receipts DROP CONSTRAINT vector_competitive_settlement_receipts_event_check,
  ADD CONSTRAINT vector_competitive_settlement_receipts_event_check CHECK (event IN ('funded', 'paid', 'refunded', 'unresolved', 'unresolved-refunded'));
