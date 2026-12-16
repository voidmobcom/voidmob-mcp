import { describe, it, expect } from "vitest";
import { listOrdersHandler } from "../../src/tools/orders.js";
import { createMockHttpClient } from "../mock-http.js";
import { dedNumberFixture } from "../fixtures/dedicated.js";
import { toolContext } from "../../src/tools/context.js";

// ── Fixture builders ────────────────────────────────────────────────────────

function rentalFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "ren_old",
    display_id: "LTR123",
    status: "active",
    phone_number: "+14155550123",
    service_id: "svc_tg",
    service_name: "Telegram",
    country: "us",
    duration: "7D",
    rental_type: "rental",
    charged_price_cents: 500,
    auto_renew: false,
    next_renewal_price_cents: 500,
    re_rent_available: false,
    re_rent_price_cents: null,
    re_rent_blocked_at: null,
    created_at: "2026-05-01T00:00:00Z",
    paid_until: "2026-05-28T00:00:00Z",
    expires_at: "2026-05-28T00:00:00Z",
    can_cancel: false,
    cancel_window_expires_at: null,
    messages: [],
    ...overrides,
  };
}

function esimFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "esim_mid",
    status: "completed",
    product_id: "prod_jp7d",
    is_topup: false,
    parent_order_id: null,
    iccid: "8901123412345678901",
    activation_code: "LPA:1$smdp.voidmob.com$ABC123",
    qr_code_url: "https://dashboard.voidmob.com/api/v1/esims/esim_mid/qr.png",
    smdp_address: "smdp.voidmob.com",
    data_limit_gb: 5,
    data_unlimited: false,
    validity_days: 7,
    countries: ["JP"],
    routing_location: "JP",
    charged_price_cents: 999,
    currency: "USD",
    created_at: "2026-05-10T00:00:00Z",
    completed_at: "2026-05-10T00:00:00Z",
    expires_at: "2026-05-28T00:00:00Z",
    ...overrides,
  };
}

function gatewayFixture() {
  return {
    host: "us.proxy.voidmob.com",
    port: 10000,
    protocol: "http",
    username: "vm_abc",
    password: "p4ss",
  };
}

function proxyFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "px_new",
    status: "active",
    plan_id: "proxy_plan_us_shared_5gb",
    data_gb_total: 5,
    data_bytes_used: 0,
    charged_price_cents: 1499,
    expires_at: "2026-06-20T00:00:00Z",
    gateway: gatewayFixture(),
    lists: [],
    rotation_url: null,
    created_at: "2026-05-20T00:00:00Z",
    ...overrides,
  };
}

function verificationFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "ver_recent",
    display_id: "SMS1UW0YT",
    status: "waiting_for_code",
    phone_number: "+12085976486",
    service_id: "svc_google",
    service_name: "Google",
    charged_price_cents: 105,
    expires_at: "2026-05-18T00:15:00Z",
    can_cancel: true,
    created_at: "2026-05-18T00:00:00Z",
    reuse_counter: 0,
    allow_reuse: false,
    allow_paid_reuse: false,
    paid_reuse_price_cents: 50,
    ...overrides,
  };
}

function premiumFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "pes_6f1c2a4e-8b3d-4e7a-9c15-2d4b8e0f7a31",
    display_id: "ESIM3R8X1K",
    plan_type: "calls_data",
    term_months: 6,
    status: "active",
    term_ends_at: "2027-06-14T10:00:00.000Z",
    renewal_pending: false,
    install_code_shown: true,
    created_at: "2026-05-16T10:00:00.000Z",
    renewal_options: [{ months: 6, price_cents: 99900 }, { months: 12, price_cents: 169900 }],
    currency: "USD",
    auto_renew: { enabled: true, cap_cents: 99900, renews_at: "2027-06-13T10:00:00.000Z", off_reason: null, above_cap: false },
    ...overrides,
  };
}

