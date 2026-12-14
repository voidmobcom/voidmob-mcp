// Protocol-level checks over a real MCP client/server pair (in-memory
// transport): every tool carries a title and explicit annotation booleans, the
// server sends instructions, and nothing agent-visible names a supplier or says
// "provider". Runs against live (fetch stubbed to throw), sandbox and
// unconfigured servers so all three stay consistent.
import { describe, it, expect, afterEach, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { buildLiveServer } from "../src/modes/live.js";
import { buildSandboxServer } from "../src/modes/sandbox.js";
import { buildUnconfiguredServer } from "../src/modes/unconfigured.js";
import { DEFAULT_CONTROLS } from "../src/config.js";
import { connect } from "./connect.js";

const FORBIDDEN =
  /provider|coronium|cyber ?yozh|infatica|pva ?deals|hero-?sms|sms-?man|text ?verified|quackr|mobimatter|esim ?go|plisio/i;

const modes: Array<[string, () => McpServer]> = [
  ["live", () => buildLiveServer({ sandbox: false, apiKey: "vmk_live_" + "a".repeat(32), baseUrl: "https://x", debug: false, controls: DEFAULT_CONTROLS })],
  ["sandbox", buildSandboxServer],
  ["unconfigured", buildUnconfiguredServer],
];

afterEach(() => vi.restoreAllMocks());

describe.each(modes)("%s server over MCP", (_mode, build) => {
  it("lists 29 tools, each with a title, an output schema and explicit annotation booleans", async () => {
    const client = await connect(build());
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(29);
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
    expect(visible).not.toContain("—");
  });
});

describe("spending tools are flagged for confirmation", () => {
  it("buy / renew / top-up tools are destructive and not read-only; searches and gets are read-only", async () => {
    const client = await connect(buildSandboxServer());
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t.annotations]));
    for (const name of ["rent_number", "keep_number", "purchase_esim", "purchase_proxy", "purchase_dedicated_number", "renew_proxy", "topup_proxy", "topup_esim", "re_rent_rental", "reuse_number"]) {
      expect(byName.get(name)).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    }
    // Every money-moving tool takes the caller's price commitment; the ones
    // that always spend require it.
    const schemas = new Map(tools.map((t) => [t.name, t.inputSchema]));
    for (const name of ["rent_number", "keep_number", "purchase_esim", "purchase_proxy", "purchase_dedicated_number", "renew_proxy", "topup_proxy", "re_rent_rental"]) {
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
  });
});

describe("input validation at the protocol boundary", () => {
  it("rejects an id without its prefix or with path characters before any request is made", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network must not be touched")));
    vi.stubGlobal("fetch", fetchSpy);
    const client = await connect(buildLiveServer({ sandbox: false, apiKey: "vmk_live_" + "a".repeat(32), baseUrl: "https://x", debug: false, controls: DEFAULT_CONTROLS }));
    const bad = [
      { name: "get_esim_status", arguments: { esim_id: "../me" } },
      { name: "delete_proxy_list", arguments: { proxy_id: "prx_1", list_id: "../../../rentals/ren_x" } },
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
