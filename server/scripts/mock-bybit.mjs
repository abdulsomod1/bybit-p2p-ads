// Temporary local mock of the Bybit P2P API for DRY-RUN pipeline validation.
import http from "node:http";

const ownAd = {
  id: "900001",
  userId: "me-1",
  nickName: "my-ad",
  tokenId: "USDT",
  currencyId: "NGN",
  side: "1",
  price: "1600",
  payments: ["14"],
  paymentTerms: [{ id: "pay-14", paymentType: "14" }],
  authTag: [],
  isOnline: true,
  status: 10,
  recentOrderNum: 30,
  recentExecuteRate: 90,
  priceType: "0",
  premium: "",
  quantity: "100",
  lastQuantity: "100",
  minAmount: "5000",
  maxAmount: "100000",
  remark: "",
  tradingPreferenceSet: { isKyc: "1" },
  paymentPeriod: "15",
};

const competitorAd = {
  ...ownAd,
  id: "800001",
  userId: "other-1",
  nickName: "Mock Merchant",
  price: "1590",
  authTag: ["VA"],
  recentOrderNum: 50,
  recentExecuteRate: 95,
  lastQuantity: "500",
  minAmount: "1000",
};

const ok = (result) => ({
  retCode: 0,
  retMsg: "OK",
  result,
  extInfo: "",
  time: String(Date.now()),
});

const server = http.createServer((request, response) => {
  let rawBody = "";
  request.on("data", (chunk) => { rawBody += chunk; });
  request.on("end", () => {
    let body = {};
    try { body = JSON.parse(rawBody || "{}"); } catch { body = {}; }
    response.setHeader("Content-Type", "application/json");
    response.setHeader("X-Bapi-Limit", "600");
    response.setHeader("X-Bapi-Limit-Status", "599");

    if (request.url === "/v5/market/time") {
      response.end(JSON.stringify(ok({ timeSecond: String(Math.floor(Date.now() / 1000)), timeNano: `${Date.now()}000` })));
      return;
    }
    if (request.url === "/v5/p2p/item/personal/list") {
      const match = body.tokenId === "USDT" && body.currencyId === "NGN" && String(body.side) === "1";
      response.end(JSON.stringify(ok({ count: match ? "1" : "0", items: match ? [ownAd] : [] })));
      return;
    }
    if (request.url === "/v5/p2p/item/online") {
      const match = body.tokenId === "USDT" && body.currencyId === "NGN" && String(body.side) === "1";
      response.end(JSON.stringify(ok({ count: match ? "1" : "0", items: match ? [competitorAd] : [] })));
      return;
    }
    if (request.url === "/v5/p2p/item/info") {
      response.end(JSON.stringify(ok(ownAd)));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ retCode: -1, retMsg: `mock: unknown path ${request.url}` }));
  });
});

server.listen(9402, "127.0.0.1", () => {
  process.stdout.write("MOCK_BYBIT_LISTENING\n");
});
