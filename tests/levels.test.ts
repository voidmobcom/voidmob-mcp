// Permission levels: each tool declares the highest level any API call it can
// make needs (view: reads; manage: changes that do not spend; buy: charges),
// and a server registers only the tools its level allows: the lower of the
// API key's or app connection's permission (from /v1/me) and the local
// controls. The table below is the public surface. After 2.0.0 tools are only
// added, except in 2.4.0: manage_proxy_list replaced create_proxy_list,
// update_proxy_list and delete_proxy_list, and get_geo moved from the
// always-on tools into the proxy toolset.
import { describe, it, expect } from "vitest";
import { createSandboxHttpClient } from "../src/sandbox/mock-http.js";
import { buildSandboxServer } from "../src/modes/sandbox.js";
import { createVoidmobServer } from "../src/server.js";
import { DEFAULT_CONTROLS, type OwnerControls } from "../src/config.js";
import { loadConnection, type Connection } from "../src/connection.js";
import { levelAllows, type PermissionLevel } from "../src/tools/context.js";
import { connect, toolNames } from "./connect.js";

const LEVELS: Record<string, PermissionLevel> = {
  get_account: "view",
  list_orders: "view",
  get_geo: "view",
  search_sms_services: "view",
  get_rental: "view",
  search_dedicated_countries: "view",
  search_esim_plans: "view",
  get_esim_status: "view",
  search_proxies: "view",
  get_proxy_status: "view",
  get_deposit: "view",
  cancel_rental: "manage",
  toggle_auto_renew: "manage",
  rotate_proxy_ip: "manage",
  regenerate_proxy_password: "manage",
  manage_proxy_list: "manage",
  reuse_number: "manage",
  create_deposit: "manage",
  get_premium_install_code: "manage",
  rent_number: "buy",
  keep_number: "buy",
  re_rent_rental: "buy",
  purchase_dedicated_number: "buy",
  purchase_esim: "buy",
  topup_esim: "buy",
  purchase_premium_esim: "buy",
  renew_premium_esim: "buy",
  purchase_proxy: "buy",
  renew_proxy: "buy",
  topup_proxy: "buy",
};

const key = (permission: PermissionLevel): Connection => ({ permission, autoMode: false, maxOrderCents: null, dailyLimitCents: null });

/** The tools the real server registers for a key at `permission` under these local controls. */
const namesFor = (permission: PermissionLevel, controls: Partial<OwnerControls> = {}) =>
  toolNames(createVoidmobServer(createSandboxHttpClient(), { ...DEFAULT_CONTROLS, ...controls }, key(permission)));

const expected = (level: PermissionLevel) =>
  Object.keys(LEVELS).filter((name) => levelAllows(level, LEVELS[name])).sort();

