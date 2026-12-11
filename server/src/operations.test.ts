import { beforeEach, describe, expect, it, vi } from "vitest";

const { poolQueryMock, bybitRequestMock, auditMock } = vi.hoisted(() => ({
  poolQueryMock: vi.fn(),
  bybitRequestMock: vi.fn(),
  auditMock: vi.fn(),
}));

vi.mock("./db.js", () => ({
  pool: { query: poolQueryMock, connect: vi.fn() },
}));
vi.mock("./bybit.js", () => ({ bybitRequest: bybitRequestMock }));
vi.mock("./audit.js", () => ({ insertStandaloneAuditEvent: auditMock }));

import { executeBotOperation, type BotOperationRow } from "./operations.js";

function makeOperation(overrides: Partial<BotOperationRow> = {}): BotOperationRow {
  return {
    id: "op-1",
    operation_type: "bybit_server_time",
    status: "pending",
    payload: {},
    result: null,
    created_by: "admin",
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

describe("bot operation execution", () => {
  beforeEach(() => {
    poolQueryMock.mockReset();
    bybitRequestMock.mockReset();
    auditMock.mockReset();
  });

  it("completes a bybit_server_time operation with the Bybit result", async () => {
    bybitRequestMock.mockResolvedValue({
      retCode: 0,
      retMsg: "OK",
      result: { timeSecond: "1700000000", timeNano: "1700000000000000000" },
      latencyMs: 12,
      rateLimit: { limit: null, remaining: null, resetAt: null },
    });
    poolQueryMock.mockResolvedValue({
      rows: [{ id: "op-1", status: "completed", result: { bybit: { latencyMs: 12 } } }],
    });

    const result = await executeBotOperation(makeOperation(), "admin", "req-1");

    expect(bybitRequestMock).toHaveBeenCalledWith("GET", "/v5/market/time");
    expect(result.status).toBe("completed");
    const [query, params] = poolQueryMock.mock.calls[0] as [string, unknown[]];
    expect(query).toContain("SET status = $2");
    expect(params[0]).toBe("op-1");
    expect(params[1]).toBe("completed");
  });

  it("marks an operation failed when the Bybit request rejects", async () => {
    bybitRequestMock.mockRejectedValue(new Error("Could not connect to Bybit"));
    poolQueryMock.mockResolvedValue({
      rows: [{ id: "op-1", status: "failed", result: { error: "Could not connect to Bybit" } }],
    });

    const result = await executeBotOperation(makeOperation(), "admin", undefined);

    expect(result.status).toBe("failed");
    const [, params] = poolQueryMock.mock.calls[0] as [string, unknown[]];
    expect(params[1]).toBe("failed");
    expect(JSON.parse(params[2] as string)).toMatchObject({ error: "Could not connect to Bybit" });
  });

  it("acknowledges a stop_bot operation with an audit event", async () => {
    poolQueryMock.mockResolvedValue({
      rows: [{ id: "op-2", status: "completed", result: { acknowledged: true } }],
    });

    const result = await executeBotOperation(makeOperation({ id: "op-2", operation_type: "stop_bot" }), "admin", undefined);

    expect(auditMock).toHaveBeenCalledWith(
      undefined,
      "admin",
      "bot_stop_operation_acknowledged",
      "success",
      expect.objectContaining({ operationId: "op-2" }),
    );
    expect(result.status).toBe("completed");
  });

  it("fails an unsupported operation type without throwing", async () => {
    poolQueryMock.mockResolvedValue({ rows: [{ id: "op-3", status: "failed" }] });

    const result = await executeBotOperation(makeOperation({ id: "op-3", operation_type: "unknown_op" }), null, undefined);

    expect(result.status).toBe("failed");
  });
});
