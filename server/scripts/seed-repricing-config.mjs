// Temporary seed for the mock own ad (id 900001) in repricing validation.
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const configDirectory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(configDirectory, "../../.env") });

const connectionString = process.argv[2] || process.env.DATABASE_URL;
const pool = new pg.Pool({
  connectionString,
  max: 2,
  ssl: connectionString.includes(".neon.tech") ? { rejectUnauthorized: true } : undefined,
});

try {
  await pool.query(
    `INSERT INTO public.p2p_ad_repricing_configs (
       ad_id, token_id, currency_id, side, enabled, reference_price,
       minimum_margin_percent, competitive_offset_ngn, minimum_difference_ngn,
       minimum_competitor_liquidity_ngn, min_recent_order_num, min_recent_execute_rate,
       pricing_parameters_updated_at, updated_by
     ) VALUES ('900001', 'USDT', 'NGN', 1, TRUE, NULL, NULL, 0, 0.01, 0, 0, 0, NOW(), 'validation-seed')
     ON CONFLICT (ad_id) DO UPDATE SET
       enabled = TRUE,
       reference_price = NULL,
       minimum_margin_percent = NULL,
       competitive_offset_ngn = 0,
       minimum_difference_ngn = 0.01,
       pricing_parameters_updated_at = NOW(),
       pause_reason = NULL,
       paused_at = NULL`,
  );
  process.stdout.write("SEED_OK\n");
} finally {
  await pool.end();
}
