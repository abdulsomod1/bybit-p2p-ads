import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("session cookie configuration", () => {
  it("always requires secure cookies in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_COOKIE_SECURE", "false");
    vi.resetModules();

    const { config } = await import("./config.js");

    expect(config.secureCookie).toBe(true);
  });

  it("allows insecure cookies for local HTTP development when explicitly disabled", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SESSION_COOKIE_SECURE", "false");
    vi.resetModules();

    const { config } = await import("./config.js");

    expect(config.secureCookie).toBe(false);
  });

  it("allows a 500 millisecond scan interval and rejects faster intervals", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("P2P_SCAN_INTERVAL_MS", "500");
    vi.resetModules();

    const { config, validateProductionConfig } = await import("./config.js");

    expect(config.p2pScanIntervalMs).toBe(500);
    expect(() => validateProductionConfig()).not.toThrow();

    vi.stubEnv("P2P_SCAN_INTERVAL_MS", "499");
    vi.resetModules();
    const invalidConfig = await import("./config.js");

    expect(() => invalidConfig.validateProductionConfig())
      .toThrow("P2P_SCAN_INTERVAL_MS must be an integer between 500 and 300000");
  });
});
