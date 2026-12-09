import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("API session requests", () => {
  it("sends the HttpOnly session cookie with every API request", async () => {
    let requestInit: RequestInit | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestInit = init;
      return new Response(JSON.stringify({ user: { username: "admin", role: "admin" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }));

    await api.me();

    expect(requestInit?.credentials).toBe("include");
    expect(new Headers(requestInit?.headers).get("Content-Type")).toBe("application/json");
  });

  it("clears the frontend session on protected-route 401 responses", async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", { dispatchEvent });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: { code: "UNAUTHENTICATED", message: "Authentication required" },
    }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })));

    await expect(api.p2pAds()).rejects.toMatchObject({
      name: "ApiRequestError",
      status: 401,
      code: "UNAUTHENTICATED",
      message: "Authentication required",
    });
    expect(dispatchEvent).toHaveBeenCalledOnce();
    expect(dispatchEvent.mock.calls[0]?.[0]).toMatchObject({
      type: "bybit-p2p-session-expired",
    });
  });

  it("does not treat invalid login credentials as an expired session", async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal("window", { dispatchEvent });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: { code: "INVALID_CREDENTIALS", message: "Invalid username or password" },
    }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })));

    await expect(api.login("admin", "incorrect-password"))
      .rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
});
