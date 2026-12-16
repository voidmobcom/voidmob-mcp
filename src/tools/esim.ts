import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { HttpError, NetworkError } from "../client/http.js";
import { callApi } from "../client/call-api.js";
import { path } from "../client/path.js";
import { newIdempotencyKey } from "../client/idempotency.js";
import {
  EsimProduct,
  Esim,
  EsimUsage,
  PremiumEsim,
  PremiumEsimPlan,
  PremiumInstall,
  PremiumNumberCountry,
  PremiumNumbers,
  PremiumPlanType,
  PremiumTermMonths,
  type Esim as EsimT,
  type EsimUsage as EsimUsageT,
  type PremiumEsim as PremiumEsimT,
  type PremiumInstall as PremiumInstallT,
  type PremiumNumbers as PremiumNumbersT,
} from "../client/types.js";
import { mapApiError } from "../client/errors.js";
import { LEVEL_LABEL } from "../connection.js";
import { structuredOk, structuredWithImage, toolError, wrapToolErrors, type ToolResult } from "../utils/render.js";
import { formatUsd, formatData, orderSuffix } from "../utils/format.js";
import { READ_ONLY, SPENDS } from "../utils/annotations.js";
import { outputObject } from "../utils/output.js";
import { AnyEsimId, EsimId, EsimProductId, PremiumEsimId } from "../constants/ids.js";
import { isPremiumEsimId } from "../constants/rental-id.js";
import { MaxPriceCents } from "../constants/price.js";
import { defineTool, levelAllows, levelSetAt, type ToolContext } from "./context.js";

// ── search_esim_plans ───────────────────────────────────────────────────────

export const SearchEsimPlansOutput = outputObject({
  esim_plans: z.array(EsimProduct).optional(),
  next_cursor: z.string().nullable().optional(),
  // With premium=true: the six Premium plans and the first number's countries.
  premium_plans: z.array(PremiumEsimPlan).optional(),
  number_countries: z.array(PremiumNumberCountry).optional(),
});

interface SearchEsimPlansArgs {
  country?: string;
  min_data_gb?: number;
  min_days?: number;
  has_5g?: boolean;
  has_hotspot?: boolean;
  query?: string;
  limit?: number;
  cursor?: string;
  premium?: boolean;
}

export const searchEsimPlansHandler = (ctx: ToolContext) =>
  wrapToolErrors(ctx, async (args: SearchEsimPlansArgs): Promise<ToolResult> => {
    if (args.premium) return searchPremiumPlans(ctx, args);
    const q = new URLSearchParams();
    // The API filter is `countries` (plans covering any listed code).
    if (args.country) q.set("countries", args.country.trim().toUpperCase());
    if (args.min_data_gb !== undefined) q.set("min_data_gb", String(args.min_data_gb));
    // API param is min_validity_days (not min_days); has_5g is server-side.
    if (args.min_days !== undefined) q.set("min_validity_days", String(args.min_days));
    if (args.has_5g !== undefined) q.set("has_5g", String(args.has_5g));
    if (args.query) q.set("search", args.query);
    q.set("limit", String(args.limit ?? 20));
    if (args.cursor) q.set("cursor", args.cursor);

    const data = await callApi<{ products: unknown[]; next_cursor: string | null }>(
      ctx.http,
      "GET",
      `/v1/esim_products?${q.toString()}`,
    );
    let products = z.array(EsimProduct).parse(data.products);
    // has_hotspot is not a server-side filter, so apply it to the returned page
    // (rather than silently ignoring it as the query param did before).
    if (args.has_hotspot !== undefined) {
      products = products.filter((p) => p.features.has_hotspot === args.has_hotspot);
    }
    if (products.length === 0) {
      return structuredOk(
        data.next_cursor
          ? "No plans on this page matched your filters. More plans are available - pass cursor to see the next page."
          : "No eSIM plans matched your filters. Try fewer filters, or a country or region name as query (e.g. query='Japan' or query='Europe').",
        { esim_plans: [], next_cursor: data.next_cursor },
      );
    }
    const text = [
      `Found ${products.length} eSIM plan(s)${data.next_cursor ? " (more available - pass cursor to paginate)" : ""}:`,
      ...products.map((p) =>
        [
          ``,
          `  ${p.title} (${p.id})`,
          `    Countries:  ${p.countries.join(", ")}`,
          `    Data:       ${formatData(p.data_limit_gb, p.data_unlimited)}`,
          `    Validity:   ${p.validity_days} days`,
          `    Price:      ${formatUsd(p.price_cents)}`,
          `    5G/Hotspot: ${p.features.has_5g ? "yes" : "no"} / ${p.features.has_hotspot ? "yes" : "no"}`,
        ].join("\n"),
      ),
    ].join("\n");
    return structuredOk(text, { esim_plans: products, next_cursor: data.next_cursor });
  });

// ── install details ─────────────────────────────────────────────────────────

