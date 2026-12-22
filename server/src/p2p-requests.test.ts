import { beforeEach, describe, expect, it, vi } from "vitest";

const { bybitRequestMock } = vi.hoisted(() => ({
  bybitRequestMock: vi.fn(),
}));

vi.mock("./bybit.js", () => {
  class BybitRequestError extends Error {
    constructor(
      message: string,
      readonly options: {
        category: "authentication" | "permission" | "ip_whitelist" | "invalid_parameters" | "timestamp"
          | "rate_limit" | "network" | "timeout" | "http" | "api" | "invalid_response" | "configuration";
        retryable: boolean;
        retCode?: number;
        httpStatus?: number;
        rateLimit?: { limit: number | null; remaining: number | null; resetAt: number | null };
      },
    ) {
      super(message);
      this.name = "BybitRequestError";
    }
  }

  return { BybitRequestError, bybitRequest: bybitRequestMock };
});

vi.mock("./config.js", () => ({
  config: {
    bybitApiKey: "test-key",
    bybitApiSecret: "test-secret",
    bybitMaxRetries: 3,
    bybitRetryBaseDelayMs: 1000,
    bybitRetryMaxDelayMs: 30000,
    p2pOwnAdsCacheTtlMs: 5000,
    p2pMaxOnlinePages: 3,
  },
}));

vi.mock("./redis.js", () => ({
  getCachedMarketData: async () => null,
  setCachedMarketData: async () => undefined,
}));

import { BybitRequestError } from "./bybit.js";
import {
  clearOwnAdsCacheForTests,
  fetchCompetitorAds,
  fetchOwnAds,
  getBybitRateLimitStatus,
  scanP2PMarket,
  updateP2PAd,
  type P2PUpdatePayload,
} from "./p2p.js";

const successResponse = {
  retCode: 0,
  retMsg: "OK",
  result: { count: 0, items: [] },
  latencyMs: 1,
  rateLimit: { limit: 10, remaining: 9, resetAt: null },
};

const updatePayload: P2PUpdatePayload = {
  id: "123",
  priceType: "0",
  premium: "",
  price: "100",
  minAmount: "10",
  maxAmount: "1000",
  remark: "",
  tradingPreferenceSet: {},
  paymentIds: ["14"],
  actionType: "MODIFY",
  quantity: "1",
  paymentPeriod: "15",
};

