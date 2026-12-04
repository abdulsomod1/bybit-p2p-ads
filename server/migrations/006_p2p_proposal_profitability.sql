-- =============================================================================
-- Migration: 006_p2p_proposal_profitability
-- Description: Adds profitability metrics to P2P price proposals.
-- =============================================================================

ALTER TABLE public.p2p_price_proposals
  ADD COLUMN IF NOT EXISTS estimated_profit_per_usdt NUMERIC(30, 10),
  ADD COLUMN IF NOT EXISTS projected_margin_percent NUMERIC(8, 4),
  ADD COLUMN IF NOT EXISTS minimum_profitable_price NUMERIC(30, 10),
  ADD COLUMN IF NOT EXISTS minimum_difference_ngn NUMERIC(30, 10);

-- =============================================================================
-- END MIGRATION 006
-- =============================================================================
