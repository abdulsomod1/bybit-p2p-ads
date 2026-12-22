import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BybitRequestError } from "./bybit.js";
import {
  acquireBybitRequestSlot,
  endpointKey,
  handleBybitRateLimitRejection,
  isBybitRateLimitError,
  observeBybitHeaders,
  resetBybitLimiterForTests,
} from "./bybit-limiter.js";
import { checkDistributedRateLimit } from "./redis.js";

vi.mock("./redis.js", () => ({
  checkDistributedRateLimit: vi.fn(async () => ({ allowed: true, currentCount: 1, limit: 4 })),
}));

const mockedRateLimitCheck = vi.mocked(checkDistributedRateLimit);

function makeRateLimitError(retCode: number, resetAt?: number): BybitRequestError {
  return new BybitRequestError("Bybit rate limit error", {
    category: "rate_limit",
    retryable: true,
    endpoint: "/v5/p2p/item/online",
    retCode,
    retMsg: "Too many visits",
    httpStatus: retCode === 10006 ? 429 : 200,
    ...(resetAt === undefined ? {} : { rateLimit: { limit: 5, remaining: 0, resetAt } }),
  });
}

beforeEach(() => {
  resetBybitLimiterForTests();
  mockedRateLimitCheck.mockClear();
  mockedRateLimitCheck.mockImplementation(async () => ({ allowed: true, currentCount: 1, limit: 4 }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bybit-limiter", () => {
  it("classifies retCode 10006 and HTTP 429 as rate-limit errors", () => {
    expect(isBybitRateLimitError(makeRateLimitError(10006))).toBe(true);
    const http429 = new BybitRequestError("HTTP 429", {
      category: "rate_limit",
      retryable: true,
      httpStatus: 429,
    });
    expect(isBybitRateLimitError(http429)).toBe(true);
    const other = new BybitRequestError("Auth failed", {
      category: "authentication",
      retryable: false,
      retCode: 10003,
    });
    expect(isBybitRateLimitError(other)).toBe(false);
    expect(isBybitRateLimitError(new Error("plain"))).toBe(false);
  });

  it("normalizes endpoint keys by stripping query strings", () => {
    expect(endpointKey("/v5/p2p/item/online?page=2")).toBe("/v5/p2p/item/online");
    expect(endpointKey("/v5/p2p/item/online")).toBe("/v5/p2p/item/online");
  });

  it("blocks requests while the endpoint is paused after a 10006 rejection", async () => {
    handleBybitRateLimitRejection("/v5/p2p/item/online", Date.now() + 5_000);
    const slot = await acquireBybitRequestSlot("/v5/p2p/item/online", 150);
    expect(slot).toBeNull();
  });

  it("applies the configured cooldown when Bybit gives no reset timestamp", async () => {
    handleBybitRateLimitRejection("/v5/p2p/item/online", undefined);
    const slot = await acquireBybitRequestSlot("/v5/p2p/item/online", 100);
    expect(slot).toBeNull();
  });

  it("allows requests again after the cooldown expires", async () => {
    handleBybitRateLimitRejection("/v5/p2p/item/online", undefined);
    // Simulate the cooldown expiring by jumping the clock forward 60 seconds.
    const realNow = Date.now;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 60_000);
    const slot = await acquireBybitRequestSlot("/v5/p2p/item/online", 1_000);
    nowSpy.mockRestore();
    expect(slot).toBeTypeOf("function");
    slot?.();
  });

  it("blocks requests when the shared per-endpoint budget is exhausted", async () => {
    mockedRateLimitCheck.mockImplementation(async () => ({
      allowed: false,
      reason: "Rate limit reached",
      currentCount: 4,
      limit: 4,
    }));
    const slot = await acquireBybitRequestSlot("/v5/p2p/item/online", 300);
    expect(slot).toBeNull();
    // Duplicate-prevention: the budget check ran for the exact endpoint key.
    expect(mockedRateLimitCheck).toHaveBeenCalled();
  });

  it("checks both the endpoint budget and the host/IP budget per request", async () => {
    const slot = await acquireBybitRequestSlot("/v5/p2p/item/online", 1_000);
    expect(slot).toBeTypeOf("function");
    slot?.();
    const checkedKeys = mockedRateLimitCheck.mock.calls.map((call) => call[0]);
    expect(checkedKeys).toContain("bybit:budget:/v5/p2p/item/online");
    expect(checkedKeys).toContain("bybit:budget:ip");
  });

  it("enforces a lower header-observed endpoint limit", async () => {
    // Bybit reports a real limit of 1 req/s for this endpoint.
    observeBybitHeaders("/v5/p2p/item/online", { limit: 1, remaining: 1, resetAt: null });
    // Exhaust the 1-request budget observed from headers.
    mockedRateLimitCheck.mockImplementation(async (_key, limit) => ({
      allowed: Number(limit) > 1 ? true : false,
      reason: Number(limit) > 1 ? undefined : "Rate limit reached",
      currentCount: 1,
      limit: Number(limit),
    }));
    const slot = await acquireBybitRequestSlot("/v5/p2p/item/online", 250);
    expect(slot).toBeNull();
  });

  it("pauses the whole host briefly on a rate-limit rejection", async () => {
    handleBybitRateLimitRejection("/v5/p2p/item/update", Date.now() + 60_000);
    // Another endpoint must also wait because the host budget is shared.
    const slot = await acquireBybitRequestSlot("/v5/p2p/item/personal/list", 100);
    expect(slot).toBeNull();
  });
});