/** Manual-install lines: SM-DP+ address, activation code and the LPA string built from them. */
function installLines(esim: EsimT): string[] {
  if (!esim.activation_code) return [`  Install:        (pending - poll get_esim_status until status is completed)`];
  const lpa = esim.activation_code.startsWith("LPA:")
    ? esim.activation_code
    : esim.smdp_address
      ? `LPA:1$${esim.smdp_address}$${esim.activation_code}`
      : null;
  return [
    ...(esim.smdp_address ? [`  SM-DP+ address: ${esim.smdp_address}`] : []),
    `  Activation code: ${esim.activation_code}`,
    ...(lpa ? [`  LPA string:     ${lpa}`] : []),
    `  Install:        scan the QR from get_esim_status with include_qr=true, or enter the LPA string (or SM-DP+ address + activation code) manually`,
  ];
}

// ── purchase_esim ───────────────────────────────────────────────────────────

export const EsimOrderOutput = outputObject({ esim: Esim });

export const purchaseEsimHandler = (ctx: ToolContext) =>
  wrapToolErrors(ctx, async (args: { plan_id: string; max_price_cents: number }): Promise<ToolResult> => {
    const max = args.max_price_cents;
    // The API enforces max_price_cents: above it, PRICE_OVER_CAP and no charge.
    const esim = await ctx.guard.run(max, async () => {
      const out = await callApi<{ esim: unknown }>(ctx.http, "POST", "/v1/esims", {
        body: { product_id: args.plan_id, max_price_cents: max },
        idempotencyKey: newIdempotencyKey(),
      });
      const value = Esim.parse(out.esim);
      return { value, chargedCents: value.charged_price_cents };
    });
    const text = [
      `eSIM purchased: ${esim.id}`,
      ``,
      `  Plan:           ${args.plan_id}`,
      `  Status:         ${esim.status}`,
      `  Countries:      ${esim.countries.join(", ")}`,
      `  Data:           ${formatData(esim.data_limit_gb, esim.data_unlimited)}`,
      `  Validity:       ${esim.validity_days} days`,
      `  Charged:        ${formatUsd(esim.charged_price_cents)}`,
      `  ICCID:          ${esim.iccid ?? "(pending)"}`,
      ...installLines(esim),
      ``,
      esim.status === "processing"
        ? `Still processing - poll get_esim_status(esim_id="${esim.id}") until status is completed, then call it with include_qr=true for the QR image.`
        : `Use get_esim_status(esim_id="${esim.id}", include_qr=true) to fetch the QR code as an image.`,
    ].join("\n");
    return structuredOk(text, { esim });
  });

// ── get_esim_status ─────────────────────────────────────────────────────────

const mb = (n: number): string => `${n.toFixed(0)} MB`;

/** Every package on the eSIM (base plan + top-ups), then an eSIM-level total. */
function usageLines(usage: EsimUsageT | null): string[] {
  if (!usage || usage.packages.length === 0) return [`  Usage:       (not yet available)`];
  const lines = [`  Usage (${usage.packages.length} package${usage.packages.length === 1 ? "" : "s"}):`];
  usage.packages.forEach((p, i) => {
    const window = [p.activation_date?.slice(0, 10), p.expiration_date?.slice(0, 10)].filter(Boolean).join(" to ");
    // An unlimited plan has no size: only what was used.
    const amount = p.total_mb === null
      ? `${mb(p.used_mb)} used (unlimited)`
      : `${mb(p.used_mb)} / ${mb(p.total_mb)} used (${p.percent_used}%), ${mb(p.remaining_mb ?? 0)} left`;
    lines.push(`    Package ${i + 1}: ${amount}${window ? `, ${window}` : ""}`);
  });
  const used = usage.packages.reduce((s, p) => s + p.used_mb, 0);
  if (usage.packages.some((p) => p.total_mb === null)) {
    lines.push(`    Total:     ${mb(used)} used (unlimited)`);
    return lines;
  }
  const total = usage.packages.reduce((s, p) => s + (p.total_mb ?? 0), 0);
  const remaining = usage.packages.reduce((s, p) => s + (p.remaining_mb ?? 0), 0);
  lines.push(`    Total:     ${mb(used)} / ${mb(total)} used, ${mb(remaining)} left`);
  return lines;
}

export const EsimStatusOutput = outputObject({
  // An esim_ id: the eSIM and its usage.
  esim: Esim.optional(),
  usage: EsimUsage.nullable().optional(),
  // A pes_ id: the Premium eSIM, and what include_numbers read (null when it could not be read).
  premium_esim: PremiumEsim.optional(),
  numbers: PremiumNumbers.nullable().optional(),
});

interface EsimStatusArgs {
  esim_id: string;
  include_qr?: boolean;
  include_numbers?: boolean;
}

/**
 * The activation QR (PNG, base64) for include_qr, or the line saying why there
 * is none. Only a completed base eSIM has one: the API answers 404 for a
 * top-up or an eSIM still processing, so those are not asked for. A failed
 * read leaves the status result intact; the install details work without it.
 */