describe("P2P request retry policy", () => {
  beforeEach(() => {
    bybitRequestMock.mockReset();
    clearOwnAdsCacheForTests();
  });

  it.each([
    ["rate limit", { category: "rate_limit" as const, retryable: true, retCode: 10006 }],
    ["network timeout", { category: "timeout" as const, retryable: true }],
  ])("retries a transient read after a %s response", async (_label, options) => {
    bybitRequestMock
      .mockRejectedValueOnce(new BybitRequestError("temporary failure", options))
      .mockResolvedValueOnce(successResponse);

    await expect(fetchOwnAds("BTC", "0")).resolves.toEqual([]);
    expect(bybitRequestMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry authentication failures", async () => {
    bybitRequestMock.mockRejectedValue(
      new BybitRequestError("permission denied", {
        category: "permission",
        retryable: false,
        retCode: 10005,
      }),
    );

    await expect(fetchOwnAds("BTC", "0")).rejects.toThrow("permission denied");
    expect(bybitRequestMock).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed or mismatched own-ad data before processing it", async () => {
    bybitRequestMock.mockResolvedValue({
      ...successResponse,
      result: {
        count: 1,
        items: [{
          id: "123",
          tokenId: "USDT",
          currencyId: "NGN",
          side: "0",
          price: "100",
          status: 10,
        }],
      },
    });

    await expect(fetchOwnAds("BTC", "0")).rejects.toMatchObject({
      options: { category: "invalid_response", retryable: false },
      message: expect.stringContaining("response validation"),
    });
  });

  it("accepts documented online ads without a status field", async () => {
    bybitRequestMock.mockResolvedValue({
      ...successResponse,
      result: {
        count: 1,
        items: [{
          id: "123",
          userId: 456,
          nickName: "seller",
          tokenId: "BTC",
          currencyId: "NGN",
          side: 0,
          price: "100",
          lastQuantity: "1",
          minAmount: "10",
          maxAmount: "100",
          payments: ["14"],
          recentOrderNum: 0,
          recentExecuteRate: 100,
          isOnline: true,
          lastLogoutTime: "0",
          authTag: ["GA"],
          paymentPeriod: 15,
          tradingPreferenceSet: null,
        }],
      },
    });

    await expect(fetchCompetitorAds("BTC", "0")).resolves.toMatchObject([
      { id: "123", status: 10, tradingPreferenceSet: undefined },
    ]);
    expect(bybitRequestMock).toHaveBeenCalledWith(
      "POST",
      "/v5/p2p/item/online",
      { tokenId: "BTC", currencyId: "NGN", side: "0", page: "1", size: "300" },
    );
  });

  it("reports safe validation paths for malformed online-ad responses", async () => {
    bybitRequestMock.mockResolvedValue({
      ...successResponse,
      result: {
        count: 1,
        items: [{
          tokenId: "USDT",
          currencyId: "NGN",
          side: 1,
          price: "100",
        }],
      },
    });

    await expect(fetchCompetitorAds("USDT", "1")).rejects.toThrow("items.0.id (invalid_type)");
  });

  it("does not retry an advertisement update after an ambiguous failure", async () => {
    bybitRequestMock.mockRejectedValue(
      new BybitRequestError("request timed out", { category: "timeout", retryable: true }),
    );

    await expect(updateP2PAd(updatePayload)).rejects.toThrow("request timed out");
    expect(bybitRequestMock).toHaveBeenCalledTimes(1);
  });

  it("backs off and retries an explicitly rate-limited update response", async () => {
    bybitRequestMock
      .mockRejectedValueOnce(new BybitRequestError("too many visits", {
        category: "rate_limit",
        retryable: true,
        retCode: 10006,
      }))
      .mockResolvedValueOnce({
        ...successResponse,
        result: { needSecurityRisk: false },
      });

    await expect(updateP2PAd(updatePayload)).resolves.toMatchObject({ retCode: 0 });
    expect(bybitRequestMock).toHaveBeenCalledTimes(2);
  });
});

describe("P2P market scanning scope and rate-limit status", () => {
  beforeEach(() => {
    bybitRequestMock.mockReset();
    clearOwnAdsCacheForTests();
  });

  it("scans only the target advertisement's market when a scope is provided", async () => {
    bybitRequestMock.mockImplementation(async (method: string, path: string) => {
      const result = path === "/v5/p2p/item/personal/list"
        ? { count: 0, items: [] }
        : { count: 0, items: [] };
      return {
        retCode: 0,
        retMsg: "OK",
        result,
        latencyMs: 1,
        rateLimit: { limit: 10, remaining: 9, resetAt: null },
      };
    });

    await scanP2PMarket(600, new Map(), 30, { tokenId: "BTC", side: "0" });

    const bodies = bybitRequestMock.mock.calls.map(([, , body]) => body as { tokenId?: string; side?: string });
    // Only BTC/NGN buy-side requests are issued; USDT and sell-side are never reached.
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body.tokenId).toBe("BTC");
      expect(body.side).toBe("0");
    }
  });

  it("exposes the latest observed Bybit rate-limit headers", async () => {
    bybitRequestMock.mockResolvedValue({
      retCode: 0,
      retMsg: "OK",
      result: { count: 0, items: [] },
      latencyMs: 1,
      rateLimit: { limit: 10, remaining: 3, resetAt: 1234 },
    });

    await fetchCompetitorAds("BTC", "0");

    const status = getBybitRateLimitStatus();
    expect(status.remaining).toBe(3);
    expect(status.limit).toBe(10);
    expect(status.observedAt).not.toBeNull();
    expect(status.endpoint).toBe("/v5/p2p/item/online");
  });
});

