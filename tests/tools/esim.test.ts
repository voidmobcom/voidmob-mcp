import { describe, it, expect, vi } from "vitest";
import {
  searchEsimPlansHandler,
  purchaseEsimHandler,
  getEsimStatusHandler,
  topupEsimHandler,
  purchasePremiumEsimHandler,
  renewPremiumEsimHandler,
  getPremiumInstallCodeHandler,
} from "../../src/tools/esim.js";
import { toggleAutoRenewHandler } from "../../src/tools/sms.js";
import { HttpError, NetworkError, createHttpClient, type HttpClient } from "../../src/client/http.js";
import { createMockHttpClient } from "../mock-http.js";
import { toolContext } from "../../src/tools/context.js";

// ── Fixture builders ────────────────────────────────────────────────────────

function productFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "esim_product_jp7d",
    title: "Japan",
    full_title: "Japan · 5 GB · 7 days",
    countries: ["JP"],
    region: "Asia",
    country_count: 1,
    routing_location: "JP",
    data_limit_gb: 5,
    data_unlimited: false,
    validity_days: 7,
    features: {
      has_5g: true,
      has_hotspot: true,
      has_calls: false,
      has_sms: false,
      supports_topup: true,
    },
    price_cents: 999,
    currency: "USD",
    ...overrides,
  };
}

function esimFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "esim_abc",
    status: "completed",
    product_id: "esim_product_jp7d",
    is_topup: false,
    parent_order_id: null,
    iccid: "8901123412345678901",
    activation_code: "LPA:1$smdp.voidmob.com$ABC123",
    qr_code_url: "https://dashboard.voidmob.com/api/v1/esims/esim_abc/qr.png",
    smdp_address: "smdp.voidmob.com",
    data_limit_gb: 5,
    data_unlimited: false,
    validity_days: 7,
    countries: ["JP"],
    routing_location: "JP",
    charged_price_cents: 999,
    currency: "USD",
    created_at: "2026-05-21T00:00:00Z",
    completed_at: "2026-05-21T00:00:00Z",
    expires_at: "2026-05-28T00:00:00Z",
    ...overrides,
  };
}

function usageFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    esim_id: "esim_abc",
    esim_status: "completed",
    packages: [
      {
        name: "Japan · 5 GB · 7 days",
        total_mb: 5120,
        total_gb: 5,
        used_mb: 250,
        used_gb: 0.24,
        remaining_mb: 4870,
        remaining_gb: 4.8,
        percent_used: 4.9,
        activation_date: "2026-05-21T00:00:00Z",
        expiration_date: "2026-05-28T00:00:00Z",
      },
    ],
    ...overrides,
  };
}

// ── search_esim_plans ───────────────────────────────────────────────────────

describe("search_esim_plans", () => {
  it("composes query string with all filters (country as the API's countries filter) and renders a list", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esim_products?countries=JP&min_data_gb=5&has_5g=true&limit=20", {
      status: 200,
      headers: new Headers(),
      body: {
        success: true,
        data: {
          products: [productFixture()],
          next_cursor: null,
        },
      },
    });
    const res = await searchEsimPlansHandler(toolContext(http))({
      country: "JP",
      min_data_gb: 5,
      has_5g: true,
    });
    expect(res.isError).toBeFalsy();
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("Japan (esim_product_jp7d)");
    expect(t.text).toContain("JP");
    expect(t.text).toContain("$9.99");
    const plans = res.structuredContent?.esim_plans as Array<Record<string, unknown>>;
    expect(plans).toHaveLength(1);
    // Full plan shape returned — no separate get_esim_plan_details tool needed
    expect(plans[0]).toMatchObject({
      title: "Japan",
      full_title: "Japan · 5 GB · 7 days",
      region: "Asia",
      country_count: 1,
      routing_location: "JP",
      data_limit_gb: 5,
      features: { has_5g: true, has_hotspot: true, supports_topup: true },
    });
  });

  it("no matching plans is a normal empty result with a hint, not an error", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esim_products?countries=XX&limit=20", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { products: [], next_cursor: null } },
    });
    const res = await searchEsimPlansHandler(toolContext(http))({ country: "xx" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent?.esim_plans).toEqual([]);
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("No eSIM plans matched");
    expect(t.text).toContain("country or region name as query");
  });

  it("query is sent as the API's search on the plan name, and a plan without full_title still parses", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esim_products?search=Europe&limit=20", {
      status: 200,
      headers: new Headers(),
      body: {
        success: true,
        data: {
          products: [productFixture({ id: "prod_eu", title: "Europe · 36 countries", full_title: undefined, region: "Europe", country_count: 36 })],
          next_cursor: null,
        },
      },
    });
    const res = await searchEsimPlansHandler(toolContext(http))({ query: "Europe" });
    expect(res.isError).toBeFalsy();
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("Europe · 36 countries (prod_eu)");
    const plans = res.structuredContent?.esim_plans as Array<Record<string, unknown>>;
    expect(plans[0].full_title).toBeUndefined();
  });

  it("surfaces upstream error with request_id", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esim_products?limit=20", {
      status: 500,
      headers: new Headers(),
      body: {
        success: false,
        error: { code: "INTERNAL_ERROR", message: "boom", request_id: "req_esim_err", docs_url: "" },
      },
    });
    const res = await searchEsimPlansHandler(toolContext(http))({});
    expect(res.isError).toBe(true);
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("req_esim_err");
  });
});

// ── purchase_esim ───────────────────────────────────────────────────────────