const ok = (data: unknown, extra: Record<string, unknown> = {}) => ({ status: 200, headers: new Headers(), body: { success: true, data, ...extra } });
const fail = (status: number, code: string) => ({ status, headers: new Headers(), body: { success: false, error: { code, message: code, request_id: "req_x" } } });
const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content[0].text ?? "";

// ── list_orders ─────────────────────────────────────────────────────────────

describe("list_orders overview (no kind)", () => {
  it("reads up to 100 of every list, shows the newest per kind, and flags lists with more", async () => {
    const http = createMockHttpClient();
    // Requests go out in kind order: verification, rental, dedicated, esim, premium_esim, proxy.
    http.expect("GET", "/v1/verifications?limit=100", ok([verificationFixture()], { has_more: true, next_cursor: "vcur" }));
    // Lists other than verifications come back in id order, not by date.
    http.expect("GET", "/v1/rentals?limit=100", ok(
      [rentalFixture({ id: "ren_a", created_at: "2026-05-01T00:00:00Z" }), rentalFixture({ id: "ren_b", created_at: "2026-05-09T00:00:00Z" }), rentalFixture({ id: "ren_c", created_at: "2026-05-05T00:00:00Z" })],
      { has_more: false, next_cursor: null },
    ));
    http.expect("GET", "/v1/dedicated/numbers?limit=100", ok([dedNumberFixture()], { has_more: false, next_cursor: null }));
    http.expect("GET", "/v1/esims?limit=100", ok({ esims: [esimFixture()], next_cursor: "ecur" }));
    http.expect("GET", "/v1/premium_esims?limit=100", ok({ premium_esims: [premiumFixture()], next_cursor: null }));
    http.expect("GET", "/v1/proxies?limit=100", ok({ proxies: [proxyFixture()], next_cursor: null }));
    const res = await listOrdersHandler(toolContext(http))({ limit: 2 });
    expect(res.isError).toBeFalsy();
    const orders = res.structuredContent?.orders as Array<{ id: string; kind: string }>;
    // The newest 2 rentals, whatever order the API returned them in.
    expect(orders.filter((o) => o.kind === "rental").map((o) => o.id)).toEqual(["ren_b", "ren_c"]);
    expect(orders.map((o) => o.kind)).toEqual(["verification", "rental", "rental", "dedicated", "esim", "premium_esim", "proxy"]);
    expect(res.structuredContent?.incomplete_kinds).toEqual(["verification", "esim"]);
    expect(text(res)).toContain("there are more, so newer ones may be missing - page through with kind='esim'");
    // No first-page count is presented as a total.
    expect(text(res)).not.toMatch(/^\d+ order\(s\)/);
  });

  it("kind='sms' reads verifications and rentals only", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=100", ok([verificationFixture()], { next_cursor: null }));
    http.expect("GET", "/v1/rentals?limit=100", ok([rentalFixture()], { next_cursor: null }));
    const res = await listOrdersHandler(toolContext(http))({ kind: "sms" });
    expect(http.history.map((h) => h.path)).toEqual(["/v1/verifications?limit=100", "/v1/rentals?limit=100"]);
    expect((res.structuredContent?.orders as unknown[]).length).toBe(2);
  });

  it("a failed list is reported as partial, the others still show", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=100", ok([verificationFixture()], { next_cursor: null }));
    http.expect("GET", "/v1/rentals?limit=100", fail(500, "INTERNAL_ERROR"));
    const res = await listOrdersHandler(toolContext(http))({ kind: "sms" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent?.partial).toEqual([expect.stringContaining("rental: could not be read")]);
    expect(text(res)).toContain("(partial) rental");
  });

  it("every list failing is an error, not a misleading 'No orders found.'", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=100", fail(500, "INTERNAL_ERROR"));
    http.expect("GET", "/v1/rentals?limit=100", fail(500, "INTERNAL_ERROR"));
    const res = await listOrdersHandler(toolContext(http))({ kind: "sms" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("Could not load orders");
  });

  it("an empty account is a normal empty result", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=100", ok([], { next_cursor: null }));
    http.expect("GET", "/v1/rentals?limit=100", ok([], { next_cursor: null }));
    http.expect("GET", "/v1/dedicated/numbers?limit=100", ok([], { next_cursor: null }));
    http.expect("GET", "/v1/esims?limit=100", ok({ esims: [], next_cursor: null }));
    http.expect("GET", "/v1/premium_esims?limit=100", ok({ premium_esims: [], next_cursor: null }));
    http.expect("GET", "/v1/proxies?limit=100", ok({ proxies: [], next_cursor: null }));
    const res = await listOrdersHandler(toolContext(http))({});
    expect(res.isError).toBeFalsy();
    expect(text(res)).toBe("No orders found.");
    expect(res.structuredContent?.orders).toEqual([]);
  });

  it("status or cursor without kind is refused before any request", async () => {
    const http = createMockHttpClient();
    expect((await listOrdersHandler(toolContext(http))({ status: "active" })).isError).toBe(true);
    expect((await listOrdersHandler(toolContext(http))({ kind: "sms", cursor: "abc" })).isError).toBe(true);
    expect(http.history).toHaveLength(0);
  });
});

