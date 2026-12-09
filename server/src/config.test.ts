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
});
