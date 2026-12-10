-- =============================================================================
-- Migration: 009_repricing_config_pause_columns
-- Description: Heals stale p2p_ad_repricing_configs tables that were created by
--              an earlier revision of migration 004 without the pause columns.
--              The scanner reads pause_reason on every cycle; a missing column
--              fails every scan with SQLSTATE 42703 before any market data is
--              fetched. CREATE TABLE IF NOT EXISTS cannot repair an existing
--              table, so the columns are (re-)added idempotently here.
-- =============================================================================

ALTER TABLE public.p2p_ad_repricing_configs
  ADD COLUMN IF NOT EXISTS pause_reason TEXT,
  ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;

-- =============================================================================
-- END MIGRATION 009
-- =============================================================================