describe("list_orders order numbers", () => {
  it("number rows carry display_id and end with #<id>; a row without one prints no #", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=100", ok([verificationFixture({ display_id: null })], { next_cursor: null }));
    http.expect("GET", "/v1/rentals?limit=100", ok([rentalFixture()], { next_cursor: null }));
    http.expect("GET", "/v1/dedicated/numbers?limit=100", ok([dedNumberFixture({ display_id: "DED8EYVZ2" })], { next_cursor: null }));
    http.expect("GET", "/v1/esims?limit=100", ok({ esims: [esimFixture()], next_cursor: null }));
    http.expect("GET", "/v1/premium_esims?limit=100", ok({ premium_esims: [premiumFixture()], next_cursor: null }));
    http.expect("GET", "/v1/proxies?limit=100", ok({ proxies: [proxyFixture()], next_cursor: null }));
    const res = await listOrdersHandler(toolContext(http))({});
    const orders = res.structuredContent?.orders as Array<{ kind: string; display_id?: string | null }>;
    const byKind = (k: string) => orders.find((o) => o.kind === k);
    expect(byKind("rental")?.display_id).toBe("LTR123");
    expect(byKind("dedicated")?.display_id).toBe("DED8EYVZ2");
    expect(byKind("verification")?.display_id ?? null).toBeNull();
    expect(byKind("esim")).not.toHaveProperty("display_id");
    expect(byKind("proxy")).not.toHaveProperty("display_id");
    const lines = text(res).split("\n");
    const line = (id: string) => lines.find((l) => l.includes(id)) ?? "";
    expect(line("ren_old")).toMatch(/ {2}#LTR123$/);
    expect(line("ded_abc123")).toMatch(/ {2}#DED8EYVZ2$/);
    expect(line("ver_recent")).not.toContain("#");
    expect(line("esim_mid")).not.toContain("#");
    expect(line("px_new")).not.toContain("#");
    expect(byKind("premium_esim")?.display_id).toBe("ESIM3R8X1K");
    expect(line("pes_6f1c2a4e")).toMatch(/ {2}#ESIM3R8X1K$/);
  });

  it("a single-kind page shows the order number too", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=20", ok([verificationFixture()], { next_cursor: null }));
    const res = await listOrdersHandler(toolContext(http))({ kind: "verification" });
    expect(text(res)).toMatch(/ {2}#SMS1UW0YT\n/);
    expect(res.structuredContent?.orders).toEqual([expect.objectContaining({ display_id: "SMS1UW0YT" })]);
  });
});

describe("list_orders with kind (one paginated list)", () => {
  it("verification: passes limit, status and cursor through and returns next_cursor", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=2&status=waiting_for_code&cursor=abc", ok(
      [verificationFixture({ id: "ver_a", created_at: "2026-05-18T00:00:00Z" }), verificationFixture({ id: "ver_b", created_at: "2026-05-18T00:05:00Z" })],
      { has_more: true, next_cursor: "def" },
    ));
    const res = await listOrdersHandler(toolContext(http))({ kind: "verification", status: "waiting_for_code", cursor: "abc", limit: 2 });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent?.next_cursor).toBe("def");
    // Sorted newest first within the page.
    expect((res.structuredContent?.orders as Array<{ id: string }>).map((o) => o.id)).toEqual(["ver_b", "ver_a"]);
    expect(text(res)).toContain("cursor='def'");
    expect(text(res)).toContain("status='waiting_for_code'");
  });

  it("last page says so and returns next_cursor null", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/rentals?limit=20", ok([rentalFixture()], { has_more: false, next_cursor: null }));
    const res = await listOrdersHandler(toolContext(http))({ kind: "rental" });
    expect(res.structuredContent?.next_cursor).toBeNull();
    expect(text(res)).toContain("This is the last page.");
    expect(text(res)).toContain("not in date order");
  });

  it("dedicated, esim and proxy read their own list endpoints and cursor shapes", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/dedicated/numbers?limit=20&status=active", ok([dedNumberFixture()], { next_cursor: "d2" }));
    http.expect("GET", "/v1/esims?limit=20&status=processing", ok({ esims: [esimFixture({ status: "processing" })], next_cursor: "e2" }));
    http.expect("GET", "/v1/proxies?limit=20&status=provisioning", ok({ proxies: [proxyFixture({ status: "provisioning" })], next_cursor: null }));
    const ctx = toolContext(http);
    expect((await listOrdersHandler(ctx)({ kind: "dedicated", status: "active" })).structuredContent?.next_cursor).toBe("d2");
    expect((await listOrdersHandler(ctx)({ kind: "esim", status: "processing" })).structuredContent?.next_cursor).toBe("e2");
    const proxies = await listOrdersHandler(ctx)({ kind: "proxy", status: "provisioning" });
    expect(proxies.structuredContent?.next_cursor).toBeNull();
    expect(proxies.structuredContent?.orders).toEqual([expect.objectContaining({ kind: "proxy", id: "px_new", status: "provisioning" })]);
  });

  it("a status that the kind does not have is refused with the valid ones", async () => {
    const http = createMockHttpClient();
    const res = await listOrdersHandler(toolContext(http))({ kind: "dedicated", status: "cancelled" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("active, expired");
    expect(http.history).toHaveLength(0);
  });

  it("an empty filtered page is a normal result", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=20&status=code_received", ok([], { has_more: false, next_cursor: null }));
    const res = await listOrdersHandler(toolContext(http))({ kind: "verification", status: "code_received" });
    expect(res.isError).toBeFalsy();
    expect(text(res)).toBe("No verification orders with status code_received.");
  });
});