describe("purchase_esim", () => {
  it("commits with the caller's max_price_cents and idempotency, no internal quote; counts the charge", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/esims", {
      status: 201,
      headers: new Headers(),
      body: { success: true, data: { esim: esimFixture() } },
    });
    const ctx = toolContext(http, { budgetCents: 5000 });
    const res = await purchaseEsimHandler(ctx)({ plan_id: "esim_product_jp7d", max_price_cents: 1099 });
    expect(res.isError).toBeFalsy();
    expect(http.history).toHaveLength(1);
    expect(http.history[0].body).toEqual({ product_id: "esim_product_jp7d", max_price_cents: 1099 });
    expect(http.history[0].headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.structuredContent?.esim).toMatchObject({ id: "esim_abc" });
    expect(ctx.guard.countedCents).toBe(esimFixture().charged_price_cents);
  });

  it("purchase output carries the LPA string, or says to poll while processing", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/esims", {
      status: 201,
      headers: new Headers(),
      body: { success: true, data: { esim: esimFixture({ activation_code: "K2-AAAAAA-BBBBBB", smdp_address: "smdp.example.com" }) } },
    });
    const done = await purchaseEsimHandler(toolContext(http))({ plan_id: "esim_product_jp7d", max_price_cents: 999 });
    const t1 = done.content[0];
    if (t1.type !== "text") throw new Error("text");
    expect(t1.text).toContain("LPA:1$smdp.example.com$K2-AAAAAA-BBBBBB");

    http.expect("POST", "/v1/esims", {
      status: 202,
      headers: new Headers(),
      body: { success: true, data: { esim: esimFixture({ status: "processing", activation_code: null, smdp_address: null, iccid: null, qr_code_url: null }) } },
    });
    const pending = await purchaseEsimHandler(toolContext(http))({ plan_id: "esim_product_jp7d", max_price_cents: 999 });
    const t2 = pending.content[0];
    if (t2.type !== "text") throw new Error("text");
    expect(t2.text).toContain("poll get_esim_status");
  });

  it("PRICE_OVER_CAP returns the new price to re-confirm, with request_id; nothing counted", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/esims", {
      status: 409,
      headers: new Headers(),
      body: {
        success: false,
        error: {
          code: "PRICE_OVER_CAP",
          message: "...",
          request_id: "req_esim_cap",
          details: { available_price_cents: 1099 },
          docs_url: "",
        },
      },
    });
    const ctx = toolContext(http, { budgetCents: 5000 });
    const res = await purchaseEsimHandler(ctx)({ plan_id: "esim_product_jp7d", max_price_cents: 999 });
    expect(res.isError).toBe(true);
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("$10.99");
    expect(t.text).toContain("max_price_cents=1099");
    expect(t.text).toContain("req_esim_cap");
    expect(ctx.guard.countedCents).toBe(0);
  });

  it("a network failure after sending counts the full max price against the session budget", async () => {
    const { NetworkError } = await import("../../src/client/http.js");
    const ctx = toolContext({ request: () => Promise.reject(new NetworkError(new Error("reset"), "POST")) }, { budgetCents: 5000 });
    const res = await purchaseEsimHandler(ctx)({ plan_id: "esim_product_jp7d", max_price_cents: 1200 });
    expect(res.isError).toBe(true);
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("may or may not have gone through");
    expect(ctx.guard.countedCents).toBe(1200);
  });
});

// ── get_esim_status ─────────────────────────────────────────────────────────

describe("get_esim_status", () => {
  it("fetches core + usage in parallel and merges into structuredContent", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esims/esim_abc", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { esim: esimFixture() } },
    });
    http.expect("GET", "/v1/esims/esim_abc/usage", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { usage: usageFixture() } },
    });
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent?.esim).toMatchObject({ id: "esim_abc" });
    expect(res.structuredContent?.usage).toMatchObject({
      esim_id: "esim_abc",
      esim_status: "completed",
    });
    expect((res.structuredContent?.usage as { packages: unknown[] }).packages).toHaveLength(1);
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("250 MB");
    expect(t.text).toContain("5120 MB");
  });

  it("renders every package on the eSIM plus an eSIM-level total - never just packages[0]", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esims/esim_abc", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { esim: esimFixture() } },
    });
    const base = usageFixture().packages[0];
    http.expect("GET", "/v1/esims/esim_abc/usage", {
      status: 200,
      headers: new Headers(),
      body: {
        success: true,
        data: {
          usage: usageFixture({
            packages: [
              { ...base, used_mb: 5120, remaining_mb: 0, percent_used: 100 },
              { ...base, name: "Top-up", total_mb: 3072, used_mb: 1024, remaining_mb: 2048, percent_used: 33.3, activation_date: "2026-05-25T00:00:00Z", expiration_date: "2026-06-01T00:00:00Z" },
            ],
          }),
        },
      },
    });
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc" });
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("Usage (2 packages)");
    expect(t.text).toContain("Package 1: 5120 MB / 5120 MB used (100%), 0 MB left");
    expect(t.text).toContain("Package 2: 1024 MB / 3072 MB used (33.3%), 2048 MB left, 2026-05-25 to 2026-06-01");
    expect(t.text).toContain("Total:     6144 MB / 8192 MB used, 2048 MB left");
    // Package names stay out of the text.
    expect(t.text).not.toContain("Japan · 5 GB · 7 days");
  });

  it("an unlimited plan's usage (size fields null) reads as used data, not a parse error; a limited one beside it is unchanged", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esims/esim_abc", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { esim: esimFixture({ data_limit_gb: null, data_unlimited: true }) } },
    });
    const base = usageFixture().packages[0];
    const unlimited = { ...base, total_mb: null, total_gb: null, remaining_mb: null, remaining_gb: null, percent_used: null, used_mb: 3500, used_gb: 3.42 };
    http.expect("GET", "/v1/esims/esim_abc/usage", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { usage: usageFixture({ packages: [unlimited, base] }) } },
    });
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc" });
    expect(res.isError).toBeFalsy();
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("Data:        Unlimited");
    expect(t.text).toContain("Package 1: 3500 MB used (unlimited), 2026-05-21 to 2026-05-28");
    expect(t.text).toContain("Package 2: 250 MB / 5120 MB used (4.9%), 4870 MB left, 2026-05-21 to 2026-05-28");
    expect(t.text).toContain("Total:     3750 MB used (unlimited)");
    expect(t.text).not.toContain("unexpected response");
    expect((res.structuredContent?.usage as { packages: unknown[] }).packages[0]).toMatchObject({ total_mb: null, percent_used: null, used_mb: 3500 });
  });

  it("prints the LPA string built from smdp_address + activation_code", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esims/esim_abc", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { esim: esimFixture({ activation_code: "K2-2VOZBJ-22QT3D", smdp_address: "smdp.example.com" }) } },
    });
    http.expect("GET", "/v1/esims/esim_abc/usage", { status: 200, headers: new Headers(), body: { success: true, data: { usage: usageFixture() } } });
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc" });
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("LPA string:     LPA:1$smdp.example.com$K2-2VOZBJ-22QT3D");
    expect(t.text).toContain("SM-DP+ address: smdp.example.com");
    expect(t.text).toContain("Activation code: K2-2VOZBJ-22QT3D");
  });

  it("USAGE_UNAVAILABLE: degrades gracefully with usage=null", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esims/esim_abc", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { esim: esimFixture() } },
    });
    http.expect("GET", "/v1/esims/esim_abc/usage", {
      status: 503,
      headers: new Headers(),
      body: {
        success: false,
        error: { code: "USAGE_UNAVAILABLE", message: "...", request_id: "req_u", docs_url: "" },
      },
    });
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent?.esim).toMatchObject({ id: "esim_abc" });
    expect(res.structuredContent?.usage).toBeNull();
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("not yet available");
  });
});

