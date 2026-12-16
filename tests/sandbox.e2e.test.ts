// Drives every sandbox tool against the in-memory mock client and asserts none
// return an error result. An error here means the mock's response shape no
// longer satisfies the live Zod schema / renderer - i.e. sandbox has drifted
// from live. Timing-gated transitions (verification code arrival, proxy going
// active) are exercised in their pre-transition state, which is still valid.
import { describe, it, expect } from "vitest";
import { z } from "zod";
import type { ToolResult } from "../src/utils/render.js";
import { createSandboxHttpClient, READY_AFTER_MS } from "../src/sandbox/mock-http.js";
import { callApi } from "../src/client/call-api.js";
import { PremiumEsim, PremiumEsimPlan, PremiumInstall, PremiumNumberCountry, PremiumNumbers } from "../src/client/types.js";
import { getAccountHandler } from "../src/tools/account.js";
import {
  searchSmsServicesHandler, getRentalHandler, rentNumberHandler,
  cancelRentalHandler, reuseNumberHandler, reRentRentalHandler, toggleAutoRenewHandler, keepNumberHandler,
} from "../src/tools/sms.js";
import {
  searchDedicatedCountriesHandler, purchaseDedicatedNumberHandler,
} from "../src/tools/dedicated.js";
import {
  searchEsimPlansHandler, purchaseEsimHandler, getEsimStatusHandler, topupEsimHandler,
  purchasePremiumEsimHandler, renewPremiumEsimHandler, getPremiumInstallCodeHandler,
} from "../src/tools/esim.js";
import {
  searchProxiesHandler, purchaseProxyHandler, getProxyStatusHandler, rotateProxyIpHandler,
  renewProxyHandler, topupProxyHandler, regenerateProxyPasswordHandler,
  manageProxyListHandler,
} from "../src/tools/proxy.js";
import { getGeoHandler } from "../src/tools/geo.js";
import { listOrdersHandler } from "../src/tools/orders.js";
import { createDepositHandler, getDepositHandler } from "../src/tools/deposits.js";
import { toolContext } from "../src/tools/context.js";

const http = createSandboxHttpClient();
const ctx = toolContext(http);
const sc = (r: ToolResult) => r.structuredContent as Record<string, any>;
const okResult = (r: ToolResult) => {
  expect(r.isError ?? false, (r.content[0] as { text?: string })?.text).toBe(false);
  return r;
};
// Timing-gated transitions elsewhere in this file are exercised pre-transition
// (see file header); the dedicated lifecycle below is the one flow that needs
// to observe a post-transition state (the first message arriving), so it waits
// past the mock's READY_AFTER_MS.
const waitUntilReady = () => new Promise((r) => setTimeout(r, READY_AFTER_MS + 100));

