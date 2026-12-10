// Temporary check: proves the Last Scan timestamp advances between scan cycles.
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

const configDirectory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(configDirectory, "../../.env") });

const login = await fetch("http://127.0.0.1:4000/api/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    username: process.env.ADMIN_USERNAME,
    password: process.env.ADMIN_PASSWORD,
  }),
});
const cookie = login.headers.get("set-cookie").split(";")[0];
const readLastScan = async () => {
  const response = await fetch("http://127.0.0.1:4000/api/p2p/scanner/status", { headers: { cookie } });
  const payload = await response.json();
  return payload.scanner.lastScanCompletedAt;
};
const first = await readLastScan();
await new Promise((resolve) => setTimeout(resolve, 7000));
const second = await readLastScan();
const result = JSON.stringify({ firstScan: first, secondScan: second, timestampAdvanced: second > first }, null, 2);
process.stdout.write(`${result}\n`);
fs.writeFileSync(path.resolve(configDirectory, "../../last-scan-advance.txt"), result);