// ── topup_esim ──────────────────────────────────────────────────────────────

describe("topup_esim", () => {
  it("browse: no topup_product_id → GET /v1/esims/:id/topups, renders list", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esims/esim_abc/topups", {
      status: 200,
      headers: new Headers(),
      body: {
        success: true,
        data: {
          supports_topup: true,
          topups: [
            productFixture({ id: "esim_topup_jp_3gb", full_title: "Japan · 3 GB · 7 days", price_cents: 599, data_limit_gb: 3 }),
            productFixture({ id: "esim_topup_jp_10gb", full_title: "Japan · 10 GB · 7 days", price_cents: 1499, data_limit_gb: 10 }),
          ],
        },
      },
    });
    const res = await topupEsimHandler(toolContext(http))({ esim_id: "esim_abc" });
    expect(res.isError).toBeFalsy();
    expect(http.history).toHaveLength(1);
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    expect(t.text).toContain("Japan (esim_topup_jp_3gb) - 3.0 GB, 7 days, $5.99");
    expect(t.text).toContain("Japan (esim_topup_jp_10gb) - 10.0 GB, 7 days, $14.99");
    expect((res.structuredContent?.topups as unknown[])).toHaveLength(2);
  });

  it("browse: supports_topup=false → normal empty result", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/esims/esim_abc/topups", {
      status: 200,
      headers: new Headers(),
      body: { success: true, data: { supports_topup: false, topups: [] } },
    });
    const res = await topupEsimHandler(toolContext(http))({ esim_id: "esim_abc" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent?.topups).toEqual([]);
  });

  it("purchase: topup_product_id + max_price_cents → POST /v1/esims/:id/topups, no internal quote", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/esims/esim_abc/topups", {
      status: 201,
      headers: new Headers(),
      body: {
        success: true,
        data: {
          esim: esimFixture({
            id: "esim_topup_xyz",
            product_id: "esim_topup_jp_3gb",
            data_limit_gb: null,
            validity_days: 7,
            charged_price_cents: 599,
            is_topup: true,
            parent_order_id: "esim_abc",
            iccid: null,
            activation_code: null,
            qr_code_url: null,
            smdp_address: null,
          }),
        },
      },
    });
    const res = await topupEsimHandler(toolContext(http))({
      esim_id: "esim_abc",
      topup_product_id: "esim_topup_jp_3gb",
      max_price_cents: 599,
    });
    expect(res.isError).toBeFalsy();
    expect(http.history).toHaveLength(1);
    expect(http.history[0].path).toBe("/v1/esims/esim_abc/topups");
    expect(http.history[0].body).toEqual({ product_id: "esim_topup_jp_3gb", max_price_cents: 599 });
    expect(http.history[0].headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.structuredContent?.esim).toMatchObject({ id: "esim_topup_xyz", is_topup: true });
  });

  it("purchase without max_price_cents is refused before any request", async () => {
    const http = createMockHttpClient();
    const res = await topupEsimHandler(toolContext(http))({ esim_id: "esim_abc", topup_product_id: "esim_topup_jp_3gb" });
    expect(res.isError).toBe(true);
    expect(http.history).toHaveLength(0);
  });
});

// ── get_esim_status include_qr ──────────────────────────────────────────────

describe("get_esim_status include_qr", () => {
  // Minimal PNG magic bytes
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const statusAndUsage = (http: ReturnType<typeof createMockHttpClient>, esim = esimFixture()) => {
    http.expect("GET", `/v1/esims/${esim.id}`, { status: 200, headers: new Headers(), body: { success: true, data: { esim } } });
    http.expect("GET", `/v1/esims/${esim.id}/usage`, { status: 200, headers: new Headers(), body: { success: true, data: { usage: usageFixture() } } });
  };
  const textOf = (res: Awaited<ReturnType<ReturnType<typeof getEsimStatusHandler>>>) => {
    const t = res.content[0];
    if (t.type !== "text") throw new Error("text");
    return t.text;
  };

  it("without include_qr: no QR request and no image", async () => {
    const http = createMockHttpClient();
    statusAndUsage(http);
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc" });
    expect(res.content).toHaveLength(1);
    expect(http.history.map((h) => h.path)).not.toContain("/v1/esims/esim_abc/qr.png");
    expect(textOf(res)).toContain("include_qr=true");
  });

  it("returns the status text plus the QR as an image block; structuredContent keeps esim and usage", async () => {
    const http = createMockHttpClient();
    statusAndUsage(http);
    http.expect("GET", "/v1/esims/esim_abc/qr.png", { status: 200, headers: new Headers(), binary: png });
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc", include_qr: true });
    expect(res.isError).toBeFalsy();
    expect(res.content).toHaveLength(2);
    expect(textOf(res)).toContain("Usage (1 package)");
    expect(textOf(res)).toContain("QR code:     attached as an image");
    const img = res.content[1];
    if (img.type !== "image") throw new Error("expected image block");
    expect(img.mimeType).toBe("image/png");
    expect(img.data).toBe(png.toString("base64"));
    expect(res.structuredContent?.esim).toMatchObject({ id: "esim_abc" });
    expect(res.structuredContent?.usage).toMatchObject({ esim_id: "esim_abc" });
  });

  it("a processing eSIM or a top-up has no QR: says why and does not ask the API", async () => {
    for (const [esim, why] of [
      [esimFixture({ status: "processing", activation_code: null, smdp_address: null, iccid: null }), "not ready yet"],
      [esimFixture({ id: "esim_top", is_topup: true, parent_order_id: "esim_abc", activation_code: null }), "none for a top-up"],
    ] as const) {
      const http = createMockHttpClient();
      statusAndUsage(http, esim);
      const res = await getEsimStatusHandler(toolContext(http))({ esim_id: esim.id, include_qr: true });
      expect(res.isError).toBeFalsy();
      expect(res.content).toHaveLength(1);
      expect(textOf(res)).toContain(why);
      expect(http.history).toHaveLength(2);
    }
  });

  it("a failed QR read keeps the status result and says so", async () => {
    const mock = createMockHttpClient();
    statusAndUsage(mock);
    // The live client throws on a non-2xx; the queue mock only returns responses.
    const http: HttpClient = {
      request: (method, path, opts) =>
        path.endsWith("/qr.png")
          ? Promise.reject(new HttpError(404, "ESIM_NOT_FOUND", "req_qr", undefined, "eSIM not found.", { method }))
          : mock.request(method, path, opts),
    };
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc", include_qr: true });
    expect(res.isError).toBeFalsy();
    expect(res.content).toHaveLength(1);
    expect(textOf(res)).toContain("QR code:     could not be read");
    expect(textOf(res)).toContain("req_qr");
    expect(textOf(res)).toContain("LPA string:");
    expect(res.structuredContent?.esim).toMatchObject({ id: "esim_abc" });
  });

  it("a 2xx with no image body is reported, not crashed on", async () => {
    const http = createMockHttpClient();
    statusAndUsage(http);
    http.expect("GET", "/v1/esims/esim_abc/qr.png", { status: 200, headers: new Headers() });
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: "esim_abc", include_qr: true });
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toContain("no image came back");
  });
});

