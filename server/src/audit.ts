import type { PoolClient } from "pg";
import { pool } from "./db.js";

/** Inserts an audit event using a pool connection (no open transaction). */
export async function insertStandaloneAuditEvent(
  requestId: string | undefined,
  actor: string,
  action: string,
  result: string,
  details: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO public.audit_events (request_id, actor, action, result, details)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [requestId ?? null, actor, action, result, JSON.stringify(details)],
  );
}

/** Inserts an audit event on an existing transaction client. */
export async function insertAuditEvent(
  client: PoolClient,
  requestId: string | undefined,
  actor: string,
  action: string,
  result: string,
  details: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO public.audit_events (request_id, actor, action, result, details)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [requestId ?? null, actor, action, result, JSON.stringify(details)],
  );
}
