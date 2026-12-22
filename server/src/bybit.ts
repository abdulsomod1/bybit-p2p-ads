import crypto from "node:crypto";
import { config } from "./config.js";
import {
  acquireBybitRequestSlot,
  handleBybitRateLimitRejection,
  isBybitRateLimitError,
  observeBybitHeaders,
} from "./bybit-limiter.js";
import { logger } from "./logger.js";

export type BybitErrorCategory =
  | "authentication"
  | "permission"
  | "ip_whitelist"
  | "invalid_parameters"
  | "timestamp"
  | "rate_limit"
  | "network"
  | "timeout"
  | "http"
  | "api"
  | "invalid_response"
  | "configuration";

export type BybitResponse = {
  retCode: number;
  retMsg: string;
  result: unknown;
  latencyMs: number;
  rateLimit: {
    limit: number | null;
    remaining: number | null;
    resetAt: number | null;
  };
};

export class BybitRequestError extends Error {
  constructor(
    message: string,
    readonly options: {
      category: BybitErrorCategory;
      retryable: boolean;
      endpoint?: string;
      requestId?: string;
      retCode?: number;
      retMsg?: string;
      httpStatus?: number;
      timestamp?: string;
      recvWindow?: string;
      latencyMs?: number;
      rateLimit?: BybitResponse["rateLimit"];
    },
  ) {
    super(message);
    this.name = "BybitRequestError";
  }
}

type BybitEnvelope = {
  retCode?: number;
  ret_code?: number;
  retMsg?: string;
  ret_msg?: string;
  result?: unknown;
};

const NETWORK_ERROR_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
]);
const RETRYABLE_API_CODES = new Set([10000, 10006, 10016, 10018]);

function classifyApiError(retCode: number): BybitErrorCategory {
  if ([10003, 10004, 10007].includes(retCode)) return "authentication";
  if (retCode === 10005) return "permission";
  if (retCode === 10010) return "ip_whitelist";
  if (retCode === 10001) return "invalid_parameters";
  if (retCode === 10002 || retCode === -1) return "timestamp";
  if ([10006, 10018].includes(retCode)) return "rate_limit";
  return "api";
}

function categoryLabel(category: BybitErrorCategory): string {
  const labels: Record<BybitErrorCategory, string> = {
    authentication: "authentication",
    permission: "permission",
    ip_whitelist: "IP whitelist",
    invalid_parameters: "invalid parameters",
    timestamp: "timestamp/receive-window",
    rate_limit: "rate limit",
    network: "network",
    timeout: "network timeout",
    http: "HTTP",
    api: "API",
    invalid_response: "response validation",
    configuration: "configuration",
  };
  return labels[category];
}

function sanitizeMessage(message: string): string {
  let safeMessage = message.replace(/[\r\n\t]+/g, " ").trim().slice(0, 500);
  for (const secret of [config.bybitApiKey, config.bybitApiSecret]) {
    if (secret) safeMessage = safeMessage.split(secret).join("[REDACTED]");
  }
  return safeMessage;
}

function makeErrorMessage(
  category: BybitErrorCategory,
  retCode?: number,
  retMsg?: string,
  fallback?: string,
): string {
  const codeText = retCode === undefined ? "" : ` (Bybit code ${retCode})`;
  const detail = retMsg ? `: ${sanitizeMessage(retMsg)}` : fallback ? `: ${fallback}` : "";
  const suggestions: Partial<Record<BybitErrorCategory, string>> = {
    authentication: "verify the API key, secret, signing type, and mainnet/testnet host",
    permission: "enable the required FiatP2P Advertising API permission",
    ip_whitelist: "add this server's public IP address to the API key whitelist",
    invalid_parameters: "check the documented endpoint parameters and values",
    timestamp: "synchronize the server clock with NTP and check the receive window",
  };
  const suggestion = suggestions[category] ? ` ${suggestions[category]}.` : "";
  return `Bybit ${categoryLabel(category)} error${codeText}${detail}.${suggestion}`;
}

function readEnvelope(text: string): BybitEnvelope | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    return value as BybitEnvelope;
  } catch {
    return undefined;
  }
}

function readApiError(payload: BybitEnvelope | undefined): {
  retCode?: number;
  retMsg?: string;
} {
  const rawCode = payload?.retCode ?? payload?.ret_code;
  const rawMessage = payload?.retMsg ?? payload?.ret_msg;
  return {
    ...(typeof rawCode === "number" && Number.isInteger(rawCode) ? { retCode: rawCode } : {}),
    ...(typeof rawMessage === "string" ? { retMsg: sanitizeMessage(rawMessage) } : {}),
  };
}