// ── Premium eSIMs ───────────────────────────────────────────────────────────

const PES = "pes_6f1c2a4e-8b3d-4e7a-9c15-2d4b8e0f7a31";

function premiumFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: PES,
    display_id: "ESIM3R8X1K",
    plan_type: "calls_data",
    term_months: 6,
    status: "active",
    term_ends_at: "2027-06-14T10:00:00.000Z",
    renewal_pending: false,
    install_code_shown: false,
    created_at: "2026-12-16T10:00:00.000Z",
    renewal_options: [{ months: 6, price_cents: 99900 }, { months: 12, price_cents: 169900 }],
    currency: "USD",
    auto_renew: { enabled: false, cap_cents: null, renews_at: null, off_reason: null, above_cap: false },
    ...overrides,
  };
}

const INSTALL = { lpa: "LPA:1$rsp.example.com$A1B2C3D4E5F6", smdp_address: "rsp.example.com", activation_code: "A1B2C3D4E5F6" };
const NUMBERS = {
  numbers: [{ number: "+447700900123", country: "GB", capability: "calls_sms", caller_id: true }],
  allowance: { in_use: 1, allowed: 3, additions_left: 2 },
  one_time_call: { on: true, locked: false },
};
const okBody = (data: unknown, status = 200) => ({ status, headers: new Headers(), body: { success: true, data } });
const errBody = (status: number, code: string, details?: Record<string, unknown>) => ({
  status, headers: new Headers(), body: { success: false, error: { code, message: `${code} message`, request_id: `req_${code.toLowerCase()}`, details } },
});
const textOfResult = (res: { content: Array<{ type: string; text?: string }> }) => {
  const t = res.content[0];
  if (t.type !== "text") throw new Error("text");
  return t.text ?? "";
};
const level = (permission: "view" | "manage" | "buy") => ({ permission, autoMode: false, maxOrderCents: null, dailyLimitCents: null });
/** A client that throws HttpError on a failed answer, as the live one does (the queue mock only returns responses). */
const throwing = (mock: ReturnType<typeof createMockHttpClient>): HttpClient => ({
  async request(method, path, opts) {
    const res = await mock.request(method, path, opts);
    const env = res.body as { success?: boolean; error?: { code: string; request_id: string; message: string; details?: Record<string, unknown> } } | undefined;
    if (res.status >= 400 && env?.error) {
      throw new HttpError(res.status, env.error.code, env.error.request_id, env.error.details, env.error.message, { method });
    }
    return res;
  },
});
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("search_esim_plans premium=true", () => {
  const plans = [
    { plan_type: "data", months: 1, price_cents: 14900, currency: "USD", numbers_included: 1, available: true },
    { plan_type: "data", months: 6, price_cents: 74900, currency: "USD", numbers_included: 3, available: true },
    { plan_type: "data", months: 12, price_cents: 119900, currency: "USD", numbers_included: 5, available: false },
    { plan_type: "calls_data", months: 1, price_cents: 22900, currency: "USD", numbers_included: 1, available: true },
    { plan_type: "calls_data", months: 6, price_cents: 99900, currency: "USD", numbers_included: 3, available: true },
    { plan_type: "calls_data", months: 12, price_cents: 169900, currency: "USD", numbers_included: 5, available: true },
  ];
  const countries = [{ code: "BR", name: "Brazil" }, { code: "GB", name: "United Kingdom" }];

  it("lists the six plans at the account's prices, numbers per term, the first-number countries and an ask-first next step", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/premium_esim_plans", okBody({ plans, number_countries: countries }));
    const res = await searchEsimPlansHandler(toolContext(http))({ premium: true });
    expect(res.isError).toBeFalsy();
    const t = textOfResult(res);
    expect(t).toContain("Data (plan_type 'data'");
    expect(t).toContain("Calls & Data (plan_type 'calls_data'");
    expect(t).toMatch(/6 months +\$999\.00 +up to 3 numbers at a time/);
    expect(t).toMatch(/1 month +\$149\.00 +up to 1 number at a time/);
    expect(t).toMatch(/12 months +\$1199\.00 +up to 5 numbers at a time +\(not available right now\)/);
    expect(t).toContain("BR Brazil, GB United Kingdom");
    expect(t).toContain("explicit go-ahead");
    expect(t).toContain("purchase_premium_esim");
    expect(t).not.toContain("Not applied");
    expect(res.structuredContent).toEqual({ premium_plans: plans, number_countries: countries });
  });

  it("the other filters do not apply: no data-plan search is made and the text says which were left out", async () => {
    const http = createMockHttpClient();
    http.expect("GET", "/v1/premium_esim_plans", okBody({ plans, number_countries: countries }));
    const res = await searchEsimPlansHandler(toolContext(http))({ premium: true, country: "GB", min_days: 30, query: "UK", limit: 20 });
    expect(http.history.map((h) => h.path)).toEqual(["/v1/premium_esim_plans"]);
    expect(textOfResult(res)).toContain("Not applied to Premium plans: country, min_days, query.");
  });
});

