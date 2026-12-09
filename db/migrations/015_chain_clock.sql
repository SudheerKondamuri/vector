-- Last observed chain head per chain, recorded by the verifier worker on every reconciliation pass (and by
-- POST /settlements/:id/reconcile). List views project stage timing from it (`clock: "observed-chain"`): head time plus the
-- wall time elapsed since it was read. Decisions never use it; review and settlement always read the chain itself.
CREATE TABLE vector_competitive_chain_clock (
  chain_id integer PRIMARY KEY CHECK (chain_id IN (31337, 84532)),
  head_number bigint NOT NULL CHECK (head_number >= 0),
  head_timestamp bigint NOT NULL CHECK (head_timestamp > 0),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