describe("list_orders rows for UK and kept numbers", () => {
  it("label UK numbers, name the rental a verification was kept as, and show a term charged ahead", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/verifications?limit=100", ok([
      verificationFixture({ id: "ver_uk", country: "uk", phone_number: "+447700900417", service_name: "Telegram", kept_rental_id: "ren_kept" }),
      verificationFixture({ id: "ver_us", country: "us", created_at: "2026-05-17T00:00:00Z" }),
    ], { next_cursor: null }));
    http.expect("GET", "/v1/rentals?limit=100", ok([
      rentalFixture({ id: "ren_kept", country: "uk", phone_number: "+447700900417", duration: "30D", auto_renew: true, next_term_charged_cents: 2200 }),
      rentalFixture({ id: "ren_soon", country: "uk", duration: "3D", auto_renew_charges_now: true, created_at: "2026-04-01T00:00:00Z" }),
    ], { next_cursor: null }));
    const res = await listOrdersHandler(toolContext(http))({ kind: "sms" });
    const rows = new Map((res.structuredContent?.orders as Array<{ id: string; summary: string }>).map((o) => [o.id, o.summary]));
    expect(rows.get("ver_uk")).toBe("Telegram (UK) +447700900417 verification, kept as ren_kept");
    expect(rows.get("ver_us")).toBe("Google +12085976486 verification");
    expect(rows.get("ren_kept")).toBe("Telegram (UK) +447700900417 30D, next term charged $22.00");
    expect(rows.get("ren_soon")).toBe("Telegram (UK) +14155550123 3D, turning auto-renew on charges the next term now");
  });
});