describe("purchase_premium_esim", () => {
  const buy = { plan_type: "calls_data" as const, months: 6 as const, number_country: "gb", max_price_cents: 99900, auto_renew: false };

  it("commits the caller's max_price_cents with a fresh Idempotency-Key per call; counts that price against the budget", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/premium_esims", okBody({ premium_esim: premiumFixture() }, 201));
    http.expect("POST", "/v1/premium_esims", okBody({ premium_esim: premiumFixture({ id: "pes_second" }) }, 201));
    const ctx = toolContext(http, { budgetCents: 300_000 });
    const res = await purchasePremiumEsimHandler(ctx)(buy);
    expect(res.isError).toBeFalsy();
    expect(http.history[0].body).toEqual({ plan_type: "calls_data", months: 6, number_country: "GB", max_price_cents: 99900, auto_renew: false });
    expect(http.history[0].headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    // The answer carries no charged amount: the approved price is what counts.
    expect(ctx.guard.countedCents).toBe(99900);
    await purchasePremiumEsimHandler(ctx)(buy);
    expect(http.history[1].headers["Idempotency-Key"]).not.toBe(http.history[0].headers["Idempotency-Key"]);
    expect(ctx.guard.countedCents).toBe(199800);
    const t = textOfResult(res);
    expect(t).toContain(`Premium eSIM purchased: ${PES} - order #ESIM3R8X1K`);
    expect(t).toContain("at most $999.00 (max_price_cents)");
    expect(t).toContain(`get_premium_install_code(esim_id="${PES}")`);
    expect(res.structuredContent?.premium_esim).toMatchObject({ id: PES, status: "active" });
  });

  it("a 202 setting_up is not an error: poll get_esim_status, do not buy again", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/premium_esims", okBody({ premium_esim: premiumFixture({ status: "setting_up", term_ends_at: null, renewal_options: [] }) }, 202));
    const res = await purchasePremiumEsimHandler(toolContext(http))(buy);
    expect(res.isError).toBeFalsy();
    const t = textOfResult(res);
    expect(t).toContain("still being set up; that is not an error");
    expect(t).toContain(`Poll get_esim_status(esim_id="${PES}")`);
    expect(t).toContain("Do not buy again meanwhile");
    expect(t).toContain("Term ends:     (not started yet)");
  });

  it("the owner's per-order limit and session budget refuse before any request", async () => {
    const http = createMockHttpClient();
    const capped = await purchasePremiumEsimHandler(toolContext(http, { maxOrderCents: 50_000 }))(buy);
    expect(capped.isError).toBe(true);
    expect(textOfResult(capped)).toContain("VOIDMOB_MAX_ORDER_CENTS");
    const budget = await purchasePremiumEsimHandler(toolContext(http, { budgetCents: 50_000 }))(buy);
    expect(budget.isError).toBe(true);
    expect(textOfResult(budget)).toContain("Nothing was charged");
    expect(http.history).toHaveLength(0);
  });

  it("auto_renew under a session budget is refused before any request: renewals would fall outside the budget", async () => {
    const http = createMockHttpClient();
    const res = await purchasePremiumEsimHandler(toolContext(http, { budgetCents: 500_000 }))({ ...buy, auto_renew: true });
    expect(res.isError).toBe(true);
    expect(textOfResult(res)).toContain("Buy it with auto_renew=false instead");
    expect(http.history).toHaveLength(0);
  });

  it("PRICE_OVER_CAP returns the new price to confirm again; nothing counted", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/premium_esims", errBody(409, "PRICE_OVER_CAP", { max_price_cents: 99900, available_price_cents: 109900 }));
    const ctx = toolContext(http, { budgetCents: 300_000 });
    const res = await purchasePremiumEsimHandler(ctx)(buy);
    expect(res.isError).toBe(true);
    const t = textOfResult(res);
    expect(t).toContain("The price is now $1099.00 (your max_price_cents was 99900, $999.00), so nothing was charged");
    expect(t).toContain("max_price_cents=109900");
    expect(t).toContain("req_price_over_cap");
    expect(ctx.guard.countedCents).toBe(0);
  });

  it("an answer that does not parse says the purchase may have completed - verify; the full price stays counted", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/premium_esims", okBody({ premium_esim: { id: PES, status: "provisioning" } }, 201));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const ctx = toolContext(http, { budgetCents: 300_000 });
    const res = await purchasePremiumEsimHandler(ctx)(buy);
    stderr.mockRestore();
    expect(res.isError).toBe(true);
    expect(textOfResult(res)).toContain("The operation may have completed");
    expect(textOfResult(res)).toContain("verify before retrying");
    expect(ctx.guard.countedCents).toBe(99900);
  });

  it("no answer at all: may or may not have gone through, check before buying again; the full price stays counted", async () => {
    const ctx = toolContext({ request: () => Promise.reject(new NetworkError(new Error("reset"), "POST")) }, { budgetCents: 300_000 });
    const res = await purchasePremiumEsimHandler(ctx)(buy);
    expect(res.isError).toBe(true);
    expect(textOfResult(res)).toContain("may or may not have gone through");
    expect(textOfResult(res)).not.toContain("nothing was charged");
    expect(ctx.guard.countedCents).toBe(99900);
  });

  it("a success envelope with data null is a parse error with the verify text, not a crash; the full price stays counted", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/premium_esims", okBody(null, 201));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const ctx = toolContext(http, { budgetCents: 300_000 });
    const res = await purchasePremiumEsimHandler(ctx)(buy);
    stderr.mockRestore();
    expect(res.isError).toBe(true);
    expect(textOfResult(res)).toContain("The operation may have completed");
    expect(ctx.guard.countedCents).toBe(99900);
  });

  it("a price that changed while the order was placed (503 price_changed): nothing charged or counted, quote again", async () => {
    const http = createMockHttpClient();
    http.expect("POST", "/v1/premium_esims", errBody(503, "SERVICE_UNAVAILABLE", { reason: "price_changed" }));
    const ctx = toolContext(throwing(http), { budgetCents: 300_000 });
    const res = await purchasePremiumEsimHandler(ctx)(buy);
    expect(res.isError).toBe(true);
    const t = textOfResult(res);
    expect(t).toContain("The price changed while this was being placed, so nothing was charged or changed");
    expect(t).toContain("search_esim_plans with premium=true");
    expect(t).toContain("req_service_unavailable");
    expect(ctx.guard.countedCents).toBe(0);
  });

  it("a lost first answer, then a 429 on the same-key retry: may have gone through, check first; the full price stays counted", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn()
        .mockRejectedValueOnce(new TypeError("socket hang up"))
        .mockResolvedValueOnce({
          status: 429,
          headers: new Headers({ "Content-Type": "application/json", "Retry-After": "40" }),
          json: async () => ({ success: false, error: { code: "RATE_LIMITED", message: "Too many purchase attempts.", request_id: "req_burst" } }),
        });
      vi.stubGlobal("fetch", fetchMock);
      const http = createHttpClient({ apiKey: "vmk_live_x", baseUrl: "https://x", debug: false, userAgent: "ua" });
      const ctx = toolContext(http, { budgetCents: 300_000 });
      const pending = purchasePremiumEsimHandler(ctx)(buy);
      await vi.advanceTimersByTimeAsync(3_000);
      const res = await pending;
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(res.isError).toBe(true);
      const t = textOfResult(res);
      expect(t).toContain("The first attempt got no answer and the retry came back RATE_LIMITED");
      expect(t).toContain("may or may not have gone through");
      expect(t).toContain("check list_orders");
      expect(t).not.toMatch(/^Rate limit reached/);
      expect(ctx.guard.countedCents).toBe(99900);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("renew_premium_esim", () => {
  const renew = { esim_id: PES, months: 12 as const, max_price_cents: 169900 };

  it("renews with months, max_price_cents and a fresh Idempotency-Key; a 200 says where the term now ends", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/renew`, okBody({ premium_esim: premiumFixture({ term_months: 12, term_ends_at: "2028-06-14T10:00:00.000Z" }) }));
    const ctx = toolContext(http, { budgetCents: 300_000 });
    const res = await renewPremiumEsimHandler(ctx)(renew);
    expect(res.isError).toBeFalsy();
    expect(http.history[0].body).toEqual({ months: 12, max_price_cents: 169900 });
    expect(http.history[0].headers["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(textOfResult(res)).toContain(`Renewed ${PES} for 12 months. The term now ends 2028-06-14T10:00:00.000Z.`);
    expect(ctx.guard.countedCents).toBe(169900);
  });

  it("a 202 renewal_pending is not an error: poll until renewal_pending is false, do not renew again", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/renew`, okBody({ premium_esim: premiumFixture({ renewal_pending: true }) }, 202));
    const res = await renewPremiumEsimHandler(toolContext(http))(renew);
    expect(res.isError).toBeFalsy();
    const t = textOfResult(res);
    expect(t).toContain("still being confirmed; that is not an error");
    expect(t).toContain("renewal_pending is false");
    expect(t).toContain("Do not renew again meanwhile");
  });

  it("RENEWAL_IN_PROGRESS: an earlier renewal is being confirmed, nothing charged or counted", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/renew`, errBody(409, "RENEWAL_IN_PROGRESS"));
    const ctx = toolContext(http, { budgetCents: 300_000 });
    const res = await renewPremiumEsimHandler(ctx)(renew);
    expect(res.isError).toBe(true);
    expect(textOfResult(res)).toContain("A renewal of this eSIM is still being confirmed, so nothing was charged");
    expect(textOfResult(res)).toContain("get_esim_status");
    expect(ctx.guard.countedCents).toBe(0);
  });

  it("data null is a parse error that keeps the price counted; a 503 price_changed counts nothing and says to quote again", async () => {
    const empty = createMockHttpClient();
    empty.expect("POST", `/v1/premium_esims/${PES}/renew`, okBody(null));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const ctx = toolContext(empty, { budgetCents: 300_000 });
    const res = await renewPremiumEsimHandler(ctx)(renew);
    stderr.mockRestore();
    expect(textOfResult(res)).toContain("The operation may have completed");
    expect(ctx.guard.countedCents).toBe(169900);

    const changed = createMockHttpClient();
    changed.expect("POST", `/v1/premium_esims/${PES}/renew`, errBody(503, "SERVICE_UNAVAILABLE", { reason: "price_changed" }));
    const ctx2 = toolContext(throwing(changed), { budgetCents: 300_000 });
    const res2 = await renewPremiumEsimHandler(ctx2)(renew);
    expect(textOfResult(res2)).toContain("nothing was charged or changed");
    expect(textOfResult(res2)).toContain("get_esim_status for a renewal");
    expect(ctx2.guard.countedCents).toBe(0);
  });

  it("PRICE_OVER_CAP returns the new price; the per-order limit refuses before any request", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/renew`, errBody(409, "PRICE_OVER_CAP", { max_price_cents: 169900, available_price_cents: 179900 }));
    const over = await renewPremiumEsimHandler(toolContext(http))(renew);
    expect(textOfResult(over)).toContain("max_price_cents=179900");
    const capped = await renewPremiumEsimHandler(toolContext(createMockHttpClient(), { maxOrderCents: 100_000 }))(renew);
    expect(capped.isError).toBe(true);
    expect(textOfResult(capped)).toContain("VOIDMOB_MAX_ORDER_CENTS");
  });
});

