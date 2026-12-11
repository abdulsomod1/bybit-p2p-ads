import { beforeEach, describe, expect, it, vi } from "vitest";

const { clientQueryMock, poolQueryMock, scanP2PMarketMock, getActiveTargetAdIdMock } = vi.hoisted(() => ({
  clientQueryMock: vi.fn(),
  poolQueryMock: vi.fn(),
  scanP2PMarketMock: vi.fn(),
  getActiveTargetAdIdMock: vi.fn(),
}));

vi.mock("./db.js", () => ({
  pool: {
    query: poolQueryMock,
    connect: vi.fn(async () => ({
      query: clientQueryMock,
      release: vi.fn(),
    })),
  },
}));

vi.mock("./config.js", () => ({
  config: {
    p2pAutoScanEnabled: true,
    p2pScanIntervalMs: 500,
    p2pLargeChangeThresholdNgn: 600,
    p2pReferenceMaximumAgeDays: 30,
    bybitApiKey: "test-key",
    bybitApiSecret: "test-secret",
    p2pScanFailuresBeforePause: 3,
    p2pScanTargetMarketOnly: false,
  },
  MIN_P2P_SCAN_INTERVAL_MS: 500,
}));

vi.mock("./p2p.js", () => ({
  ngnUnits: (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole) * 10n ** 10n + BigInt(fraction.padEnd(10, "0"));
  },
  scanP2PMarket: scanP2PMarketMock,
}));

vi.mock("./target-ad.js", () => ({
  getActiveTargetAd: vi.fn(async () => ({
    bybitAdId: "123",
    asset: "BTC",
    fiatCurrency: "NGN",
  })),
  getActiveTargetAdId: getActiveTargetAdIdMock,
}));

import { config } from "./config.js";
import {
  clearAutomaticRepricingPause,
  configureAutomaticProposalHandler,
  getP2PScannerStatus,
  scanAndStoreP2PProposals,
  startP2PScanner,
} from "./p2p-monitor.js";

const proposal = {
  tokenId: "BTC" as const,
  currencyId: "NGN" as const,
  side: "1" as const,
  ownAdId: "123",
  currentPrice: "100",
  competitorAdId: "456",
  competitorNickname: "verified merchant",
  competitorAuthTags: ["VA"],
  proposedPrice: "99",
  priceDeltaNgn: "1",
  largeChange: false,
  matchingPaymentTypes: ["14"],
  estimatedProfitPerToken: "10",
  projectedMarginPercent: "10",
  minimumProfitablePrice: "95",
  minimumDifferenceNgn: "1",
};

function configureDatabase(emergencyStopped: boolean): void {
  poolQueryMock.mockImplementation(async (query: string) => {
    if (query.includes("FROM public.p2p_ad_repricing_configs")) {
      return {
        rows: [{
          ad_id: proposal.ownAdId,
          token_id: proposal.tokenId,
          currency_id: proposal.currencyId,
          side: 1,
          enabled: true,
          reference_price: "90",
          minimum_margin_percent: "5",
          competitive_offset_ngn: "1",
          minimum_difference_ngn: "1",
          minimum_competitor_liquidity_ngn: "0",
          min_recent_order_num: 0,
          min_recent_execute_rate: "0",
          pricing_parameters_updated_at: new Date(),
          pause_reason: null,
        }],
      };
    }
    if (query.includes("FROM public.p2p_live_control")) {
      return {
        rows: [{
          live_enabled: true,
          emergency_stopped: emergencyStopped,
          auto_repricing_enabled: true,
        }],
      };
    }
    return { rows: [], rowCount: 1 };
  });
  clientQueryMock.mockImplementation(async (query: string) => {
    if (query.includes("INSERT INTO p2p_price_proposals")) {
      return {
        rows: [{
          id: "proposal-id",
          created_at: new Date(),
          execution_status: "dry_run",
          execution_message: "",
        }],
      };
    }
    return { rows: [], rowCount: 1 };
  });
  scanP2PMarketMock.mockResolvedValue({
    proposals: [proposal],
    metrics: {
      requestCount: 1,
      totalLatencyMs: 10,
      averageLatencyMs: 10,
      rateLimitWarnings: 0,
    },
  });
  // Return the own ad ID used in test proposals so the automatic worker accepts it
  getActiveTargetAdIdMock.mockResolvedValue("123");
}

