import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const configDirectory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(configDirectory, "../../.env") });

export const MIN_P2P_SCAN_INTERVAL_MS = 500;
export const MAX_P2P_SCAN_INTERVAL_MS = 300_000;

const nodeEnv = process.env.NODE_ENV ?? "development";
const bybitBaseUrl = process.env.BYBIT_BASE_URL?.trim();
const defaultBybitBaseUrl = process.env.BYBIT_TESTNET === "true"
  ? "https://api-testnet.bybit.com"
  : "https://api.bybit.com";

function requiredSecret(name: string): string {
  const value = process.env[name];
  if (!value || value.length < 32) {
    throw new Error(`${name} must be set to at least 32 characters`);
  }
  return value;
}

export const config = {
  nodeEnv,
  port: Number(process.env.PORT ?? 4000),
  clientOrigin: process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
  databaseUrl: process.env.DATABASE_URL ?? "",
  jwtSecret: process.env.JWT_SECRET ?? "development-only-secret-change-before-production",
  adminUsername: process.env.ADMIN_USERNAME ?? "admin",
  adminPassword: process.env.ADMIN_PASSWORD ?? "",
  secureCookie: nodeEnv === "production" || process.env.SESSION_COOKIE_SECURE === "true",
  bybitApiKey: process.env.BYBIT_API_KEY ?? "",
  bybitApiSecret: process.env.BYBIT_API_SECRET ?? "",
  bybitTestnet: process.env.BYBIT_TESTNET === "true",
  bybitBaseUrl: (bybitBaseUrl || defaultBybitBaseUrl).replace(/\/$/, ""),
  redisUrl: process.env.REDIS_URL?.trim() ?? "",
  redisMarketDataTtlSec: Number(process.env.REDIS_MARKET_DATA_TTL_SEC ?? 0.5),
  redisEnabled: process.env.REDIS_ENABLED !== "false" && Boolean(process.env.REDIS_URL?.trim()),
  p2pAutoScanEnabled: process.env.P2P_AUTO_SCAN !== "false",
  p2pScanIntervalMs: Number(process.env.P2P_SCAN_INTERVAL_MS ?? 5_000),
  p2pLargeChangeThresholdNgn: Number(process.env.P2P_LARGE_CHANGE_THRESHOLD_NGN ?? 600),
  p2pLiveMinPriceNgn: process.env.P2P_LIVE_MIN_PRICE_NGN?.trim() ?? "",
  p2pLiveMaxPriceNgn: process.env.P2P_LIVE_MAX_PRICE_NGN?.trim() ?? "",
  p2pLiveMaxChangeNgn: process.env.P2P_LIVE_MAX_CHANGE_NGN?.trim() || "2000",
  p2pMaximumUpdatesPerAdPerMinute: Number(process.env.P2P_MAX_UPDATES_PER_AD_PER_MINUTE ?? 1),
  p2pMaximumUpdatesPerDay: Number(process.env.P2P_MAX_UPDATES_PER_DAY ?? 100),
  p2pMaximumMarketDataAgeMs: Number(
    process.env.P2P_MAX_MARKET_DATA_AGE_MS
      ?? Math.max(Number(process.env.P2P_SCAN_INTERVAL_MS ?? 5_000) * 3, 15_000),
  ),
  p2pReferenceMaximumAgeDays: Number(process.env.P2P_REFERENCE_MAX_AGE_DAYS ?? 30),
  // Resume LIVE mode + automatic repricing after a restart when they were enabled
  // before shutdown. DRY-RUN remains the default safety mode when false.
  p2pResumeAutomaticRepricing: process.env.P2P_RESUME_AUTO_REPRICING === "true",
  // Transient scan failures are tolerated until this many consecutive cycles fail
  // before automatic repricing is paused in the database.
  p2pScanFailuresBeforePause: Number(process.env.P2P_SCAN_FAILURES_BEFORE_PAUSE ?? 3),
  // Default minimum margin percent used when a target advertisement is verified and
  // no repricing configuration exists yet. "0" = exact-match following is permitted.
  p2pDefaultMinimumMarginPercent: process.env.P2P_DEFAULT_MIN_MARGIN_PERCENT?.trim() || "0",
  // When true the scanner only polls the target advertisement's market each cycle,
  // which is the fastest Bybit-compliant polling strategy.
  p2pScanTargetMarketOnly: process.env.P2P_SCAN_TARGET_MARKET_ONLY !== "false",
  // ---- Centralized Bybit API rate limiting (see bybit-limiter.ts) ----
  // Maximum concurrent in-flight requests to Bybit from this process.
  bybitMaxConcurrentRequests: Number(process.env.BYBIT_MAX_CONCURRENT_REQUESTS ?? 2),
  // Per-endpoint conservative default budget (requests per second per UID).
  // Bybit documents that API limits are per endpoint and per UID and publishes
  // them via X-Bapi-Limit headers; until a real limit is observed for an
  // endpoint, this conservative default is enforced instead of an assumption.
  bybitDefaultEndpointRps: Number(process.env.BYBIT_DEFAULT_ENDPOINT_RPS ?? 4),
  // Documented Bybit host-level IP limit: 600 requests per 5-second window.
  bybitIpLimitRequests: Number(process.env.BYBIT_IP_LIMIT_REQUESTS ?? 600),
  bybitIpLimitWindowMs: Number(process.env.BYBIT_IP_LIMIT_WINDOW_MS ?? 5000),
  // Retry policy for transient failures and rate-limit (retCode 10006) errors.
  bybitMaxRetries: Number(process.env.BYBIT_MAX_RETRIES ?? 3),
  bybitRetryBaseDelayMs: Number(process.env.BYBIT_RETRY_BASE_DELAY_MS ?? 1_000),
  bybitRetryMaxDelayMs: Number(process.env.BYBIT_RETRY_MAX_DELAY_MS ?? 30_000),
  // Cooldown applied after a rate-limit response when Bybit does not provide a
  // usable X-Bapi-Limit-Reset-Timestamp value.
  bybitRateLimitCooldownMs: Number(process.env.BYBIT_RATE_LIMIT_COOLDOWN_MS ?? 30_000),
  // ---- Caching ----
  // How long an own-ads (/v5/p2p/item/personal/list) response may be reused
  // before it must be fetched again. Prevents the same ~23 advertisements from
  // being re-fetched many times per second.
  p2pOwnAdsCacheTtlMs: Number(process.env.P2P_OWN_ADS_CACHE_TTL_MS ?? 5_000),
  // Upper bound on how many /v5/p2p/item/online pages are fetched per market
  // per scan (page size is 300 ads). Best-price competitors appear first in
  // Bybit's ordering, so a bounded page count preserves accurate comparisons.
  p2pMaxOnlinePages: Number(process.env.P2P_MAX_ONLINE_PAGES ?? 3),
  // ---- Price safety ----
  // Maximum relative deviation (%) between an advertisement's current price
  // and a proposed price. Proposals beyond this deviation are rejected before
  // any live update is attempted (defense against data glitches producing
  // multi-million-NGN price jumps).
  p2pMaxPriceDeviationPercent: Number(process.env.P2P_MAX_PRICE_DEVIATION_PERCENT ?? 10),
  // ---- Update execution ----
  // Concurrent advertisement-update executions (1 = fully serialized, safest).
  p2pUpdateConcurrency: Number(process.env.P2P_UPDATE_CONCURRENCY ?? 1),
};

