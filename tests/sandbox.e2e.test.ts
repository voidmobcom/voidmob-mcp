// Drives every sandbox tool against the in-memory mock client and asserts none
// return an error result. An error here means the mock's response shape no
// longer satisfies the live Zod schema / renderer - i.e. sandbox has drifted
// from live. Timing-gated transitions (verification code arrival, proxy going
// active) are exercised in their pre-transition state, which is still valid.
import { describe, it, expect } from "vitest";
import type { ToolResult } from "../src/utils/render.js";
import { createSandboxHttpClient, READY_AFTER_MS } from "../src/sandbox/mock-http.js";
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
} from "../src/tools/esim.js";
import {
  searchProxiesHandler, purchaseProxyHandler, getProxyStatusHandler, rotateProxyIpHandler,
  renewProxyHandler, topupProxyHandler, regenerateProxyPasswordHandler,
  createProxyListHandler, deleteProxyListHandler, updateProxyListHandler,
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
    const list = okResult(await createProxyListHandler(ctx)({ proxy_id: id, name: "la", country: "us", city: "Los Angeles" }));
    const listId = sc(list).list.id as string;
    expect(listId.startsWith("list_")).toBe(true);
    expect(sc(list).list.entries[0]).toMatch(/^vm_\w+:\w+@proxy\.voidmob\.com:10000$/);
    const moved = okResult(await updateProxyListHandler(ctx)({ proxy_id: id, list_id: listId, country: "DE", city: "Berlin", rotation_period_seconds: 300 }));
    expect(sc(moved).list).toMatchObject({ country: "DE", city: "Berlin", rotation_period_seconds: 300 });
    // A carrier needs a region and a city, the list's own included: this list has a city but no region.
    const noRegion = await updateProxyListHandler(ctx)({ proxy_id: id, list_id: listId, isp: "Carrier A" });
    expect(noRegion.isError).toBe(true);
    expect((noRegion.content[0] as { text: string }).text).toContain("A carrier (isp) needs a region and a city");
    okResult(await updateProxyListHandler(ctx)({ proxy_id: id, list_id: listId, region: "Berlin", isp: "Carrier A" }));
    const rotated = okResult(await regenerateProxyPasswordHandler(ctx)({ proxy_id: id, list_id: listId }));
    expect(sc(rotated).list.credentials.password).not.toBe(sc(list).list.credentials.password);
    const ipList = okResult(await createProxyListHandler(ctx)({ proxy_id: id, name: "vm", country: "US", network: "203.0.113.7" }));
    expect(sc(ipList).list).toMatchObject({ credentials: null, network: "203.0.113.7", entries: ["proxy.voidmob.com:10000"] });
    const withLists = okResult(await getProxyStatusHandler(ctx)({ proxy_id: id }));
    expect((withLists.content[0] as { text: string }).text).toContain("Lists (2):");
    okResult(await deleteProxyListHandler(ctx)({ proxy_id: id, list_id: listId }));

    // IP rotation and auto-renew are dedicated-proxy actions.
    const ded = okResult(await purchaseProxyHandler(ctx)({ plan_id: "plan_DEDUSNY30D", max_price_cents: 6900 }));
    okResult(await rotateProxyIpHandler(ctx)({ proxy_id: sc(ded).proxy.id as string }));
    const renewing = okResult(await toggleAutoRenewHandler(ctx)({ rental_id: sc(ded).proxy.id as string, auto_renew: true }));
    expect(sc(renewing).proxy.auto_renew).toBe(true);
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