function readRateLimit(response: Response): BybitResponse["rateLimit"] {
  const parseHeader = (name: string): number | null => {
    const value = response.headers.get(name);
    if (!value || !/^\d+$/.test(value)) return null;
    return Number(value);
  };
  return {
    limit: parseHeader("X-Bapi-Limit"),
    remaining: parseHeader("X-Bapi-Limit-Status"),
    resetAt: parseHeader("X-Bapi-Limit-Reset-Timestamp"),
  };
}

export function createBybitSignature(
  apiKey: string,
  apiSecret: string,
  timestamp: string,
  recvWindow: string,
  params: string,
): string {
  return crypto
    .createHmac("sha256", apiSecret)
    .update(timestamp + apiKey + recvWindow + params)
    .digest("hex");
}

function getNetworkErrorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("cause" in error)) return undefined;
  const cause = error.cause;
  if (!cause || typeof cause !== "object" || !("code" in cause)) return undefined;
  return typeof cause.code === "string" ? cause.code : undefined;
}

export async function bybitRequest(
  method: "GET" | "POST",
  path: string,
  params: Record<string, unknown> = {},
  timeoutMs = 10_000,
): Promise<BybitResponse> {
  if (Boolean(config.bybitApiKey) !== Boolean(config.bybitApiSecret)) {
    throw new BybitRequestError(
      "Bybit configuration error: set both BYBIT_API_KEY and BYBIT_API_SECRET.",
      { category: "configuration", retryable: false, endpoint: path },
    );
  }
  const timestamp = String(Date.now());
  const recvWindow = "5000";
  const url = new URL(path, `${config.bybitBaseUrl}/`);
  const requestId = crypto.randomUUID();
  let body = "";
  let signature = "";

  if (method === "GET") {
    const entries = Object.entries(params).sort(([a], [b]) => a.localeCompare(b));
    if (entries.length) url.search = new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString();
  } else {
    body = JSON.stringify(params);
  }

  if (config.bybitApiKey && config.bybitApiSecret) {
    signature = createBybitSignature(
      config.bybitApiKey,
      config.bybitApiSecret,
      timestamp,
      recvWindow,
      method === "GET" ? url.searchParams.toString() : body,
    );
  }

  // Centralized rate limiting: every Bybit request must pass through the
  // limiter (concurrency gate, per-endpoint budget, host/IP budget, cooldowns).
  const releaseSlot = await acquireBybitRequestSlot(path, 30_000);
  if (!releaseSlot) {
    throw new BybitRequestError(
      `Bybit request to ${path} was not sent: the centralized rate limiter is pausing this endpoint`,
      { category: "rate_limit", retryable: true, endpoint: path, requestId },
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const response = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(config.bybitApiKey ? { "X-BAPI-API-KEY": config.bybitApiKey } : {}),
        ...(signature ? { "X-BAPI-SIGN": signature } : {}),
        "X-BAPI-TIMESTAMP": timestamp,
        "X-BAPI-SIGN-TYPE": "2",
        "X-BAPI-RECV-WINDOW": recvWindow,
        "cdn-request-id": requestId,
      },
      body: method === "POST" ? body : undefined,
      signal: controller.signal,
    });
    const rateLimit = readRateLimit(response);
    observeBybitHeaders(path, rateLimit);
    const responseText = await response.text();
    const payload = readEnvelope(responseText);
    const apiError = readApiError(payload);
    if (!response.ok) {
      const category = apiError.retCode === undefined
        ? response.status === 401 ? "authentication" : "http"
        : classifyApiError(apiError.retCode);
      throw new BybitRequestError(
        makeErrorMessage(category, apiError.retCode, apiError.retMsg, `HTTP ${response.status}`),
        {
          category,
          retryable: response.status === 429
            || response.status >= 500
            || (apiError.retCode !== undefined && RETRYABLE_API_CODES.has(apiError.retCode)),
          endpoint: path,
          requestId,
          ...apiError,
          httpStatus: response.status,
          timestamp,
          recvWindow,
          latencyMs: Date.now() - startedAt,
          rateLimit,
        },
      );
    }
    if (!payload) {
      throw new BybitRequestError(
        makeErrorMessage("invalid_response", undefined, undefined, "Bybit returned non-JSON data"),
        {
          category: "invalid_response",
          retryable: false,
          endpoint: path,
          requestId,
          httpStatus: response.status,
          timestamp,
          recvWindow,
          latencyMs: Date.now() - startedAt,
          rateLimit,
        },
      );
    }
    const retCode = payload.retCode ?? payload.ret_code;
    const retMsg = payload.retMsg ?? payload.ret_msg;
    if (typeof retCode !== "number" || !Number.isInteger(retCode)
      || typeof retMsg !== "string") {
      throw new BybitRequestError(
        makeErrorMessage("invalid_response", undefined, undefined, "retCode or retMsg is missing"),
        {
          category: "invalid_response",
          retryable: false,
          endpoint: path,
          requestId,
          httpStatus: response.status,
          timestamp,
          recvWindow,
          latencyMs: Date.now() - startedAt,
          rateLimit,
        },
      );
    }
    if (retCode !== 0) {
      const category = classifyApiError(retCode);
      throw new BybitRequestError(
        makeErrorMessage(category, retCode, retMsg),
        {
          category,
          retryable: RETRYABLE_API_CODES.has(retCode),
          endpoint: path,
          requestId,
          retCode,
          retMsg: sanitizeMessage(retMsg),
          httpStatus: response.status,
          timestamp,
          recvWindow,
          latencyMs: Date.now() - startedAt,
          rateLimit,
        },
      );
    }
    if (payload.result === undefined) {
      throw new BybitRequestError(
        makeErrorMessage("invalid_response", undefined, undefined, "result is missing from a successful response"),
        {
          category: "invalid_response",
          retryable: false,
          endpoint: path,
          requestId,
          httpStatus: response.status,
          timestamp,
          recvWindow,
          latencyMs: Date.now() - startedAt,
          rateLimit,
        },
      );
    }
    return {
      retCode,
      retMsg,
      result: payload.result,
      latencyMs: Date.now() - startedAt,
      rateLimit,
    };
  } catch (error) {
    if (isBybitRateLimitError(error)) {
      // Pause this endpoint (and briefly the host) honoring Bybit's reset
      // timestamp when present, so subsequent requests wait instead of
      // hammering the API and triggering retry storms.
      const rateLimitInfo = error instanceof BybitRequestError
        ? error.options.rateLimit
        : undefined;
      handleBybitRateLimitRejection(path, rateLimitInfo?.resetAt);
    }
    if (error instanceof BybitRequestError) {
      logger.error({
        endpoint: error.options.endpoint ?? path,
        method,
        requestId: error.options.requestId,
        category: error.options.category,
        retCode: error.options.retCode,
        retMsg: error.options.retMsg,
        httpStatus: error.options.httpStatus,
        timestamp: error.options.timestamp,
        recvWindow: error.options.recvWindow,
        latencyMs: error.options.latencyMs ?? Date.now() - startedAt,
        rateLimit: error.options.rateLimit,
      }, "Bybit request failed");
      throw error;
    }
    if (error instanceof Error && error.name === "AbortError") {
      const timeoutError = new BybitRequestError(
        `Bybit network timeout after ${timeoutMs} ms. Check DNS and outbound HTTPS access.`,
        {
          category: "timeout",
          retryable: true,
          endpoint: path,
          requestId,
          timestamp,
          recvWindow,
          latencyMs: Date.now() - startedAt,
        },
      );
      logger.error({
        endpoint: path,
        method,
        requestId,
        category: timeoutError.options.category,
        timeoutMs,
        latencyMs: timeoutError.options.latencyMs,
      }, "Bybit request failed");
      throw timeoutError;
    }

    if (NETWORK_ERROR_CODES.has(getNetworkErrorCode(error) ?? "")) {
      const networkError = new BybitRequestError(
        `Could not connect to Bybit at ${url.host}. Check DNS, firewall, or outbound HTTPS access.`,
        {
          category: "network",
          retryable: true,
          endpoint: path,
          requestId,
          timestamp,
          recvWindow,
          latencyMs: Date.now() - startedAt,
        },
      );
      logger.error({
        endpoint: path,
        method,
        requestId,
        category: networkError.options.category,
        networkErrorCode: getNetworkErrorCode(error),
        latencyMs: networkError.options.latencyMs,
      }, "Bybit request failed");
      throw networkError;
    }

    if (error instanceof SyntaxError) {
      const invalidResponseError = new BybitRequestError(
        makeErrorMessage("invalid_response", undefined, undefined, "Bybit response could not be parsed"),
        {
          category: "invalid_response",
          retryable: false,
          endpoint: path,
          requestId,
          timestamp,
          recvWindow,
          latencyMs: Date.now() - startedAt,
        },
      );
      logger.error({
        endpoint: path,
        method,
        requestId,
        category: invalidResponseError.options.category,
        latencyMs: invalidResponseError.options.latencyMs,
      }, "Bybit request failed");
      throw invalidResponseError;
    }

    throw error;
  } finally {
    clearTimeout(timeout);
    releaseSlot?.();
  }
}