export function validateProductionConfig(): void {
  if (!Number.isSafeInteger(config.p2pScanIntervalMs)
    || config.p2pScanIntervalMs < MIN_P2P_SCAN_INTERVAL_MS
    || config.p2pScanIntervalMs > MAX_P2P_SCAN_INTERVAL_MS) {
    throw new Error(`P2P_SCAN_INTERVAL_MS must be an integer between ${MIN_P2P_SCAN_INTERVAL_MS} and ${MAX_P2P_SCAN_INTERVAL_MS}`);
  }
  if (!Number.isFinite(config.p2pLargeChangeThresholdNgn) || config.p2pLargeChangeThresholdNgn < 0) {
    throw new Error("P2P_LARGE_CHANGE_THRESHOLD_NGN must be a non-negative number");
  }
  if (!Number.isSafeInteger(config.p2pMaximumUpdatesPerAdPerMinute)
    || config.p2pMaximumUpdatesPerAdPerMinute < 1
    || config.p2pMaximumUpdatesPerAdPerMinute > 2) {
    throw new Error("P2P_MAX_UPDATES_PER_AD_PER_MINUTE must be an integer between 1 and 2");
  }
  if (!Number.isSafeInteger(config.p2pMaximumUpdatesPerDay)
    || config.p2pMaximumUpdatesPerDay < 1) {
    throw new Error("P2P_MAX_UPDATES_PER_DAY must be a positive integer");
  }
  if (!Number.isSafeInteger(config.p2pMaximumMarketDataAgeMs)
    || config.p2pMaximumMarketDataAgeMs < config.p2pScanIntervalMs) {
    throw new Error("P2P_MAX_MARKET_DATA_AGE_MS must be at least P2P_SCAN_INTERVAL_MS");
  }
  if (!Number.isSafeInteger(config.p2pReferenceMaximumAgeDays)
    || config.p2pReferenceMaximumAgeDays < 1) {
    throw new Error("P2P_REFERENCE_MAX_AGE_DAYS must be a positive integer");
  }
  if (!Number.isSafeInteger(config.p2pScanFailuresBeforePause)
    || config.p2pScanFailuresBeforePause < 1) {
    throw new Error("P2P_SCAN_FAILURES_BEFORE_PAUSE must be a positive integer");
  }
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/.test(config.p2pDefaultMinimumMarginPercent)
    || Number(config.p2pDefaultMinimumMarginPercent) > 100) {
    throw new Error("P2P_DEFAULT_MIN_MARGIN_PERCENT must be between 0 and 100 with at most 4 decimals");
  }
  // ---- Centralized rate limiter settings ----
  if (!Number.isSafeInteger(config.bybitMaxConcurrentRequests)
    || config.bybitMaxConcurrentRequests < 1
    || config.bybitMaxConcurrentRequests > 20) {
    throw new Error("BYBIT_MAX_CONCURRENT_REQUESTS must be an integer between 1 and 20");
  }
  if (!Number.isFinite(config.bybitDefaultEndpointRps)
    || config.bybitDefaultEndpointRps <= 0
    || config.bybitDefaultEndpointRps > 50) {
    throw new Error("BYBIT_DEFAULT_ENDPOINT_RPS must be a positive number of at most 50");
  }
  if (!Number.isSafeInteger(config.bybitIpLimitRequests) || config.bybitIpLimitRequests < 1) {
    throw new Error("BYBIT_IP_LIMIT_REQUESTS must be a positive integer");
  }
  if (!Number.isSafeInteger(config.bybitIpLimitWindowMs) || config.bybitIpLimitWindowMs < 1_000) {
    throw new Error("BYBIT_IP_LIMIT_WINDOW_MS must be an integer of at least 1000 milliseconds");
  }
  if (!Number.isSafeInteger(config.bybitMaxRetries) || config.bybitMaxRetries < 0 || config.bybitMaxRetries > 10) {
    throw new Error("BYBIT_MAX_RETRIES must be an integer between 0 and 10");
  }
  if (!Number.isSafeInteger(config.bybitRetryBaseDelayMs) || config.bybitRetryBaseDelayMs < 100) {
    throw new Error("BYBIT_RETRY_BASE_DELAY_MS must be an integer of at least 100 milliseconds");
  }
  if (!Number.isSafeInteger(config.bybitRetryMaxDelayMs) || config.bybitRetryMaxDelayMs < config.bybitRetryBaseDelayMs) {
    throw new Error("BYBIT_RETRY_MAX_DELAY_MS must be an integer at least BYBIT_RETRY_BASE_DELAY_MS");
  }
  if (!Number.isSafeInteger(config.bybitRateLimitCooldownMs) || config.bybitRateLimitCooldownMs < 1_000) {
    throw new Error("BYBIT_RATE_LIMIT_COOLDOWN_MS must be an integer of at least 1000 milliseconds");
  }
  // ---- Caching settings ----
  if (!Number.isSafeInteger(config.p2pOwnAdsCacheTtlMs) || config.p2pOwnAdsCacheTtlMs < 0
    || config.p2pOwnAdsCacheTtlMs > 60_000) {
    throw new Error("P2P_OWN_ADS_CACHE_TTL_MS must be an integer between 0 and 60000");
  }
  if (!Number.isSafeInteger(config.p2pMaxOnlinePages) || config.p2pMaxOnlinePages < 1
    || config.p2pMaxOnlinePages > 100) {
    throw new Error("P2P_MAX_ONLINE_PAGES must be an integer between 1 and 100");
  }
  // ---- Price safety settings ----
  if (!Number.isFinite(config.p2pMaxPriceDeviationPercent)
    || config.p2pMaxPriceDeviationPercent <= 0
    || config.p2pMaxPriceDeviationPercent > 100) {
    throw new Error("P2P_MAX_PRICE_DEVIATION_PERCENT must be a number between 0 (exclusive) and 100");
  }
  // ---- Update execution settings ----
  if (!Number.isSafeInteger(config.p2pUpdateConcurrency)
    || config.p2pUpdateConcurrency < 1
    || config.p2pUpdateConcurrency > 5) {
    throw new Error("P2P_UPDATE_CONCURRENCY must be an integer between 1 and 5");
  }
  if (config.nodeEnv === "production") {
    requiredSecret("JWT_SECRET");
    requiredSecret("ADMIN_PASSWORD");
    if (!config.databaseUrl) throw new Error("DATABASE_URL is required");
  }
}