describe("automatic P2P proposal execution", () => {
  beforeEach(() => {
    // Set mock return value BEFORE reset so the mock configuration persists
    getActiveTargetAdIdMock.mockResolvedValue("123");
    poolQueryMock.mockReset();
    clientQueryMock.mockReset();
    scanP2PMarketMock.mockReset();
    // Don't reset getActiveTargetAdIdMock here as we set it above
  });

  it("applies eligible proposals through the automatic handler without manual approval", async () => {
    configureDatabase(false);
    const automaticHandler = vi.fn(async () => ({
      status: "updated" as const,
      message: "Bybit accepted and verified the new advertisement price.",
    }));
    configureAutomaticProposalHandler(automaticHandler);

    const [result] = await scanAndStoreP2PProposals();

    expect(automaticHandler).toHaveBeenCalledWith("proposal-id");
    expect(result.executionStatus).toBe("updated");
  });

  it("does not dispatch updates while emergency STOP is active", async () => {
    configureDatabase(true);
    const automaticHandler = vi.fn(async () => ({
      status: "updated" as const,
      message: "Bybit accepted and verified the new advertisement price.",
    }));
    configureAutomaticProposalHandler(automaticHandler);

    const [result] = await scanAndStoreP2PProposals();

    expect(automaticHandler).not.toHaveBeenCalled();
    expect(result.executionStatus).toBe("dry_run");
  });

  it("keeps market scans responsive while an advertisement update is pending", async () => {
    configureDatabase(false);
    let finishUpdate: ((outcome: {
      status: "updated";
      message: string;
    }) => void) | undefined;
    const automaticHandler = vi.fn(() => new Promise<{
      status: "updated";
      message: string;
    }>((resolve) => {
      finishUpdate = resolve;
    }));
    configureAutomaticProposalHandler(automaticHandler);

    await expect(scanAndStoreP2PProposals(false)).resolves.toHaveLength(1);
    expect(automaticHandler).toHaveBeenCalledTimes(1);
    finishUpdate?.({
      status: "updated",
      message: "Bybit accepted and verified the new advertisement price.",
    });
  });

  it("does not submit a second automatic update for an ad already in flight", async () => {
    configureDatabase(false);
    let finishUpdate: ((outcome: {
      status: "updated";
      message: string;
    }) => void) | undefined;
    const automaticHandler = vi.fn(() => new Promise<{
      status: "updated";
      message: string;
    }>((resolve) => {
      finishUpdate = resolve;
    }));
    configureAutomaticProposalHandler(automaticHandler);

    await scanAndStoreP2PProposals(false);
    expect(automaticHandler).toHaveBeenCalledTimes(1);

    const [nextScanProposal] = await scanAndStoreP2PProposals(false);
    expect(automaticHandler).toHaveBeenCalledTimes(1);
    expect(nextScanProposal.executionStatus).toBe("skipped");
    finishUpdate?.({
      status: "updated",
      message: "Bybit accepted and verified the new advertisement price.",
    });
  });

  it("schedules another scan after a temporary scan failure", async () => {
    vi.useFakeTimers();
    let configurationReads = 0;
    poolQueryMock.mockImplementation(async (query: string) => {
      if (query.includes("FROM public.p2p_ad_repricing_configs")) {
        configurationReads += 1;
        if (configurationReads === 1) throw new Error("temporary database error");
        return { rows: [] };
      }
      if (query.includes("SELECT scan_interval_ms")) {
        return { rows: [{ scan_interval_ms: 500 }] };
      }
      if (query.includes("FROM public.p2p_live_control")) {
        return {
          rows: [{ live_enabled: false, emergency_stopped: false, auto_repricing_enabled: false }],
        };
      }
      return { rows: [], rowCount: 1 };
    });
    clientQueryMock.mockResolvedValue({ rows: [], rowCount: 1 });
    scanP2PMarketMock.mockResolvedValue({
      proposals: [],
      metrics: { requestCount: 0, totalLatencyMs: 0, averageLatencyMs: 0, rateLimitWarnings: 0 },
    });

    const stop = startP2PScanner();
    try {
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
      expect(configurationReads).toBe(1);

      await vi.advanceTimersByTimeAsync(500);
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
      expect(configurationReads).toBe(2);
    } finally {
      stop();
      clearAutomaticRepricingPause();
      vi.useRealTimers();
    }
  });
});

