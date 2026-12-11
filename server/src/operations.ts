import { logger } from "./logger.js";
import { pool } from "./db.js";
import { bybitRequest } from "./bybit.js";
import { insertStandaloneAuditEvent } from "./audit.js";

export type BotOperationRow = {
  id: string;
  operation_type: string;
  status: string;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

/**
 * Executes a bot operation and persists its final status so operations never
 * remain "pending" forever. `bybit_server_time` performs a real Bybit public
 * API call; `stop_bot` records an audited acknowledgement.
 */
export async function executeBotOperation(
  operation: BotOperationRow,
  actor: string | null,
  requestId: string | undefined,
): Promise<BotOperationRow> {
  const startedAt = Date.now();
  let status = "completed";
  let result: Record<string, unknown> = {};
  try {
    if (operation.operation_type === "bybit_server_time") {
      const response = await bybitRequest("GET", "/v5/market/time");
      result = {
        bybit: {
          retCode: response.retCode,
          retMsg: response.retMsg,
          timeSecond: (response.result as { timeSecond?: string } | undefined)?.timeSecond ?? null,
          timeNano: (response.result as { timeNano?: string } | undefined)?.timeNano ?? null,
          latencyMs: response.latencyMs,
        },
        durationMs: Date.now() - startedAt,
      };
    } else if (operation.operation_type === "stop_bot") {
      result = {
        acknowledged: true,
        message: "Stop requested. Use the EMERGENCY STOP control to disarm live advertisement updates.",
        durationMs: Date.now() - startedAt,
      };
      await insertStandaloneAuditEvent(requestId, actor ?? "system", "bot_stop_operation_acknowledged", "success", {
        operationId: operation.id,
      });
    } else {
      status = "failed";
      result = { error: `Unsupported operation type: ${operation.operation_type}` };
    }
  } catch (error) {
    status = "failed";
    result = {
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    };
    logger.warn({
      operationId: operation.id,
      operationType: operation.operation_type,
      errorName: error instanceof Error ? error.name : "UnknownError",
    }, "Bot operation execution failed");
  }
  const updated = await pool.query(
    `UPDATE bot_operations
     SET status = $2, result = $3::jsonb, updated_at = NOW()
     WHERE id = $1
     RETURNING id, operation_type, status, payload, result, created_by, created_at, updated_at`,
    [operation.id, status, JSON.stringify(result)],
  );
  return updated.rows[0] as BotOperationRow;
}
