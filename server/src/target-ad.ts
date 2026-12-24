import type { PoolClient } from "pg";
import { logger } from "./logger.js";
import { pool } from "./db.js";

import { BybitRequestError, type BybitErrorCategory } from "./bybit.js";
import { fetchP2PAdDetails, fetchOwnAds, type P2PAd } from "./p2p.js";

export type TargetAdVerificationStatus =
  | "pending"
  | "verified"
  | "verification_failed"
  | "not_found"
  | "ownership_invalid";

export type TargetAdvertisement = {
  id: string;
  bybitAdId: string;
  asset: string | null;
  fiatCurrency: string | null;
  currentPrice: string | null;
  isActive: boolean;
  verificationStatus: TargetAdVerificationStatus;
  lastVerifiedAt: string | null;
  lastSuccessfulUpdateAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TargetAdStatus =
  | "not_configured"
  | "verification_pending"
  | "verified"
  | "active"
  | "disabled"
  | "advertisement_not_found"
  | "ownership_verification_failed"
  | "update_failed";

export type TargetAdState = {
  status: TargetAdStatus;
  targetAd: TargetAdvertisement | null;
  configuredTargetAdId: string | null;
  isAutomaticManagementEnabled: boolean;
};

type TargetAdRow = {
  id: string;
  bybit_ad_id: string;
  asset: string | null;
  fiat_currency: string | null;
  current_price: string | null;
  is_active: boolean;
  verification_status: TargetAdVerificationStatus;
  last_verified_at: Date | null;
  last_successful_update_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

function mapRow(row: TargetAdRow): TargetAdvertisement {
  return {
    id: row.id,
    bybitAdId: row.bybit_ad_id,
    asset: row.asset,
    fiatCurrency: row.fiat_currency,
    currentPrice: row.current_price === null ? null : String(row.current_price),
    isActive: row.is_active,
    verificationStatus: row.verification_status,
    lastVerifiedAt: row.last_verified_at
      ? new Date(row.last_verified_at).toISOString()
      : null,
    lastSuccessfulUpdateAt: row.last_successful_update_at
      ? new Date(row.last_successful_update_at).toISOString()
      : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export class TargetAdError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly pauseAdvertisement = false,
  ) {
    super(message);
    this.name = "TargetAdError";
  }
}

export type TargetAdVerificationFailure = {
  statusCode: number;
  code: string;
  category?: BybitErrorCategory;
  message: string;
};

export function mapTargetAdVerificationFailure(error: unknown): TargetAdVerificationFailure {
  if (error instanceof TargetAdError) {
    return {
      statusCode: error.statusCode,
      code: "TARGET_AD_VERIFICATION_FAILED",
      message: error.message,
    };
  }
  if (error instanceof BybitRequestError) {
    return {
      statusCode: 502,
      code: `BYBIT_${error.options.category.toUpperCase()}`,
      category: error.options.category,
      message: error.message,
    };
  }
  return {
    statusCode: 503,
    code: "TARGET_AD_VERIFICATION_FAILED",
    message: "Target ad verification failed",
  };
}

async function insertAuditEvent(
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

export async function getTargetAdState(): Promise<TargetAdState> {
  const result = await pool.query(
    `SELECT id, bybit_ad_id, asset, fiat_currency, current_price,
            is_active, verification_status, last_verified_at,
            last_successful_update_at, created_at, updated_at
     FROM public.target_advertisements
     ORDER BY created_at DESC
     LIMIT 1`,
  );
  const row = result.rows[0] as TargetAdRow | undefined;

  // Get the configured target ad ID from the active row
  const configuredTargetAdId = row?.bybit_ad_id ?? null;

  // Get automatic management status from live control
  const liveControl = await pool.query(
    `SELECT auto_repricing_enabled FROM public.p2p_live_control WHERE id = 1`,
  );
  const isAutoEnabled = liveControl.rows[0]?.auto_repricing_enabled ?? false;

  if (!row) {
    return {
      status: "not_configured",
      targetAd: null,
      configuredTargetAdId: null,
      isAutomaticManagementEnabled: isAutoEnabled,
    };
  }

  const targetAd = mapRow(row);

  // IMPORTANT: Check verification_status BEFORE is_active.
  // Statuses like 'not_found' and 'ownership_invalid' should be shown
  // even when the ad is deactivated, so users know the problem exists.

  if (row.verification_status === "pending") {
    return {
      status: "verification_pending",
      targetAd,
      configuredTargetAdId,
      isAutomaticManagementEnabled: isAutoEnabled,
    };
  }

  if (row.verification_status === "not_found") {
    return {
      status: "advertisement_not_found",
      targetAd,
      configuredTargetAdId,
      isAutomaticManagementEnabled: isAutoEnabled,
    };
  }

  if (row.verification_status === "ownership_invalid") {
    return {
      status: "ownership_verification_failed",
      targetAd,
      configuredTargetAdId,
      isAutomaticManagementEnabled: isAutoEnabled,
    };
  }

  if (row.verification_status === "verification_failed") {
    return {
      status: "update_failed",
      targetAd,
      configuredTargetAdId,
      isAutomaticManagementEnabled: isAutoEnabled,
    };
  }

  // If is_active is false, the ad was manually disabled
  if (!row.is_active) {
    return {
      status: "disabled",
      targetAd,
      configuredTargetAdId,
      isAutomaticManagementEnabled: isAutoEnabled,
    };
  }

  // verified status - check if automatic management is truly enabled
  if (row.is_active && row.verification_status === "verified") {
    return {
      status: isAutoEnabled ? "active" : "verified",
      targetAd,
      configuredTargetAdId,
      isAutomaticManagementEnabled: isAutoEnabled,
    };
  }

  return {
    status: "not_configured",
    targetAd: null,
    configuredTargetAdId: null,
    isAutomaticManagementEnabled: isAutoEnabled,
  };
}

export async function verifyAndSetTargetAd(
  actor: string,
  bybitAdId: string,
  requestId?: string,
): Promise<TargetAdvertisement> {
  // Step 1: Validate the ad ID format
  if (!/^\d{1,32}$/.test(bybitAdId)) {
    throw new TargetAdError("Target Advertisement ID must be 1-32 digits");
  }

  // Step 2: Fetch the advertisement from Bybit using the authenticated account
  let targetAd: P2PAd;
  try {
    targetAd = await fetchP2PAdDetails(bybitAdId);
  } catch (error) {
    // Step 3: Handle advertisement not found
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (
      errorMessage.includes("not found") ||
      errorMessage.includes("Invalid") ||
      errorMessage.includes("retCode") ||
      errorMessage.includes("ret_msg")
    ) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO public.target_advertisements
            (bybit_ad_id, asset, fiat_currency, current_price, is_active, verification_status, last_verified_at)
           VALUES ($1, NULL, NULL, NULL, FALSE, 'not_found', NOW())
           ON CONFLICT (bybit_ad_id) DO UPDATE SET
             is_active = FALSE,
             verification_status = 'not_found',
             last_verified_at = NOW(),
             updated_at = NOW()`,
          [bybitAdId],
        );
        await insertAuditEvent(client, requestId, actor, "target_ad_verification", "failed", {
          bybitAdId,
          reason: "Advertisement not found on Bybit",
        });
        await client.query("COMMIT");
      } catch (dbError) {
        await client.query("ROLLBACK");
        throw dbError;
      } finally {
        client.release();
      }
      throw new TargetAdError(
        `Advertisement ${bybitAdId} was not found on Bybit`,
        404,
      );
    }
    throw error;
  }

  // Step 4: Verify ownership - check if ad belongs to authenticated account
  const ownAds = await fetchOwnAds(targetAd.tokenId as "BTC" | "USDT", targetAd.side as "0" | "1");
  const belongsToAccount = ownAds.some((ad) => ad.id === bybitAdId);

  if (!belongsToAccount) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO public.target_advertisements
          (bybit_ad_id, asset, fiat_currency, current_price, is_active, verification_status, last_verified_at)
         VALUES ($1, $2, $3, $4, FALSE, 'ownership_invalid', NOW())
         ON CONFLICT (bybit_ad_id) DO UPDATE SET
           is_active = FALSE,
           verification_status = 'ownership_invalid',
           last_verified_at = NOW(),
           updated_at = NOW()`,
        [bybitAdId, targetAd.tokenId, targetAd.currencyId, targetAd.price],
      );
      await insertAuditEvent(client, requestId, actor, "target_ad_verification", "failed", {
        bybitAdId,
        reason: "Advertisement does not belong to the authenticated Bybit account",
        tokenId: targetAd.tokenId,
        currencyId: targetAd.currencyId,
        side: targetAd.side,
      });
      await client.query("COMMIT");
    } catch (dbError) {
      await client.query("ROLLBACK");
      throw dbError;
    } finally {
      client.release();
    }
    throw new TargetAdError(
      `Advertisement ${bybitAdId} does not belong to the authenticated Bybit account`,
      403,
    );
  }

  // Step 5: Save the verified target ad in the database
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Deactivate all other target ads first
    await client.query(
      `UPDATE public.target_advertisements
       SET is_active = FALSE, updated_at = NOW()
       WHERE is_active = TRUE`,
    );

    // Insert or update the target ad
    const result = await client.query(
      `INSERT INTO public.target_advertisements
        (bybit_ad_id, asset, fiat_currency, current_price, is_active, verification_status, last_verified_at)
       VALUES ($1, $2, $3, $4, TRUE, 'verified', NOW())
       ON CONFLICT (bybit_ad_id) DO UPDATE SET
         asset = EXCLUDED.asset,
         fiat_currency = EXCLUDED.fiat_currency,
         current_price = EXCLUDED.current_price,
         is_active = TRUE,
         verification_status = 'verified',
         last_verified_at = NOW(),
         updated_at = NOW()
       RETURNING id, bybit_ad_id, asset, fiat_currency, current_price,
                 is_active, verification_status, last_verified_at,
                 last_successful_update_at, created_at, updated_at`,
      [bybitAdId, targetAd.tokenId, targetAd.currencyId, targetAd.price],
    );

    const row = result.rows[0] as TargetAdRow;

    // Keep an enabled internal record for the verified target. Price and margin
    // references are not used; the scanner follows the best compatible ad.
    await client.query(
      `INSERT INTO public.p2p_ad_repricing_configs (
         ad_id, token_id, currency_id, side, enabled, reference_price,
         minimum_margin_percent, competitive_offset_ngn, minimum_difference_ngn,
         minimum_competitor_liquidity_ngn, min_recent_order_num, min_recent_execute_rate,
         pricing_parameters_updated_at, pause_reason, paused_at, updated_by, updated_at
       ) VALUES ($1, $2, $3, $4, TRUE, NULL, NULL, '0', '0.01', '0', 0, '0', NOW(), NULL, NULL, $5, NOW())
       ON CONFLICT (ad_id) DO UPDATE SET
         token_id = EXCLUDED.token_id,
         currency_id = EXCLUDED.currency_id,
         side = EXCLUDED.side,
         enabled = TRUE,
         reference_price = NULL,
         minimum_margin_percent = NULL,
         competitive_offset_ngn = '0',
         minimum_difference_ngn = '0.01',
         pricing_parameters_updated_at = NOW(),
         pause_reason = CASE
           WHEN p2p_ad_repricing_configs.pause_reason =
             'Reference price or minimum margin is missing, invalid, or stale'
           THEN NULL ELSE p2p_ad_repricing_configs.pause_reason
         END,
         paused_at = CASE
           WHEN p2p_ad_repricing_configs.pause_reason =
             'Reference price or minimum margin is missing, invalid, or stale'
           THEN NULL ELSE p2p_ad_repricing_configs.paused_at
         END,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [
        bybitAdId,
        targetAd.tokenId,
        targetAd.currencyId,
        targetAd.side === "0" ? 0 : 1,
        actor,
      ],
    );
    logger.info({
      bybitAdId,
      tokenId: targetAd.tokenId,
      side: targetAd.side,
    }, "Seeded automatic repricing configuration for the verified target advertisement");

    await insertAuditEvent(client, requestId, actor, "target_ad_verification", "success", {
      bybitAdId,
      tokenId: targetAd.tokenId,
      currencyId: targetAd.currencyId,
      side: targetAd.side,
      currentPrice: targetAd.price,
      status: targetAd.status,
      repricingConfigSeeded: true,
    });

    await client.query("COMMIT");
    return mapRow(row);
  } catch (dbError) {
    try {
      await client.query("ROLLBACK");
    } catch {
      logger.warn({}, "Failed to roll back target ad verification");
    }
    throw dbError;
  } finally {
    client.release();
  }
}

export async function disableTargetAd(
  actor: string,
  requestId?: string,
): Promise<TargetAdState> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query(
      `UPDATE public.target_advertisements
       SET is_active = FALSE, updated_at = NOW()
       WHERE is_active = TRUE
       RETURNING id, bybit_ad_id`,
    );

    if (result.rows.length > 0) {
      const row = result.rows[0];
      await insertAuditEvent(client, requestId, actor, "target_ad_disabled", "stopped", {
        bybitAdId: row.bybit_ad_id,
      });
    }

    await client.query("COMMIT");
    return getTargetAdState();
  } catch (dbError) {
    try {
      await client.query("ROLLBACK");
    } catch {
      logger.warn({}, "Failed to roll back target ad disable");
    }
    throw dbError;
  } finally {
    client.release();
  }
}

export async function recordTargetAdUpdate(
  actor: string,
  adId: string,
  newPrice: string,
  requestId?: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE public.target_advertisements
       SET current_price = $2,
           last_successful_update_at = NOW(),
           updated_at = NOW()
       WHERE bybit_ad_id = $1`,
      [adId, newPrice],
    );
    await insertAuditEvent(client, requestId, actor, "target_ad_price_updated", "success", {
      bybitAdId: adId,
      newPrice,
      updatedAt: new Date().toISOString(),
    });
    await client.query("COMMIT");
  } catch (dbError) {
    try {
      await client.query("ROLLBACK");
    } catch {
      logger.warn({}, "Failed to roll back target ad update record");
    }
    throw dbError;
  } finally {
    client.release();
  }
}

