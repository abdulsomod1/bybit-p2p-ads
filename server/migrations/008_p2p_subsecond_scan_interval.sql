
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.p2p_live_control'::regclass
      AND conname = 'p2p_live_control_scan_interval_ms_check'
      AND pg_get_constraintdef(oid) ~ 'scan_interval_ms.*\m500\M.*\m300000\M'
  ) THEN
    ALTER TABLE public.p2p_live_control
      DROP CONSTRAINT IF EXISTS p2p_live_control_scan_interval_ms_check;

    ALTER TABLE public.p2p_live_control
      ADD CONSTRAINT p2p_live_control_scan_interval_ms_check
      CHECK (scan_interval_ms BETWEEN 500 AND 300000);
  END IF;
END
$$;