describe("sandbox e2e (every tool resolves against the mock)", () => {
  it("account + catalogs + geo cascade", async () => {
    okResult(await getAccountHandler(ctx)({}));
    okResult(await searchSmsServicesHandler(ctx)({}));
    okResult(await searchEsimPlansHandler(ctx)({ country: "US" }));
    okResult(await searchProxiesHandler(ctx)({ country: "US" }));
    okResult(await getGeoHandler(ctx)({}));
    const regions = okResult(await getGeoHandler(ctx)({ country: "US" }));
    expect((regions.content[0] as { text: string }).text).toContain("California (920 nodes, sd_id 1205)");
    expect(sc(regions).regions[0]).toMatchObject({ name: "California", sd_id: 1205 });
    okResult(await getGeoHandler(ctx)({ country: "US", region: "California" }));
    okResult(await getGeoHandler(ctx)({ country: "US", region: "California", city: "Los Angeles" }));
  });

  it("deposit lifecycle", async () => {
    okResult(await getDepositHandler(ctx)({}));
    const dep = sc(okResult(await createDepositHandler(ctx)({ coin: "btc", amount_cents: 2500 }))).deposit.id as string;
    expect(sc(okResult(await getDepositHandler(ctx)({ deposit_id: dep }))).deposit.status).toBe("confirming");
    expect(sc(okResult(await getDepositHandler(ctx)({ deposit_id: dep }))).deposit.status).toBe("credited");
  });

  it("SMS verification lifecycle", async () => {
    const ver = okResult(await rentNumberHandler(ctx)({ service_id: "svc_telegram", kind: "verification", max_price_cents: 150 }));
    const id = sc(ver).verification.id as string;
    expect(id.startsWith("ver_")).toBe(true);
    // Prod window: 15 minutes.
    const expiresInMs = new Date(sc(ver).verification.expires_at).getTime() - Date.now();
    expect(expiresInMs).toBeGreaterThan(14 * 60_000);
    expect(expiresInMs).toBeLessThanOrEqual(15 * 60_000);
    okResult(await getRentalHandler(ctx)({ rental_id: id }));
    okResult(await reuseNumberHandler(ctx)({ rental_id: id }));
    okResult(await reuseNumberHandler(ctx)({ rental_id: id, paid: true, max_price_cents: 50 }));
    // Verifications are listable (the recovery path after a lost response).
    const orders = okResult(await listOrdersHandler(ctx)({ kind: "verification", status: "waiting_for_code" }));
    expect((sc(orders).orders as Array<{ id: string }>).some((o) => o.id === id)).toBe(true);
    // A price below the current one is refused by the (mock) API, uncharged.
    const low = await rentNumberHandler(ctx)({ service_id: "svc_telegram", max_price_cents: 100 });
    expect(low.isError).toBe(true);
    expect((low.content[0] as { text: string }).text).toContain("max_price_cents=150");
  });

  it("SMS long-term rental lifecycle", async () => {
    const ren = okResult(await rentNumberHandler(ctx)({ service_id: "svc_telegram", kind: "rental", duration: "7d", max_price_cents: 600 }));
    const id = sc(ren).rental.id as string;
    expect(id.startsWith("ren_")).toBe(true);
    expect(sc(ren).rental.charged_price_cents).toBe(600);
    okResult(await toggleAutoRenewHandler(ctx)({ rental_id: id, auto_renew: true }));
    okResult(await getRentalHandler(ctx)({ rental_id: id }));
    // An active rental is not re-rentable; the seeded expired one is.
    expect((await reRentRentalHandler(ctx)({ rental_id: id, max_price_cents: 600 })).isError).toBe(true);
    okResult(await reRentRentalHandler(ctx)({ rental_id: "ren_sandboxexpired1", max_price_cents: 600 }));
    const cancelled = okResult(await cancelRentalHandler(ctx)({ rental_id: id }));
    expect((cancelled.content[0] as { text: string }).text).toContain("Refunded");
  });

  it("UK numbers: search, buy, keep for 30 days once the code is in", async () => {
    const text = (r: ToolResult) => (r.content[0] as { text: string }).text;
    const balance = async () => sc(okResult(await getAccountHandler(ctx)({}))).account.balance.amount_cents as number;
    const uk = sc(okResult(await searchSmsServicesHandler(ctx)({ country: "uk" })));
    expect(uk.country).toBe("uk");
    const svc = (uk.services as Array<{ id: string; name: string; quoted_price_cents: number }>).find((s) => s.name === "Telegram")!;
    expect(svc.id).not.toBe("svc_telegram");
    expect(sc(okResult(await searchSmsServicesHandler(ctx)({ country: "gb" }))).services).toEqual(uk.services);

    const ver = sc(okResult(await rentNumberHandler(ctx)({ service_id: svc.id, max_price_cents: svc.quoted_price_cents }))).verification;
    expect(ver).toMatchObject({ country: "uk", kept_rental_id: null });
    expect(ver.phone_number).toMatch(/^\+447/);

    // Before the code arrives the number cannot be kept: refused, nothing charged.
    const before = await balance();
    const early = await keepNumberHandler(ctx)({ rental_id: ver.id, max_price_cents: 1000 });
    expect(early.isError).toBe(true);
    expect(text(early)).toContain("Nothing was charged");
    expect(await balance()).toBe(before);

    await waitUntilReady();
    expect(sc(okResult(await getRentalHandler(ctx)({ rental_id: ver.id }))).verification.status).toBe("code_received");
    const kept = okResult(await keepNumberHandler(ctx)({ rental_id: ver.id, max_price_cents: 1000 }));
    expect(sc(kept)).toMatchObject({
      status: "kept",
      verification_id: ver.id,
      rental: { country: "uk", duration: "30D", charged_price_cents: 1000, auto_renew: false, phone_number: ver.phone_number, can_cancel: false },
    });
    // Renewals are at the service's normal 30-day price.
    expect(sc(kept).rental.next_renewal_price_cents).toBe(2200);
    expect(await balance()).toBe(before - 1000);

    const after = sc(okResult(await getRentalHandler(ctx)({ rental_id: ver.id }))).verification;
    expect(after).toMatchObject({ kept_rental_id: sc(kept).rental.id, allow_reuse: false, allow_paid_reuse: false });
    expect((await reuseNumberHandler(ctx)({ rental_id: ver.id })).isError).toBe(true);
    const again = await keepNumberHandler(ctx)({ rental_id: ver.id, max_price_cents: 1000 });
    expect(text(again)).toContain("already kept");
    expect(await balance()).toBe(before - 1000);
    const rows = sc(okResult(await listOrdersHandler(ctx)({ kind: "rental" }))).orders as Array<{ id: string; summary: string }>;
    expect(rows.find((r) => r.id === sc(kept).rental.id)?.summary).toContain("Telegram (UK)");
  }, 10_000);

  it("a UK 3-day rental charges its next term when auto-renew turns on, under max_price_cents; off refunds it", async () => {
    const balance = async () => sc(okResult(await getAccountHandler(ctx)({}))).account.balance.amount_cents as number;
    const ren = sc(okResult(await rentNumberHandler(ctx)({ service_id: "svc_telegram_uk", kind: "rental", duration: "3d", max_price_cents: 450 }))).rental;
    expect(ren).toMatchObject({ country: "uk", auto_renew_charges_now: true, next_term_charged_cents: null });
    const before = await balance();
    const over = await toggleAutoRenewHandler(ctx)({ rental_id: ren.id, auto_renew: true, max_price_cents: 400 });
    expect(over.isError).toBe(true);
    expect((over.content[0] as { text: string }).text).toContain("max_price_cents=450");
    expect(await balance()).toBe(before);
    const on = sc(okResult(await toggleAutoRenewHandler(ctx)({ rental_id: ren.id, auto_renew: true, max_price_cents: 450 }))).rental;
    expect(on).toMatchObject({ auto_renew: true, next_term_charged_cents: 450, auto_renew_charges_now: false });
    expect(await balance()).toBe(before - 450);
    const off = sc(okResult(await toggleAutoRenewHandler(ctx)({ rental_id: ren.id, auto_renew: false }))).rental;
    expect(off).toMatchObject({ auto_renew: false, next_term_charged_cents: null, auto_renew_charges_now: true });
    expect(await balance()).toBe(before);
  });

  it("eSIM lifecycle", async () => {
    const esim = okResult(await purchaseEsimHandler(ctx)({ plan_id: "prod_us_5gb_30d", max_price_cents: 1500 }));
    const id = sc(esim).esim.id as string;
    expect((esim.content[0] as { text: string }).text).toMatch(/LPA string: +LPA:1\$[^$]+\$K2-/);
    okResult(await getEsimStatusHandler(ctx)({ esim_id: id }));
    const withQr = okResult(await getEsimStatusHandler(ctx)({ esim_id: id, include_qr: true }));
    expect(withQr.content.map((c) => c.type)).toEqual(["text", "image"]);
    okResult(await topupEsimHandler(ctx)({ esim_id: id }));
    okResult(await topupEsimHandler(ctx)({ esim_id: id, topup_product_id: "prod_topup_5gb", max_price_cents: 1400 }));
    // After a top-up the status shows both packages and a total.
    const status = okResult(await getEsimStatusHandler(ctx)({ esim_id: id }));
    const text = (status.content[0] as { text: string }).text;
    expect(text).toContain("Usage (2 packages)");
    expect(text).toContain("Total:");
  });

  it("eSIM plans are named from their coverage, and the search matches the name in any case", async () => {
    const titles = async (query: string) =>
      (sc(okResult(await searchEsimPlansHandler(ctx)({ query }))).esim_plans as Array<{ title: string }>).map((p) => p.title);
    expect(await titles("japan")).toEqual(["Japan"]);
    expect(await titles("EUROPE")).toEqual(["Europe · 10 countries"]);
    expect(await titles("Special")).toEqual([]);
    const all = sc(okResult(await searchEsimPlansHandler(ctx)({}))).esim_plans as Array<Record<string, unknown>>;
    expect(all.find((p) => p.id === "prod_jp_3gb_15d")).toMatchObject({ title: "Japan", full_title: "Japan · 3 GB · 15 days" });
    expect(all.find((p) => p.id === "prod_global_unl_7d")).toMatchObject({ full_title: "Global · 8 countries · Unlimited · 7 days" });

    // A top-up is named from the eSIM's coverage; usage packages read like full_title.
    const id = sc(okResult(await purchaseEsimHandler(ctx)({ plan_id: "prod_jp_3gb_15d", max_price_cents: 1100 }))).esim.id as string;
    const topups = sc(okResult(await topupEsimHandler(ctx)({ esim_id: id }))).topups as Array<Record<string, unknown>>;
    expect(topups[0]).toMatchObject({ title: "Japan", full_title: "Japan · 5 GB · 30 days", countries: ["JP"] });
    okResult(await topupEsimHandler(ctx)({ esim_id: id, topup_product_id: "prod_topup_5gb", max_price_cents: 1400 }));
    const usage = sc(okResult(await getEsimStatusHandler(ctx)({ esim_id: id }))).usage as { packages: Array<{ name: string }> };
    expect(usage.packages.map((p) => p.name)).toEqual(["Japan · 3 GB · 15 days", "Japan · 5 GB · 30 days"]);
  });

  it("proxy lifecycle + lists", async () => {
    const prx = okResult(await purchaseProxyHandler(ctx)({ plan_id: "plan_US5GB30D", max_price_cents: 1800 }));
    const id = sc(prx).proxy.id as string;
    okResult(await getProxyStatusHandler(ctx)({ proxy_id: id })); // still provisioning
    await waitUntilReady();
    const status = okResult(await getProxyStatusHandler(ctx)({ proxy_id: id })); // active: gateway set up
    expect((status.content[0] as { text: string }).text).toMatch(/HTTP URL: +http:\/\/vm_\w+:\w+@proxy\.voidmob\.com:10092/);
    okResult(await topupProxyHandler(ctx)({ proxy_id: id, additional_gb: 5, max_price_cents: 1995 }));
    okResult(await renewProxyHandler(ctx)({ proxy_id: id, max_price_cents: 1800 }));
    okResult(await regenerateProxyPasswordHandler(ctx)({ proxy_id: id }));
    const list = okResult(await manageProxyListHandler(ctx)({ action: "create", proxy_id: id, name: "la", country: "us", city: "Los Angeles" }));
    const listId = sc(list).list.id as string;
    expect(listId.startsWith("list_")).toBe(true);
    expect(sc(list).list.entries[0]).toMatch(/^vm_\w+:\w+@proxy\.voidmob\.com:10000$/);
    const moved = okResult(await manageProxyListHandler(ctx)({ action: "update", proxy_id: id, list_id: listId, country: "DE", city: "Berlin", rotation_period_seconds: 300 }));
    expect(sc(moved).list).toMatchObject({ country: "DE", city: "Berlin", rotation_period_seconds: 300 });
    // A carrier needs a region and a city, the list's own included: this list has a city but no region.
    const noRegion = await manageProxyListHandler(ctx)({ action: "update", proxy_id: id, list_id: listId, isp: "Carrier A" });
    expect(noRegion.isError).toBe(true);
    expect((noRegion.content[0] as { text: string }).text).toContain("A carrier (isp) needs a region and a city");
    okResult(await manageProxyListHandler(ctx)({ action: "update", proxy_id: id, list_id: listId, region: "Berlin", isp: "Carrier A" }));
    const rotated = okResult(await regenerateProxyPasswordHandler(ctx)({ proxy_id: id, list_id: listId }));
    expect(sc(rotated).list.credentials.password).not.toBe(sc(list).list.credentials.password);
    const ipList = okResult(await manageProxyListHandler(ctx)({ action: "create", proxy_id: id, name: "vm", country: "US", network: "203.0.113.7" }));
    expect(sc(ipList).list).toMatchObject({ credentials: null, network: "203.0.113.7", entries: ["proxy.voidmob.com:10000"] });
    const withLists = okResult(await getProxyStatusHandler(ctx)({ proxy_id: id }));
    expect((withLists.content[0] as { text: string }).text).toContain("Lists (2):");
    okResult(await manageProxyListHandler(ctx)({ action: "delete", proxy_id: id, list_id: listId }));

    // IP rotation and auto-renew are dedicated-proxy actions.
    const ded = okResult(await purchaseProxyHandler(ctx)({ plan_id: "plan_DEDUSNY30D", max_price_cents: 6900 }));
    okResult(await rotateProxyIpHandler(ctx)({ proxy_id: sc(ded).proxy.id as string }));
    const renewing = okResult(await toggleAutoRenewHandler(ctx)({ rental_id: sc(ded).proxy.id as string, auto_renew: true }));
    expect(sc(renewing).proxy.auto_renew).toBe(true);
  }, 10_000);

  it("Premium eSIM tools: plans, buy (setting_up, then active), install code and QR, numbers, renew, auto-renew, list", async () => {
    // Its own sandbox: a Premium term is most of the $500 play balance.
    const pctx = toolContext(createSandboxHttpClient());
    const text = (r: ToolResult) => (r.content[0] as { text: string }).text;
    expect(sc(okResult(await searchEsimPlansHandler(pctx)({ premium: true }))).premium_plans).toHaveLength(6);
    const bought = sc(okResult(await purchasePremiumEsimHandler(pctx)({
      plan_type: "calls_data", months: 1, number_country: "GB", max_price_cents: 22900, auto_renew: false,
    }))).premium_esim;
    expect(bought.status).toBe("setting_up");
    await waitUntilReady();
    const installed = okResult(await getPremiumInstallCodeHandler(pctx)({ esim_id: bought.id }));
    expect(installed.content.map((c) => c.type)).toEqual(["text", "image"]);
    expect(text(installed)).toMatch(/LPA string: +LPA:1\$smdp\.voidmob\.com\$K2-/);
    const status = okResult(await getEsimStatusHandler(pctx)({ esim_id: bought.id, include_numbers: true }));
    expect(text(status)).toMatch(/\+447700900\d{3} \(GB, calls and SMS, Caller ID\)/);
    expect(sc(status).premium_esim).toMatchObject({ status: "active", install_code_shown: true });
    const pending = sc(okResult(await renewPremiumEsimHandler(pctx)({ esim_id: bought.id, months: 1, max_price_cents: 22900 }))).premium_esim;
    expect(pending.renewal_pending).toBe(true);
    const again = await renewPremiumEsimHandler(pctx)({ esim_id: bought.id, months: 1, max_price_cents: 22900 });
    expect(again.isError).toBe(true);
    expect(text(again)).toContain("still being confirmed, so nothing was charged");
    const on = sc(okResult(await toggleAutoRenewHandler(pctx)({ rental_id: bought.id, auto_renew: true, max_price_cents: 22900 }))).premium_esim;
    expect(on.auto_renew).toMatchObject({ enabled: true, cap_cents: 22900 });
    okResult(await toggleAutoRenewHandler(pctx)({ rental_id: bought.id, auto_renew: false }));
    const rows = sc(okResult(await listOrdersHandler(pctx)({ kind: "premium_esim" }))).orders as Array<{ id: string }>;
    expect(rows.map((r) => r.id)).toEqual([bought.id]);
  }, 10_000);

  it("list_orders aggregates across kinds", async () => {
    okResult(await listOrdersHandler(ctx)({}));
  });

  it("dedicated number lifecycle: search -> purchase -> poll messages -> auto-renew -> list", async () => {
    const search = okResult(await searchDedicatedCountriesHandler(ctx)({}));
    expect((search.structuredContent?.countries as unknown[]).length).toBeGreaterThan(0);

    const buy = okResult(await purchaseDedicatedNumberHandler(ctx)({ country: "uk", max_price_cents: 1699 }));
    const id = (buy.structuredContent?.dedicated_number as { id: string }).id;
    expect(id.startsWith("ded_")).toBe(true);

    await waitUntilReady();

    const got = okResult(await getRentalHandler(ctx)({ rental_id: id }));
    const msgs = (got.structuredContent?.dedicated_number as { messages: unknown[] }).messages;
    expect(msgs.length).toBeGreaterThan(0);

    const tog = okResult(await toggleAutoRenewHandler(ctx)({ rental_id: id, auto_renew: true }));
    expect((tog.structuredContent?.dedicated_number as { auto_renew: boolean }).auto_renew).toBe(true);

    const orders = okResult(await listOrdersHandler(ctx)({ kind: "dedicated" }));
    expect((orders.structuredContent?.orders as unknown[]).length).toBeGreaterThan(0);
  }, 10_000);

  it("get_rental wait_seconds on a fresh dedicated number waits for its first SMS", async () => {
    const buy = okResult(await purchaseDedicatedNumberHandler(ctx)({ country: "uk", max_price_cents: 1699 }));
    const id = (buy.structuredContent?.dedicated_number as { id: string }).id;
    const waited = okResult(await getRentalHandler(ctx)({ rental_id: id, wait_seconds: 10 }));
    expect(sc(waited).wait).toMatchObject({ outcome: "sms_received" });
    expect((sc(waited).dedicated_number.messages as unknown[]).length).toBeGreaterThan(0);
  }, 15_000);

  it("order numbers of new orders look like the real ones", async () => {
    const shape = /^(SMS|LTR|DED)[0-9A-HJ-NP-Z]{6}$/;
    const svc = (okResult(await searchSmsServicesHandler(ctx)({})).structuredContent?.services as Array<{ id: string; quoted_price_cents: number }>)[0];
    const ver = okResult(await rentNumberHandler(ctx)({ service_id: svc.id, max_price_cents: svc.quoted_price_cents }));
    const ren = okResult(await rentNumberHandler(ctx)({ service_id: svc.id, kind: "rental", duration: "7d", max_price_cents: 100_000 }));
    const ded = okResult(await purchaseDedicatedNumberHandler(ctx)({ country: "uk", max_price_cents: 1699 }));
    const ids = [sc(ver).verification.display_id, sc(ren).rental.display_id, sc(ded).dedicated_number.display_id] as string[];
    expect(ids.map((i) => i.slice(0, 3))).toEqual(["SMS", "LTR", "DED"]);
    for (const id of ids) expect(id).toMatch(shape);
  });
});

