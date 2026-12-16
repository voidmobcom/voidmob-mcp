// Protocol-level checks over a real MCP client/server pair (in-memory
// transport): every tool carries a title and explicit annotation booleans, the
// server sends instructions, and nothing agent-visible names a supplier or says
// "provider". Runs against live (fetch stubbed to throw), sandbox and
// unconfigured servers so all three stay consistent.
import { describe, it, expect, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { buildLiveServer } from "../src/modes/live.js";
import { buildSandboxServer } from "../src/modes/sandbox.js";
import { buildUnconfiguredServer } from "../src/modes/unconfigured.js";
import { DEFAULT_CONTROLS, type OwnerControls } from "../src/config.js";
import type { Connection } from "../src/connection.js";
import { createVoidmobServer } from "../src/server.js";
import { createSandboxHttpClient } from "../src/sandbox/mock-http.js";
import type { ServeOptions } from "../src/tools/context.js";
import { connect } from "./connect.js";

const FORBIDDEN =
  /provider|coronium|cyber ?yozh|infatica|pva ?deals|hero-?sms|sms-?man|text ?verified|quackr|mobimatter|esim ?go|plisio/i;

// More supplier names, kept out of this public repo even as test data: the
// SHA-256 of each one, lowercase.
const FORBIDDEN_DIGESTS: readonly string[] = [
  "5c12c02bc95c7c0af190ccf395b39f9c71cc688ecef4e08fd1d1b24be35525a6",
  "9b2f5ec0aa923d2767440f4ad6690d9a34fc28baee6dea492a8c965e725cc7c9",
];

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/**
 * The digests a word of `text` hashes to, lowercase, or two adjacent words
 * joined (so a name written as two words or with a hyphen is caught too).
 * Returns digests, never the words, so a failure prints no name.
 */
function hashedMatches(text: string, digests: readonly string[]): string[] {
  const wanted = new Set(digests);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const hits = new Set<string>();
  words.forEach((word, i) => {
    for (const candidate of i + 1 < words.length ? [word, word + words[i + 1]] : [word]) {
      const digest = sha256(candidate);
      if (wanted.has(digest)) hits.add(digest);
    }
  });
  return [...hits];
}

describe("hashedMatches", () => {
  it("finds a listed word in any case, as one word or two adjacent ones, and returns only its digest", () => {
    const banana = sha256("banana");
    expect(hashedMatches("Order a BANANA split.", [banana])).toEqual([banana]);
    expect(hashedMatches("one bana-na please", [banana])).toEqual([banana]);
    expect(hashedMatches("bananas and a ban", [banana])).toEqual([]);
    expect(hashedMatches("", [banana])).toEqual([]);
  });
});

const modes: Array<[string, () => McpServer]> = [
  ["live", () => buildLiveServer({ sandbox: false, apiKey: "vmk_live_" + "a".repeat(32), baseUrl: "https://x", debug: false, controls: DEFAULT_CONTROLS })],
  ["sandbox", buildSandboxServer],
  ["unconfigured", buildUnconfiguredServer],
];

afterEach(() => vi.restoreAllMocks());

describe.each(modes)("%s server over MCP", (_mode, build) => {
  it("lists 30 tools, each with a title, an output schema and explicit annotation booleans", async () => {
    const client = await connect(build());
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(30);
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
        expect(typeof tool.annotations?.[hint], `${tool.name}.${hint}`).toBe("boolean");
      }
      // A read-only tool is never destructive.
      if (tool.annotations?.readOnlyHint) expect(tool.annotations.destructiveHint, tool.name).toBe(false);
      // Output schemas are objects that never forbid extra fields.
      expect(tool.outputSchema?.type, tool.name).toBe("object");
      expect(JSON.stringify(tool.outputSchema), tool.name).not.toContain('"additionalProperties":false');
    }
  });

  it("sends server instructions covering quote-then-confirm, the auto-refund and re-buy safety", async () => {
    const client = await connect(build());
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain("prepaid USD balance");
    expect(instructions).toContain("Quote first");
    expect(instructions).toContain("max_price_cents");
    expect(instructions).toContain("wait_seconds");
    expect(instructions).toContain("refunded automatically");
    expect(instructions).toContain("do not buy again");
    const words = instructions.split(/\s+/).length;
    expect(words).toBeGreaterThan(100);
    expect(words).toBeLessThan(200);
  });

  it("nothing agent-visible names a supplier or says 'provider', and no em-dashes", async () => {
    const client = await connect(build());
    const { tools } = await client.listTools();
    const { resources } = await client.listResources();
    const { prompts } = await client.listPrompts();
    const guides = await Promise.all(resources.map((r) => client.readResource({ uri: r.uri })));
    const visible = JSON.stringify({ tools, instructions: client.getInstructions(), resources, prompts, guides });
    expect(visible).not.toMatch(FORBIDDEN);
    expect(hashedMatches(visible, FORBIDDEN_DIGESTS)).toEqual([]);
    expect(visible).not.toContain("—");
  });
});

