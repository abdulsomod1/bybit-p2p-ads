import { beforeEach, describe, expect, it, vi } from "vitest";
const { mp, mc } = vi.hoisted(() => {
  const mp = vi.fn();
  const mc = vi.fn();
  return { mp, mc };
});
vi.mock("./db.js", () => ({
  pool: { query: mp, connect: vi.fn(async () => ({ query: mc, release: vi.fn() })) },
}));
vi.mock("./config.js", () => ({
  config: { bybitApiKey: "k", bybitApiSecret: "s", p2pDefaultMinimumMarginPercent: "0" },
}));
vi.mock("./p2p.js", () => ({
  fetchP2PAdDetails: vi.fn(),
  fetchOwnAds: vi.fn(),
}));
import { fetchP2PAdDetails, fetchOwnAds } from "./p2p.js";
import {
  getTargetAdState,
  mapTargetAdVerificationFailure,
  TargetAdError,
  verifyAndSetTargetAd,
  disableTargetAd,
  getActiveTargetAdId,
  isTargetAdUpdatePermitted,
} from "./target-ad.js";
import { BybitRequestError } from "./bybit.js";
const r = (o = {}) => ({ id: "u", bybit_ad_id: "123456", asset: "USDT", fiat_currency: "NGN", current_price: "1500.00", is_active: true, verification_status: "verified", last_verified_at: new Date(), last_successful_update_at: null, created_at: new Date(), updated_at: new Date(), ...o });
describe("Target Ad management",()=>{
  beforeEach(()=>vi.clearAllMocks());
  describe("getTargetAdState",()=>{
    it("not_configured when no target",async()=>{mp.mockResolvedValueOnce({rows:[]});mp.mockResolvedValueOnce({rows:[{auto_repricing_enabled:false}]});expect((await getTargetAdState()).status).toBe("not_configured");});
    it("verified when active without auto",async()=>{mp.mockResolvedValueOnce({rows:[r()]});mp.mockResolvedValueOnce({rows:[{auto_repricing_enabled:false}]});expect((await getTargetAdState()).status).toBe("verified");});
    it("active when auto repricing enabled",async()=>{mp.mockResolvedValueOnce({rows:[r()]});mp.mockResolvedValueOnce({rows:[{auto_repricing_enabled:true}]});expect((await getTargetAdState()).status).toBe("active");});
    it("advertisement_not_found status",async()=>{mp.mockResolvedValueOnce({rows:[r({verification_status:"not_found",is_active:false})]});mp.mockResolvedValueOnce({rows:[{auto_repricing_enabled:false}]});expect((await getTargetAdState()).status).toBe("advertisement_not_found");});
    it("ownership_verification_failed status",async()=>{mp.mockResolvedValueOnce({rows:[r({verification_status:"ownership_invalid",is_active:false})]});mp.mockResolvedValueOnce({rows:[{auto_repricing_enabled:false}]});expect((await getTargetAdState()).status).toBe("ownership_verification_failed");});
    it("disabled when not active",async()=>{mp.mockResolvedValueOnce({rows:[r({is_active:false})]});mp.mockResolvedValueOnce({rows:[{auto_repricing_enabled:true}]});expect((await getTargetAdState()).status).toBe("disabled");});
  });
  describe("getActiveTargetAdId",()=>{
    it("null when no active target",async()=>{mp.mockResolvedValue({rows:[]});expect(await getActiveTargetAdId()).toBeNull();});
    it("returns active target ad ID",async()=>{mp.mockResolvedValue({rows:[{bybit_ad_id:"123456"}]});expect(await getActiveTargetAdId()).toBe("123456");});
  });
  describe("isTargetAdUpdatePermitted",()=>{
    it("true when adId matches target",async()=>{mp.mockResolvedValue({rows:[{bybit_ad_id:"123456"}]});expect(await isTargetAdUpdatePermitted("123456")).toBe(true);});
    it("false when adId differs from target",async()=>{mp.mockResolvedValue({rows:[{bybit_ad_id:"123456"}]});expect(await isTargetAdUpdatePermitted("999999")).toBe(false);});
    it("false when no target configured",async()=>{mp.mockResolvedValue({rows:[]});expect(await isTargetAdUpdatePermitted("123456")).toBe(false);});
  });
  describe("verifyAndSetTargetAd",()=>{
    it("rejects invalid ad ID format",async()=>{await expect(verifyAndSetTargetAd("admin","abc")).rejects.toThrow("1-32 digits");});
    it("rejects ad not found on Bybit",async()=>{vi.mocked(fetchP2PAdDetails).mockRejectedValue(new Error("not found"));await expect(verifyAndSetTargetAd("admin","999999")).rejects.toThrow("not found");});
    it("rejects ad not owned by account",async()=>{vi.mocked(fetchP2PAdDetails).mockResolvedValue({id:"123456",tokenId:"USDT",currencyId:"NGN",side:"1",price:"1500",payments:[],authTag:[],status:10});vi.mocked(fetchOwnAds).mockResolvedValue([]);await expect(verifyAndSetTargetAd("admin","123456")).rejects.toThrow("does not belong");});
    it("verifies and saves owned advertisement",async()=>{
      vi.mocked(fetchP2PAdDetails).mockResolvedValue({id:"123456",tokenId:"USDT",currencyId:"NGN",side:"1",price:"1500.00",payments:[],authTag:[],status:10});
      vi.mocked(fetchOwnAds).mockResolvedValue([{id:"123456",tokenId:"USDT",currencyId:"NGN",side:"1",price:"1500.00",payments:[],authTag:[],status:10}]);
      mc.mockImplementation(async(q)=>{if(q.includes("SELECT"))return{rows:[]};if(q.includes("INSERT"))return{rows:[r()]};return{rows:[]};});
      const result=await verifyAndSetTargetAd("admin","123456");
      expect(result.bybitAdId).toBe("123456");expect(result.verificationStatus).toBe("verified");expect(result.isActive).toBe(true);
    });
    it("auto-seeds an exact-match repricing configuration for the verified target",async()=>{
      vi.mocked(fetchP2PAdDetails).mockResolvedValue({id:"123456",tokenId:"USDT",currencyId:"NGN",side:"1",price:"1650000",payments:[],authTag:[],status:10});
      vi.mocked(fetchOwnAds).mockResolvedValue([{id:"123456",tokenId:"USDT",currencyId:"NGN",side:"1",price:"1650000",payments:[],authTag:[],status:10}]);
      mc.mockImplementation(async(q)=>{if(q.includes("SELECT"))return{rows:[]};if(q.includes("INSERT"))return{rows:[r()]};return{rows:[]};});
      await verifyAndSetTargetAd("admin","123456");
      const seedCall = mc.mock.calls.find(([query]) =>
        typeof query === "string" && query.includes("p2p_ad_repricing_configs"));
      expect(seedCall).toBeDefined();
      const [query, params] = seedCall as [string, unknown[]];
      expect(query).toContain("ON CONFLICT (ad_id) DO NOTHING");
      // Exact price matching: competitive offset must default to 0.
      expect(params).toEqual(["123456","USDT","NGN",1,"1650000","0","admin"]);
    });
  });
  describe("disableTargetAd",()=>{
    it("deactivates the current target ad",async()=>{
      mc.mockImplementation(async(q)=>{if(q.includes("RETURNING"))return{rows:[{id:"u",bybit_ad_id:"123456"}]};return{rows:[]};});
      mp.mockImplementation(async(q)=>{if(q.includes("target_advertisements"))return{rows:[r({is_active:false})]};return{rows:[{auto_repricing_enabled:false}]};});
      const state=await disableTargetAd("admin");
      expect(state.status).toBe("disabled");expect(state.targetAd?.isActive).toBe(false);
    });
  });
});
describe("Target ad verification error mapping", () => {
  it("preserves safe Bybit category and message", () => {
    const error = new BybitRequestError("Bybit permission error (Bybit code 10005)", {
      category: "permission",
      retryable: false,
      retCode: 10005,
    });

    expect(mapTargetAdVerificationFailure(error)).toEqual({
      statusCode: 502,
      code: "BYBIT_PERMISSION",
      category: "permission",
      message: "Bybit permission error (Bybit code 10005)",
    });
  });

  it("preserves expected target-ad validation errors", () => {
    const error = new TargetAdError("Advertisement was not found", 404);

    expect(mapTargetAdVerificationFailure(error)).toEqual({
      statusCode: 404,
      code: "TARGET_AD_VERIFICATION_FAILED",
      message: "Advertisement was not found",
    });
  });

  it("keeps unexpected failures generic for the client", () => {
    expect(mapTargetAdVerificationFailure(new Error("database details"))).toEqual({
      statusCode: 503,
      code: "TARGET_AD_VERIFICATION_FAILED",
      message: "Target ad verification failed",
    });
  });
});
describe("Target ad safety",()=>{
  it("no active target blocks all updates",async()=>{mp.mockResolvedValue({rows:[]});expect(await getActiveTargetAdId()).toBeNull();expect(await isTargetAdUpdatePermitted("123456")).toBe(false);});
  it("only exact target ad ID is permitted",async()=>{mp.mockResolvedValue({rows:[{bybit_ad_id:"123456"}]});expect(await isTargetAdUpdatePermitted("123456")).toBe(true);expect(await isTargetAdUpdatePermitted("234567")).toBe(false);});
  it("changing target ID blocks previous ad",async()=>{mp.mockResolvedValue({rows:[{bybit_ad_id:"123456"}]});expect(await isTargetAdUpdatePermitted("123456")).toBe(true);mp.mockResolvedValue({rows:[{bybit_ad_id:"234567"}]});expect(await isTargetAdUpdatePermitted("123456")).toBe(false);expect(await isTargetAdUpdatePermitted("234567")).toBe(true);});
});
