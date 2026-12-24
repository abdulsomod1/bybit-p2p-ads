#!/usr/bin/env python3
import os

fn_path = os.path.join(os.path.dirname(__file__), 'p2p.ts')
with open(fn_path, 'r', encoding='utf-8') as f:
    content = f.read()

old_sig = 'export function buildP2PPriceProposals(\n  ownAds: P2PAd[],\n  marketAdsByKey: ReadonlyMap<string, P2PAd[]>,\n  repricingConfigs: ReadonlyMap<string, P2PAdRepricingConfig>,\n  largeChangeThresholdNgn: number,\n  referenceMaximumAgeDays: number,\n): P2PPriceProposal[] {'

if old_sig not in content:
    print('OLD_SIGNATURE_NOT_FOUND')
    exit(1)

end_marker = '\n\nexport async function buildAdUpdatePayload'
end_idx = content.find(end_marker)
if end_idx == -1:
    print('END_MARKER_NOT_FOUND')
    exit(1)

new_fn = '''/**
 * Simplified P2P price proposal builder.
 *
 * Logic: for every active own ad, find the best-ranked competitor from Bybit
 * who shares at least one payment method. Propose matching that competitor's
 * price exactly so we appear in the top results alongside them.
 *
 * No reference price, minimum margin, min-difference, or min-liquidity checks
 * are applied — all ads can auto-reprice without individual configuration.
 * Bybit's own sorting (verified merchants first, then by price) means the
 * first matching result from the API IS the best-ranked competitor.
 */
export function buildP2PPriceProposals(
  ownAds: P2PAd[],
  marketAdsByKey: ReadonlyMap<string, P2PAd[]>,
  _repricingConfigs?: ReadonlyMap<string, P2PAdRepricingConfig>,
  _largeChangeThresholdNgn?: number,
  _referenceMaximumAgeDays?: number,
): P2PPriceProposal[] {
  const ownUserIds = new Set(ownAds.flatMap((ad) => ad.userId ? [ad.userId] : []));
  const proposals: P2PPriceProposal[] = [];

  for (const ownAd of ownAds) {
    // Skip ads that are not BTC/USDT, not NGN, or missing data.
    if (ownAd.status !== 10
      || (ownAd.side !== "0" && ownAd.side !== "1")
      || ownAd.priceType !== "0"
      || (ownAd.tokenId !== "BTC" && ownAd.tokenId !== "USDT")
      || ownAd.currencyId !== "NGN"
      || !ownAd.payments.length
      || !ownAd.minAmount
      || !ownAd.maxAmount) {
      continue;
    }

    const marketKey = `${ownAd.tokenId}:${ownAd.currencyId}:${ownAd.side}`;
    const ownPaymentTypes = new Set(ownAd.payments);
    const ownMinimumAmount = ngnUnits(ownAd.minAmount, `Own ad ${ownAd.id} min amount`);

    // Find the best-ranked competitor from Bybit.
    // Bybit already sorts: verified merchants first, then by best price.
    // We pick the first matching ad that shares a payment method.
    const competitor = (marketAdsByKey.get(marketKey) ?? []).find((ad) => {
      if (ad.id === ownAd.id) return false;
      if (ad.userId && ownUserIds.has(ad.userId)) return false;
      if (ad.tokenId !== ownAd.tokenId
        || ad.currencyId !== ownAd.currencyId
        || ad.side !== ownAd.side) return false;
      if (ad.status !== 10 || ad.isOnline === false) return false;
      // Only verified-advertiser badge (filters non-merchants and BA).
      if (!ad.authTag.includes("VA") || ad.authTag.includes("BA")) return false;
      // Must share at least one payment method.
      if (!ad.payments.some((p) => ownPaymentTypes.has(p))) return false;
      if (!ad.minAmount || !ad.maxAmount) return false;
      try {
        const competitorMax = ngnUnits(ad.maxAmount, `Competitor ad ${ad.id} max amount`);
        if (competitorMax < ownMinimumAmount) return false;
        const competitorPrice = ngnUnits(ad.price, `Competitor ad ${ad.id} price`);
        return competitorPrice > 0n;
      } catch {
        return false;
      }
    });

    if (!competitor) continue;

    const currentPrice = ngnUnits(ownAd.price, `Own ad ${ownAd.id} price`);
    const targetPrice = ngnUnits(competitor.price, `Competitor ad ${competitor.id} price`);
    if (currentPrice <= 0n || targetPrice <= 0n) {
      throw new Error(`Invalid price for ad ${ownAd.id} or competitor ${competitor.id}`);
    }

    // Proposed price = competitor's price exactly (no offset, no margin).
    const proposedPrice = targetPrice;
    if (currentPrice === proposedPrice) continue;

    const actualDelta = currentPrice > proposedPrice
      ? currentPrice - proposedPrice
      : proposedPrice - currentPrice;

    const matchingPaymentTypes = ownAd.payments
      .filter((p) => competitor.payments.includes(p));

    // No user-configured reference rate: profit/margin shown as 0.
    proposals.push({
      tokenId: ownAd.tokenId,
      currencyId: "NGN",
      side: ownAd.side,
      ownAdId: ownAd.id,
      currentPrice: ownAd.price,
      competitorAdId: competitor.id,
      competitorNickname: competitor.nickName ?? "",
      competitorAuthTags: competitor.authTag,
      proposedPrice: formatNgnUnits(proposedPrice),
      priceDeltaNgn: formatNgnUnits(actualDelta),
      matchingPaymentTypes,
      estimatedProfitPerToken: "0",
      projectedMarginPercent: "0",
      minimumProfitablePrice: "0",
      minimumDifferenceNgn: "0",
    });
  }

  return proposals;
}

'''

new_content = content[:end_idx] + new_fn + content[end_idx:]

with open(fn_path, 'w', encoding='utf-8') as f:
    f.write(new_content)

print('REPLACED OK')
