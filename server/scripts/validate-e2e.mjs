// Temporary end-to-end validation of the market-scanning pipeline (read-only API usage).
// 1. Logs in, 2. verifies the first own ad as the target advertisement,
// 3. waits through several automatic scan cycles, 4. reports scanner status.
import fs from "node:fs";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const configDirectory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(configDirectory, "../../.env") });

const baseUrl = `http://127.0.0.1:${process.env.PORT ?? 4000}`;
const outputLines = [];
const emit = (line) => {
  outputLines.push(line);
  process.stdout.write(`${line}\n`);
};

let sessionCookie = null;

async function call(method, apiPath, body) {
  const response = await fetch(`${baseUrl}/api${apiPath}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(sessionCookie ? { cookie: sessionCookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) sessionCookie = setCookie.split(";")[0];
  const text = await response.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch { payload = text.slice(0, 200); }
  return { status: response.status, payload };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  // Wait for the server to boot.
  let up = false;
  for (let attempt = 0; attempt < 20 && !up; attempt += 1) {
    try {
      const health = await call("GET", "/health");
      up = health.status === 200;
    } catch {
      await sleep(1000);
    }
  }
  emit(up ? "SERVER_UP" : "SERVER_NOT_UP");
  if (!up) throw new Error("Server did not come up");

  const login = await call("POST", "/auth/login", {
    username: process.env.ADMIN_USERNAME ?? "admin",
    password: process.env.ADMIN_PASSWORD ?? "",
  });
  emit(`LOGIN_STATUS=${login.status}`);

  const ads = await call("GET", "/p2p/ads");
  const firstAd = ads.payload?.ads?.[0];
  emit(`OWN_ADS_AVAILABLE=${ads.payload?.available} COUNT=${ads.payload?.ads?.length ?? 0} FIRST_AD=${firstAd?.id ?? "none"}`);

  if (firstAd) {
    const verify = await call("POST", "/p2p/target-ad/verify", { bybitAdId: firstAd.id });
    emit(`TARGET_VERIFY_STATUS=${verify.status} AD=${verify.payload?.targetAd?.bybitAdId ?? JSON.stringify(verify.payload).slice(0, 200)}`);
  }

  emit("WAITING_35_SECONDS_FOR_SCAN_CYCLES");
  await sleep(35_000);

  const scanner = await call("GET", "/p2p/scanner/status");
  emit(`SCANNER_STATUS=${JSON.stringify(scanner.payload, null, 2)}`);

  const proposals = await call("GET", "/p2p/proposals");
  emit(`PROPOSALS_COUNT=${proposals.payload?.proposals?.length ?? "unavailable"}`);
} catch (error) {
  emit(`VALIDATION_ERROR: ${error.message}`);
} finally {
  fs.writeFileSync(
    path.resolve(configDirectory, "../../validate-result.txt"),
    outputLines.join("\n"),
  );
}