describe("get_esim_status with a pes_ id", () => {
  it("reads the Premium eSIM: plan, term end, renewal prices and auto-renew, with no live reads unless asked", async () => {
    const http = createMockHttpClient();
    http.expect("GET", `/v1/premium_esims/${PES}`, okBody({
      premium_esim: premiumFixture({ auto_renew: { enabled: true, cap_cents: 99900, renews_at: "2027-06-13T10:00:00.000Z", off_reason: null, above_cap: false } }),
    }));
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: PES });
    expect(res.isError).toBeFalsy();
    expect(http.history).toHaveLength(1);
    const t = textOfResult(res);
    expect(t).toContain(`Premium eSIM ${PES} - order #ESIM3R8X1K`);
    expect(t).toContain("Plan:          Calls & Data, 6 months a term");
    expect(t).toContain("Renew for:     6 months $999.00, 12 months $1699.00");
    expect(t).toContain("Auto-renew:    on, capped at $999.00 a renewal, next renewal 2027-06-13T10:00:00.000Z");
    expect(t).toContain("To install: get_premium_install_code");
    expect(res.structuredContent).toEqual({ premium_esim: expect.objectContaining({ id: PES }) });
  });

  it("a setting_up eSIM has no numbers yet: says so and does not ask the API", async () => {
    const http = createMockHttpClient();
    http.expect("GET", `/v1/premium_esims/${PES}`, okBody({ premium_esim: premiumFixture({ status: "setting_up", term_ends_at: null, renewal_options: [] }) }));
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: PES, include_numbers: true });
    expect(res.isError).toBeFalsy();
    expect(http.history).toHaveLength(1);
    expect(textOfResult(res)).toContain("Numbers:       not ready yet");
    expect(textOfResult(res)).not.toContain("get_premium_install_code");
    expect(res.structuredContent).toMatchObject({ numbers: null });
  });

  it("include_numbers lists the numbers, the allowance and One-Time Call", async () => {
    const http = createMockHttpClient();
    http.expect("GET", `/v1/premium_esims/${PES}`, okBody({ premium_esim: premiumFixture() }));
    http.expect("GET", `/v1/premium_esims/${PES}/numbers`, okBody({ numbers: NUMBERS }));
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: PES, include_numbers: true });
    const t = textOfResult(res);
    expect(t).toContain("+447700900123 (GB, calls and SMS, Caller ID)");
    expect(t).toContain("In use: 1 of 3; 2 more can be added this term");
    expect(t).toContain("One-Time Call: on");
    expect(t).toContain("changed in the dashboard");
    expect(res.structuredContent?.numbers).toEqual(NUMBERS);
  });

  it("include_qr on a pes_ id points to get_premium_install_code without a call; include_numbers on an esim_ id says it is for pes_ ids", async () => {
    const http = createMockHttpClient();
    http.expect("GET", `/v1/premium_esims/${PES}`, okBody({ premium_esim: premiumFixture({ install_code_shown: true }) }));
    const pes = await getEsimStatusHandler(toolContext(http))({ esim_id: PES, include_qr: true });
    expect(http.history).toHaveLength(1);
    expect(textOfResult(pes)).toContain("a Premium eSIM's QR comes with its install code, from get_premium_install_code");

    const plain = createMockHttpClient();
    plain.expect("GET", "/v1/esims/esim_abc", okBody({ esim: esimFixture() }));
    plain.expect("GET", "/v1/esims/esim_abc/usage", okBody({ usage: usageFixture() }));
    const esim = await getEsimStatusHandler(toolContext(plain))({ esim_id: "esim_abc", include_numbers: true });
    expect(esim.isError).toBeFalsy();
    expect(plain.history).toHaveLength(2);
    expect(textOfResult(esim)).toContain("include_numbers applies to Premium eSIMs (pes_ ids) only");
  });

  it("an answer with no data block is a parse error with the verify text, not a crash", async () => {
    const http = createMockHttpClient();
    http.expect("GET", `/v1/premium_esims/${PES}`, okBody(null));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const res = await getEsimStatusHandler(toolContext(http))({ esim_id: PES });
    stderr.mockRestore();
    expect(res.isError).toBe(true);
    expect(textOfResult(res)).toContain("unexpected response");
  });
});

