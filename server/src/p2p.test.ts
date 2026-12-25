import { describe, expect, it } from "vitest";
import { BybitRequestError } from "./bybit.js";
import {
  buildAdUpdatePayload,
  buildP2PPriceProposals,
  validateP2PLiveApiKeyPermissions,
  type P2PAd,
  type P2PPayment,
} from "./p2p.js";
import {
  resolveAdPaymentIds,
  isBybitAuthenticationError,
  validateLiveAdUpdate,
  validateProposalAge,
} from "./p2p-live.js";

function makeAd(overrides: Partial<P2PAd> & Pick<P2PAd, "id">): P2PAd {
  const { id, ...rest } = overrides;
  return {
    id,
    userId: "merchant-1",
    nickName: "verified seller",
    tokenId: "BTC",
    currencyId: "NGN",
    side: "0",
    price: "600",
    payments: ["14"],
    authTag: ["VA"],
    status: 10,
    isOnline: true,
    recentOrderNum: "20",
    recentExecuteRate: "95",
    lastQuantity: "100",
    priceType: "0",
    premium: "",
    quantity: "0.5",
    minAmount: "5000",
    maxAmount: "100000",
    remark: "",
    tradingPreferenceSet: { isKyc: "1" },
    paymentPeriod: "15",
    ...rest,
  };
}

const userPayments: P2PPayment[] = [
  { id: "my-bank-method-1", paymentType: "14" },
  { id: "my-bank-method-2", paymentType: "15" },
];

function makeLiveProposal(overrides: Partial<{
  ownAdId: string;
  tokenId: "BTC" | "USDT";
  currencyId: "NGN";
  side: "0" | "1";
  currentPrice: string;
  proposedPrice: string;
  priceDeltaNgn: string;
}> = {}) {
  return {
    id: "f22bb0d0-41fb-4b6a-92e4-473e631bab46",
    tokenId: "BTC" as const,
    currencyId: "NGN" as const,
    side: "0" as const,
    ownAdId: "1234567890123456789",
    currentPrice: "600",
    competitorAdId: "9876543210987654321",
    competitorNickname: "verified seller",
    competitorAuthTags: ["VA"],
    proposedPrice: "660",
    priceDeltaNgn: "60.00",
    estimatedProfitPerToken: "50.00",
    projectedMarginPercent: "6.6667",
    minimumProfitablePrice: "712.50",
    minimumDifferenceNgn: "1",
    matchingPaymentTypes: ["14"],
    ...overrides,
  };
}

