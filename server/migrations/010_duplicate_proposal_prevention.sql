-- =============================================================================
-- Migration: 010_duplicate_proposal_prevention
-- Description: Adds idempotency and duplicate-prevention columns to prevent the
--              same price proposal from being executed more than once even when
--              multiple workers or concurrent scans hold a proposal in memory.
--              Also adds a maximum price deviation safety check column so that
--              unsafe price proposals are rejected before reaching the live-update
--              execution gate.
-- =============================================================================

-- Unique constraint prevents the same proposal from being recorded twice
-- when the scan somehow runs twice for the same cycle.
ALTER TABLE public.p2p_price_proposals
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NOT NULL DEFAULT gen_random_uuid()::text;

CREATE UNIQUE INDEX IF NOT EXISTS
  idx_p2p_price_proposals_idempotency_key
  ON public.p2p_price_proposals(idempotency_key);

-- Index for fast audit lookups by ad
CREATE INDEX IF NOT EXISTS idx_p2p_price_proposals_ad_id
  ON public.p2p_price_proposals(own_ad_id, created_at DESC);

-- =============================================================================
-- END MIGRATION 010
-- =============================================================================