describe("sandbox Premium eSIM routes (answers parse with the live schemas)", () => {
  const api = createSandboxHttpClient();
  const balance = async () => (await callApi<{ balance: { amount_cents: number } }>(api, "GET", "/v1/me")).balance.amount_cents;
  const read = async (id: string) => PremiumEsim.parse((await callApi<{ premium_esim: unknown }>(api, "GET", `/v1/premium_esims/${id}`)).premium_esim);
  const buyBody = { plan_type: "calls_data", months: 6, number_country: "gb", max_price_cents: 99900 };
  // The $500 play balance is below a 6-month term: add $3,000 with a sandbox deposit (credited on its second read).
  const fund = async () => {
    const dep = (await callApi<{ deposit: { id: string } }>(api, "POST", "/v1/deposits", { body: { coin: "usdt_trc20", amount_cents: 300_000 } })).deposit;
    await callApi(api, "GET", `/v1/deposits/${dep.id}`);
    await callApi(api, "GET", `/v1/deposits/${dep.id}`);
  };

  it("plans, buy (202, then active on read), get, list, install JSON + png, numbers, renew, auto-renew on/off", async () => {
    await fund();
    const catalog = await callApi<{ plans: unknown[]; number_countries: unknown[] }>(api, "GET", "/v1/premium_esim_plans");
    const plans = z.array(PremiumEsimPlan).parse(catalog.plans);
    expect(plans.map((p) => [p.plan_type, p.months, p.price_cents, p.numbers_included, p.available])).toEqual([
      ["data", 1, 14900, 1, true], ["data", 6, 74900, 3, true], ["data", 12, 119900, 5, true],
      ["calls_data", 1, 22900, 1, true], ["calls_data", 6, 99900, 3, true], ["calls_data", 12, 169900, 5, true],
    ]);
    expect(z.array(PremiumNumberCountry).parse(catalog.number_countries).map((c) => c.code)).toEqual(["BR", "IL", "GB", "US"]);

    // The purchase is charged and answers 202 setting_up: no term, install code or numbers yet.
    const before = await balance();
    const res = await api.request("POST", "/v1/premium_esims", { body: buyBody, idempotencyKey: "key-buy-1" });
    expect(res.status).toBe(202);
    const bought = PremiumEsim.parse((res.body as { data: { premium_esim: unknown } }).data.premium_esim);
    expect(bought).toMatchObject({ plan_type: "calls_data", term_months: 6, status: "setting_up", term_ends_at: null, install_code_shown: false });
    expect(bought.display_id).toMatch(/^ESIM[0-9A-HJ-NP-Z]{6}$/);
    expect(await balance()).toBe(before - 99900);
    const id = bought.id;
    await expect(callApi(api, "POST", `/v1/premium_esims/${id}/install_code`)).rejects.toMatchObject({ status: 422, code: "ESIM_NOT_ACTIVE" });
    await expect(callApi(api, "GET", `/v1/premium_esims/${id}/numbers`)).rejects.toMatchObject({ status: 422, code: "ESIM_NOT_ACTIVE" });

    await waitUntilReady();
    const active = await read(id);
    expect(active.status).toBe("active");
    expect(Date.parse(active.term_ends_at!)).toBeGreaterThan(Date.now() + 170 * 86_400_000);
    expect(active.renewal_options).toEqual([{ months: 6, price_cents: 99900 }, { months: 12, price_cents: 169900 }]);
    expect(active.auto_renew).toEqual({ enabled: false, cap_cents: null, renews_at: null, off_reason: null, above_cap: false });
    const list = await callApi<{ premium_esims: unknown[]; next_cursor: string | null }>(api, "GET", "/v1/premium_esims?limit=10");
    expect(z.array(PremiumEsim).parse(list.premium_esims)[0].id).toBe(id);
    expect(list.next_cursor).toBeNull();

    // The install code, as text and as the QR image; reading it stamps install_code_shown.
    const install = PremiumInstall.parse((await callApi<{ install: unknown }>(api, "POST", `/v1/premium_esims/${id}/install_code`)).install);
    expect(install.lpa).toBe(`LPA:1$${install.smdp_address}$${install.activation_code}`);
    expect((await read(id)).install_code_shown).toBe(true);
    const png = await api.request("POST", `/v1/premium_esims/${id}/install_code?format=png`, { expectBinary: true });
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.binary?.subarray(1, 4).toString("ascii")).toBe("PNG");
    await expect(callApi(api, "POST", `/v1/premium_esims/${id}/install_code?format=svg`)).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    const numbers = PremiumNumbers.parse((await callApi<{ numbers: unknown }>(api, "GET", `/v1/premium_esims/${id}/numbers`)).numbers);
    expect(numbers.numbers).toHaveLength(1);
    expect(numbers.numbers[0]).toMatchObject({ country: "GB", capability: "calls_sms", caller_id: true });
    expect(numbers.numbers[0].number).toMatch(/^\+447700900\d{3}$/);
    expect(numbers.allowance).toEqual({ in_use: 1, allowed: 3, additions_left: 2 });
    expect(numbers.one_time_call).toEqual({ on: false, locked: false });

    // Renewing: over the cap and a shorter term are refused uncharged; a renewal answers 202
    // renewal_pending, a second one meanwhile RENEWAL_IN_PROGRESS, and it lands on read.
    const beforeRenew = await balance();
    await expect(callApi(api, "POST", `/v1/premium_esims/${id}/renew`, { body: { months: 12, max_price_cents: 99900 }, idempotencyKey: "key-renew-0" }))
      .rejects.toMatchObject({ status: 409, code: "PRICE_OVER_CAP", details: { max_price_cents: 99900, available_price_cents: 169900 } });
    await expect(callApi(api, "POST", `/v1/premium_esims/${id}/renew`, { body: { months: 1, max_price_cents: 22900 }, idempotencyKey: "key-renew-0" }))
      .rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    expect(await balance()).toBe(beforeRenew);
    const termEnd = Date.parse(active.term_ends_at!);
    const renewRes = await api.request("POST", `/v1/premium_esims/${id}/renew`, { body: { months: 12, max_price_cents: 169900 }, idempotencyKey: "key-renew-1" });
    expect(renewRes.status).toBe(202);
    expect(PremiumEsim.parse((renewRes.body as { data: { premium_esim: unknown } }).data.premium_esim).renewal_pending).toBe(true);
    expect(await balance()).toBe(beforeRenew - 169900);
    await expect(callApi(api, "POST", `/v1/premium_esims/${id}/renew`, { body: { months: 12, max_price_cents: 169900 }, idempotencyKey: "key-renew-2" }))
      .rejects.toMatchObject({ status: 409, code: "RENEWAL_IN_PROGRESS" });
    expect(await balance()).toBe(beforeRenew - 169900);
    await waitUntilReady();
    const renewed = await read(id);
    expect(renewed).toMatchObject({ renewal_pending: false, term_months: 12, status: "active" });
    expect(Date.parse(renewed.term_ends_at!)).toBe(termEnd + 360 * 86_400_000);
    expect(renewed.renewal_options).toEqual([{ months: 12, price_cents: 169900 }]);

    // Auto-renew: a ceiling under the renewal price is refused unchanged; on caps at the
    // renewal price and renews a day before the term ends; off clears the date.
    await expect(callApi(api, "POST", `/v1/premium_esims/${id}/auto_renew`, { body: { enabled: true, max_price_cents: 99900 } }))
      .rejects.toMatchObject({ status: 409, code: "PRICE_OVER_CAP", details: { max_price_cents: 99900, available_price_cents: 169900 } });
    expect((await read(id)).auto_renew.enabled).toBe(false);
    const on = PremiumEsim.parse((await callApi<{ premium_esim: unknown }>(api, "POST", `/v1/premium_esims/${id}/auto_renew`, { body: { enabled: true, max_price_cents: 169900 } })).premium_esim);
    expect(on.auto_renew).toEqual({
      enabled: true, cap_cents: 169900, renews_at: new Date(Date.parse(renewed.term_ends_at!) - 86_400_000).toISOString(), off_reason: null, above_cap: false,
    });
    const off = PremiumEsim.parse((await callApi<{ premium_esim: unknown }>(api, "POST", `/v1/premium_esims/${id}/auto_renew`, { body: { enabled: false } })).premium_esim);
    expect(off.auto_renew).toMatchObject({ enabled: false, renews_at: null, off_reason: null });
    expect(await balance()).toBe(beforeRenew - 169900);
  }, 10_000);

  it("a purchase without an Idempotency-Key, above the ceiling or with an unknown number country charges nothing", async () => {
    const before = await balance();
    await expect(callApi(api, "POST", "/v1/premium_esims", { body: buyBody })).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    await expect(callApi(api, "POST", "/v1/premium_esims", { body: { ...buyBody, max_price_cents: 99899 }, idempotencyKey: "k-a" }))
      .rejects.toMatchObject({ status: 409, code: "PRICE_OVER_CAP", details: { max_price_cents: 99899, available_price_cents: 99900 } });
    await expect(callApi(api, "POST", "/v1/premium_esims", { body: { ...buyBody, number_country: "FR" }, idempotencyKey: "k-b" }))
      .rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    await expect(callApi(api, "POST", "/v1/premium_esims", { body: { ...buyBody, months: 3 }, idempotencyKey: "k-c" }))
      .rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    expect(await balance()).toBe(before);
    await expect(callApi(api, "GET", "/v1/premium_esims/pes_unknown")).rejects.toMatchObject({ status: 404, code: "ESIM_NOT_FOUND" });
  });

  it("a Data eSIM bought with auto-renew has SMS-only numbers, no One-Time Call, and auto-renew capped at its price", async () => {
    const res = await api.request("POST", "/v1/premium_esims", {
      body: { plan_type: "data", months: 1, number_country: "US", max_price_cents: 14900, auto_renew: true }, idempotencyKey: "k-data",
    });
    const id = PremiumEsim.parse((res.body as { data: { premium_esim: unknown } }).data.premium_esim).id;
    await waitUntilReady();
    const e = await read(id);
    expect(e.auto_renew).toMatchObject({ enabled: true, cap_cents: 14900, above_cap: false });
    expect(e.auto_renew.renews_at).toBe(new Date(Date.parse(e.term_ends_at!) - 86_400_000).toISOString());
    const numbers = PremiumNumbers.parse((await callApi<{ numbers: unknown }>(api, "GET", `/v1/premium_esims/${id}/numbers`)).numbers);
    expect(numbers.numbers[0]).toMatchObject({ country: "US", capability: "sms", caller_id: false });
    expect(numbers.one_time_call).toBeNull();
    expect(numbers.allowance).toEqual({ in_use: 1, allowed: 1, additions_left: 0 });
  }, 10_000);
});