describe("P2P dry-run price proposals", () => {
  it("ranks eligible sellers and proposes the best price", () => {
    const ownAd = makeAd({ id: "own-ad", userId: "me", side: "1", price: "2600" });
    const ads = [
      makeAd({ id: "general-ad", authTag: ["GA"], price: "2400" }),
      makeAd({ id: "blocked-ad", authTag: ["VA", "BA"], price: "2300" }),
      makeAd({ id: "wrong-payment", payments: ["99"], price: "2200" }),
      makeAd({ id: "verified-ad", side: "1", price: "2500" }),
      makeAd({ id: "better-verified-ad", side: "1", price: "2400" }),
    ];
    const markets = new Map([["BTC:NGN:1", ads]]);

    const [proposal] = buildP2PPriceProposals([ownAd], markets);

    expect(proposal).toMatchObject({
      ownAdId: "own-ad",
      competitorAdId: "better-verified-ad",
      currentPrice: "2600",
      proposedPrice: "2400.00",
      priceDeltaNgn: "200.00",
      minimumProfitablePrice: "0",
    });
  });

  it("selects the highest eligible buyer and ignores the account's own ads", () => {
    const ownAd = makeAd({ id: "own-ad", userId: "me", side: "0", price: "700" });
    const ownMerchantAd = makeAd({ id: "my-other-ad", userId: "me", side: "0", price: "3000" });
    const verifiedAd = makeAd({ id: "verified-ad", side: "0", price: "1200" });
    const markets = new Map([["BTC:NGN:0", [ownMerchantAd, verifiedAd]]]);

    const [proposal] = buildP2PPriceProposals([ownAd], markets);

    expect(proposal?.competitorAdId).toBe("verified-ad");
    expect(proposal?.proposedPrice).toBe("1200.00");
    expect(proposal?.minimumProfitablePrice).toBe("0");
  });

  it("does not propose price changes for variable-price ads", () => {
    const ownAd = makeAd({ id: "own-ad", side: "1", priceType: "1" });
    const competitor = makeAd({ id: "verified-ad", side: "1", price: "700" });
    const markets = new Map([["BTC:NGN:1", [competitor]]]);

    expect(buildP2PPriceProposals([ownAd], markets)).toEqual([]);
  });

  it("ranks candidates by price and keeps only compatible payment and amount limits", () => {
    const ownAd = makeAd({
      id: "own-ad",
      userId: "me",
      side: "1",
      price: "3000",
      minAmount: "50000",
      maxAmount: "100000",
    });
    const lowLiquidity = makeAd({
      id: "low-liquidity",
      side: "1",
      price: "2300",
      lastQuantity: "1",
      maxAmount: "10000",
    });
    const lowCompletion = makeAd({
      id: "low-completion",
      side: "1",
      price: "2400",
      recentExecuteRate: "50",
    });
    const eligible = makeAd({ id: "eligible", side: "1", price: "2500" });
    const proposals = buildP2PPriceProposals(
      [ownAd],
      new Map([["BTC:NGN:1", [lowLiquidity, lowCompletion, eligible]]]),
    );
    expect(proposals[0]?.competitorAdId).toBe("low-completion");
  });

  it("follows market prices without requiring stored per-ad reference settings", () => {
    const sellAd = makeAd({ id: "sell-ad", userId: "me", side: "1", price: "2500" });
    const buyAd = makeAd({ id: "buy-ad", userId: "me", side: "0", price: "1300" });
    const marketAds = new Map([
      ["BTC:NGN:1", [makeAd({ id: "cheap-seller", side: "1", price: "2300" })]],
      ["BTC:NGN:0", [makeAd({ id: "expensive-buyer", side: "0", price: "1450" })]],
    ]);
    const proposals = buildP2PPriceProposals([sellAd, buyAd], marketAds);
    expect(proposals.map((proposal) => proposal.proposedPrice)).toEqual(["2300.00", "1450.00"]);
  });

  it("builds an update request preserving ad settings while changing only the price", () => {
    const ownAd = makeAd({
      id: "own-ad",
      price: "600",
      tradingPreferenceSet: { isKyc: 1, completeRateDay30: "95" },
    });
    const payload = buildAdUpdatePayload(ownAd, "2500", ["my-bank-method-1"]);

    expect(payload).toEqual({
      id: "own-ad",
      priceType: "0",
      premium: "",
      price: "2500",
      minAmount: "5000",
      maxAmount: "100000",
      remark: "",
      tradingPreferenceSet: { isKyc: "1", completeRateDay30: "95" },
      paymentIds: ["my-bank-method-1"],
      actionType: "MODIFY",
      quantity: "0.5",
      paymentPeriod: "15",
    });
  });

  it("accepts a matching online fixed-price ad without per-ad reference settings", () => {
    const ad = makeAd({ id: "1234567890123456789", price: "600", minAmount: "5000", maxAmount: "100000" });

    expect(() => validateLiveAdUpdate(makeLiveProposal(), ad)).not.toThrow();
  });

  it("rejects mismatched identifiers, market, direction, or stale current prices", () => {
    const ad = makeAd({ id: "1234567890123456789", price: "600" });
    expect(() => validateLiveAdUpdate(makeLiveProposal({ ownAdId: "123" }), ad))
      .toThrow("Advertisement ID");
    expect(() => validateLiveAdUpdate(makeLiveProposal({ tokenId: "USDT" }), ad))
      .toThrow("asset or fiat");
    expect(() => validateLiveAdUpdate(makeLiveProposal({ side: "1" }), ad))
      .toThrow("trading direction");
    expect(() => validateLiveAdUpdate(makeLiveProposal({ currentPrice: "650" }), ad))
      .toThrow("price changed");
  });

  it("rejects offline ads, variable-price ads, and invalid amount limits", () => {
    const baseAd = makeAd({ id: "1234567890123456789" });
    expect(() => validateLiveAdUpdate(makeLiveProposal(), { ...baseAd, status: 20 }))
      .toThrow("online fixed-price");
    expect(() => validateLiveAdUpdate(makeLiveProposal(), { ...baseAd, priceType: "1" }))
      .toThrow("online fixed-price");
    expect(() => validateLiveAdUpdate(makeLiveProposal(), { ...baseAd, minAmount: "100", maxAmount: "10" }))
      .toThrow("limits are invalid");
  });

  it("allows large price changes without global price boundaries", () => {
    const ad = makeAd({ id: "1234567890123456789", price: "600" });
    expect(() => validateLiveAdUpdate(
      makeLiveProposal({ proposedPrice: "100000000", priceDeltaNgn: "99999400" }),
      ad,
    )).not.toThrow();
    expect(() => validateLiveAdUpdate(makeLiveProposal({ priceDeltaNgn: "99" }), ad))
      .toThrow("price change is invalid");
  });

  it("requires read-write Advertising only, without P2P-order or Wallet permissions", () => {
    const permissions = {
      apiKey: "test-key",
      readOnly: 0,
      permissions: { FiatP2P: ["Advertising"], Wallet: [] },
    };
    expect(() => validateP2PLiveApiKeyPermissions(permissions, "test-key")).not.toThrow();
    expect(() => validateP2PLiveApiKeyPermissions({ ...permissions, readOnly: 1 }, "test-key"))
      .toThrow("read-write Advertising");
    expect(() => validateP2PLiveApiKeyPermissions({
      ...permissions,
      permissions: { FiatP2P: ["Advertising", "FiatP2POrder"], Wallet: [] },
    }, "test-key")).toThrow("P2P order permissions");
    expect(() => validateP2PLiveApiKeyPermissions({
      ...permissions,
      permissions: { FiatP2P: ["Advertising"], Wallet: ["Withdraw"] },
    }, "test-key")).toThrow("Wallet transfer or withdrawal");
    expect(() => validateP2PLiveApiKeyPermissions({
      ...permissions,
      permissions: { FiatP2P: ["Advertising"], Wallet: [], Spot: ["SpotTrade"] },
    }, "test-key")).toThrow("only the FiatP2P Advertising");
  });

  it("recognizes Bybit authentication and permission failures for automatic pause", () => {
    for (const retCode of [10003, 10004, 10005, 10007]) {
      expect(isBybitAuthenticationError(new BybitRequestError("auth failure", {
        category: retCode === 10005 ? "permission" : "authentication",
        retryable: false,
        retCode,
      }))).toBe(true);
    }
    expect(isBybitAuthenticationError(new BybitRequestError("rate limited", {
      category: "rate_limit",
      retryable: true,
      retCode: 10006,
    }))).toBe(false);
    expect(isBybitAuthenticationError(new BybitRequestError("IP not whitelisted", {
      category: "ip_whitelist",
      retryable: false,
      retCode: 10010,
    }))).toBe(true);
  });

  it("matches the best competitor price exactly when the own ad is less competitive", () => {
    const ownAd = makeAd({ id: "own-ad", userId: "me", side: "1", price: "1660000" });
    const markets = new Map([["BTC:NGN:1", [makeAd({ id: "leader", side: "1", price: "1650000" })]]]);
    const [proposal] = buildP2PPriceProposals([ownAd], markets);

    // EXACT PRICE MATCHING: my ad must move to the competitor's exact price.
    expect(proposal?.proposedPrice).toBe("1650000.00");
    expect(proposal?.competitorAdId).toBe("leader");
    expect(proposal?.priceDeltaNgn).toBe("10000.00");
  });

  it("follows a better seller price but does not move away from the top when the market worsens", () => {
    const ownAd = makeAd({ id: "own-ad", userId: "me", side: "1", price: "1650000" });
    const [downMove] = buildP2PPriceProposals(
      [ownAd],
      new Map([["BTC:NGN:1", [makeAd({ id: "leader", side: "1", price: "1645000" })]]]),
    );
    expect(downMove?.proposedPrice).toBe("1645000.00");
    expect(downMove?.priceDeltaNgn).toBe("5000.00");

    const [upMove] = buildP2PPriceProposals(
      [{ ...ownAd, price: "1645000" }],
      new Map([["BTC:NGN:1", [makeAd({ id: "leader", side: "1", price: "1660000" })]]]),
    );
    expect(upMove).toBeUndefined();
  });

  it("keeps a better-priced buy ad instead of lowering it to a competitor", () => {
    const ownAd = makeAd({ id: "own-ad", userId: "me", side: "0", price: "1400" });
    const proposals = buildP2PPriceProposals(
      [ownAd],
      new Map([["BTC:NGN:0", [makeAd({ id: "leader", side: "0", price: "1200" })]]]),
    );

    expect(proposals).toEqual([]);
  });

  it("produces no proposal when my price already equals the competitor price", () => {
    const ownAd = makeAd({ id: "own-ad", userId: "me", side: "1", price: "1650000" });
    const proposals = buildP2PPriceProposals(
      [ownAd],
      new Map([["BTC:NGN:1", [makeAd({ id: "leader", side: "1", price: "1650000" })]]]),
    );
    // Deduplication: identical prices require no update.
    expect(proposals).toEqual([]);
  });

  it("preserves the exact payment method IDs returned for the ad", () => {
    const ad = makeAd({
      id: "1234567890123456789",
      payments: ["14", "15"],
      paymentTerms: [
        { id: "my-bank-method-1", paymentType: "14" },
        { id: "my-bank-method-2", paymentType: "15" },
      ],
    });

    expect(resolveAdPaymentIds(ad, userPayments)).toEqual([
      "my-bank-method-1",
      "my-bank-method-2",
    ]);
    expect(() => resolveAdPaymentIds({ ...ad, paymentTerms: undefined }, userPayments))
      .toThrow("exact payment method IDs");
    expect(() => resolveAdPaymentIds(ad, [{ id: "my-bank-method-1", paymentType: "15" }]))
      .toThrow("verify an advertisement payment method");
  });

  it("rejects stale or future-dated proposals", () => {
    const now = Date.now();
    expect(() => validateProposalAge(new Date(now - 10_000).toISOString(), now, 30_000)).not.toThrow();
    expect(() => validateProposalAge(new Date(now - 180_000).toISOString(), now, 30_000))
      .toThrow("Price proposal is stale");
    expect(() => validateProposalAge(new Date(now + 60_000).toISOString(), now, 30_000))
      .toThrow("Price proposal is stale");
  });
});