describe("get_premium_install_code", () => {
  it("is a Manage tool that is not read-only: reading the code marks the eSIM installed for good", async () => {
    const { buildSandboxServer } = await import("../../src/modes/sandbox.js");
    const { connect } = await import("../connect.js");
    const client = await connect(buildSandboxServer());
    const tool = (await client.listTools()).tools.find((t) => t.name === "get_premium_install_code");
    expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(["esim_id"]);
    const status = (await client.listTools()).tools.find((t) => t.name === "get_esim_status");
    expect(Object.keys(status?.inputSchema.properties ?? {})).not.toContain("include_install_code");
    expect(status?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("below Manage it is refused before any request", async () => {
    for (const ctx of [toolContext(createMockHttpClient(), {}, level("view")), toolContext(createMockHttpClient(), { readOnly: true })]) {
      const res = await getPremiumInstallCodeHandler(ctx)({ esim_id: PES });
      expect(res.isError).toBe(true);
      expect(textOfResult(res)).toContain("needs Manage access");
      expect(textOfResult(res)).toContain("Nothing was read or changed");
      expect((ctx.http as ReturnType<typeof createMockHttpClient>).history).toHaveLength(0);
    }
  });

  it("at Manage: the code as text, then the QR image", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/install_code`, okBody({ install: INSTALL }));
    http.expect("POST", `/v1/premium_esims/${PES}/install_code?format=png`, { status: 200, headers: new Headers(), binary: png });
    const res = await getPremiumInstallCodeHandler(toolContext(http, {}, level("manage")))({ esim_id: PES });
    expect(res.isError).toBeFalsy();
    expect(http.history.map((h) => [h.method, h.path, h.body])).toEqual([
      ["POST", `/v1/premium_esims/${PES}/install_code`, undefined],
      ["POST", `/v1/premium_esims/${PES}/install_code?format=png`, undefined],
    ]);
    const t = textOfResult(res);
    expect(t).toContain("It is now marked installed for good");
    expect(t).toContain("LPA string:      LPA:1$rsp.example.com$A1B2C3D4E5F6");
    expect(t).toContain("SM-DP+ address:  rsp.example.com");
    expect(t).toContain("Activation code: A1B2C3D4E5F6");
    expect(t).toContain("QR code:         attached as an image");
    expect(res.content[1]).toEqual({ type: "image", mimeType: "image/png", data: png.toString("base64") });
    expect(res.structuredContent).toEqual({ esim_id: PES, install: INSTALL });
  });

  it("an lpa without the split parts prints the LPA string alone", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/install_code`, okBody({ install: { lpa: "LPA:2$X", smdp_address: null, activation_code: null } }));
    http.expect("POST", `/v1/premium_esims/${PES}/install_code?format=png`, { status: 200, headers: new Headers(), binary: png });
    const t = textOfResult(await getPremiumInstallCodeHandler(toolContext(http))({ esim_id: PES }));
    expect(t).toContain("LPA string:      LPA:2$X");
    expect(t).not.toContain("SM-DP+ address");
    expect(t).not.toContain("Activation code");
  });

  it("a failed image read leaves the code; a 2xx without an image says so", async () => {
    const imageFails = createMockHttpClient();
    imageFails.expect("POST", `/v1/premium_esims/${PES}/install_code`, okBody({ install: INSTALL }));
    imageFails.expect("POST", `/v1/premium_esims/${PES}/install_code?format=png`, errBody(429, "RATE_LIMITED", { retry_after_seconds: 20 }));
    const one = await getPremiumInstallCodeHandler(toolContext(throwing(imageFails)))({ esim_id: PES });
    expect(one.isError).toBeFalsy();
    expect(one.content).toHaveLength(1);
    expect(textOfResult(one)).toContain("LPA string:      LPA:1$rsp.example.com$A1B2C3D4E5F6");
    expect(textOfResult(one)).toContain("QR code:         could not be read (Rate limit reached. Wait 20s");
    expect(one.structuredContent).toEqual({ esim_id: PES, install: INSTALL });

    const noImage = createMockHttpClient();
    noImage.expect("POST", `/v1/premium_esims/${PES}/install_code`, okBody({ install: INSTALL }));
    noImage.expect("POST", `/v1/premium_esims/${PES}/install_code?format=png`, { status: 200, headers: new Headers() });
    expect(textOfResult(await getPremiumInstallCodeHandler(toolContext(noImage))({ esim_id: PES }))).toContain("no image came back");
  });

  it("a failed code read asks for no image: not active, refused by the API, or no clear answer (never 'a purchase may be charged')", async () => {
    const notActive = createMockHttpClient();
    notActive.expect("POST", `/v1/premium_esims/${PES}/install_code`, errBody(422, "ESIM_NOT_ACTIVE"));
    const one = await getPremiumInstallCodeHandler(toolContext(throwing(notActive)))({ esim_id: PES });
    expect(one.isError).toBe(true);
    expect(textOfResult(one)).toContain("still being set up (poll get_esim_status until it is active)");
    expect(textOfResult(one)).toContain("req_esim_not_active");
    expect(notActive.history).toHaveLength(1);

    const limited = createMockHttpClient();
    limited.expect("POST", `/v1/premium_esims/${PES}/install_code`, errBody(429, "RATE_LIMITED", { retry_after_seconds: 30 }));
    const two = await getPremiumInstallCodeHandler(toolContext(throwing(limited)))({ esim_id: PES });
    expect(textOfResult(two)).toContain("Wait 30s");
    expect(limited.history).toHaveLength(1);

    const lost: HttpClient = { request: () => Promise.reject(new NetworkError(new Error("reset"), "POST")) };
    const three = await getPremiumInstallCodeHandler(toolContext(lost))({ esim_id: PES });
    expect(three.isError).toBe(true);
    expect(textOfResult(three)).toContain("Nothing was charged, and the code is always the same: call again to read it");
    expect(textOfResult(three)).not.toContain("purchase may already be charged");
  });

  it("never writes an install code or a number to stderr, even when an answer does not parse", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/install_code`, okBody({ install: { ...INSTALL, smdp_address: 5 } }));
    const res = await getPremiumInstallCodeHandler(toolContext(http))({ esim_id: PES });
    const numbers = createMockHttpClient();
    numbers.expect("GET", `/v1/premium_esims/${PES}`, okBody({ premium_esim: premiumFixture() }));
    numbers.expect("GET", `/v1/premium_esims/${PES}/numbers`, okBody({ numbers: { ...NUMBERS, allowance: "x" } }));
    await getEsimStatusHandler(toolContext(numbers))({ esim_id: PES, include_numbers: true });
    const logged = stderr.mock.calls.map((c) => String(c[0])).join("\n");
    stderr.mockRestore();
    expect(res.isError).toBe(true);
    expect(logged).toContain("response schema mismatch");
    expect(logged).not.toContain("A1B2C3D4E5F6");
    expect(logged).not.toContain("rsp.example.com");
    expect(logged).not.toContain("+447700900123");
  });
});

describe("toggle_auto_renew with a pes_ id", () => {
  it("turning it on without max_price_cents is refused before any request", async () => {
    const http = createMockHttpClient();
    const res = await toggleAutoRenewHandler(toolContext(http))({ rental_id: PES, auto_renew: true });
    expect(res.isError).toBe(true);
    expect(textOfResult(res)).toContain("needs max_price_cents");
    expect(textOfResult(res)).toContain("Nothing was changed");
    expect(http.history).toHaveLength(0);
  });

  it("on sends the ceiling (no Idempotency-Key: an explicit state); the answer shows the cap and the next renewal", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/auto_renew`, okBody({
      premium_esim: premiumFixture({ auto_renew: { enabled: true, cap_cents: 99900, renews_at: "2027-06-13T10:00:00.000Z", off_reason: null, above_cap: false } }),
    }));
    const res = await toggleAutoRenewHandler(toolContext(http))({ rental_id: PES, auto_renew: true, max_price_cents: 99900 });
    expect(res.isError).toBeFalsy();
    expect(http.history[0].body).toEqual({ enabled: true, max_price_cents: 99900 });
    expect(http.history[0].headers["Idempotency-Key"]).toBeUndefined();
    expect(textOfResult(res)).toContain("now on, capped at $999.00 a renewal, next renewal 2027-06-13T10:00:00.000Z");
    expect(res.structuredContent?.premium_esim).toMatchObject({ auto_renew: { enabled: true } });
  });

  it("off needs no ceiling and is allowed under a session budget", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/auto_renew`, okBody({
      premium_esim: premiumFixture({ auto_renew: { enabled: false, cap_cents: 99900, renews_at: null, off_reason: null, above_cap: false } }),
    }));
    const res = await toggleAutoRenewHandler(toolContext(http, { budgetCents: 1000 }))({ rental_id: PES, auto_renew: false, max_price_cents: 5 });
    expect(res.isError).toBeFalsy();
    expect(http.history[0].body).toEqual({ enabled: false });
    expect(textOfResult(res)).toContain("now off");
  });

  it("on under the owner's limits: refused with a session budget, or a ceiling above the per-order limit", async () => {
    const http = createMockHttpClient();
    const budget = await toggleAutoRenewHandler(toolContext(http, { budgetCents: 500_000 }))({ rental_id: PES, auto_renew: true, max_price_cents: 99900 });
    expect(textOfResult(budget)).toContain("session budget");
    const order = await toggleAutoRenewHandler(toolContext(http, { maxOrderCents: 50_000 }))({ rental_id: PES, auto_renew: true, max_price_cents: 99900 });
    expect(textOfResult(order)).toContain("per-order limit is $500.00");
    expect(http.history).toHaveLength(0);
  });

  it("data null is a parse error, not a crash; a 503 price_changed says nothing changed", async () => {
    const empty = createMockHttpClient();
    empty.expect("POST", `/v1/premium_esims/${PES}/auto_renew`, okBody(null));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const res = await toggleAutoRenewHandler(toolContext(empty))({ rental_id: PES, auto_renew: true, max_price_cents: 99900 });
    stderr.mockRestore();
    expect(res.isError).toBe(true);
    expect(textOfResult(res)).toContain("unexpected response");

    const changed = createMockHttpClient();
    changed.expect("POST", `/v1/premium_esims/${PES}/auto_renew`, errBody(503, "SERVICE_UNAVAILABLE", { reason: "price_changed" }));
    const res2 = await toggleAutoRenewHandler(toolContext(throwing(changed)))({ rental_id: PES, auto_renew: true, max_price_cents: 99900 });
    expect(textOfResult(res2)).toContain("The price changed while this was being placed, so nothing was charged or changed");
  });

  it("PRICE_OVER_CAP and an app connection's refusal come back with nothing changed", async () => {
    const http = createMockHttpClient();
    http.expect("POST", `/v1/premium_esims/${PES}/auto_renew`, errBody(409, "PRICE_OVER_CAP", { max_price_cents: 99900, available_price_cents: 109900 }));
    const over = await toggleAutoRenewHandler(toolContext(http))({ rental_id: PES, auto_renew: true, max_price_cents: 99900 });
    expect(textOfResult(over)).toContain("max_price_cents=109900");
    http.expect("POST", `/v1/premium_esims/${PES}/auto_renew`, {
      status: 403, headers: new Headers(),
      body: { success: false, error: { code: "PERMISSION_DENIED", message: "App connections can't turn auto-renew on. Do this in the VoidMob dashboard or with an API key.", request_id: "req_c", details: { reason: "connection_not_allowed" } } },
    });
    const app = await toggleAutoRenewHandler(toolContext(http))({ rental_id: PES, auto_renew: true, max_price_cents: 99900 });
    expect(textOfResult(app)).toContain("Do this in the VoidMob dashboard");
    expect(textOfResult(app)).toContain("Nothing was charged or changed");
  });
});
