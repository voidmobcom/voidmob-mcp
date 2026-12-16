// End-to-end over the MCP protocol (in-memory transport, sandbox data):
// every tool's structuredContent validates against its outputSchema, the
// owner controls shape the tool list and refuse spending, and the guides and
// prompts are served.
import { describe, it, expect, afterEach, vi } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { buildSandboxServer } from "../src/modes/sandbox.js";
import { buildLiveServer } from "../src/modes/live.js";
import { DEFAULT_CONTROLS, parseControls, type OwnerControls } from "../src/config.js";
import { READY_AFTER_MS } from "../src/sandbox/mock-http.js";
import { connect } from "./connect.js";

const sandbox = (controls: Partial<OwnerControls> = {}) => connect(buildSandboxServer({ ...DEFAULT_CONTROLS, ...controls }));
type Result = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: Result) => (r.content as Array<{ text?: string }>)[0]?.text ?? "";
const sc = (r: Result) => r.structuredContent as Record<string, any>;

const WRITE_TOOLS = [
  "rent_number", "keep_number", "cancel_rental", "reuse_number", "re_rent_rental", "toggle_auto_renew",
  "purchase_dedicated_number", "purchase_esim", "topup_esim", "purchase_premium_esim", "renew_premium_esim", "get_premium_install_code",
  "purchase_proxy", "rotate_proxy_ip", "renew_proxy", "topup_proxy",
  "regenerate_proxy_password", "manage_proxy_list",
  "create_deposit",
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("structuredContent matches outputSchema for every tool (sandbox)", () => {
  it("drives all 30 tools over the protocol and validates each result against its declared schema", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network must not be touched")));
    vi.stubGlobal("fetch", fetchSpy);
    const client = await sandbox();
    const { tools } = await client.listTools();
    const validator = new AjvJsonSchemaValidator();
    const schemas = new Map(tools.map((t) => [t.name, validator.getValidator(t.outputSchema as never)]));
    const called = new Set<string>();

    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError ?? false, `${name}: ${text(res)}`).toBe(false);
      const check = schemas.get(name)!(res.structuredContent);
      expect(check.valid, `${name}: ${check.errorMessage}`).toBe(true);
      called.add(name);
      return res;
    };

    await call("get_account");
    await call("search_sms_services", { query: "tele" });
    await call("search_sms_services", { country: "uk" });
    const ver = sc(await call("rent_number", { service_id: "svc_telegram", max_price_cents: 150 })).verification.id;
    const toKeep = sc(await call("rent_number", { service_id: "svc_telegram_uk", max_price_cents: 200 })).verification.id;
    await call("get_rental", { rental_id: ver });
    await call("reuse_number", { rental_id: ver });
    await call("reuse_number", { rental_id: ver, paid: true, max_price_cents: 50 });
    await call("cancel_rental", { rental_id: ver });
    const ren = sc(await call("rent_number", { service_id: "svc_telegram", kind: "rental", duration: "7d", max_price_cents: 600 })).rental.id;
    await call("toggle_auto_renew", { rental_id: ren, auto_renew: true });
    await call("re_rent_rental", { rental_id: "ren_sandboxexpired1", max_price_cents: 600 });
    await call("search_dedicated_countries");
    const ded = sc(await call("purchase_dedicated_number", { country: "uk", max_price_cents: 1699 })).dedicated_number.id;
    await call("get_rental", { rental_id: ded });
    await call("search_esim_plans", { country: "us" });
    const esim = sc(await call("purchase_esim", { plan_id: "prod_us_5gb_30d", max_price_cents: 1500 })).esim.id;
    await call("get_esim_status", { esim_id: esim });
    await call("topup_esim", { esim_id: esim });
    await call("topup_esim", { esim_id: esim, topup_product_id: "prod_topup_5gb", max_price_cents: 1400 });
    await call("get_esim_status", { esim_id: esim, include_qr: true });
    await call("search_esim_plans", { premium: true });
    const pes = sc(await call("purchase_premium_esim", { plan_type: "data", months: 1, number_country: "us", max_price_cents: 14900 })).premium_esim.id;
    await call("get_esim_status", { esim_id: pes }); // setting_up
    await call("search_proxies", { type: "all" });
    const prx = sc(await call("purchase_proxy", { plan_id: "plan_US5GB30D", max_price_cents: 1800 })).proxy.id;
    await new Promise((r) => setTimeout(r, READY_AFTER_MS + 100));
    await call("keep_number", { rental_id: toKeep, max_price_cents: 1000 });
    await call("get_premium_install_code", { esim_id: pes });
    await call("get_esim_status", { esim_id: pes, include_numbers: true });
    await call("renew_premium_esim", { esim_id: pes, months: 1, max_price_cents: 14900 });
    await call("toggle_auto_renew", { rental_id: pes, auto_renew: true, max_price_cents: 14900 });
    await call("toggle_auto_renew", { rental_id: pes, auto_renew: false });
    await call("list_orders", { kind: "premium_esim", status: "active" });
    await call("get_proxy_status", { proxy_id: prx });
    await call("topup_proxy", { proxy_id: prx, additional_gb: 2, max_price_cents: 798 });
    await call("renew_proxy", { proxy_id: prx, max_price_cents: 1800 });
    await call("regenerate_proxy_password", { proxy_id: prx });
    const list = sc(await call("manage_proxy_list", { action: "create", proxy_id: prx, name: "la", country: "US", city: "Los Angeles" })).list.id;
    await call("manage_proxy_list", { action: "update", proxy_id: prx, list_id: list, rotation_period_seconds: -1 });
    await call("regenerate_proxy_password", { proxy_id: prx, list_id: list });
    await call("get_proxy_status", { proxy_id: prx });
    expect(sc(await call("manage_proxy_list", { action: "delete", proxy_id: prx, list_id: list }))).toEqual({ action: "delete", proxy_id: prx, list_id: list });
    const dedPrx = sc(await call("purchase_proxy", { plan_id: "plan_DEDUSNY30D", max_price_cents: 6900 })).proxy.id;
    await call("toggle_auto_renew", { rental_id: dedPrx, auto_renew: true });
    await call("rotate_proxy_ip", { proxy_id: dedPrx });
    await call("get_geo", { country: "US" });
    await call("list_orders");
    await call("list_orders", { kind: "verification", status: "cancelled", limit: 5 });
    await call("get_deposit");
    const dep = sc(await call("create_deposit", { coin: "ltc", amount_cents: 2000 })).deposit.id;
    await call("get_deposit", { deposit_id: dep }); // confirming
    await call("get_deposit", { deposit_id: dep }); // credited

    expect([...called].sort()).toEqual(tools.map((t) => t.name).sort());
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 15_000);
});