async function readQr(ctx: ToolContext, esim: EsimT): Promise<{ base64: string } | { note: string }> {
  if (esim.is_topup) return { note: `  QR code:     none for a top-up (its data is added to the eSIM already installed)` };
  if (!esim.activation_code) return { note: `  QR code:     not ready yet (poll get_esim_status until status is completed)` };
  try {
    const res = await ctx.http.request("GET", path`/v1/esims/${esim.id}/qr.png`, { expectBinary: true });
    if (res.binary) return { base64: res.binary.toString("base64") };
    return { note: `  QR code:     could not be read (no image came back); install with the details above` };
  } catch (e) {
    if (e instanceof HttpError || e instanceof NetworkError) {
      return { note: `  QR code:     could not be read (${mapApiError(e)}); install with the details above` };
    }
    throw e;
  }
}

export const getEsimStatusHandler = (ctx: ToolContext) =>
  wrapToolErrors(ctx, async (args: EsimStatusArgs): Promise<ToolResult> => {
    if (isPremiumEsimId(args.esim_id)) return getPremiumEsimStatus(ctx, args);
    // Usage is best-effort enrichment on a read path: degrade to null on ANY
    // API/network error so a transient usage-subservice failure never sinks the
    // core eSIM status read. Non-API throws (bugs) still propagate.
    const [esimRaw, usageRaw] = await Promise.all([
      callApi<{ esim: unknown }>(ctx.http, "GET", path`/v1/esims/${args.esim_id}`),
      callApi<{ usage: unknown }>(ctx.http, "GET", path`/v1/esims/${args.esim_id}/usage`).catch((e) => {
        if (e instanceof HttpError || e instanceof NetworkError) return null;
        throw e;
      }),
    ]);
    const esim = Esim.parse(esimRaw.esim);
    const usage = usageRaw ? EsimUsage.parse(usageRaw.usage) : null;
    const text = [
      `eSIM ${esim.id}`,
      ``,
      `  Countries:   ${esim.countries.join(", ")}`,
      `  Data:        ${formatData(esim.data_limit_gb, esim.data_unlimited)}`,
      `  Status:      ${esim.status}`,
      `  Validity:    ${esim.validity_days} days`,
      `  Expires:     ${esim.expires_at ?? "(not yet activated)"}`,
      ...usageLines(usage),
      ...(esim.is_topup ? [] : ["", ...installLines(esim)]),
    ];
    if (args.include_numbers) text.push(``, `  include_numbers applies to Premium eSIMs (pes_ ids) only.`);
    const qr = args.include_qr ? await readQr(ctx, esim) : null;
    if (qr && "base64" in qr) {
      text.push(``, `  QR code:     attached as an image; scan it with the phone's camera to install.`);
      return structuredWithImage(text.join("\n"), { esim, usage }, { mimeType: "image/png", base64: qr.base64 });
    }
    if (qr) text.push(``, qr.note);
    return structuredOk(text.join("\n"), { esim, usage });
  });

// ── topup_esim ──────────────────────────────────────────────────────────────

export const TopupEsimOutput = outputObject({ topups: z.array(EsimProduct).optional(), esim: Esim.optional() });

export const topupEsimHandler = (ctx: ToolContext) =>
  wrapToolErrors(ctx, async (args: { esim_id: string; topup_product_id?: string; max_price_cents?: number }): Promise<ToolResult> => {
    if (!args.topup_product_id) {
      // Browse path
      const out = await callApi<{ supports_topup: boolean; topups: unknown[] }>(
        ctx.http,
        "GET",
        path`/v1/esims/${args.esim_id}/topups`,
      );
      if (!out.supports_topup || out.topups.length === 0) {
        return structuredOk(`No top-up products are available for ${args.esim_id}.`, { topups: [] });
      }
      const topups = z.array(EsimProduct).parse(out.topups);
      const text = [
        `Available top-ups for ${args.esim_id}:`,
        ``,
        ...topups.map(
          (t) =>
            `  ${t.title} (${t.id}) - ${formatData(t.data_limit_gb, t.data_unlimited)}, ${t.validity_days} days, ${formatUsd(t.price_cents)}`,
        ),
        ``,
        `To buy one, show the user its price, then call topup_esim again with topup_product_id and that price as max_price_cents.`,
      ].join("\n");
      return structuredOk(text, { topups });
    }
    const max = args.max_price_cents;
    if (max === undefined) {
      return toolError(
        "Buying a top-up charges your balance, so it needs max_price_cents: the top-up price (from topup_esim without topup_product_id) that you showed the user and they approved. Nothing was charged.",
      );
    }
    // The API enforces max_price_cents: above it, PRICE_OVER_CAP and no charge.
    const esim = await ctx.guard.run(max, async () => {
      const created = await callApi<{ esim: unknown }>(
        ctx.http,
        "POST",
        path`/v1/esims/${args.esim_id}/topups`,
        {
          body: { product_id: args.topup_product_id, max_price_cents: max },
          idempotencyKey: newIdempotencyKey(),
        },
      );
      const value = Esim.parse(created.esim);
      return { value, chargedCents: value.charged_price_cents };
    });
    const text = [
      `Top-up ${esim.id} purchased on ${args.esim_id}.`,
      ``,
      `  Product:   ${args.topup_product_id}`,
      `  Data:      ${formatData(esim.data_limit_gb, esim.data_unlimited)}`,
      `  Validity:  ${esim.validity_days} days`,
      `  Charged:   ${formatUsd(esim.charged_price_cents)}`,
      ``,
      `The data is added to the same installed eSIM - nothing to reinstall. get_esim_status(esim_id="${args.esim_id}") shows every package.`,
    ].join("\n");
    return structuredOk(text, { esim });
  });

