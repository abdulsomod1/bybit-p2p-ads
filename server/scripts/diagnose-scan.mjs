// Temporary read-only diagnostic for the market-scanning pipeline investigation.
import fs from "node:fs";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const configDirectory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(configDirectory, "../../.env") });

const outputLines = [];
const emit = (line) => {
  outputLines.push(line);
  process.stdout.write(`${line}\n`);
};

const pool = new pg.Pool({
  connectionString:
    process.argv[2]
    || process.env.DATABASE_URL
    || undefined,
  max: 2,
  ssl: (process.argv[2] ?? process.env.DATABASE_URL ?? "").includes(".neon.tech")
    ? { rejectUnauthorized: true }
    : undefined,
});

emit(`Connected with: ${(process.argv[2] ?? process.env.DATABASE_URL ?? "").replace(/:[^:@/]+@/, ":****@")}`);

const queries = {
  scan_run_count: "SELECT COUNT(*)::int AS count FROM public.p2p_scan_runs",
  latest_scan_runs:
    "SELECT id, started_at, completed_at, proposal_count, large_change_count, duration_ms, api_call_count, updated_count, failed_update_count FROM public.p2p_scan_runs ORDER BY started_at DESC LIMIT 5",
  proposal_count: "SELECT COUNT(*)::int AS count FROM public.p2p_price_proposals",
  live_control:
    "SELECT live_enabled, emergency_stopped, auto_repricing_enabled, scan_interval_ms, scan_interval_source, permissions_verified_at FROM public.p2p_live_control WHERE id = 1",
  target_ads:
    "SELECT bybit_ad_id, asset, fiat_currency, current_price, is_active, verification_status, last_verified_at, last_successful_update_at, updated_at FROM public.target_advertisements ORDER BY created_at DESC LIMIT 3",
  repricing_configs:
    "SELECT ad_id, token_id, side, enabled, reference_price, minimum_margin_percent, pause_reason, pricing_parameters_updated_at FROM public.p2p_ad_repricing_configs",
  recent_audit:
    "SELECT actor, action, result, created_at FROM public.audit_events ORDER BY created_at DESC LIMIT 12",
  audit_counts:
    "SELECT action, COUNT(*)::int AS count FROM public.audit_events GROUP BY action ORDER BY count DESC LIMIT 10",
  schema_columns:
    "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('p2p_scan_runs','p2p_price_proposals','p2p_live_control','p2p_ad_repricing_configs','target_advertisements') ORDER BY table_name, column_name",
  repricing_all:
    "SELECT ad_id, token_id, currency_id, side, enabled, reference_price, minimum_margin_percent, competitive_offset_ngn, minimum_difference_ngn, minimum_competitor_liquidity_ngn, min_recent_order_num, min_recent_execute_rate, pricing_parameters_updated_at, pause_reason, paused_at FROM public.p2p_ad_repricing_configs LIMIT 3",
};

try {
  for (const [label, sql] of Object.entries(queries)) {
    try {
      const result = await pool.query(sql);
      emit(`\n=== ${label} ===`);
      emit(JSON.stringify(result.rows, null, 2));
    } catch (error) {
      emit(`\n=== ${label} === ERROR: ${error.message}`);
    }
  }
} finally {
  await pool.end();
  fs.writeFileSync(
    process.argv[3]
      ? process.argv[3]
      : path.resolve(configDirectory, "../../diagnose-result.json.txt"),
    outputLines.join("\n"),
  );
}