describe("list_orders Premium eSIMs", () => {
  it("a row names the plan, term end, a pending renewal and auto-renew; the list says nothing charged, so the price reads '-'", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/premium_esims?limit=20", ok({
      premium_esims: [
        premiumFixture(),
        premiumFixture({
          id: "pes_new", display_id: "ESIMNEW001", plan_type: "data", term_months: 1, status: "setting_up", term_ends_at: null,
          created_at: "2026-05-17T10:00:00.000Z", auto_renew: { enabled: false, cap_cents: null, renews_at: null, off_reason: null, above_cap: false },
        }),
        premiumFixture({ id: "pes_ren", renewal_pending: true, created_at: "2026-05-01T10:00:00.000Z" }),
      ],
      next_cursor: null,
    }));
    const res = await listOrdersHandler(toolContext(http))({ kind: "premium_esim" });
    expect(res.isError).toBeFalsy();
    const orders = res.structuredContent?.orders as Array<Record<string, unknown>>;
    expect(orders.map((o) => o.id)).toEqual(["pes_new", "pes_6f1c2a4e-8b3d-4e7a-9c15-2d4b8e0f7a31", "pes_ren"]);
    expect(orders[1]).toMatchObject({
      kind: "premium_esim", status: "active", charged_price_cents: null, display_id: "ESIM3R8X1K",
      summary: "Calls & Data 6 months, term ends 2027-06-14, auto-renew on",
    });
    expect(orders[0].summary).toBe("Data 1 month");
    expect(orders[2].summary).toBe("Calls & Data 6 months, term ends 2027-06-14, renewal pending, auto-renew on");
    const line = text(res).split("\n").find((l) => l.includes("pes_new")) ?? "";
    expect(line).toMatch(/setting_up +- /);
    expect(text(res)).toContain("newest first across pages");
  });

  it("status is filtered here, not sent (the list takes none); an empty filtered page still gives the next cursor", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/premium_esims?limit=20&cursor=c1", ok({
      premium_esims: [premiumFixture({ status: "active" }), premiumFixture({ id: "pes_old", status: "ended" })],
      next_cursor: "c2",
    }));
    const page = await listOrdersHandler(toolContext(http))({ kind: "premium_esim", status: "ended", cursor: "c1" });
    expect((page.structuredContent?.orders as Array<{ id: string }>).map((o) => o.id)).toEqual(["pes_old"]);
    expect(page.structuredContent?.next_cursor).toBe("c2");

    http.expect("GET", "/v1/premium_esims?limit=20", ok({ premium_esims: [premiumFixture()], next_cursor: "c9" }));
    const empty = await listOrdersHandler(toolContext(http))({ kind: "premium_esim", status: "closed" });
    expect(empty.structuredContent?.orders).toEqual([]);
    expect(text(empty)).toBe(
      "No premium_esim orders with status closed on this page. More: call list_orders with kind='premium_esim', status='closed' and cursor='c9'.",
    );
    expect(http.history.every((h) => !h.path.includes("status="))).toBe(true);
  });

  it("a status Premium eSIMs do not have is refused with the valid ones", async () => {
    const http = createMockHttpClient();
    const res = await listOrdersHandler(toolContext(http))({ kind: "premium_esim", status: "completed" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("setting_up, active, ended, closed");
    expect(http.history).toHaveLength(0);
  });
});