// ── Premium eSIMs (pes_ ids) ────────────────────────────────────────────────

const PLAN_NAME: Record<PremiumPlanType, string> = { data: "Data", calls_data: "Calls & Data" };
const months = (n: number): string => `${n} month${n === 1 ? "" : "s"}`;

const STATUS_NOTE: Record<PremiumEsimT["status"], string> = {
  setting_up: " (charged and being set up - poll get_esim_status until it is active)",
  active: "",
  ended: " (the term is over; it can still be renewed)",
  closed: " (it can no longer be renewed or managed; contact support)",
};

const OFF_REASON: Record<string, string> = {
  price: "the renewal price rose above its cap",
  ended: "the term ended without a renewal",
  unavailable: "renewing failed",
  admin: "turned off by support",
};

function autoRenewText(e: PremiumEsimT): string {
  const a = e.auto_renew;
  if (!a.enabled) return `off${a.off_reason ? ` (${OFF_REASON[a.off_reason] ?? a.off_reason})` : ""}`;
  const cap = a.cap_cents !== null ? `, capped at ${formatUsd(a.cap_cents)} a renewal` : "";
  if (a.above_cap) return `on${cap}, but this term's renewal price is above the cap, so it will not renew on its own`;
  return `on${cap}${a.renews_at ? `, next renewal ${a.renews_at}` : ""}`;
}

function premiumLines(e: PremiumEsimT): string[] {
  const lines = [
    `  Plan:          ${PLAN_NAME[e.plan_type]}, ${months(e.term_months)} a term`,
    `  Status:        ${e.status}${STATUS_NOTE[e.status]}`,
    `  Term ends:     ${e.term_ends_at ?? "(not started yet)"}`,
  ];
  if (e.renewal_pending) {
    lines.push(`  Renewal:       charged and still being confirmed - poll get_esim_status until renewal_pending is false`);
  }
  if (e.status !== "closed" && e.renewal_options.length > 0) {
    lines.push(`  Renew for:     ${e.renewal_options.map((o) => `${months(o.months)} ${formatUsd(o.price_cents)}`).join(", ")}`);
  }
  lines.push(
    `  Auto-renew:    ${autoRenewText(e)}`,
    `  Install code:  ${e.install_code_shown ? "shown before" : "not shown yet"}`,
  );
  return lines;
}

/** A list_orders summary for a Premium eSIM. */
export function premiumOrderSummary(e: PremiumEsimT): string {
  return [
    `${PLAN_NAME[e.plan_type]} ${months(e.term_months)}`,
    e.term_ends_at ? `term ends ${e.term_ends_at.slice(0, 10)}` : null,
    e.renewal_pending ? "renewal pending" : null,
    e.auto_renew.enabled ? "auto-renew on" : null,
  ].filter(Boolean).join(", ");
}

async function searchPremiumPlans(ctx: ToolContext, args: SearchEsimPlansArgs): Promise<ToolResult> {
  const data = await callApi<{ plans: unknown[]; number_countries: unknown[] }>(ctx.http, "GET", "/v1/premium_esim_plans");
  const plans = z.array(PremiumEsimPlan).parse(data.plans);
  const countries = z.array(PremiumNumberCountry).parse(data.number_countries);
  const ignored = (["country", "min_data_gb", "min_days", "has_5g", "has_hotspot", "query", "cursor"] as const)
    .filter((k) => args[k] !== undefined);
  const lines = [
    `Premium eSIMs: one long-term line with unlimited data and phone numbers, one payment per term, at this account's prices:`,
  ];
  for (const type of PremiumPlanType.options) {
    lines.push(``, `  ${PLAN_NAME[type]} (plan_type '${type}'; ${type === "data" ? "its numbers receive SMS" : "its numbers also make and receive calls"}):`);
    for (const p of plans.filter((x) => x.plan_type === type)) {
      lines.push(
        `    ${months(p.months).padEnd(9)} ${formatUsd(p.price_cents).padStart(9)}   up to ${p.numbers_included} number${p.numbers_included === 1 ? "" : "s"} at a time` +
        `${p.available ? "" : "   (not available right now)"}`,
      );
    }
  }
  lines.push(``, `  First number (number_country): ${countries.map((c) => `${c.code} ${c.name}`).join(", ")}. Further numbers are added in the dashboard.`);
  if (ignored.length > 0) lines.push(``, `  Not applied to Premium plans: ${ignored.join(", ")}.`);
  lines.push(
    ``,
    `Next: show the user the plan, term and price; the term starts at purchase and cannot be cancelled. ` +
    `Only with their explicit go-ahead, call purchase_premium_esim with plan_type, months, number_country and that price as max_price_cents.`,
  );
  return structuredOk(lines.join("\n"), { premium_plans: plans, number_countries: countries });
}

/** Why a Premium install code or numbers read failed. These reads never charge, so a lost answer is safe to ask again. */
function premiumReadFailure(ctx: ToolContext, err: HttpError | NetworkError): string {
  if (err instanceof NetworkError || err.code === "UNKNOWN_ERROR" || err.code === "INTERNAL_ERROR") {
    return "no clear answer came back; nothing was charged, so it can be asked again";
  }
  return mapApiError(err, ctx);
}

