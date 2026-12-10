-- =============================================================================
-- Migration: 005_target_advertisement
-- Description: Adds target advertisement ID selection feature.
--              Allows the bot to manage a specific Bybit P2P advertisement only.
-- =============================================================================

-- Target Advertisement Configuration Table
-- Stores the verified target ad ID that the bot is allowed to manage.
-- Only one target ad per account (enforced by application logic and constraints).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.target_advertisements (
  -- Primary key
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Bybit Advertisement ID (as TEXT per Bybit API convention)
  bybit_ad_id TEXT NOT NULL,

  -- Advertisement details (fetched and cached at verification time)
  asset TEXT CHECK (asset IN ('BTC', 'USDT')),
  fiat_currency TEXT DEFAULT 'NGN',
  current_price NUMERIC(30, 10),

  -- Verification and status tracking
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN (
      'pending',
      'verified',
      'verification_failed',
      'not_found',
      'ownership_invalid'
    )),
  last_verified_at TIMESTAMPTZ,
  last_successful_update_at TIMESTAMPTZ,

  -- Timestamps
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure only one active target ad at a time (via partial unique index)
-- This prevents multiple active target ads from being set simultaneously
CREATE UNIQUE INDEX IF NOT EXISTS idx_target_advertisements_one_active
  ON public.target_advertisements(bybit_ad_id)
  WHERE is_active = TRUE;

-- Index for fast lookups
CREATE INDEX IF NOT EXISTS idx_target_advertisements_active
  ON public.target_advertisements(is_active)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_target_advertisements_bybit_id
  ON public.target_advertisements(bybit_ad_id);

CREATE INDEX IF NOT EXISTS idx_target_advertisements_created_at
  ON public.target_advertisements(created_at DESC);

-- Grant necessary permissions to application role
-- (Application uses 'bybit_app' role based on migration 001)
-- The role only exists in the docker-compose PostgreSQL instance; hosted
-- databases such as Neon use a different owner role, so the grant is applied
-- only when the role exists. Without this guard, migrations fail and the
-- server cannot start on those databases.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bybit_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.target_advertisements TO bybit_app;
  END IF;
END
$$;


-- =============================================================================
-- END MIGRATION 005
-- =============================================================================