describe("price commitment at the protocol boundary", () => {
  it("a purchase without max_price_cents is rejected before any request", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network must not be touched")));
    vi.stubGlobal("fetch", fetchSpy);
    const client = await connect(buildLiveServer({
      sandbox: false, apiKey: "vmk_live_" + "a".repeat(32), baseUrl: "https://x", debug: false, controls: DEFAULT_CONTROLS,
    }));
    for (const call of [
      { name: "rent_number", arguments: { service_id: "svc_telegram" } },
      { name: "purchase_esim", arguments: { plan_id: "prod_x" } },
      { name: "purchase_proxy", arguments: { plan_id: "plan_X" } },
      { name: "purchase_dedicated_number", arguments: { country: "us" } },
      { name: "renew_proxy", arguments: { proxy_id: "prx_1" } },
      { name: "topup_proxy", arguments: { proxy_id: "prx_1", additional_gb: 1 } },
      { name: "re_rent_rental", arguments: { rental_id: "ren_1" } },
      { name: "purchase_premium_esim", arguments: { plan_type: "data", months: 1, number_country: "GB" } },
      { name: "purchase_premium_esim", arguments: { plan_type: "data", months: 3, number_country: "GB", max_price_cents: 14900 } },
      { name: "renew_premium_esim", arguments: { esim_id: "pes_1", months: 1 } },
      { name: "rent_number", arguments: { service_id: "svc_telegram", max_price_cents: 0 } },
    ]) {
      const res = await client.callTool(call);
      expect(res.isError, call.name).toBe(true);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("with max_price_cents the purchase goes through and charges the current price", async () => {
    const client = await sandbox();
    const res = await client.callTool({ name: "purchase_esim", arguments: { plan_id: "prod_jp_3gb_15d", max_price_cents: 1200 } });
    expect(res.isError ?? false).toBe(false);
    expect(sc(res).esim.charged_price_cents).toBe(1100);
  });
});

describe("owner controls (sandbox behaves like live)", () => {
  it("read-only: no tool that spends or changes anything is registered, and no buying prompts", async () => {
    const client = await sandbox({ readOnly: true });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toHaveLength(11);
    for (const w of WRITE_TOOLS) expect(names).not.toContain(w);
    expect(client.getServerCapabilities()?.prompts).toBeUndefined();
    expect(client.getInstructions()).toContain("This server has View access");
    expect(client.getInstructions()).toContain("VOIDMOB_READ_ONLY");
    const acct = await client.callTool({ name: "get_account", arguments: {} });
    expect(sc(acct).access).toMatchObject({ permission: "view", auto_mode: false });
    expect(text(acct)).toContain("Access:          View (VOIDMOB_READ_ONLY");
  });

  it("toolsets: only the chosen groups plus account, deposits and orders; get_geo with proxy", async () => {
    const counts: Array<[string, number, string[]]> = [
      ["sms", 12, ["get_verification_code"]],
      ["numbers", 8, []],
      ["esim", 12, ["buy_private_esim"]],
      ["proxy", 14, ["setup_mobile_proxy"]],
      ["sms,proxy", 21, ["get_verification_code", "setup_mobile_proxy"]],
    ];
    for (const [sets, n, prompts] of counts) {
      const client = await sandbox(parseControls({ VOIDMOB_TOOLSETS: sets }));
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names, sets).toHaveLength(n);
      expect(names, sets).toEqual(expect.arrayContaining(["get_account", "create_deposit", "get_deposit", "list_orders"]));
      if (sets.includes("proxy")) expect(names, sets).toContain("get_geo");
      else expect(names, sets).not.toContain("get_geo");
      const listed = client.getServerCapabilities()?.prompts ? (await client.listPrompts()).prompts.map((p) => p.name).sort() : [];
      expect(listed, sets).toEqual([...prompts].sort());
    }
  });

  it("max order: refuses above VOIDMOB_MAX_ORDER_CENTS with nothing charged", async () => {
    const client = await sandbox({ maxOrderCents: 1000 });
    const before = sc(await client.callTool({ name: "get_account", arguments: {} })).account.balance.amount_cents;
    const res = await client.callTool({ name: "purchase_esim", arguments: { plan_id: "prod_us_5gb_30d", max_price_cents: 1500 } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("VOIDMOB_MAX_ORDER_CENTS");
    expect(text(res)).toContain("Nothing was charged");
    const after = sc(await client.callTool({ name: "get_account", arguments: {} })).account.balance.amount_cents;
    expect(after).toBe(before);
  });

  it("budget: counts charges across calls and refuses the purchase that would exceed it", async () => {
    const client = await sandbox({ budgetCents: 2000 });
    expect(client.getInstructions()).toContain("spend limits");
    const first = await client.callTool({ name: "purchase_esim", arguments: { plan_id: "prod_jp_3gb_15d", max_price_cents: 1200 } });
    expect(first.isError ?? false).toBe(false);
    const second = await client.callTool({ name: "purchase_esim", arguments: { plan_id: "prod_jp_3gb_15d", max_price_cents: 1200 } });
    expect(second.isError).toBe(true);
    expect(text(second)).toContain("$9.00 is left of this session's $20.00 budget");
    expect(text(second)).toContain("per-session safety net");
    expect(text(second)).toContain("Nothing was charged");
    // A purchase that fits the rest still goes through.
    const third = await client.callTool({ name: "rent_number", arguments: { service_id: "svc_telegram", max_price_cents: 150 } });
    expect(third.isError ?? false).toBe(false);
    const acct = await client.callTool({ name: "get_account", arguments: {} });
    expect(sc(acct).owner_limits).toMatchObject({ budget_cents: 2000, budget_counted_cents: 1250, budget_remaining_cents: 750 });
  });
});

describe("resources and prompts", () => {
  it("serves the skill's guides as markdown resources", async () => {
    const client = await sandbox();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual([
      "voidmob://guides/dedicated-numbers",
      "voidmob://guides/errors",
      "voidmob://guides/esim",
      "voidmob://guides/money-rules",
      "voidmob://guides/proxies",
      "voidmob://guides/sms",
    ]);
    const read = async (uri: string) => {
      const out = await client.readResource({ uri });
      expect(out.contents[0].mimeType).toBe("text/markdown");
      return String((out.contents[0] as { text: string }).text);
    };
    const money = await read("voidmob://guides/money-rules");
    expect(money.startsWith("## Money rules")).toBe(true);
    expect(money).toContain("max_price_cents");
    expect(money).not.toContain("## Responsible use");
    expect(await read("voidmob://guides/proxies")).toContain("_c_US");
    expect(await read("voidmob://guides/proxies")).toContain("socks5");
    expect(await read("voidmob://guides/sms")).toContain("refunded");
    const esim = await read("voidmob://guides/esim");
    expect(esim).toContain("LPA:1$");
    for (const part of ["## Premium eSIMs", "get_premium_install_code", "kind='premium_esim'", "toggle_auto_renew", "sandbox deposit"]) {
      expect(esim).toContain(part);
    }
    expect(await read("voidmob://guides/errors")).toContain("RENEWAL_IN_PROGRESS");
    expect(await read("voidmob://guides/proxies")).toContain("manage_proxy_list");
  });

  it("offers three prompts, each with the confirm-the-price step", async () => {
    const client = await sandbox();
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual(["buy_private_esim", "get_verification_code", "setup_mobile_proxy"]);
    const args: Record<string, Record<string, string>> = {
      get_verification_code: { service: "Telegram" },
      setup_mobile_proxy: { country: "DE", usage: "sticky sessions" },
      buy_private_esim: { destination: "JP", days: "10", data_gb: "5" },
    };
    for (const p of prompts) {
      const got = await client.getPrompt({ name: p.name, arguments: args[p.name] });
      const body = (got.messages[0].content as { text: string }).text;
      expect(body, p.name).toContain("wait for an explicit yes");
      expect(body, p.name).toContain("max_price_cents");
    }
  });

  it("buy_private_esim recommends a data plan or a Premium eSIM, with factual copy and every argument optional", async () => {
    const client = await sandbox();
    const read = async (args: Record<string, string>) =>
      ((await client.getPrompt({ name: "buy_private_esim", arguments: args })).messages[0].content as { text: string }).text;
    const trip = await read({ destination: "JP", days: "10", data_gb: "5" });
    expect(trip).toContain("country='JP' for a 2-letter code, otherwise query='JP', min_days=10, min_data_gb=5");
    const open = await read({});
    expect(open).toContain("ask where I am going");
    for (const body of [trip, open]) {
      for (const step of [
        "neither needs ID", "Private Gateway", "real phone numbers", "search_esim_plans with premium=true",
        "cannot be cancelled", "the term starts at purchase, not at install", "purchase_premium_esim with plan_type, months, number_country and max_price_cents",
        "get_premium_install_code (this marks the eSIM installed for good)", "include_qr=true",
      ]) {
        expect(body).toContain(step);
      }
      expect(body).not.toMatch(/untraceable|anonymous|anonymity|invisible|undetectable/i);
    }
  });
});