const NOT_READABLE: Record<"setting_up" | "closed", string> = {
  setting_up: "not ready yet (poll get_esim_status until it is active)",
  closed: "not available (the eSIM is closed; contact support)",
};

/** include_numbers: the numbers on the eSIM, read live. A setting_up or closed eSIM has none to read. */
async function readPremiumNumbers(ctx: ToolContext, e: PremiumEsimT): Promise<{ lines: string[]; numbers: PremiumNumbersT | null }> {
  if (e.status === "setting_up" || e.status === "closed") return { lines: [`  Numbers:       ${NOT_READABLE[e.status]}`], numbers: null };
  let n: PremiumNumbersT;
  try {
    n = z.object({ numbers: PremiumNumbers }).parse(await callApi<unknown>(ctx.http, "GET", path`/v1/premium_esims/${e.id}/numbers`)).numbers;
  } catch (err) {
    if (err instanceof HttpError || err instanceof NetworkError) {
      return { lines: [`  Numbers:       could not be read (${premiumReadFailure(ctx, err)})`], numbers: null };
    }
    throw err;
  }
  const lines = n.numbers.length > 0
    ? [
        `  Numbers (${n.numbers.length}):`,
        ...n.numbers.map((x) => `    ${x.number} (${x.country}, ${x.capability === "calls_sms" ? "calls and SMS" : "SMS"}${x.caller_id ? ", Caller ID" : ""})`),
      ]
    : [`  Numbers:       none on the eSIM now`];
  lines.push(
    n.allowance
      ? `    In use: ${n.allowance.in_use} of ${n.allowance.allowed}; ${n.allowance.additions_left} more can be added this term`
      : `    No term is active, so no number can be added`,
  );
  if (n.one_time_call) lines.push(`    One-Time Call: ${n.one_time_call.on ? "on" : "off"}${n.one_time_call.locked ? " (cannot be switched right now)" : ""}`);
  lines.push(`    Numbers, Caller ID and One-Time Call are changed in the dashboard.`);
  return { lines, numbers: n };
}

// Every answer that carries a Premium eSIM, checked whole: a missing or null
// data block is a parse error too, not a crash.
const PremiumEsimAnswer = z.object({ premium_esim: PremiumEsim });

async function getPremiumEsimStatus(ctx: ToolContext, args: EsimStatusArgs): Promise<ToolResult> {
  const e = PremiumEsimAnswer.parse(await callApi<unknown>(ctx.http, "GET", path`/v1/premium_esims/${args.esim_id}`)).premium_esim;
  const numbers = args.include_numbers ? await readPremiumNumbers(ctx, e) : null;
  const text = [`Premium eSIM ${e.id}${orderSuffix(e.display_id)}`, ``, ...premiumLines(e)];
  if (e.status === "active" && !e.install_code_shown) {
    text.push(``, `  To install: get_premium_install_code (Manage access; it marks the eSIM installed for good).`);
  }
  if (args.include_qr) {
    text.push(``, `  QR code:       a Premium eSIM's QR comes with its install code, from get_premium_install_code.`);
  }
  if (numbers) text.push(``, ...numbers.lines);
  return structuredOk(text.join("\n"), { premium_esim: e, ...(numbers ? { numbers: numbers.numbers } : {}) });
}

// ── get_premium_install_code ────────────────────────────────────────────────

export const PremiumInstallOutput = outputObject({ esim_id: z.string(), install: PremiumInstall });

/** The refusal text for a failed install code read, or null to let wrapToolErrors map it. */
function installReadRefusal(err: unknown): string | null {
  // No clear answer: the read charges nothing and the code is always the same.
  if (err instanceof NetworkError || (err instanceof HttpError && (err.code === "UNKNOWN_ERROR" || err.code === "INTERNAL_ERROR"))) {
    return "No clear answer came back, so the install code was not shown. Nothing was charged, and the code is always the same: call again to read it.";
  }
  if (err instanceof HttpError && err.code === "ESIM_NOT_ACTIVE") {
    return (
      `This eSIM has no install code to read now: it is still being set up (poll get_esim_status until it is active) or its term ` +
      `has ended (renew it first). Nothing was read or changed.${err.requestId ? ` (request_id: ${err.requestId})` : ""}`
    );
  }
  return null;
}

/**
 * The install code of an active Premium eSIM: the text, then the QR image.
 * Reading it marks the eSIM installed for good, so below Manage it is refused
 * here, before any call. The code is never logged; a failed image read leaves
 * the text.
 */
