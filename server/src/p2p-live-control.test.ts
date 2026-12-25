import { beforeEach, describe, expect, it, vi } from "vitest";

const { clientQueryMock, releaseMock } = vi.hoisted(() => ({
  clientQueryMock: vi.fn(),
  releaseMock: vi.fn(),
}));

vi.mock("./db.js", () => ({
  pool: {
    connect: vi.fn(async () => ({
      query: clientQueryMock,
      release: releaseMock,
    })),
    query: vi.fn(),
  },
}));

vi.mock("./config.js", () => ({
  config: {
    p2pScanIntervalMs: 10_000,
    p2pResumeAutomaticRepricing: true,
    p2pAutoScanEnabled: true,
    bybitApiKey: "test-key",
    bybitApiSecret: "test-secret",
  },
}));

vi.mock("./p2p.js", () => ({
  verifyP2PLivePermissions: vi.fn(async () => ({ ownAdCount: 1, paymentMethodCount: 1 })),
}));

import { config } from "./config.js";
import { resetP2PLiveModeAtStartup, setP2PAutomaticRepricing } from "./p2p-live.js";

describe("P2P live-mode restart safety", () => {
  beforeEach(() => {
    clientQueryMock.mockReset();
    releaseMock.mockReset();
    (config as { p2pResumeAutomaticRepricing: boolean }).p2pResumeAutomaticRepricing = true;
    clientQueryMock.mockImplementation(async (query: string) => {
      if (query.includes("SELECT live_enabled")) {
        return {
          rows: [{ live_enabled: true, emergency_stopped: false, auto_repricing_enabled: true }],
        };
      }
      return { rows: [], rowCount: 1 };
    });
  });

  it("resumes LIVE and automatic repricing after restart when enabled", async () => {
    await resetP2PLiveModeAtStartup();

    const disarmQuery = clientQueryMock.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("SET live_enabled = FALSE"));
    expect(disarmQuery).toBeUndefined();
    expect(clientQueryMock.mock.calls.some(([, params]) =>
      Array.isArray(params) && params.includes("p2p_live_mode_resumed"))).toBe(true);
    expect(clientQueryMock).toHaveBeenCalledWith("COMMIT");
    expect(releaseMock).toHaveBeenCalledOnce();
  });

  it("still resumes after restart when an emergency STOP was active", async () => {
    clientQueryMock.mockImplementation(async (query: string) => {
      if (query.includes("SELECT live_enabled")) {
        return {
          rows: [{ live_enabled: false, emergency_stopped: true, auto_repricing_enabled: false }],
        };
      }
      return { rows: [], rowCount: 1 };
    });
    await resetP2PLiveModeAtStartup();

    const disarmQuery = clientQueryMock.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("SET live_enabled = FALSE"));
    expect(disarmQuery).toBeDefined();
    expect(clientQueryMock.mock.calls.some(([query]) =>
      typeof query === "string" && query.includes("p2p_live_mode_resumed"))).toBe(false);
  });

  it("disarms LIVE and automatic repricing at startup by default", async () => {
    (config as { p2pResumeAutomaticRepricing: boolean }).p2pResumeAutomaticRepricing = false;
    await resetP2PLiveModeAtStartup();

    const disarmQuery = clientQueryMock.mock.calls.find(([query]) =>
      typeof query === "string" && query.includes("SET live_enabled = FALSE"));
    expect(disarmQuery?.[0]).toContain("auto_repricing_enabled = FALSE");
    expect(disarmQuery?.[1]).toEqual([10_000]);
    expect(clientQueryMock).toHaveBeenCalledWith("COMMIT");
    expect(releaseMock).toHaveBeenCalledOnce();
  });

  it("clears pause reasons left by removed price guards", async () => {
    await resetP2PLiveModeAtStartup();

    expect(clientQueryMock.mock.calls.some(([query]) =>
      typeof query === "string"
      && query.includes("UPDATE public.p2p_ad_repricing_configs")
      && query.includes("pause_reason = NULL"))).toBe(true);
  });

  it("refuses to enable automatic repricing without a verified managed ad", async () => {
    await expect(setP2PAutomaticRepricing("admin", true)).rejects.toMatchObject({
      statusCode: 409,
      message: "Add and verify at least one advertisement ID before enabling Auto",
    });
    expect(clientQueryMock.mock.calls.some(([query]) =>
      typeof query === "string" && query.includes("FROM public.target_advertisements"))).toBe(true);
    expect(clientQueryMock.mock.calls.some(([query]) =>
      typeof query === "string" && query.includes("SET auto_repricing_enabled = $1"))).toBe(false);
    expect(releaseMock).toHaveBeenCalledOnce();
  });
});
