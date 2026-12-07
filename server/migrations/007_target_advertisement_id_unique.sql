-- The verification upserts target an advertisement by its Bybit ID.
-- The existing partial index only covers active rows and cannot support
-- ON CONFLICT (bybit_ad_id) for all verification states.
CREATE UNIQUE INDEX IF NOT EXISTS idx_target_advertisements_bybit_id_unique
  ON public.target_advertisements(bybit_ad_id);