export const getPremiumInstallCodeHandler = (ctx: ToolContext) =>
  wrapToolErrors(ctx, async (args: { esim_id: string }): Promise<ToolResult> => {
    if (!levelAllows(ctx.level, "manage")) {
      return toolError(
        `Reading a Premium eSIM's install code needs Manage access, because it marks the eSIM as installed for good, and this server has ` +
        `${LEVEL_LABEL[ctx.level]} access. Nothing was read or changed. Only the account owner can change the access level ${levelSetAt(ctx)}.`,
      );
    }
    const url = path`/v1/premium_esims/${args.esim_id}/install_code`;
    let install: PremiumInstallT;
    try {
      install = z.object({ install: PremiumInstall }).parse(await callApi<unknown>(ctx.http, "POST", url)).install;
    } catch (err) {
      const refusal = installReadRefusal(err);
      if (refusal) return toolError(refusal);
      throw err;
    }
    const text = [
      `Install code of Premium eSIM ${args.esim_id}. It is now marked installed for good. ` +
      `Treat the code like a password: anyone who has it can install this eSIM.`,
      ``,
      `  LPA string:      ${install.lpa}`,
      ...(install.smdp_address ? [`  SM-DP+ address:  ${install.smdp_address}`] : []),
      ...(install.activation_code ? [`  Activation code: ${install.activation_code}`] : []),
      `  Install:         scan the QR image, or enter the LPA string (or the address and code) on the phone`,
    ];
    const structured = { esim_id: args.esim_id, install };
    try {
      const res = await ctx.http.request("POST", `${url}?format=png`, { expectBinary: true });
      if (res.binary) {
        text.push(`  QR code:         attached as an image; scan it with the phone's camera to install.`);
        return structuredWithImage(text.join("\n"), structured, { mimeType: "image/png", base64: res.binary.toString("base64") });
      }
      text.push(`  QR code:         could not be read (no image came back); install with the LPA string above`);
    } catch (err) {
      if (!(err instanceof HttpError || err instanceof NetworkError)) throw err;
      text.push(`  QR code:         could not be read (${premiumReadFailure(ctx, err)}); install with the LPA string above`);
    }
    return structuredOk(text.join("\n"), structured);
  });

// ── purchase_premium_esim / renew_premium_esim ──────────────────────────────

export const PremiumEsimOutput = outputObject({ premium_esim: PremiumEsim });

export const purchasePremiumEsimHandler = (ctx: ToolContext) =>
  wrapToolErrors(ctx, async (args: {
    plan_type: PremiumPlanType;
    months: PremiumTermMonths;
    number_country: string;
    max_price_cents: number;
    auto_renew?: boolean;
  }): Promise<ToolResult> => {
    const max = args.max_price_cents;
    // The renewals auto_renew schedules are charged later, outside a session
    // budget (the per-order limit is covered: the cap is the price charged,
    // which max_price_cents bounds).
    if (args.auto_renew && ctx.guard.budgetCents !== null) {
      return toolError(`${ctx.guard.autoRenewRefusal(null)} Buy it with auto_renew=false instead.`);
    }
    // The API enforces max_price_cents: above it, PRICE_OVER_CAP and no charge.
    const e = await ctx.guard.run(max, async () => {
      const out = await callApi<unknown>(ctx.http, "POST", "/v1/premium_esims", {
        body: {
          plan_type: args.plan_type,
          months: args.months,
          number_country: args.number_country.toUpperCase(),
          max_price_cents: max,
          auto_renew: args.auto_renew ?? false,
        },
        idempotencyKey: newIdempotencyKey(),
      });
      const value = PremiumEsimAnswer.parse(out).premium_esim;
      // The answer carries no charged amount; the charge is at most the price the user approved.
      return { value, chargedCents: max };
    });
    const text = [
      `Premium eSIM purchased: ${e.id}${orderSuffix(e.display_id)}`,
      ``,
      ...premiumLines(e),
      `  Charged:       this account's price for the plan, at most ${formatUsd(max)} (max_price_cents)`,
      ``,
      e.status === "setting_up"
        ? `It is charged and still being set up; that is not an error. Poll get_esim_status(esim_id="${e.id}") every few seconds until it is active, ` +
          `then read the install code with get_premium_install_code. Do not buy again meanwhile: if it cannot be set up, it leaves the list and the full charge goes back to the balance.`
        : `Next: get_premium_install_code(esim_id="${e.id}") returns the install code and QR image when the user is ready to install ` +
          `(Manage access; it marks the eSIM installed for good), and get_esim_status with include_numbers=true its phone numbers.`,
    ].join("\n");
    return structuredOk(text, { premium_esim: e });
  });

export const renewPremiumEsimHandler = (ctx: ToolContext) =>
  wrapToolErrors(ctx, async (args: { esim_id: string; months: PremiumTermMonths; max_price_cents: number }): Promise<ToolResult> => {
    const max = args.max_price_cents;
    // The API enforces max_price_cents: above it, PRICE_OVER_CAP and no charge.
    const e = await ctx.guard.run(max, async () => {
      const out = await callApi<unknown>(ctx.http, "POST", path`/v1/premium_esims/${args.esim_id}/renew`, {
        body: { months: args.months, max_price_cents: max },
        idempotencyKey: newIdempotencyKey(),
      });
      const value = PremiumEsimAnswer.parse(out).premium_esim;
      // The answer carries no charged amount; the charge is at most the price the user approved.
      return { value, chargedCents: max };
    });
    const head = e.renewal_pending
      ? `Renewal of ${e.id} for ${months(args.months)} is charged and still being confirmed; that is not an error. ` +
        `Poll get_esim_status until renewal_pending is false: the term end then moves, or, if the renewal could not be completed, ` +
        `the full charge goes back to the balance. Do not renew again meanwhile.`
      : `Renewed ${e.id} for ${months(args.months)}. The term now ends ${e.term_ends_at ?? "(unknown)"}.`;
    const text = [
      head,
      ``,
      ...premiumLines(e),
      `  Charged:       this account's price for the term, at most ${formatUsd(max)} (max_price_cents)`,
    ].join("\n");
    return structuredOk(text, { premium_esim: e });
  });

