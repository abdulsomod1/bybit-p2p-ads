// Temporary connectivity probe: distinguishes DNS / TCP / TLS / HTTP stages for Bybit endpoints.
import dns from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";

const results = [];
const emit = (line) => {
  results.push(line);
  process.stdout.write(`${line}\n`);
};

async function checkDns(host) {
  const started = Date.now();
  try {
    const addresses = await dns.lookup(host);
    emit(`DNS ${host}: OK ${addresses.address} (${Date.now() - started} ms)`);
    return true;
  } catch (error) {
    emit(`DNS ${host}: FAIL ${error.code ?? error.message} (${Date.now() - started} ms)`);
    return false;
  }
}

function checkTcp(host, port) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host, port });
    socket.setTimeout(5000);
    socket.on("connect", () => {
      emit(`TCP ${host}:${port}: OK (${Date.now() - started} ms)`);
      socket.destroy();
      resolve(true);
    });
    socket.on("timeout", () => {
      emit(`TCP ${host}:${port}: TIMEOUT (${Date.now() - started} ms)`);
      socket.destroy();
      resolve(false);
    });
    socket.on("error", (error) => {
      emit(`TCP ${host}:${port}: FAIL ${error.code ?? error.message}`);
      resolve(false);
    });
  });
}

function checkTls(host) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = tls.connect({ host, port: 443, servername: host });
    socket.setTimeout(8000);
    socket.on("secureConnect", () => {
      emit(`TLS ${host}: OK (${Date.now() - started} ms, protocol ${socket.getProtocol()})`);
      socket.destroy();
      resolve(true);
    });
    socket.on("timeout", () => {
      emit(`TLS ${host}: TIMEOUT (${Date.now() - started} ms)`);
      socket.destroy();
      resolve(false);
    });
    socket.on("error", (error) => {
      emit(`TLS ${host}: FAIL ${error.code ?? error.message}`);
      resolve(false);
    });
  });
}

async function checkHttp(host, urlPath, method = "GET", body = undefined) {
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const response = await fetch(`https://${host}${urlPath}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const text = await response.text();
    emit(`HTTPS ${host}${urlPath}: HTTP ${response.status} (${Date.now() - started} ms) body=${text.slice(0, 120)}`);
  } catch (error) {
    emit(`HTTPS ${host}${urlPath}: FAIL ${error.name} ${error.cause?.code ?? error.message} (${Date.now() - started} ms)`);
  }
}

const host = "api.bybit.com";
if (await checkDns(host)) {
  if (await checkTcp(host, 443)) {
    if (await checkTls(host)) {
      await checkHttp(host, "/v5/market/time");
      await checkHttp(host, "/v5/p2p/item/online", "POST", {
        tokenId: "USDT", currencyId: "NGN", side: "1", page: "1", size: "1",
      });
    }
  }
}
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
fs.writeFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../connectivity-probe.txt"),
  results.join("\n"),
);