export async function getActiveTargetAdId(): Promise<string | null> {
  const result = await pool.query(
    `SELECT bybit_ad_id FROM public.target_advertisements
     WHERE is_active = TRUE AND verification_status = 'verified'
     LIMIT 1`,
  );
  return result.rows[0]?.bybit_ad_id ?? null;
}

export type ActiveTargetAd = {
  bybitAdId: string;
  asset: string | null;
  fiatCurrency: string | null;
};

/** Returns the verified, active target advertisement including its market identifiers. */
export async function getActiveTargetAd(): Promise<ActiveTargetAd | null> {
  const result = await pool.query(
    `SELECT bybit_ad_id, asset, fiat_currency FROM public.target_advertisements
     WHERE is_active = TRUE AND verification_status = 'verified'
     LIMIT 1`,
  );
  const row = result.rows[0] as
    | { bybit_ad_id: string; asset: string | null; fiat_currency: string | null }
    | undefined;
  if (!row) return null;
  return {
    bybitAdId: row.bybit_ad_id,
    asset: row.asset,
    fiatCurrency: row.fiat_currency,
  };
}

export async function isTargetAdUpdatePermitted(adId: string): Promise<boolean> {
  const targetAdId = await getActiveTargetAdId();
  return targetAdId === adId;
}