/**
 * toggle_auto_renew with a pes_ id. Turning it on commits the balance to
 * renewals, so it needs the renewal price the user approved (each automatic
 * renewal is capped at it) and passes the owner's limits first. Turning it off
 * is always allowed. Callers wrap it in wrapToolErrors.
 */
export async function setPremiumAutoRenew(ctx: ToolContext, id: string, enabled: boolean, max?: number): Promise<ToolResult> {
  if (enabled) {
    if (max === undefined) {
      return toolError(
        "Turning auto-renew on for a Premium eSIM needs max_price_cents: the renewal price of its current term (get_esim_status, Renew for) " +
        "that you showed the user and they approved. Every automatic renewal is capped at it. Nothing was changed.",
      );
    }
    if (ctx.guard.limitsAutoRenew) {
      const refusal = ctx.guard.autoRenewRefusal(max);
      if (refusal) return toolError(refusal);
    }
  }
  // Explicit state, so a retry can never flip it back - no idempotency key needed.
  const out = await callApi<unknown>(ctx.http, "POST", path`/v1/premium_esims/${id}/auto_renew`, {
    body: enabled ? { enabled: true, max_price_cents: max } : { enabled: false },
  });
  const e = PremiumEsimAnswer.parse(out).premium_esim;
  const text = e.auto_renew.enabled
    ? `Auto-renew on ${e.id} is now ${autoRenewText(e)}. It renews the same term 24 hours before the term ends, charged to your balance; ` +
      `if the price rises above the cap, auto-renew turns itself off instead of charging more.`
    : `Auto-renew on ${e.id} is now off. The term ends ${e.term_ends_at ?? "(not started yet)"} unless renewed with renew_premium_esim.`;
  return structuredOk(text, { premium_esim: e });
}

// ── registration ────────────────────────────────────────────────────────────

