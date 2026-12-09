import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";

vi.mock("./config.js", () => ({
  config: { jwtSecret: "test-session-secret-with-more-than-thirty-two-characters" },
}));

import { issueToken, requireAuth, requireRole, type AuthUser } from "./auth.js";

const secret = "test-session-secret-with-more-than-thirty-two-characters";

function makeRequest(session?: string): Request {
  return { cookies: session ? { session } : {} } as Request;
}

function makeResponse() {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  return {
    response: { status, json } as unknown as Response,
    status,
    json,
  };
}

describe("session authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("accepts a valid signed session cookie and attaches its user", () => {
    const user: AuthUser = { username: "admin", role: "admin" };
    const request = makeRequest(issueToken(user));
    const { response, status } = makeResponse();
    const next = vi.fn();

    requireAuth(request, response, next);

    expect(request.authUser).toEqual(user);
    expect(next).toHaveBeenCalledOnce();
    expect(status).not.toHaveBeenCalled();
  });

  it("rejects a missing cookie with the unauthenticated response", () => {
    const { response, status, json } = makeResponse();
    const next = vi.fn();

    requireAuth(makeRequest(), response, next);

    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith({
      error: { code: "UNAUTHENTICATED", message: "Authentication required" },
    });
    expect(next).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid", "not-a-jwt"],
    ["expired", jwt.sign(
      { username: "admin", role: "admin" },
      secret,
      { expiresIn: "-1s", issuer: "bybit-p2p-bot" },
    )],
  ])("rejects an %s session cookie", (_label, token) => {
    const { response, status, json } = makeResponse();
    const next = vi.fn();

    requireAuth(makeRequest(token), response, next);

    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith({
      error: { code: "INVALID_SESSION", message: "Session is invalid or expired" },
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("does not convert downstream route exceptions into authentication errors", () => {
    const request = makeRequest(issueToken({ username: "admin", role: "admin" }));
    const { response, status } = makeResponse();
    const error = new Error("route failed");

    expect(() => requireAuth(request, response, () => { throw error; })).toThrow(error);
    expect(status).not.toHaveBeenCalled();
  });

  it("enforces role checks after authentication", () => {
    const { response, status, json } = makeResponse();
    const next = vi.fn();

    requireRole("admin")(
      { authUser: { username: "viewer", role: "viewer" } } as Request,
      response,
      next,
    );

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({
      error: { code: "FORBIDDEN", message: "Insufficient permissions" },
    });
    expect(next).not.toHaveBeenCalled();
  });
});
