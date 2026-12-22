import { config } from "./config.js";
import { logger } from "./logger.js";
import { checkDistributedRateLimit } from "./redis.js";

/**
 * Centralized Bybit API rate limiter.
 *
 * Bybit documents that rate limits are per endpoint and per UID/IP and are
 * published in each response via X-Bapi-Limit headers. This module therefore:
 * - never assumes one universal limit; budgets are per endpoint,
 * - learns the real per-endpoint limit from response headers when present,
 * - coordinates across workers/processes through Redis counters,
 * - pauses all traffic to an endpoint (and briefly the whole host) after 10006.
 */

/** Learned real limits per endpoint (path only, without query). */
const observedEndpointLimits = new Map<string, number>();

/** Millisecond timestamp until which an endpoint (or "*": host) stays paused. */
const cooldowns = new Map<string, number>();

const ENDPOINT_BUDGET_PREFIX = "bybit:budget:";
const IP_BUDGET_KEY = "bybit:budget:ip";
const HOST_COOLDOWN_KEY = "*";

export function endpointKey(path: string): string {
  return path.split("?")[0] ?? path;
}

function localCooldownRemainingMs(key: string): number {
  const until = cooldowns.get(key);
  if (until === undefined) return 0;
  const remaining = until - Date.now();
  if (remaining <= 0) {
    cooldowns.delete(key);
    return 0;
  }
  return remaining;
}

/** Pause one endpoint (or the whole host when path is "*") for durationMs. */
export function pauseEndpoint(path: string, durationMs: number, reason: string): void {
  const key = path === HOST_COOLDOWN_KEY ? HOST_COOLDOWN_KEY : endpointKey(path);
  const until = Date.now() + Math.max(0, durationMs);
  if (until > (cooldowns.get(key) ?? 0)) {
    cooldowns.set(key, until);
    logger.warn(
      { endpoint: key, pauseMs: Math.round(durationMs), reason },
      "Bybit endpoint paused by the centralized rate limiter",
    );
  }
}

export function pauseHost(durationMs: number, reason: string): void {
  pauseEndpoint(HOST_COOLDOWN_KEY, durationMs, reason);
}

/** True when the error is a Bybit rate-limit rejection (retCode 10006 / HTTP 429). */
export function isBybitRateLimitError(error: unknown): boolean {
  if (!(error instanceof Error) || !("options" in error)) return false;
  const options = (error as { options?: { retCode?: number; httpStatus?: number } }).options;
  if (!options || typeof options !== "object") return false;
  return options.retCode === 10006 || options.httpStatus === 429;
}

/** Record the real limits Bybit reported for this endpoint (headers are truth). */
export function observeBybitHeaders(
  path: string,
  rateLimit: { limit: number | null; remaining: number | null; resetAt: number | null } | undefined,
): void {
  if (!rateLimit) return;
  const key = endpointKey(path);
  if (rateLimit.limit !== null && rateLimit.limit > 0) {
    const previous = observedEndpointLimits.get(key);
    // Keep the most restrictive observed limit for this endpoint.
    if (previous === undefined || rateLimit.limit < previous) {
      observedEndpointLimits.set(key, rateLimit.limit);
      logger.info(
        { endpoint: key, observedLimit: rateLimit.limit },
        "Learned Bybit endpoint rate limit from response headers",
      );
    }
  }
  if (rateLimit.remaining === 0 && rateLimit.resetAt !== null && rateLimit.resetAt > Date.now()) {
    pauseEndpoint(key, rateLimit.resetAt + 50 - Date.now(), "Bybit rate-limit reset timestamp");
  }
}

function effectiveEndpointBudget(path: string): number {
  const observed = observedEndpointLimits.get(endpointKey(path));
  // The configured default is a conservative ceiling; a smaller header-observed
  // limit always wins. We never inflate beyond what Bybit reported.
  return Math.max(1, observed !== undefined
    ? Math.min(observed, config.bybitDefaultEndpointRps)
    : config.bybitDefaultEndpointRps);
}

/**
 * Handle a rate-limit rejection: pause the endpoint (and briefly the host)
 * using Bybit's reset timestamp when available, else the configured cooldown.
 */
export function handleBybitRateLimitRejection(
  path: string,
  resetAt: number | null | undefined,
): void {
  const key = endpointKey(path);
  const now = Date.now();
  const resetPauseMs = resetAt && resetAt > now ? resetAt + 50 - now : null;
  const pauseMs = resetPauseMs ?? config.bybitRateLimitCooldownMs;
  pauseEndpoint(key, pauseMs, "Bybit retCode 10006 rate limit");
  // The host/IP budget is shared across endpoints; a 10006 on one endpoint
  // suggests the shared budget may be exhausted, so pause the host briefly.
  pauseHost(Math.min(pauseMs, 2_000), "Shared Bybit budget likely exhausted");
}

/** Minimal in-process counting semaphore for concurrent request gating. */
class Semaphore {
  private inFlight = 0;
  private readonly waiters: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async acquire(): Promise<() => void> {
    if (this.inFlight < this.limit) {
      this.inFlight += 1;
      return () => this.release();
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.inFlight += 1;
    return () => this.release();
  }

  private release(): void {
    this.inFlight -= 1;
    this.waiters.shift()?.();
  }
}

const concurrencyGate = new Semaphore(config.bybitMaxConcurrentRequests);

/**
 * Acquire permission to send one request to `path`. Resolves with a release
 * function, or null when the slot could not be obtained within maxWaitMs.
 * Enforces, in order: process concurrency, endpoint/host cooldowns, the shared
 * per-endpoint budget, and the shared host/IP budget (Redis-coordinated).
 */
export async function acquireBybitRequestSlot(
  path: string,
  maxWaitMs = 30_000,
): Promise<(() => void) | null> {
  const key = endpointKey(path);
  const deadline = Date.now() + maxWaitMs;

  while (true) {
    if (Date.now() >= deadline) return null;

    const hostPauseMs = localCooldownRemainingMs(HOST_COOLDOWN_KEY);
    if (hostPauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(hostPauseMs, 500)));
      continue;
    }
    const endpointPauseMs = localCooldownRemainingMs(key);
    if (endpointPauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(endpointPauseMs, 500)));
      continue;
    }

    const release = await concurrencyGate.acquire();
    try {
      // Shared per-endpoint budget (Redis when available, else in-memory).
      const endpointDecision = await checkDistributedRateLimit(
        `${ENDPOINT_BUDGET_PREFIX}${key}`,
        effectiveEndpointBudget(key),
        1,
      );
      if (!endpointDecision.allowed) {
        release();
        await new Promise((resolve) => setTimeout(resolve, 200));
        continue;
      }
      // Shared host/IP budget: Bybit's documented 600 requests / 5 seconds.
      const ipDecision = await checkDistributedRateLimit(
        IP_BUDGET_KEY,
        config.bybitIpLimitRequests,
        Math.max(1, Math.round(config.bybitIpLimitWindowMs / 1_000)),
      );
      if (!ipDecision.allowed) {
        release();
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      return release;
    } catch (releaseError) {
      release();
      throw releaseError;
    }
  }
}

/** Reset all local limiter state (used by tests). */
export function resetBybitLimiterForTests(): void {
  observedEndpointLimits.clear();
  cooldowns.clear();
}