export function registerEsimTools(server: McpServer, ctx: ToolContext) {
  defineTool(server, ctx, "search_esim_plans", {
    group: "esim",
    level: "view",
    title: "Search eSIM plans",
    description:
      "Search prepaid eSIM data plans for travel by country or region: data, validity, price, 5G, hotspot, calls/SMS and top-ups. " +
      "Paged (cursor). Next: show the user the plan and price, then purchase_esim with the prod_ id and that price as max_price_cents. " +
      "For a long-term line with real phone numbers, premium=true lists the six Premium eSIM plans (Data or Calls & Data, 1, 6 or 12 months) at your prices, " +
      "with the numbers each term includes and the first number's countries; the other filters do not apply.",
    inputSchema: {
      premium: z.boolean().optional().describe("true: the Premium eSIM plans instead; other filters are ignored"),
      country: z.string().regex(/^[A-Za-z]{2}$/, "Expected a 2-letter ISO country code").optional()
        .describe("2-letter code, any case (e.g. 'JP'): plans covering it"),
      min_data_gb: z.number().min(0).optional(),
      min_days: z.number().int().min(0).optional(),
      has_5g: z.boolean().optional(),
      has_hotspot: z.boolean().optional(),
      query: z.string().optional().describe(
        "Part of the plan name, any case. Plans are named for their countries ('Japan', 'Australia, New Zealand') or region ('Europe · 36 countries')",
      ),
      limit: z.number().int().min(1).max(50).default(20),
      cursor: z.string().optional(),
    },
    outputSchema: SearchEsimPlansOutput,
    annotations: READ_ONLY,
  }, searchEsimPlansHandler(ctx));

  defineTool(server, ctx, "purchase_esim", {
    group: "esim",
    level: "buy",
    title: "Buy an eSIM",
    description:
      "Buy an eSIM data plan, charged to your balance immediately; it cannot be cancelled through this server once issued. " +
      "Requires max_price_cents: the price from search_esim_plans the user approved. " +
      "Returns the esim_ id and install details (LPA string, SM-DP+ address, activation code); if still processing, poll get_esim_status " +
      "(include_qr=true adds the QR image).",
    inputSchema: {
      plan_id: EsimProductId.describe("prod_... id from search_esim_plans"),
      max_price_cents: MaxPriceCents,
    },
    outputSchema: EsimOrderOutput,
    annotations: SPENDS,
  }, purchaseEsimHandler(ctx));

  defineTool(server, ctx, "get_esim_status", {
    group: "esim",
    level: "view",
    title: "eSIM status, usage and QR code",
    description:
      "Read an eSIM's status, expiry, install details (LPA string) and data usage per package (base plan and top-ups) with a total; include_qr=true adds the QR image. " +
      "A Premium eSIM (pes_...) shows status, term end, renewal prices and auto-renew; include_numbers=true adds its phone numbers " +
      "(a live read, 6 a minute per account shared with get_premium_install_code). Its install code and QR come from get_premium_install_code.",
    inputSchema: {
      esim_id: AnyEsimId.describe("esim_... (data plan) or pes_... (Premium eSIM) id from a purchase or list_orders"),
      include_qr: z.boolean().default(false).describe("esim_ ids: also the activation QR as a PNG (completed eSIMs; top-ups have none)"),
      include_numbers: z.boolean().default(false).describe("pes_ ids: also its phone numbers, room for more and One-Time Call"),
    },
    outputSchema: EsimStatusOutput,
    annotations: READ_ONLY,
  }, getEsimStatusHandler(ctx));

  defineTool(server, ctx, "topup_esim", {
    group: "esim",
    level: "buy",
    title: "Browse or buy eSIM top-ups",
    description:
      "Add data to an existing eSIM. Without topup_product_id: lists compatible top-ups with prices (no charge). " +
      "With it: buys that top-up, charged to your balance immediately; requires max_price_cents (the top-up price the user approved).",
    inputSchema: {
      esim_id: EsimId.describe("esim_... id of the eSIM to top up"),
      topup_product_id: EsimProductId.optional().describe("prod_... id from the top-up list; omit to browse"),
      max_price_cents: MaxPriceCents.optional().describe(
        "Required with topup_product_id: the top-up price the user approved, in US cents; refused uncharged if higher",
      ),
    },
    outputSchema: TopupEsimOutput,
    annotations: SPENDS,
  }, topupEsimHandler(ctx));

  defineTool(server, ctx, "purchase_premium_esim", {
    group: "esim",
    level: "buy",
    title: "Buy a Premium eSIM",
    description:
      "Buy a Premium eSIM: a long-term line with unlimited data and phone numbers, charged to your balance immediately for one term. " +
      "The term starts at purchase, not at install; a final sale, it cannot be cancelled. " +
      "Get the user's explicit go-ahead first, even in auto-mode. " +
      "Requires max_price_cents: the price from search_esim_plans premium=true the user approved. " +
      "Returns a pes_ id; setting_up (a 202) is not an error: poll get_esim_status until active, then read the install code with get_premium_install_code. " +
      "After an uncertain answer, check get_esim_status or list_orders before buying again.",
    inputSchema: {
      plan_type: PremiumPlanType.describe("'data' (numbers receive SMS) or 'calls_data' (numbers also make and receive calls)"),
      months: PremiumTermMonths.describe("Term: 1, 6 or 12 months"),
      number_country: z.string().regex(/^[A-Za-z]{2}$/, "Expected a 2-letter country code")
        .describe("The first number's country, from search_esim_plans premium=true (e.g. 'GB')"),
      max_price_cents: MaxPriceCents,
      auto_renew: z.boolean().default(false).describe(
        "Renew the same term 24 hours before it ends, capped at the price charged (ask the user first); an app connection can never turn it on (refused, nothing charged)",
      ),
    },
    outputSchema: PremiumEsimOutput,
    annotations: SPENDS,
  }, purchasePremiumEsimHandler(ctx));

  defineTool(server, ctx, "renew_premium_esim", {
    group: "esim",
    level: "buy",
    title: "Renew a Premium eSIM",
    description:
      "Renew a Premium eSIM (pes_...) for its current term length or longer, charged to your balance immediately; an ended one can be renewed too. " +
      "It cannot be cancelled. Get the user's explicit go-ahead first, even in auto-mode. " +
      "Requires max_price_cents: that term's price from get_esim_status (Renew for) the user approved. " +
      "A renewal still being confirmed (renewal_pending, a 202) is not an error: poll get_esim_status until renewal_pending is false. " +
      "After an uncertain answer, check get_esim_status before renewing again.",
    inputSchema: {
      esim_id: PremiumEsimId.describe("pes_... id from purchase_premium_esim or list_orders"),
      months: PremiumTermMonths.describe("Term: 1, 6 or 12 months; the current length or longer"),
      max_price_cents: MaxPriceCents,
    },
    outputSchema: PremiumEsimOutput,
    annotations: SPENDS,
  }, renewPremiumEsimHandler(ctx));

  defineTool(server, ctx, "get_premium_install_code", {
    group: "esim",
    level: "manage",
    title: "Premium eSIM install code and QR",
    description:
      "Read a Premium eSIM's install code: the LPA string (with its SM-DP+ address and activation code when present) and the QR image to scan. " +
      "Reading it marks the eSIM installed for good, so call it only when the user is ready to install; the code is always the same and can be read again. " +
      "Needs Manage access and an active eSIM (while it is setting_up, poll get_esim_status). Treat the code like a password. " +
      "A live read, 6 a minute per account shared with get_esim_status include_numbers; the code and its image count as two.",
    inputSchema: {
      esim_id: PremiumEsimId.describe("pes_... id from purchase_premium_esim or list_orders"),
    },
    outputSchema: PremiumInstallOutput,
    // Not a read: it marks the eSIM installed for good. Reading it again changes nothing more.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, getPremiumInstallCodeHandler(ctx));
}