describe("the instructions stay under 200 words at every level", () => {
  const key = (c: Partial<Connection>): Connection => ({ permission: "buy", autoMode: false, maxOrderCents: null, dailyLimitCents: null, ...c });
  const keyLimits = { maxOrderCents: 2500, dailyLimitCents: 5000 };
  const localLimits = { budgetCents: 3000, maxOrderCents: 1000 };
  const variants: Array<[string, Connection | null, Partial<OwnerControls>, ServeOptions]> = [
    ["View", key({ permission: "view" }), {}, {}],
    ["View (VOIDMOB_READ_ONLY)", null, { readOnly: true }, {}],
    ["Manage (app connection)", key({ permission: "manage", kind: "oauth" }), {}, {}],
    ["Buy", key({}), {}, {}],
    ["Buy, auto-mode, both key limits (app connection)", key({ kind: "oauth", autoMode: true, ...keyLimits }), {}, {}],
    ["Buy, local auto-mode with every local limit", null, { autonomous: true, ...localLimits }, {}],
    ["Buy, auto-mode with key and local limits", key({ autoMode: true, ...keyLimits }), { autonomous: true, ...localLimits }, {}],
    ["Buy, hosted sandbox without state", null, {}, { hosted: true, sandbox: true, statelessSandbox: { playgroundUrl: "https://mcp.voidmob.com/sandbox/<any-random-id>" } }],
  ];
  it.each(variants)("%s", async (name, connection, controls, options) => {
    const client = await connect(createVoidmobServer(createSandboxHttpClient(), { ...DEFAULT_CONTROLS, ...controls }, connection, options));
    const text = client.getInstructions() ?? "";
    if (name.includes("auto-mode")) expect(text).toContain("Auto-mode is on");
    if (name.includes("without state")) expect(text).toContain("keeps no state");
    const words = text.split(/\s+/).length;
    expect(words).toBeGreaterThan(100);
    expect(words).toBeLessThan(200);
  });
});

describe("spending tools are flagged for confirmation", () => {
  it("buy / renew / top-up tools are destructive and not read-only; searches and gets are read-only", async () => {
    const client = await connect(buildSandboxServer());
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t.annotations]));
    for (const name of ["rent_number", "keep_number", "purchase_esim", "purchase_premium_esim", "renew_premium_esim", "purchase_proxy", "purchase_dedicated_number", "renew_proxy", "topup_proxy", "topup_esim", "re_rent_rental", "reuse_number"]) {
      expect(byName.get(name)).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    }
    // Every money-moving tool takes the caller's price commitment; the ones
    // that always spend require it.
    const schemas = new Map(tools.map((t) => [t.name, t.inputSchema]));
    for (const name of ["rent_number", "keep_number", "purchase_esim", "purchase_premium_esim", "renew_premium_esim", "purchase_proxy", "purchase_dedicated_number", "renew_proxy", "topup_proxy", "re_rent_rental"]) {
      expect(schemas.get(name)?.required, name).toContain("max_price_cents");
    }
    for (const name of ["reuse_number", "topup_esim", "toggle_auto_renew"]) {
      expect(Object.keys(schemas.get(name)?.properties ?? {}), name).toContain("max_price_cents");
    }
    for (const name of ["get_account", "search_sms_services", "get_rental", "list_orders", "search_esim_plans", "get_esim_status", "search_proxies", "get_proxy_status", "get_geo", "search_dedicated_countries", "get_deposit"]) {
      expect(byName.get(name)).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    // A deposit spends nothing: neither a read nor destructive, and it takes no price commitment.
    expect(byName.get("create_deposit")).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(Object.keys(schemas.get("create_deposit")?.properties ?? {})).not.toContain("max_price_cents");
    // manage_proxy_list can delete a list: destructive, and it spends nothing.
    expect(byName.get("manage_proxy_list")).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false });
    expect(Object.keys(schemas.get("manage_proxy_list")?.properties ?? {})).not.toContain("max_price_cents");
  });
});

describe("input validation at the protocol boundary", () => {
  it("rejects an id without its prefix or with path characters before any request is made", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network must not be touched")));
    vi.stubGlobal("fetch", fetchSpy);
    const client = await connect(buildLiveServer({ sandbox: false, apiKey: "vmk_live_" + "a".repeat(32), baseUrl: "https://x", debug: false, controls: DEFAULT_CONTROLS }));
    const bad = [
      { name: "get_esim_status", arguments: { esim_id: "../me" } },
      { name: "get_esim_status", arguments: { esim_id: "pes_x/../y" } },
      { name: "get_esim_status", arguments: { esim_id: "pes_a_b" } },
      { name: "renew_premium_esim", arguments: { esim_id: "esim_1", months: 1, max_price_cents: 14900 } },
      { name: "toggle_auto_renew", arguments: { rental_id: "pes_1/../x", auto_renew: false } },
      { name: "manage_proxy_list", arguments: { action: "delete", proxy_id: "prx_1", list_id: "../../../rentals/ren_x" } },
      { name: "manage_proxy_list", arguments: { action: "rename", proxy_id: "prx_1", list_id: "list_1" } },
      { name: "get_rental", arguments: { rental_id: "prx_1" } },
      { name: "toggle_auto_renew", arguments: { rental_id: "ver_1", auto_renew: false } },
      { name: "toggle_auto_renew", arguments: { rental_id: "prx_1/../x", auto_renew: false } },
      { name: "cancel_rental", arguments: { rental_id: "ver_x#" } },
      { name: "purchase_proxy", arguments: { plan_id: "plan_1/../x" } },
    ];
    for (const call of bad) {
      const res = await client.callTool(call);
      expect(res.isError, call.name).toBe(true);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("sandbox: a full call round-trips over the protocol with no network", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network must not be touched")));
    vi.stubGlobal("fetch", fetchSpy);
    const client = await connect(buildSandboxServer());
    const account = await client.callTool({ name: "get_account", arguments: {} });
    expect(account.isError ?? false).toBe(false);
    const rent = await client.callTool({ name: "rent_number", arguments: { service_id: "svc_telegram", max_price_cents: 150 } });
    expect(rent.isError ?? false).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