describe("permission levels", () => {
  it("the table covers exactly the tools the server registers: 30, 11 view, 8 manage, 11 buy", async () => {
    expect(Object.keys(LEVELS).sort()).toEqual(await toolNames(buildSandboxServer()));
    expect(Object.keys(LEVELS)).toHaveLength(30);
    expect(expected("view")).toHaveLength(11);
    expect(expected("manage")).toHaveLength(19);
  });

  it.each(["view", "manage", "buy"] as const)("a %s key gets exactly the tools at or below its level", async (level) => {
    expect(await namesFor(level)).toEqual(expected(level));
  });

  it("no key settings (unknown) leaves the local controls alone: every tool", async () => {
    expect(await toolNames(createVoidmobServer(createSandboxHttpClient()))).toEqual(expected("buy"));
  });

  it("VOIDMOB_READ_ONLY=1 is View, whatever the key allows", async () => {
    for (const level of ["view", "manage", "buy"] as const) {
      expect(await namesFor(level, { readOnly: true }), level).toEqual(expected("view"));
    }
    expect(await toolNames(buildSandboxServer({ ...DEFAULT_CONTROLS, readOnly: true }))).toEqual(expected("view"));
  });

  it("VOIDMOB_TOOLSETS still narrows a key's level", async () => {
    const names = await namesFor("manage", { toolsets: new Set(["esim"] as const) });
    // toggle_auto_renew is in the esim group too: it turns a Premium eSIM's auto-renew off at Manage.
    // get_geo comes only with the proxy toolset.
    expect(names).toEqual(["create_deposit", "get_account", "get_deposit", "get_esim_status", "get_premium_install_code", "list_orders", "search_esim_plans", "toggle_auto_renew"]);
  });

  it("guided buying prompts appear only at Buy", async () => {
    for (const level of ["view", "manage"] as const) {
      const client = await connect(createVoidmobServer(createSandboxHttpClient(), DEFAULT_CONTROLS, key(level)));
      expect(client.getServerCapabilities()?.prompts, level).toBeUndefined();
    }
    const client = await connect(createVoidmobServer(createSandboxHttpClient(), DEFAULT_CONTROLS, key("buy")));
    expect((await client.listPrompts()).prompts.length).toBeGreaterThan(0);
  });

  it("reuse_number at Manage: a paid reuse is refused naming Buy, with nothing charged", async () => {
    const http = createSandboxHttpClient();
    const buyer = await connect(createVoidmobServer(http, DEFAULT_CONTROLS, key("buy")));
    const bought = await buyer.callTool({ name: "rent_number", arguments: { service_id: "svc_telegram", max_price_cents: 150 } });
    const id = (bought.structuredContent as Record<string, any>).verification.id;
    const balance = async () =>
      ((await buyer.callTool({ name: "get_account", arguments: {} })).structuredContent as Record<string, any>).account.balance.amount_cents;
    const before = await balance();
    const manager = await connect(createVoidmobServer(http, DEFAULT_CONTROLS, key("manage")));
    const paid = await manager.callTool({ name: "reuse_number", arguments: { rental_id: id, paid: true, max_price_cents: 50 } });
    expect(paid.isError).toBe(true);
    const text = (paid.content as Array<{ text: string }>)[0].text;
    expect(text).toContain("A paid reuse needs Buy access");
    expect(text).toContain("has Manage access");
    expect(text).toContain("Nothing was charged");
    expect(await balance()).toBe(before);
  });

  it("keep_number is a Buy tool: a View or Manage server neither lists nor runs it, and nothing is charged", async () => {
    const http = createSandboxHttpClient();
    const buyer = await connect(createVoidmobServer(http, DEFAULT_CONTROLS, key("buy")));
    const bought = await buyer.callTool({ name: "rent_number", arguments: { service_id: "svc_telegram", max_price_cents: 150 } });
    const id = (bought.structuredContent as Record<string, any>).verification.id;
    const balance = async () =>
      ((await buyer.callTool({ name: "get_account", arguments: {} })).structuredContent as Record<string, any>).account.balance.amount_cents;
    const before = await balance();
    for (const level of ["view", "manage"] as const) {
      const client = await connect(createVoidmobServer(http, DEFAULT_CONTROLS, key(level)));
      expect((await client.listTools()).tools.map((t) => t.name), level).not.toContain("keep_number");
      // Not registered, so the call never reaches a handler: the client gets "tool not found".
      await expect(client.callTool({ name: "keep_number", arguments: { rental_id: id, max_price_cents: 1000 } }), level).rejects.toThrow(/keep_number/);
    }
    expect(await balance()).toBe(before);
    expect(await namesFor("buy")).toContain("keep_number");
    expect(await namesFor("buy", { readOnly: true })).not.toContain("keep_number");
  });

  it("end to end: the sandbox key's level, read through /v1/me, shapes the tool list", async () => {
    const http = createSandboxHttpClient({ key: { permission: "manage" } });
    const connection = await loadConnection(http, "levels-test-manage");
    expect(connection).toMatchObject({ permission: "manage", kind: "key" });
    expect(await toolNames(createVoidmobServer(http, DEFAULT_CONTROLS, connection))).toEqual(expected("manage"));
  });
});