describe("P2P scanner status tracking", () => {
  beforeEach(() => {
    getActiveTargetAdIdMock.mockResolvedValue("123");
    poolQueryMock.mockReset();
    clientQueryMock.mockReset();
    scanP2PMarketMock.mockReset();
  });

  it("updates completion status and target-ad tracking after a successful scan", async () => {
    configureDatabase(false);
    const before = getP2PScannerStatus();
    configureAutomaticProposalHandler(vi.fn(async () => ({
      status: "updated" as const,
      message: "Bybit accepted and verified the new advertisement price.",
    })));

    await scanAndStoreP2PProposals();

    const status = getP2PScannerStatus();
    expect(status.totalScansCompleted).toBe(before.totalScansCompleted + 1);
    expect(status.lastScanStartedAt).not.toBeNull();
    expect(status.lastScanCompletedAt).not.toBeNull();
    expect(status.lastScanDurationMs).toBeGreaterThanOrEqual(0);
    expect(status.lastScanProposalCount).toBe(1);
    expect(status.totalProposalsRecorded).toBe(before.totalProposalsRecorded + 1);
    expect(status.consecutiveFailures).toBe(0);
    expect(status.lastScanError).toBeNull();
    expect(status.lastTargetAdId).toBe("123");
    expect(status.lastScanFailedAt).toBe(before.lastScanFailedAt);
  });

  it("records scan failures with the error message and a consecutive-failure counter", async () => {
    poolQueryMock.mockImplementation(async () => {
      throw new Error("database unavailable");
    });

    await expect(scanAndStoreP2PProposals()).rejects.toThrow("database unavailable");

    const status = getP2PScannerStatus();
    expect(status.lastScanFailedAt).not.toBeNull();
    expect(status.lastScanError).toBe("database unavailable");
    expect(status.consecutiveFailures).toBeGreaterThan(0);
    expect(status.totalScansFailed).toBeGreaterThan(0);
    expect(status.lastScanStartedAt).not.toBeNull();
  });

  it("marks the scheduler as stopped after the stop function is called", async () => {
    vi.useFakeTimers();
    poolQueryMock.mockImplementation(async (query: string) => {
      if (query.includes("SELECT scan_interval_ms")) {
        return { rows: [{ scan_interval_ms: 500 }] };
      }
      if (query.includes("FROM public.p2p_live_control")) {
        return {
          rows: [{ live_enabled: false, emergency_stopped: false, auto_repricing_enabled: false }],
        };
      }
      return { rows: [], rowCount: 1 };
    });
    clientQueryMock.mockResolvedValue({ rows: [], rowCount: 1 });
    scanP2PMarketMock.mockResolvedValue({
      proposals: [],
      metrics: { requestCount: 0, totalLatencyMs: 0, averageLatencyMs: 0, rateLimitWarnings: 0 },
    });

    const stop = startP2PScanner();
    try {
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
      expect(getP2PScannerStatus().running).toBe(true);
      expect(getP2PScannerStatus().configured).toBe(true);
      expect(getP2PScannerStatus().startedAt).not.toBeNull();
    } finally {
      stop();
      clearAutomaticRepricingPause();
      vi.useRealTimers();
    }

    const status = getP2PScannerStatus();
    expect(status.running).toBe(false);
    expect(status.nextScanScheduledAt).toBeNull();
  });

  it("reports an unconfigured scanner when credentials are missing", () => {
    poolQueryMock.mockImplementation(async () => ({ rows: [], rowCount: 1 }));
    const originalKey = config.bybitApiKey;
    const originalSecret = config.bybitApiSecret;
    (config as { bybitApiKey: string }).bybitApiKey = "";
    (config as { bybitApiSecret: string }).bybitApiSecret = "";
    try {
      const stop = startP2PScanner();
      stop();
      const status = getP2PScannerStatus();
      expect(status.configured).toBe(false);
      expect(status.running).toBe(false);
    } finally {
      (config as { bybitApiKey: string }).bybitApiKey = originalKey;
      (config as { bybitApiSecret: string }).bybitApiSecret = originalSecret;
    }
  });
});


describe("P2P scanner resilience after transient failures", () => {
  beforeEach(() => {
    getActiveTargetAdIdMock.mockResolvedValue("123");
    poolQueryMock.mockReset();
    clientQueryMock.mockReset();
    scanP2PMarketMock.mockReset();
  });

  it("tolerates transient failures and pauses automatic repricing only at the threshold", async () => {
    vi.useFakeTimers();
    let configReads = 0;
    let pauseUpdates = 0;
    poolQueryMock.mockImplementation(async (query: string) => {
      if (query.includes("FROM public.p2p_ad_repricing_configs")) {
        configReads += 1;
        throw new Error("temporary database error");
      }
      if (query.includes("auto_repricing_enabled = FALSE")) {
        pauseUpdates += 1;
      }
      if (query.includes("SELECT scan_interval_ms")) {
        return { rows: [{ scan_interval_ms: 500 }] };
      }
      return { rows: [], rowCount: 1 };
    });
    clientQueryMock.mockResolvedValue({ rows: [], rowCount: 1 });
    scanP2PMarketMock.mockResolvedValue({
      proposals: [],
      metrics: { requestCount: 0, totalLatencyMs: 0, averageLatencyMs: 0, rateLimitWarnings: 0 },
    });

    const stop = startP2PScanner();
    try {
      const settle = async () => {
        for (let index = 0; index < 30; index += 1) await Promise.resolve();
      };
      await settle();
      expect(getP2PScannerStatus().consecutiveFailures).toBe(1);
      expect(pauseUpdates).toBe(0);

      await vi.advanceTimersByTimeAsync(500);
      await settle();
      expect(getP2PScannerStatus().consecutiveFailures).toBe(2);
      expect(pauseUpdates).toBe(0);

      await vi.advanceTimersByTimeAsync(500);
      await settle();
      expect(getP2PScannerStatus().consecutiveFailures).toBe(3);
      // Reaching the configured threshold pauses automatic repricing in the DB.
      expect(pauseUpdates).toBeGreaterThan(0);
    } finally {
      stop();
      clearAutomaticRepricingPause();
      vi.useRealTimers();
    }
  });
});
