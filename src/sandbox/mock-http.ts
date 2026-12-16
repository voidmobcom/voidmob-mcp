import { randomUUID } from "node:crypto";
import type { HttpClient, HttpResponse, HttpRequestOpts } from "../client/http.js";
import type {
  Deposit,
  DepositCoin,
  MeKey,
  MePayload,
  SmsService,
  Verification,
  VerificationMessage,
  Rental,
  EsimProduct,
  Esim,
  EsimUsage,
  PremiumEsim,
  PremiumEsimPlan,
  PremiumInstall,
  PremiumNumberCountry,
  PremiumNumbers,
  Proxy,
  ProxyList,
  ProxyPlan,
  DedicatedCountry,
  DedicatedNumber,
} from "../client/types.js";
import { formatUsd } from "../utils/format.js";
import { topupQuote, type TopupPrice } from "../utils/topup-price.js";

// In-memory mock of the VoidMob v1 API. The sandbox registers the SAME live
// tools (src/tools/*) but with this client injected instead of the real HTTP
// one, so the sandbox tool surface is always identical to live by construction.
// Everything here is fake data generated at runtime; nothing leaves the process
// and state resets when the server restarts.

// ── tiny generators ──────────────────────────────────────────────────────────

let seq = 0;
const uid = (prefix: string): string => `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}`;
const rnd = (min: number, max: number): number => Math.floor(Math.random() * (max - min + 1)) + min;
const hex = (n: number): string => Array.from({ length: n }, () => rnd(0, 15).toString(16)).join("");
const alnum = (n: number): string => {
  const c = "abcdefghijkmnpqrstuvwxyz23456789";
  return Array.from({ length: n }, () => c[rnd(0, c.length - 1)]).join("");
};
// Dashboard order numbers: a kind prefix and 6 characters without I and O.
const ORDER_CHARS = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const orderNumber = (prefix: "SMS" | "LTR" | "DED"): string =>
  `${prefix}${Array.from({ length: 6 }, () => ORDER_CHARS[rnd(0, ORDER_CHARS.length - 1)]).join("")}`;
const phone = (dial = "+1"): string => `${dial}${rnd(200, 989)}${rnd(200, 989)}${rnd(1000, 9999)}`;
// UK numbers come from the range set aside for drama (07700 900000-900999): never a real line.
const ukPhone = (): string => `+447700900${rnd(100, 999)}`;
const smsPhone = (country: string): string => (country === "uk" ? ukPhone() : phone());
const smsCode = (): string => String(rnd(100000, 999999));
const ip = (): string => `${rnd(11, 223)}.${rnd(1, 254)}.${rnd(1, 254)}.${rnd(1, 254)}`;
const iso = (offsetMs = 0): string => new Date(Date.now() + offsetMs).toISOString();
const DAY = 86_400_000;
const MINUTE = 60_000;
// Mirrors prod: a verification stays open 15 minutes; a long-term rental can be
// cancelled (full refund) for 60 minutes after purchase.
const VERIFICATION_WINDOW_MS = 15 * MINUTE;
const RENTAL_CANCEL_WINDOW_MS = 60 * MINUTE;
// Shared-proxy gateways: Flex (username parameters) on 10092, lists on 10000.
const GATEWAY_HOST = "proxy.voidmob.com";
const FLEX_PORT = 10092;
const LIST_PORT = 10000;
const FLEX_HINT =
  "Flex mode: append parameters to username for per-request control. _c_US (country), _s_<id> (sticky session), _ttl_5m (TTL), _city_New-York, _rotm_0.";

// Time (ms) before a verification's code "arrives" / a proxy goes active, so the
// poll-until-ready flow the tools describe is demonstrable without a long wait.
// Exported so e2e tests can wait exactly this long rather than duplicating the value.
export const READY_AFTER_MS = 1_500;

// ── catalog (static, shaped to the live Zod schemas) ─────────────────────────

const SERVICES: SmsService[] = [
  { id: "svc_whatsapp", name: "WhatsApp", quoted_price_cents: 250, available: true, ltr_3d_price_cents: 550, ltr_7d_price_cents: 900, ltr_14d_price_cents: 1500, ltr_30d_price_cents: 2500 },
  { id: "svc_telegram", name: "Telegram", quoted_price_cents: 150, available: true, ltr_3d_price_cents: 350, ltr_7d_price_cents: 600, ltr_14d_price_cents: 1000, ltr_30d_price_cents: 1700 },
  { id: "svc_google", name: "Google", quoted_price_cents: 180, available: true, ltr_3d_price_cents: 400, ltr_7d_price_cents: 700, ltr_14d_price_cents: 1200, ltr_30d_price_cents: 2000 },
  { id: "svc_twitter", name: "Twitter / X", quoted_price_cents: 200, available: true, ltr_7d_price_cents: 750, ltr_30d_price_cents: 2200 },
  { id: "svc_instagram", name: "Instagram", quoted_price_cents: 220, available: true, ltr_7d_price_cents: 850, ltr_30d_price_cents: 2400 },
  { id: "svc_discord", name: "Discord", quoted_price_cents: 120, available: true, ltr_7d_price_cents: 480, ltr_30d_price_cents: 1400 },
  { id: "svc_tiktok", name: "TikTok", quoted_price_cents: 250, available: true, ltr_7d_price_cents: 900 },
  { id: "svc_openai", name: "OpenAI", quoted_price_cents: 300, available: true, ltr_7d_price_cents: 1100, ltr_30d_price_cents: 3000 },
];

// UK services (GET /v1/services?country=uk): their own ids, names that read like the US ones.
const UK_SERVICES: SmsService[] = [
  { id: "svc_whatsapp_uk", name: "WhatsApp", quoted_price_cents: 320, available: true, ltr_3d_price_cents: 700, ltr_7d_price_cents: 1200, ltr_14d_price_cents: 1900, ltr_30d_price_cents: 3200 },
  { id: "svc_telegram_uk", name: "Telegram", quoted_price_cents: 200, available: true, ltr_3d_price_cents: 450, ltr_7d_price_cents: 800, ltr_14d_price_cents: 1300, ltr_30d_price_cents: 2200 },
  { id: "svc_google_uk", name: "Google", quoted_price_cents: 240, available: true, ltr_7d_price_cents: 900, ltr_30d_price_cents: 2600 },
];

/** A service of either country, with the country its numbers are in. */
const findSmsService = (id: unknown): { svc: SmsService; country: "us" | "uk" } | null => {
  const us = SERVICES.find((s) => s.id === id);
  if (us) return { svc: us, country: "us" };
  const uk = UK_SERVICES.find((s) => s.id === id);
  return uk ? { svc: uk, country: "uk" } : null;
};

// Keep for 30 days: a flat price, within 24 hours of the verification's first code.
const KEEP_PRICE_CENTS = 1000;
const KEEP_WINDOW_MS = 24 * 60 * MINUTE;

// Real live retail prices (public dashboard prices); hk is out of stock to demo that path.
const DEDICATED_COUNTRIES: DedicatedCountry[] = [
  { country: "us", name: "United States", quoted_price_cents: 1999, base_price_cents: 1999, in_stock: true },
  { country: "uk", name: "United Kingdom", quoted_price_cents: 1699, base_price_cents: 1699, in_stock: true },
  { country: "de", name: "Germany", quoted_price_cents: 4499, base_price_cents: 4499, in_stock: true },
  { country: "au", name: "Australia", quoted_price_cents: 3299, base_price_cents: 3299, in_stock: true },
  { country: "it", name: "Italy", quoted_price_cents: 2999, base_price_cents: 2999, in_stock: true },
  { country: "hk", name: "Hong Kong", quoted_price_cents: 2699, base_price_cents: 2699, in_stock: false },
];

const DED_DIAL: Record<string, string> = { us: "+1", uk: "+44", de: "+49", au: "+61", it: "+39", hk: "+852" };
const dedPhone = (country: string): string => phone(DED_DIAL[country] ?? "+1");

const esimFeatures = (over: Partial<EsimProduct["features"]> = {}): EsimProduct["features"] => ({
  has_5g: true,
  has_hotspot: true,
  has_calls: false,
  has_sms: false,
  supports_topup: true,
  ...over,
});

// Plan names as the live catalog builds them: the countries a plan covers
// ("USA", "Japan"), or a region with its country count ("Europe · 10
// countries"). full_title, and a usage package's name, add the data and the
// validity: "Japan · 3 GB · 15 days".
const planFullTitle = (title: string, size: { data_limit_gb: number | null; data_unlimited: boolean; validity_days: number }): string =>
  [title, size.data_unlimited ? "Unlimited" : `${size.data_limit_gb} GB`, `${size.validity_days} ${size.validity_days === 1 ? "day" : "days"}`].join(" · ");

const esimPlan = (p: Omit<EsimProduct, "full_title">): EsimProduct => ({ ...p, full_title: planFullTitle(p.title, p) });

const ESIM_PRODUCTS: EsimProduct[] = [
  esimPlan({ id: "prod_us_5gb_30d", title: "USA", countries: ["US"], region: null, country_count: 1, routing_location: "US", data_limit_gb: 5, data_unlimited: false, validity_days: 30, features: esimFeatures(), price_cents: 1500, currency: "USD" }),
  esimPlan({ id: "prod_eu_10gb_30d", title: "Europe · 10 countries", countries: ["FR", "DE", "ES", "IT", "NL", "PT", "BE", "AT", "IE", "SE"], region: "Europe", country_count: 10, routing_location: "DE", data_limit_gb: 10, data_unlimited: false, validity_days: 30, features: esimFeatures(), price_cents: 2600, currency: "USD" }),
  esimPlan({ id: "prod_jp_3gb_15d", title: "Japan", countries: ["JP"], region: null, country_count: 1, routing_location: "JP", data_limit_gb: 3, data_unlimited: false, validity_days: 15, features: esimFeatures({ has_hotspot: false }), price_cents: 1100, currency: "USD" }),
  esimPlan({ id: "prod_global_unl_7d", title: "Global · 8 countries", countries: ["US", "GB", "FR", "DE", "JP", "AU", "BR", "ZA"], region: "Global", country_count: 8, routing_location: null, data_limit_gb: null, data_unlimited: true, validity_days: 7, features: esimFeatures(), price_cents: 3200, currency: "USD" }),
  // Listed per eSIM by its top-ups route, named from that eSIM's coverage.
  esimPlan({ id: "prod_topup_5gb", title: "International", countries: [], region: null, country_count: 0, routing_location: null, data_limit_gb: 5, data_unlimited: false, validity_days: 30, features: esimFeatures(), price_cents: 1400, currency: "USD" }),
];

/** The catalog plan an eSIM order was bought from; a top-up order covers its eSIM's countries, so it reads the base plan. */
const esimBasePlan = (esim: Esim, esims: Map<string, Esim>): EsimProduct | undefined => {
  const base = esim.parent_order_id ? esims.get(esim.parent_order_id) ?? esim : esim;
  return ESIM_PRODUCTS.find((p) => p.id === base.product_id);
};

// Premium eSIMs: six plans (Data and Calls & Data, 1, 6 or 12 months) at the
// account's prices, and the countries the first number can be picked in.
const PREMIUM_PLANS: PremiumEsimPlan[] = [
  { plan_type: "data", months: 1, price_cents: 14900, currency: "USD", numbers_included: 1, available: true },
  { plan_type: "data", months: 6, price_cents: 74900, currency: "USD", numbers_included: 3, available: true },
  { plan_type: "data", months: 12, price_cents: 119900, currency: "USD", numbers_included: 5, available: true },
  { plan_type: "calls_data", months: 1, price_cents: 22900, currency: "USD", numbers_included: 1, available: true },
  { plan_type: "calls_data", months: 6, price_cents: 99900, currency: "USD", numbers_included: 3, available: true },
  { plan_type: "calls_data", months: 12, price_cents: 169900, currency: "USD", numbers_included: 5, available: true },
];
const PREMIUM_NUMBER_COUNTRIES: PremiumNumberCountry[] = [
  { code: "BR", name: "Brazil" },
  { code: "IL", name: "Israel" },
  { code: "GB", name: "United Kingdom" },
  { code: "US", name: "United States" },
];
const PREMIUM_DIAL: Record<string, string> = { BR: "+55", IL: "+972", US: "+1" };
const premiumPhone = (country: string): string => (country === "GB" ? ukPhone() : phone(PREMIUM_DIAL[country]));
const premiumPlan = (planType: unknown, months: unknown): PremiumEsimPlan | undefined =>
  PREMIUM_PLANS.find((p) => p.plan_type === planType && p.months === months);
// A term is counted as 30 days a month here.
const premiumTermMs = (months: number): number => months * 30 * DAY;

const PROXY_PLANS: ProxyPlan[] = [
  { id: "plan_US5GB30D", name: "US Mobile 5GB", type: "shared", country: "US", country_name: "United States", data_gb: 5, duration_days: 30, period: "monthly", quoted_price_cents: 1800, available: true },
  { id: "plan_US10GB30D", name: "US Mobile 10GB", type: "shared", country: "US", country_name: "United States", data_gb: 10, duration_days: 30, period: "monthly", quoted_price_cents: 3000, available: true },
  { id: "plan_GB5GB30D", name: "UK Mobile 5GB", type: "shared", country: "GB", country_name: "United Kingdom", data_gb: 5, duration_days: 30, period: "monthly", quoted_price_cents: 2000, available: true },
  { id: "plan_DE5GB30D", name: "Germany Mobile 5GB", type: "shared", country: "DE", country_name: "Germany", data_gb: 5, duration_days: 30, period: "monthly", quoted_price_cents: 2100, available: true },
  { id: "plan_DEDUSNY30D", name: "United States Carrier A New York (monthly)", type: "dedicated_standard", country: "us", country_name: "United States", carrier: "Carrier A", region: "New York", data_gb: null, duration_days: 30, period: "monthly", quoted_price_cents: 6900, available: true },
  { id: "plan_DEDGBLON7D", name: "United Kingdom Carrier B London (weekly)", type: "dedicated_standard", country: "gb", country_name: "United Kingdom", carrier: "Carrier B", region: "London", data_gb: null, duration_days: 7, period: "weekly", quoted_price_cents: 2900, available: true },
  { id: "plan_DEDDEBER30D", name: "Germany Carrier A Berlin (monthly)", type: "dedicated_standard", country: "de", country_name: "Germany", carrier: "Carrier A", region: "Berlin", data_gb: null, duration_days: 30, period: "monthly", quoted_price_cents: 7400, available: false },
];

const isDedicatedProxy = (p: Proxy): boolean => p.type === "dedicated_standard" || p.type === "dedicated_premium";

// Shared top-ups are priced by size, like prod: the same list on every package.
const TOPUP_PRICES: TopupPrice[] = [
  { additional_gb: 1, price_cents: 399, days_added: 3 },
  { additional_gb: 10, price_cents: 3500, days_added: 30 },
  { additional_gb: 25, price_cents: 8125, days_added: 30 },
  { additional_gb: 50, price_cents: 14950, days_added: 30 },
  { additional_gb: 100, price_cents: 25000, days_added: 30 },
];

// Deposit coins, with a fake USD price per coin to work out the amount to send.
const DEPOSIT_COINS: Array<DepositCoin & { usd: number; decimals: number; confirmations: number }> = [
  { coin: "btc", asset: "BTC", network: "Bitcoin", min_amount_cents: 2500, max_amount_cents: 1_000_000, usd: 60_000, decimals: 8, confirmations: 2 },
  { coin: "eth", asset: "ETH", network: "Ethereum (ERC-20)", min_amount_cents: 500, max_amount_cents: 1_000_000, usd: 3_000, decimals: 6, confirmations: 12 },
  { coin: "ltc", asset: "LTC", network: "Litecoin", min_amount_cents: 500, max_amount_cents: 1_000_000, usd: 80, decimals: 6, confirmations: 6 },
  { coin: "sol", asset: "SOL", network: "Solana", min_amount_cents: 500, max_amount_cents: 1_000_000, usd: 150, decimals: 6, confirmations: 1 },
  { coin: "usdt_trc20", asset: "USDT", network: "Tron (TRC-20)", min_amount_cents: 1500, max_amount_cents: 1_000_000, usd: 1, decimals: 2, confirmations: 20 },
  { coin: "usdc_sol", asset: "USDC", network: "Solana", min_amount_cents: 500, max_amount_cents: 1_000_000, usd: 1, decimals: 2, confirmations: 1 },
];
// Mirrors prod: a deposit's payment window is 60 minutes, and an account can
// hold 8 deposits that still wait for a payment.
const DEPOSIT_WINDOW_MS = 60 * MINUTE;
const MAX_OPEN_DEPOSITS = 8;

const GEO: Record<string, { name: string; available_nodes: number; code?: string; sd_id?: number | null }[]> = {
  countries: [
    { code: "US", name: "United States", available_nodes: 4200 },
    { code: "GB", name: "United Kingdom", available_nodes: 1800 },
    { code: "DE", name: "Germany", available_nodes: 1500 },
  ],
  regions: [
    { name: "California", sd_id: 1205, available_nodes: 920 },
    { name: "New York", sd_id: 2391, available_nodes: 740 },
    { name: "Texas", sd_id: 2943, available_nodes: 610 },
  ],
  cities: [
    { name: "Los Angeles", available_nodes: 410 },
    { name: "San Francisco", available_nodes: 300 },
  ],
  isps: [
    { name: "Carrier A", available_nodes: 210 },
    { name: "Carrier B", available_nodes: 160 },
  ],
};

// ── state ────────────────────────────────────────────────────────────────────

const START_BALANCE_CENTS = 50000; // $500 play-money balance; a sandbox deposit adds to it once credited

// The hosted sandbox keeps a store per caller for an hour, and buy-then-cancel
// loops refund the balance, so every collection is capped: the oldest orders
// of a type and the oldest SMS of a verification are dropped. Lists stop at
// prod's 100 per proxy.
export const SANDBOX_MAX_ORDERS_PER_TYPE = 200;
export const SANDBOX_MAX_MESSAGES = 20;
export const SANDBOX_MAX_LISTS = 100;

/** A Premium eSIM with what the sandbox keeps beside the API shape. */
interface PremiumRecord {
  esim: PremiumEsim;
  number: PremiumNumbers["numbers"][number];
  install: PremiumInstall;
  // A renewal charged and still being confirmed: its term, and when it was placed.
  renewal: { months: 1 | 6 | 12; atMs: number } | null;
}

class Store {
  balanceCents = START_BALANCE_CENTS;
  verifications = new Map<string, Verification>();
  messages = new Map<string, VerificationMessage[]>(); // verification id -> SMS, newest first
  rentals = new Map<string, Rental>();
  esims = new Map<string, Esim>();
  premiumEsims = new Map<string, PremiumRecord>();
  proxies = new Map<string, Proxy>();
  dedicateds = new Map<string, DedicatedNumber>();
  // A deposit and how many times it has been read: the first read sees the
  // payment confirming, the second sees it credited.
  deposits = new Map<string, { deposit: Deposit; reads: number }>();
  depositedCents = 0; // credited by sandbox deposits
  createdAtMs = new Map<string, number>(); // entity id -> creation epoch ms

  /** Store a new order, dropping the oldest of its type past the cap. */
  add<T>(orders: Map<string, T>, id: string, order: T): void {
    orders.set(id, order);
    for (const old of orders.keys()) {
      if (orders.size <= SANDBOX_MAX_ORDERS_PER_TYPE) break;
      orders.delete(old);
      this.messages.delete(old);
      this.createdAtMs.delete(old);
    }
  }
}

// ── response envelope helpers ─────────────────────────────────────────────────

const ok = <T>(data: T, status = 200): HttpResponse => ({ status, body: { success: true, data }, headers: new Headers() });
// Verifications, rentals and dedicated numbers carry pagination next to `data`.
const okPage = <T>(data: T[], nextCursor: string | null): HttpResponse => ({
  status: 200,
  body: { success: true, data, has_more: nextCursor !== null, next_cursor: nextCursor },
  headers: new Headers(),
});
const noContent = (): HttpResponse => ({ status: 204, headers: new Headers() });
const fail = (status: number, code: string, message: string, details?: Record<string, unknown>): HttpResponse => ({
  status,
  body: { success: false, error: { code, message, request_id: uid("req_"), details } },
  headers: new Headers(),
});

// Offset cursors: opaque to the client, like prod's.
function paginate<T>(items: T[], query: URLSearchParams, defaultLimit: number): { page: T[]; nextCursor: string | null } {
  const limit = Math.min(100, Math.max(1, Number(query.get("limit") ?? defaultLimit) || defaultLimit));
  const cursor = query.get("cursor");
  const offset = cursor ? Number(Buffer.from(cursor, "base64url").toString("utf8")) || 0 : 0;
  const page = items.slice(offset, offset + limit);
  const next = offset + limit < items.length ? Buffer.from(String(offset + limit)).toString("base64url") : null;
  return { page, nextCursor: next };
}

const byStatus = <T extends { status: string }>(items: T[], query: URLSearchParams): T[] => {
  const wanted = query.getAll("status");
  return wanted.length ? items.filter((i) => wanted.includes(i.status)) : items;
};

const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

// ── entity builders ────────────────────────────────────────────────────────────

function makeFlexGateway(): NonNullable<Proxy["gateway"]> {
  return {
    host: GATEWAY_HOST,
    port: FLEX_PORT,
    protocol: "http",
    username: `vm_${alnum(8)}`,
    password: alnum(12),
    username_geo_hint: FLEX_HINT,
  };
}

export interface SandboxOptions {
  /**
   * Overrides for the key block GET /v1/me reports (default: Buy, no limits,
   * auto-mode off), so tests can try other levels. Informational only: the
   * mock does not enforce the level or the limits.
   */
  key?: Partial<MeKey>;
}

export function createSandboxHttpClient(options: SandboxOptions = {}): HttpClient {
  const db = new Store();

  // One expired long-term rental whose number is still held, so re-renting
  // (re_rent_rental) can be tried in the sandbox.
  {
    const id = "ren_sandboxexpired1";
    db.rentals.set(id, {
      id,
      display_id: "LTRSANDBOX1",
      status: "expired",
      phone_number: "+12025550143",
      service_id: "svc_telegram",
      service_name: "Telegram",
      country: "us",
      duration: "7D",
      rental_type: "rental",
      charged_price_cents: 600,
      auto_renew: false,
      auto_renew_charges_now: false,
      next_renewal_price_cents: 600,
      next_term_charged_cents: null,
      re_rent_available: true,
      re_rent_price_cents: 600,
      re_rent_blocked_at: null,
      created_at: iso(-10 * DAY),
      paid_until: iso(-3 * DAY),
      expires_at: iso(-3 * DAY),
      can_cancel: false,
      cancel_window_expires_at: null,
      messages: [],
    });
    db.createdAtMs.set(id, Date.now() - 10 * DAY);
  }

  // True once READY_AFTER_MS has elapsed since the entity was (re)armed.
  const isReady = (id: string): boolean => Date.now() - (db.createdAtMs.get(id) ?? 0) >= READY_AFTER_MS;

  // Charge the wallet, or return a 402 response if the balance can't cover it.
  const charge = (cents: number): HttpResponse | null =>
    db.balanceCents < cents ? fail(402, "INSUFFICIENT_BALANCE", "Insufficient balance.") : ((db.balanceCents -= cents), null);

  // Lazily flip a just-created verification to code_received once the code has
  // "arrived", mirroring the real "poll get_rental until the code lands" flow.
  const settleVerification = (v: Verification): Verification => {
    if (v.status !== "waiting_for_code" || !isReady(v.id)) return v;
    v.status = "code_received";
    v.code = smsCode();
    v.code_received_at = iso();
    v.can_cancel = false;
    v.allow_reuse = true;
    const sms: VerificationMessage = { code: v.code, text: `Your ${v.service_name} verification code is ${v.code}. Do not share it.`, received_at: v.code_received_at };
    db.messages.set(v.id, [sms, ...(db.messages.get(v.id) ?? [])].slice(0, SANDBOX_MAX_MESSAGES));
    return v;
  };

  // Proxies provision asynchronously; flip to active once ready.
  const settleProxy = (p: Proxy): Proxy => {
    if (p.status === "provisioning" && isReady(p.id)) p.status = "active";
    return p;
  };

  // A dedicated number "receives" its first SMS once ready, so the poll flow
  // get_rental describes for ded_ ids is demonstrable.
  const settleDedicated = (d: DedicatedNumber): DedicatedNumber => {
    if ((d.messages?.length ?? 0) === 0 && isReady(d.id)) {
      const code = smsCode();
      d.messages = [{ id: uid("msg_"), code, text: `Your verification code is ${code}`, received_at: iso() }];
    }
    return d;
  };

  // A Premium purchase answers setting_up and turns active once ready; a
  // renewal answers renewal_pending and lands (the term end moves) once ready.
  // The renewal options and the auto-renew date follow the term.
  const settlePremium = (rec: PremiumRecord): PremiumEsim => {
    const e = rec.esim;
    if (e.status === "setting_up" && isReady(e.id)) {
      e.status = "active";
      e.term_ends_at = iso(premiumTermMs(e.term_months));
    }
    if (rec.renewal && Date.now() - rec.renewal.atMs >= READY_AFTER_MS) {
      const from = Math.max(Date.parse(e.term_ends_at ?? iso()), Date.now());
      e.term_ends_at = new Date(from + premiumTermMs(rec.renewal.months)).toISOString();
      e.term_months = rec.renewal.months;
      e.status = "active";
      e.renewal_pending = false;
      rec.renewal = null;
    }
    e.renewal_options = PREMIUM_PLANS
      .filter((p) => p.plan_type === e.plan_type && p.months >= e.term_months)
      .map((p) => ({ months: p.months, price_cents: p.price_cents }));
    const renewalPrice = premiumPlan(e.plan_type, e.term_months)?.price_cents ?? 0;
    const on = e.auto_renew.enabled;
    e.auto_renew.above_cap = on && e.auto_renew.cap_cents !== null && renewalPrice > e.auto_renew.cap_cents;
    e.auto_renew.renews_at = on && e.status === "active" && e.term_ends_at && !e.auto_renew.above_cap
      ? new Date(Date.parse(e.term_ends_at) - DAY).toISOString()
      : null;
    return e;
  };

  function route(method: string, rawPath: string, query: URLSearchParams, opts: HttpRequestOpts): HttpResponse {
    const body = (opts.body ?? {}) as Record<string, unknown>;
    const seg = rawPath.split("/").filter(Boolean); // e.g. ["v1","proxies","prx_1","lists"]

    // ── account ──
    if (method === "GET" && rawPath === "/v1/me") {
      const me: MePayload = {
        id: "acct_sandbox",
        balance: { amount_cents: db.balanceCents, currency: "USD", formatted: formatUsd(db.balanceCents) },
        rate_limits: {
          verifications: { limit: 60, window_seconds: 60 },
          verifications_read: { limit: 600, window_seconds: 60 },
          services: { limit: 60, window_seconds: 60 },
          rentals: { limit: 60, window_seconds: 60 },
          dedicated: { limit: 60, window_seconds: 60 },
          account: { limit: 60, window_seconds: 60 },
          esim: { limit: 60, window_seconds: 60 },
          esim_read: { limit: 600, window_seconds: 60 },
          proxies: { limit: 60, window_seconds: 60 },
          reads: { limit: 60, window_seconds: 60 },
        },
        key: {
          id: "key_sandbox",
          kind: "key",
          name: "Sandbox",
          permission: "buy",
          max_order_cents: null,
          daily_limit_cents: null,
          // Net spend: the sandbox spends, refunds and credits deposits, and lives well under 24h.
          spent_24h_cents: Math.max(0, START_BALANCE_CENTS + db.depositedCents - db.balanceCents),
          auto_mode: false,
          ...options.key,
        },
        deposit_url: "https://dashboard.voidmob.com/wallet",
        created_at: iso(-90 * DAY),
      };
      return ok(me);
    }

    // ── SMS services ──
    if (method === "GET" && rawPath === "/v1/services") {
      const q = query.get("q")?.trim().toLowerCase();
      // Like prod: us by default, gb is read as uk, any other country lists nothing.
      const raw = (query.get("country") ?? "us").trim().toLowerCase();
      const country = raw === "gb" ? "uk" : raw;
      const listed = country === "us" ? SERVICES : country === "uk" ? UK_SERVICES : [];
      return ok({ country, services: q ? listed.filter((s) => s.name.toLowerCase().includes(q)) : listed, fetched_at: iso() });
    }

    // ── verifications ──
    if (method === "POST" && rawPath === "/v1/verifications") {
      const found = findSmsService(body.service_id);
      if (!found) return fail(404, "SERVICE_NOT_FOUND", "Service not found.");
      const { svc, country } = found;
      if (body.max_price_cents != null && svc.quoted_price_cents > Number(body.max_price_cents)) {
        return fail(409, "PRICE_OVER_CAP", "Current price exceeds the supplied max_price_cents.", {
          max_price_cents: Number(body.max_price_cents),
          available_price_cents: svc.quoted_price_cents,
        });
      }
      const paid = charge(svc.quoted_price_cents);
      if (paid) return paid;
      const id = uid("ver_");
      const v: Verification = {
        id,
        display_id: orderNumber("SMS"),
        status: "waiting_for_code",
        phone_number: smsPhone(country),
        service_id: svc.id,
        service_name: svc.name,
        country,
        charged_price_cents: svc.quoted_price_cents,
        expires_at: iso(VERIFICATION_WINDOW_MS),
        can_cancel: true,
        created_at: iso(),
        reuse_counter: 0,
        allow_reuse: false,
        allow_paid_reuse: true,
        paid_reuse_price_cents: 50,
        kept_rental_id: null,
      };
      db.add(db.verifications, id, v);
      db.createdAtMs.set(id, Date.now());
      return ok({ verification: v }, 201);
    }
    if (method === "GET" && rawPath === "/v1/verifications") {
      // Newest first, like prod.
      const all = byStatus([...db.verifications.values()].map(settleVerification).reverse(), query);
      const { page, nextCursor } = paginate(all, query, 20);
      return okPage(page, nextCursor);
    }
    if (seg[1] === "verifications" && seg[2]) {
      const v = db.verifications.get(seg[2]);
      if (!v) return fail(404, "NOT_FOUND", "Verification not found.");
      if (method === "GET" && !seg[3]) return ok({ verification: settleVerification(v) });
      if (method === "GET" && seg[3] === "messages") {
        settleVerification(v);
        return ok({ messages: db.messages.get(v.id) ?? [] });
      }
      if (method === "POST" && seg[3] === "cancel") {
        // Refund only if the code hasn't landed yet. settleVerification reflects
        // elapsed time, so eligibility doesn't depend on whether the client polled.
        const refund = settleVerification(v).status === "waiting_for_code" ? v.charged_price_cents : 0;
        if (refund > 0) db.balanceCents += refund;
        v.status = "cancelled";
        return ok({ verification: { id: v.id, status: v.status, refunded_cents: refund } });
      }
      if (method === "POST" && seg[3] === "keep") {
        if (body.accept_charge_cents !== KEEP_PRICE_CENTS) {
          return fail(400, "VALIDATION_ERROR", `accept_charge_cents must equal the Keep for 30 days price (${KEEP_PRICE_CENTS}).`);
        }
        if (v.kept_rental_id) {
          return fail(409, "KEEP_IN_PROGRESS", "This number is already kept, or a keep is being set up. Read kept_rental_id on the verification.");
        }
        const codeAt = Date.parse(settleVerification(v).code_received_at ?? "");
        if (v.status !== "code_received" || !(Date.now() - codeAt < KEEP_WINDOW_MS)) {
          return fail(409, "KEEP_NOT_AVAILABLE", "This number can no longer be kept for 30 days. Nothing was charged.");
        }
        const paid = charge(KEEP_PRICE_CENTS);
        if (paid) return paid;
        const svc = findSmsService(v.service_id)?.svc;
        const id = uid("ren_");
        const r: Rental = {
          id,
          display_id: orderNumber("LTR"),
          status: "active",
          phone_number: v.phone_number,
          service_id: v.service_id,
          service_name: v.service_name,
          country: v.country ?? "us",
          duration: "30D",
          rental_type: "rental",
          charged_price_cents: KEEP_PRICE_CENTS,
          auto_renew: false,
          auto_renew_charges_now: false,
          // Renewals are at the service's normal 30-day price, not the keep price.
          next_renewal_price_cents: svc?.ltr_30d_price_cents || KEEP_PRICE_CENTS,
          next_term_charged_cents: null,
          re_rent_available: false,
          re_rent_price_cents: null,
          re_rent_blocked_at: null,
          created_at: iso(),
          paid_until: iso(30 * DAY),
          expires_at: iso(30 * DAY),
          can_cancel: false,
          cancel_window_expires_at: null,
          messages: [],
        };
        db.add(db.rentals, id, r);
        db.createdAtMs.set(id, Date.now());
        v.kept_rental_id = id;
        v.allow_reuse = false;
        v.allow_paid_reuse = false;
        return ok(r, 201);
      }
      if (method === "POST" && seg[3] === "reuse" && v.kept_rental_id) {
        return fail(409, "REUSE_NOT_ALLOWED", "This number is kept as a rental and can no longer be reused as a verification.");
      }
      // paid reuse (/reuse/paid) is more specific than free reuse (/reuse) - match it first
      if (method === "POST" && seg[3] === "reuse" && seg[4] === "paid") {
        if (body.accept_charge_cents !== v.paid_reuse_price_cents) {
          return fail(400, "VALIDATION_ERROR", `accept_charge_cents must equal the current paid-reuse price (${v.paid_reuse_price_cents}).`);
        }
        const paid = charge(v.paid_reuse_price_cents);
        if (paid) return paid;
        v.reuse_counter += 1;
        v.charged_reuse_cents = v.paid_reuse_price_cents;
        v.status = "waiting_for_code";
        v.code = undefined;
        v.code_received_at = undefined;
        db.createdAtMs.set(v.id, Date.now());
        return ok({ verification: v });
      }
      if (method === "POST" && seg[3] === "reuse") {
        v.reuse_counter += 1;
        v.status = "waiting_for_code";
        v.code = undefined;
        v.code_received_at = undefined;
        db.createdAtMs.set(v.id, Date.now());
        return ok({ verification: v });
      }
    }

    // ── rentals (long-term + dedicated) ──
    if (rawPath === "/v1/rentals" && method === "GET") {
      const { page, nextCursor } = paginate(byStatus([...db.rentals.values()].reverse(), query), query, 20);
      return okPage(page, nextCursor);
    }
    if (rawPath === "/v1/rentals" && method === "POST") {
      const found = findSmsService(body.service_id);
      if (!found) return fail(404, "SERVICE_NOT_FOUND", "Service not found.");
      const { svc, country } = found;
      const duration = String(body.duration ?? "");
      const tierPrice: Record<string, number | undefined> = {
        "3D": svc.ltr_3d_price_cents,
        "7D": svc.ltr_7d_price_cents,
        "14D": svc.ltr_14d_price_cents,
        "30D": svc.ltr_30d_price_cents,
      };
      const price = tierPrice[duration];
      if (!price) return fail(404, "LTR_NOT_AVAILABLE", "This rental duration is not offered for the service.");
      if (body.max_price_cents != null && price > Number(body.max_price_cents)) {
        return fail(409, "PRICE_OVER_CAP", "Current price exceeds the supplied max_price_cents.", {
          max_price_cents: Number(body.max_price_cents),
          available_price_cents: price,
        });
      }
      const paid = charge(price);
      if (paid) return paid;
      const id = uid("ren_");
      const days = parseInt(duration, 10) || 7;
      const r: Rental = {
        id,
        display_id: orderNumber("LTR"),
        status: "active",
        phone_number: smsPhone(country),
        service_id: svc.id,
        service_name: svc.name,
        country,
        duration,
        rental_type: "rental",
        charged_price_cents: price,
        auto_renew: false,
        // A UK 3-day rental is always within 5 days of its end: turning
        // auto-renew on charges its next term at once.
        auto_renew_charges_now: country === "uk" && days <= 5,
        next_renewal_price_cents: price,
        next_term_charged_cents: null,
        re_rent_available: false,
        re_rent_price_cents: null,
        re_rent_blocked_at: null,
        created_at: iso(),
        paid_until: iso(days * DAY),
        expires_at: iso(days * DAY),
        can_cancel: true,
        cancel_window_expires_at: iso(RENTAL_CANCEL_WINDOW_MS),
        messages: [],
      };
      db.add(db.rentals, id, r);
      db.createdAtMs.set(id, Date.now());
      return ok(r, 201);
    }
    if (seg[1] === "rentals" && seg[2]) {
      const r = db.rentals.get(seg[2]);
      if (!r) return fail(404, "NOT_FOUND", "Rental not found.");
      if (method === "GET" && !seg[3]) return ok(r);
      if (method === "DELETE") {
        const inWindow = Date.now() - (db.createdAtMs.get(r.id) ?? 0) < RENTAL_CANCEL_WINDOW_MS;
        if (r.status !== "active" || !inWindow) {
          return fail(409, "CANCEL_NOT_ALLOWED", "This verification can no longer be cancelled.");
        }
        db.balanceCents += r.charged_price_cents;
        r.status = "cancelled";
        r.can_cancel = false;
        return ok(r);
      }
      if (method === "POST" && seg[3] === "re_rent") {
        if (r.status !== "expired" || !r.re_rent_available || r.re_rent_price_cents == null) {
          return fail(410, "RE_RENT_NOT_AVAILABLE", "This number can no longer be re-rented.");
        }
        const paid = charge(r.re_rent_price_cents);
        if (paid) return paid;
        const days = parseInt(r.duration, 10) || 7;
        r.status = "active";
        r.re_rent_available = false;
        r.re_rent_price_cents = null;
        r.paid_until = iso(days * DAY);
        r.expires_at = iso(days * DAY);
        return ok(r);
      }
      if (method === "POST" && seg[3] === "auto_renew") {
        if (typeof body.enabled !== "boolean") return fail(400, "VALIDATION_ERROR", "enabled must be a boolean.");
        if (body.enabled && !r.auto_renew && r.auto_renew_charges_now) {
          // A UK rental near its end: the next term is charged first, under the caller's cap.
          if (body.max_price_cents != null && r.next_renewal_price_cents > Number(body.max_price_cents)) {
            return fail(409, "PRICE_OVER_CAP", "The next term costs more than max_price_cents.", {
              max_price_cents: Number(body.max_price_cents),
              available_price_cents: r.next_renewal_price_cents,
            });
          }
          const paid = charge(r.next_renewal_price_cents);
          if (paid) return paid;
          r.next_term_charged_cents = r.next_renewal_price_cents;
        } else if (!body.enabled && r.next_term_charged_cents != null) {
          // Turned off before the renewal: the charge for the next term is refunded.
          db.balanceCents += r.next_term_charged_cents;
          r.next_term_charged_cents = null;
        }
        r.auto_renew = body.enabled;
        r.auto_renew_charges_now = !r.auto_renew && r.country === "uk" && Date.parse(r.expires_at) - Date.now() <= 5 * DAY;
        return ok(r);
      }
    }

    // ── dedicated numbers ──
    if (rawPath === "/v1/dedicated/countries" && method === "GET") {
      return ok(DEDICATED_COUNTRIES);
    }
    if (rawPath === "/v1/dedicated/numbers" && method === "GET") {
      // messages are always empty on the list endpoint
      const all = byStatus([...db.dedicateds.values()].reverse(), query).map((d) => ({ ...d, messages: [] }));
      const { page, nextCursor } = paginate(all, query, 20);
      return okPage(page, nextCursor);
    }
    if (rawPath === "/v1/dedicated/numbers" && method === "POST") {
      const c = DEDICATED_COUNTRIES.find((x) => x.country === String(body.country ?? "").toLowerCase());
      if (!c) return fail(404, "DEDICATED_NOT_AVAILABLE", "No dedicated numbers for this country.");
      if (!c.in_stock) return fail(503, "SERVICE_OUT_OF_STOCK", "This country is out of stock.");
      if (body.max_price_cents != null && c.quoted_price_cents > Number(body.max_price_cents)) {
        return fail(409, "PRICE_OVER_CAP", "Current price exceeds max_price_cents.", {
          max_price_cents: Number(body.max_price_cents),
          available_price_cents: c.quoted_price_cents,
        });
      }
      const paid = charge(c.quoted_price_cents);
      if (paid) return paid;
      const id = uid("ded_");
      const d: DedicatedNumber = {
        id,
        display_id: orderNumber("DED"),
        status: "active",
        phone_number: dedPhone(c.country),
        country: c.country,
        country_name: c.name,
        billing_period: "monthly",
        nickname: null,
        quoted_price_cents: c.quoted_price_cents,
        charged_price_cents: c.quoted_price_cents,
        next_renewal_price_cents: c.quoted_price_cents,
        auto_renew: Boolean(body.auto_renew),
        created_at: iso(),
        paid_until: iso(30 * DAY),
        expires_at: iso(30 * DAY),
        messages: [],
      };
      db.add(db.dedicateds, id, d);
      db.createdAtMs.set(id, Date.now());
      return ok(d, 201);
    }
    if (seg[1] === "dedicated" && seg[2] === "numbers" && seg[3]) {
      const d = db.dedicateds.get(seg[3]);
      if (!d) return fail(404, "NOT_FOUND", "Dedicated number not found.");
      if (method === "GET" && !seg[4]) return ok(settleDedicated(d));
      if (method === "POST" && seg[4] === "auto_renew") {
        d.auto_renew = Boolean(body.enabled);
        return ok({ ...d, messages: [] });
      }
    }

    // ── eSIM products ──
    if (rawPath === "/v1/esim_products" && method === "GET") {
      let products = ESIM_PRODUCTS.filter((p) => !p.id.startsWith("prod_topup"));
      const countries = query.get("countries")?.toUpperCase().split(",").filter(Boolean);
      const minGb = query.get("min_data_gb");
      const minDays = query.get("min_validity_days");
      const has5g = query.get("has_5g");
      const search = query.get("search");
      if (countries?.length) products = products.filter((p) => p.countries.some((c) => countries.includes(c)));
      if (minGb) products = products.filter((p) => p.data_unlimited || (p.data_limit_gb ?? 0) >= Number(minGb));
      if (minDays) products = products.filter((p) => p.validity_days >= Number(minDays));
      if (has5g) products = products.filter((p) => p.features.has_5g === (has5g === "true"));
      if (search) products = products.filter((p) => p.title.toLowerCase().includes(search.toLowerCase()));
      return ok({ products, next_cursor: null });
    }
    if (seg[1] === "esim_products" && seg[2] && method === "GET") {
      const product = ESIM_PRODUCTS.find((p) => p.id === seg[2]);
      if (!product) return fail(404, "NOT_FOUND", "Product not found.");
      return ok({ product });
    }

    // ── eSIMs ──
    if (rawPath === "/v1/esims" && method === "GET") {
      const { page, nextCursor } = paginate(byStatus([...db.esims.values()], query), query, 50);
      return ok({ esims: page, next_cursor: nextCursor });
    }
    if (rawPath === "/v1/esims" && method === "POST") {
      const product = ESIM_PRODUCTS.find((p) => p.id === body.product_id);
      if (!product) return fail(404, "PRODUCT_NOT_FOUND", "Product not found.");
      if (body.max_price_cents != null && product.price_cents > Number(body.max_price_cents)) {
        return fail(409, "PRICE_OVER_CAP", "Current price exceeds the supplied max_price_cents.", { available_price_cents: product.price_cents });
      }
      const paid = charge(product.price_cents);
      if (paid) return paid;
      const id = uid("esim_");
      const esim: Esim = {
        id,
        status: "completed",
        product_id: product.id,
        is_topup: false,
        parent_order_id: null,
        iccid: `8910${rnd(10, 99)}${hex(14)}`,
        // The SM-DP+ matching ID; the LPA string is LPA:1$<smdp_address>$<activation_code>.
        activation_code: `K2-${alnum(6).toUpperCase()}-${alnum(6).toUpperCase()}`,
        qr_code_url: `/v1/esims/${id}/qr.png`,
        smdp_address: "smdp.voidmob.com",
        data_limit_gb: product.data_limit_gb,
        data_unlimited: product.data_unlimited,
        validity_days: product.validity_days,
        countries: product.countries,
        routing_location: product.routing_location,
        charged_price_cents: product.price_cents,
        currency: "USD",
        created_at: iso(),
        completed_at: iso(),
        expires_at: iso(product.validity_days * DAY),
      };
      db.add(db.esims, id, esim);
      return ok({ esim }, 201);
    }
    if (seg[1] === "esims" && seg[2]) {
      const esim = db.esims.get(seg[2]);
      if (seg[3] === "qr.png" && method === "GET") {
        if (!esim) return fail(404, "NOT_FOUND", "eSIM not found.");
        return { status: 200, binary: PNG_1x1, headers: new Headers({ "content-type": "image/png" }) };
      }
      if (!esim) return fail(404, "NOT_FOUND", "eSIM not found.");
      if (method === "GET" && !seg[3]) return ok({ esim });
      if (seg[3] === "usage" && method === "GET") {
        // Usage is eSIM-scoped: one package per order on the eSIM (base plan +
        // top-ups), whichever order id is asked about.
        const baseId = esim.parent_order_id ?? esim.id;
        const chain = [...db.esims.values()].filter((e) => e.id === baseId || e.parent_order_id === baseId);
        // Each package is named like a catalog full_title, from its order's own size.
        const title = esimBasePlan(esim, db.esims)?.title ?? "International";
        const usage: EsimUsage = {
          esim_id: baseId,
          esim_status: "in_use",
          packages: chain.map((order, i) => {
            const totalGb = order.data_unlimited ? 50 : order.data_limit_gb ?? 0;
            const totalMb = totalGb * 1024;
            // Only the first package has been used so far; top-ups are queued.
            const usedMb = i === 0 ? Math.min(totalMb, rnd(0, Math.floor(totalMb * 0.6))) : 0;
            return {
              name: planFullTitle(title, order),
              total_mb: totalMb,
              total_gb: totalGb,
              used_mb: usedMb,
              used_gb: Number((usedMb / 1024).toFixed(2)),
              remaining_mb: totalMb - usedMb,
              remaining_gb: Number(((totalMb - usedMb) / 1024).toFixed(2)),
              percent_used: totalMb ? Math.round((usedMb / totalMb) * 100) : 0,
              activation_date: i === 0 ? order.completed_at : null,
              expiration_date: order.expires_at,
            };
          }),
        };
        return ok({ usage });
      }
      if (seg[3] === "topups" && method === "GET") {
        // A top-up covers the countries of the eSIM it is added to, and is named from them.
        const base = esimBasePlan(esim, db.esims);
        const topups = ESIM_PRODUCTS.filter((p) => p.id.startsWith("prod_topup")).map((p) =>
          base ? esimPlan({ ...p, title: base.title, countries: base.countries, region: base.region, country_count: base.country_count }) : p,
        );
        return ok({ supports_topup: true, topups });
      }
      if (seg[3] === "topups" && method === "POST") {
        const product = ESIM_PRODUCTS.find((p) => p.id === body.product_id);
        if (!product) return fail(404, "PRODUCT_NOT_FOUND", "Top-up product not found.");
        if (body.max_price_cents != null && product.price_cents > Number(body.max_price_cents)) {
          return fail(409, "PRICE_OVER_CAP", "Current price exceeds the supplied max_price_cents.", { available_price_cents: product.price_cents });
        }
        const paid = charge(product.price_cents);
        if (paid) return paid;
        const id = uid("esim_");
        const topup: Esim = {
          id,
          status: "completed",
          product_id: product.id,
          is_topup: true,
          parent_order_id: esim.id,
          // Top-ups ride the installed profile: no install details of their own.
          iccid: esim.iccid,
          activation_code: null,
          qr_code_url: null,
          smdp_address: null,
          data_limit_gb: product.data_limit_gb,
          data_unlimited: product.data_unlimited,
          validity_days: product.validity_days,
          countries: esim.countries,
          routing_location: esim.routing_location,
          charged_price_cents: product.price_cents,
          currency: "USD",
          created_at: iso(),
          completed_at: iso(),
          expires_at: esim.expires_at,
        };
        db.add(db.esims, id, topup);
        return ok({ esim: topup }, 201);
      }
    }

    // ── Premium eSIMs ──
    if (rawPath === "/v1/premium_esim_plans" && method === "GET") {
      return ok({ plans: PREMIUM_PLANS, number_countries: PREMIUM_NUMBER_COUNTRIES });
    }
    if (rawPath === "/v1/premium_esims" && method === "GET") {
      // Newest purchase first.
      const all = [...db.premiumEsims.values()].reverse().map(settlePremium);
      const { page, nextCursor } = paginate(all, query, 50);
      return ok({ premium_esims: page, next_cursor: nextCursor });
    }
    if (rawPath === "/v1/premium_esims" && method === "POST") {
      if (!opts.idempotencyKey) return fail(400, "VALIDATION_ERROR", "An Idempotency-Key header is required.");
      const plan = premiumPlan(body.plan_type, body.months);
      if (!plan) return fail(400, "VALIDATION_ERROR", "plan_type must be data or calls_data, and months 1, 6 or 12.");
      const country = typeof body.number_country === "string" ? body.number_country.toUpperCase() : "";
      if (!PREMIUM_NUMBER_COUNTRIES.some((c) => c.code === country)) {
        return fail(400, "VALIDATION_ERROR", `number_country must be one of ${PREMIUM_NUMBER_COUNTRIES.map((c) => c.code).join(", ")}.`);
      }
      if (body.max_price_cents != null && plan.price_cents > Number(body.max_price_cents)) {
        return fail(409, "PRICE_OVER_CAP", "Current price exceeds the supplied max_price_cents.", {
          max_price_cents: Number(body.max_price_cents),
          available_price_cents: plan.price_cents,
        });
      }
      const paid = charge(plan.price_cents);
      if (paid) return paid;
      const id = `pes_${randomUUID()}`;
      const autoRenew = body.auto_renew === true;
      const code = `K2-${alnum(6).toUpperCase()}-${alnum(6).toUpperCase()}`;
      const rec: PremiumRecord = {
        esim: {
          id,
          display_id: `ESIM${Array.from({ length: 6 }, () => ORDER_CHARS[rnd(0, ORDER_CHARS.length - 1)]).join("")}`,
          plan_type: plan.plan_type,
          term_months: plan.months,
          status: "setting_up",
          term_ends_at: null,
          renewal_pending: false,
          install_code_shown: false,
          created_at: iso(),
          currency: "USD",
          renewal_options: [],
          auto_renew: { enabled: autoRenew, cap_cents: autoRenew ? plan.price_cents : null, renews_at: null, off_reason: null, above_cap: false },
        },
        number: { number: premiumPhone(country), country, capability: plan.plan_type === "calls_data" ? "calls_sms" : "sms", caller_id: plan.plan_type === "calls_data" },
        install: { lpa: `LPA:1$smdp.voidmob.com$${code}`, smdp_address: "smdp.voidmob.com", activation_code: code },
        renewal: null,
      };
      db.add(db.premiumEsims, id, rec);
      db.createdAtMs.set(id, Date.now());
      return ok({ premium_esim: settlePremium(rec) }, 202);
    }
    if (seg[1] === "premium_esims" && seg[2]) {
      const rec = db.premiumEsims.get(seg[2]);
      if (!rec) return fail(404, "ESIM_NOT_FOUND", "Premium eSIM not found.");
      const e = settlePremium(rec);
      const gone = () => fail(410, "ESIM_GONE", "This eSIM can no longer be managed. Contact support.");
      if (method === "GET" && !seg[3]) return ok({ premium_esim: e });
      if (method === "POST" && seg[3] === "renew") {
        if (!opts.idempotencyKey) return fail(400, "VALIDATION_ERROR", "An Idempotency-Key header is required.");
        if (e.status === "closed") return gone();
        if (e.status === "setting_up") return fail(422, "ESIM_NOT_ACTIVE", "This eSIM is still being set up.");
        if (e.renewal_pending) return fail(409, "RENEWAL_IN_PROGRESS", "Another renewal of this eSIM is being confirmed.");
        const plan = premiumPlan(e.plan_type, body.months);
        if (!plan || plan.months < e.term_months) {
          return fail(400, "VALIDATION_ERROR", `months must be ${e.term_months} or a longer term (1, 6 or 12).`);
        }
        if (body.max_price_cents != null && plan.price_cents > Number(body.max_price_cents)) {
          return fail(409, "PRICE_OVER_CAP", "Current price exceeds the supplied max_price_cents.", {
            max_price_cents: Number(body.max_price_cents),
            available_price_cents: plan.price_cents,
          });
        }
        const paid = charge(plan.price_cents);
        if (paid) return paid;
        e.renewal_pending = true;
        rec.renewal = { months: plan.months, atMs: Date.now() };
        return ok({ premium_esim: settlePremium(rec) }, 202);
      }
      if (method === "POST" && seg[3] === "auto_renew") {
        if (typeof body.enabled !== "boolean") return fail(400, "VALIDATION_ERROR", "enabled must be a boolean.");
        if (!body.enabled) {
          e.auto_renew = { ...e.auto_renew, enabled: false, off_reason: null };
          return ok({ premium_esim: settlePremium(rec) });
        }
        if (e.status === "closed") return gone();
        if (e.status !== "active") return fail(422, "ESIM_NOT_ACTIVE", "Auto-renew can be turned on only while the eSIM is active.");
        const price = premiumPlan(e.plan_type, e.term_months)?.price_cents ?? 0;
        if (body.max_price_cents != null && price > Number(body.max_price_cents)) {
          return fail(409, "PRICE_OVER_CAP", "The renewal price exceeds the supplied max_price_cents.", {
            max_price_cents: Number(body.max_price_cents),
            available_price_cents: price,
          });
        }
        e.auto_renew = { ...e.auto_renew, enabled: true, cap_cents: price, off_reason: null };
        return ok({ premium_esim: settlePremium(rec) });
      }
      if (method === "POST" && seg[3] === "install_code") {
        const format = query.get("format");
        if (format !== null && format !== "png") return fail(400, "VALIDATION_ERROR", "format must be png, or left out.");
        if (e.status === "closed") return gone();
        if (e.status !== "active") return fail(422, "ESIM_NOT_ACTIVE", "This eSIM has no install code to read now.");
        // Reading the code, as text or as the QR image, marks the eSIM as installed.
        e.install_code_shown = true;
        if (format === "png") return { status: 200, binary: PNG_1x1, headers: new Headers({ "content-type": "image/png" }) };
        return ok({ install: rec.install });
      }
      if (method === "GET" && seg[3] === "numbers") {
        if (e.status === "closed") return gone();
        if (e.status === "setting_up") return fail(422, "ESIM_NOT_ACTIVE", "This eSIM is still being set up.");
        const allowed = premiumPlan(e.plan_type, e.term_months)?.numbers_included ?? 1;
        const numbers: PremiumNumbers = {
          numbers: [rec.number],
          allowance: e.status === "active" ? { in_use: 1, allowed, additions_left: allowed - 1 } : null,
          one_time_call: e.plan_type === "calls_data" ? { on: false, locked: false } : null,
        };
        return ok({ numbers });
      }
    }

    // ── proxy plans ──
    if (rawPath === "/v1/proxy_plans" && method === "GET") {
      const type = query.get("type");
      const country = query.get("country");
      const minGb = query.get("min_gb");
      // Without type the catalog is shared-only (the original response).
      let plans = PROXY_PLANS.filter((p) =>
        type === "all" ? true : p.type === (type === "dedicated_standard" ? "dedicated_standard" : "shared"),
      );
      if (country) plans = plans.filter((p) => p.country?.toUpperCase() === country.toUpperCase());
      if (minGb) plans = plans.filter((p) => (p.data_gb ?? 0) >= Number(minGb));
      if (!type) return ok({ plans });
      if (query.get("available") === "true") plans = plans.filter((p) => p.available !== false);
      return ok({ plans, next_cursor: null });
    }
    if (seg[1] === "proxy_plans" && seg[2] && method === "GET") {
      const plan = PROXY_PLANS.find((p) => p.id === seg[2]);
      return plan ? ok({ plan }) : fail(404, "PROXY_PLAN_NOT_FOUND", "Unknown proxy plan id.");
    }

    // ── proxies ──
    if (rawPath === "/v1/proxies" && method === "GET") {
      const { page, nextCursor } = paginate(byStatus([...db.proxies.values()].map(settleProxy), query), query, 50);
      return ok({ proxies: page, next_cursor: nextCursor });
    }
    if (rawPath === "/v1/proxies" && method === "POST") {
      const plan = PROXY_PLANS.find((p) => p.id === body.plan_id);
      if (!plan) return fail(404, "PROXY_PLAN_NOT_FOUND", "Unknown proxy plan id.");
      if (Number(body.max_price_cents) < plan.quoted_price_cents) {
        return fail(409, "PRICE_MISMATCH", "Price exceeds the supplied max_price_cents.");
      }
      if (plan.available === false) {
        return fail(503, "SERVICE_OUT_OF_STOCK", "This service is temporarily unavailable. Please try again shortly.");
      }
      const paid = charge(plan.quoted_price_cents);
      if (paid) return paid;
      const id = uid("prx_");
      const dedicated = plan.type === "dedicated_standard";
      // A dedicated modem is issued on the spot; a shared package provisions.
      const proxy: Proxy = {
        id,
        status: dedicated ? "active" : "provisioning",
        type: plan.type,
        country: dedicated ? plan.country : null,
        carrier: dedicated ? plan.carrier ?? null : null,
        plan_id: plan.id,
        data_gb_total: plan.data_gb ?? 0,
        data_bytes_used: 0,
        charged_price_cents: plan.quoted_price_cents,
        expires_at: iso(plan.duration_days * DAY),
        auto_renew: false,
        next_renewal_price_cents: plan.quoted_price_cents,
        topup_prices: dedicated ? null : TOPUP_PRICES,
        gateway: dedicated
          // A modem's own endpoint (documentation-range IP), HTTP + SOCKS5 ports.
          ? { host: `203.0.113.${rnd(1, 254)}`, port: 8000 + rnd(0, 999), protocol: "http", username: `vm_${alnum(6)}`, password: alnum(12), socks_port: 9000 + rnd(0, 999) }
          : null,
        lists: [],
        rotation_url: dedicated ? `https://dashboard.voidmob.com/api/proxy/rotate/${alnum(24)}` : null,
        created_at: iso(),
      };
      db.add(db.proxies, id, proxy);
      db.createdAtMs.set(id, Date.now());
      return ok({ proxy }, 202);
    }
    if (seg[1] === "proxies" && seg[2]) {
      const proxy = db.proxies.get(seg[2]);
      if (!proxy) return fail(404, "NOT_FOUND", "Proxy not found.");

      if (method === "GET" && !seg[3]) return ok({ proxy: settleProxy(proxy) });
      if (seg[3] === "usage" && method === "GET") {
        if (isDedicatedProxy(proxy)) return fail(404, "PROXY_NOT_FOUND", "Proxy not found.");
        return ok({ usage: { total_gb: proxy.data_gb_total, used_gb: Number((proxy.data_bytes_used / 1024 ** 3).toFixed(2)) } });
      }
      if (seg[3] === "flex_credentials" && method === "POST") {
        settleProxy(proxy);
        if (isDedicatedProxy(proxy)) return fail(409, "PROXY_NOT_READY", "Proxy is still provisioning. Retry shortly.");
        if (proxy.status === "active" && !proxy.gateway) proxy.gateway = makeFlexGateway();
        return ok({ proxy });
      }
      if (seg[3] === "rotate_ip" && method === "POST") {
        // Shared proxies rotate per request; only a dedicated modem rotates on demand.
        if (!isDedicatedProxy(proxy)) return fail(422, "NOT_SUPPORTED", "This action is not supported.");
        return ok({ proxy_id: proxy.id, rotated_at: iso(), current_ip: ip() });
      }
      if (seg[3] === "renew" && method === "POST") {
        if (isDedicatedProxy(proxy) && proxy.status !== "active") {
          return fail(409, "PROXY_EXPIRED", "Proxy has expired.");
        }
        const renewalPrice = proxy.next_renewal_price_cents ?? proxy.charged_price_cents;
        if (Number(body.max_price_cents) < renewalPrice) {
          return fail(409, "PRICE_MISMATCH", "Price exceeds the supplied max_price_cents.");
        }
        const paid = charge(renewalPrice);
        if (paid) return paid;
        const days = PROXY_PLANS.find((p) => p.id === proxy.plan_id)?.duration_days ?? 30;
        proxy.expires_at = iso(days * DAY);
        return ok({ proxy });
      }
      if (seg[3] === "auto_renew" && method === "POST") {
        if (proxy.type !== "dedicated_standard") return fail(422, "NOT_SUPPORTED", "Not supported for this proxy.");
        proxy.auto_renew = Boolean(body.enabled);
        return ok({ proxy: settleProxy(proxy) });
      }
      if (seg[3] === "topup" && method === "POST") {
        if (isDedicatedProxy(proxy)) return fail(422, "NOT_SUPPORTED", "Not supported for this proxy.");
        // Priced by size and 3 days per GB (10 GB+ = 30), like prod.
        const gb = Number(body.additional_gb ?? 0);
        const price = topupQuote(TOPUP_PRICES, gb)?.cents ?? 0;
        if (body.max_price_cents === undefined) return fail(400, "VALIDATION_ERROR", "max_price_cents is required.");
        if (price > Number(body.max_price_cents)) return fail(409, "PRICE_MISMATCH", "Price exceeds the supplied max_price_cents.");
        const paid = charge(price);
        if (paid) return paid;
        proxy.data_gb_total += gb;
        const base = Math.max(Date.parse(proxy.expires_at), Date.now());
        proxy.expires_at = new Date(base + Math.min(gb * 3, 30) * DAY).toISOString();
        return ok({ proxy });
      }
      if (seg[3] === "regenerate_password" && method === "POST") {
        // Rotates the Flex gateway password; the gateway must exist first.
        if (isDedicatedProxy(proxy) || !proxy.gateway) return fail(409, "PROXY_NOT_READY", "Proxy is still provisioning. Retry shortly.");
        proxy.gateway = { ...proxy.gateway, password: alnum(12) };
        return ok({ proxy });
      }
      if (seg[3] === "lists" && !seg[4] && method === "POST") {
        if (proxy.lists.length >= SANDBOX_MAX_LISTS) {
          return fail(409, "PROXY_LIST_LIMIT_EXCEEDED", "Maximum proxy lists per package reached.");
        }
        if (settleProxy(proxy).status !== "active") return fail(409, "PROXY_NOT_READY", "Proxy is still provisioning. Retry shortly.");
        const id = uid("list_");
        const single = typeof body.country === "string" ? body.country.toUpperCase() : null;
        const login = { username: `vm_${alnum(8)}`, password: alnum(12) };
        // IP-whitelist lists authenticate by source IP: no credentials.
        const network = typeof body.network === "string" && body.network ? body.network : null;
        const list: ProxyList = {
          id,
          proxy_id: proxy.id,
          name: String(body.name ?? "list"),
          country: single,
          countries: Array.isArray(body.countries) ? (body.countries as string[]).map((c) => c.toUpperCase()) : null,
          region: (body.region as string) ?? null,
          city: (body.city as string) ?? null,
          isp: (body.isp as string) ?? null,
          zip: (body.zip as string) ?? null,
          rotation_period_seconds: Number(body.rotation_period_seconds ?? 0),
          rotation_mode: String(body.rotation_mode ?? "instant"),
          format: String(body.format ?? "login_pass_host_port"),
          credentials: network ? null : { host: GATEWAY_HOST, port: LIST_PORT, protocol: "http", ...login },
          // entries[] is login:pass@host:port whatever `format` says (bare
          // host:port for an IP-whitelist list).
          entries: [network ? `${GATEWAY_HOST}:${LIST_PORT}` : `${login.username}:${login.password}@${GATEWAY_HOST}:${LIST_PORT}`],
          network,
          activation_note: "List active within a few minutes of creation.",
          created_at: iso(),
        };
        proxy.lists.push(list);
        return ok({ list }, 201);
      }
      if (seg[3] === "lists" && seg[4] && method === "DELETE") {
        proxy.lists = proxy.lists.filter((l) => l.id !== seg[4]);
        return noContent();
      }
      if (seg[3] === "lists" && seg[4]) {
        const list = proxy.lists.find((l) => l.id === seg[4]);
        if (!list) return fail(404, "PROXY_LIST_NOT_FOUND", "Proxy list not found.");
        if (method === "PATCH" && !seg[5]) {
          // The IP whitelist is create-time only; everything else can change.
          if ("network" in body) return fail(400, "VALIDATION_ERROR", "network cannot be changed on an existing list.");
          // A carrier needs a region and a city, from this request or the list as it is now.
          if (body.isp && !((body.region ?? list.region) && (body.city ?? list.city))) {
            return fail(400, "PROXY_GEO_CONFLICT", "isp needs a region and a city.");
          }
          if (typeof body.country === "string") {
            list.country = body.country.toUpperCase();
            list.countries = null;
          }
          if (Array.isArray(body.countries)) {
            list.countries = (body.countries as string[]).map((c) => c.toUpperCase());
            list.country = null;
            list.region = list.city = list.isp = list.zip = null;
          }
          for (const key of ["region", "city", "isp", "zip", "name", "rotation_mode", "format"] as const) {
            if (typeof body[key] === "string") (list as Record<string, unknown>)[key] = body[key];
          }
          if (typeof body.rotation_period_seconds === "number") list.rotation_period_seconds = body.rotation_period_seconds;
          return ok({ list });
        }
        if (method === "POST" && seg[5] === "regenerate_password") {
          if (list.credentials) {
            list.credentials = { ...list.credentials, password: alnum(12) };
            list.entries = [`${list.credentials.username}:${list.credentials.password}@${GATEWAY_HOST}:${LIST_PORT}`];
          }
          return ok({ list });
        }
      }
    }

    // ── deposits ──
    // A deposit nothing was paid to expires when its window ends, and then stops
    // counting toward the open-deposit cap.
    if (rawPath.startsWith("/v1/deposits")) {
      const now = Date.now();
      for (const { deposit } of db.deposits.values()) {
        if (deposit.status === "awaiting_payment" && Date.parse(deposit.expires_at) <= now) deposit.status = "expired";
      }
    }
    if (rawPath === "/v1/deposit_coins" && method === "GET") {
      return ok({ coins: DEPOSIT_COINS.map(({ coin, asset, network, min_amount_cents, max_amount_cents }) => ({ coin, asset, network, min_amount_cents, max_amount_cents })) });
    }
    if (rawPath === "/v1/deposits" && method === "GET") {
      const all = byStatus([...db.deposits.values()].map((e) => e.deposit).reverse(), query);
      const { page, nextCursor } = paginate(all, query, 20);
      return ok({ deposits: page, next_cursor: nextCursor });
    }
    if (rawPath === "/v1/deposits" && method === "POST") {
      const coin = DEPOSIT_COINS.find((c) => c.coin === body.coin);
      if (!coin) {
        return fail(400, "VALIDATION_ERROR", `Unknown coin '${String(body.coin)}'. Choose one of: ${DEPOSIT_COINS.map((c) => c.coin).join(", ")}.`);
      }
      const amount = Number(body.amount_cents);
      if (!Number.isInteger(amount) || amount < 1 || amount > coin.max_amount_cents) {
        return fail(400, "VALIDATION_ERROR", `amount_cents must be a whole number from 1 to ${coin.max_amount_cents}.`);
      }
      if (amount < coin.min_amount_cents) {
        return fail(400, "VALIDATION_ERROR", `The minimum deposit for ${coin.asset} on ${coin.network} is ${formatUsd(coin.min_amount_cents)}.`, {
          min_amount_cents: coin.min_amount_cents,
        });
      }
      const open = [...db.deposits.values()].filter((e) => e.deposit.status === "awaiting_payment").length;
      if (open >= MAX_OPEN_DEPOSITS) {
        return fail(429, "DEPOSIT_LIMIT_REACHED", "Too many open deposits.", { reason: "open_deposits", limit: MAX_OPEN_DEPOSITS });
      }
      const id = `dep_${randomUUID()}`;
      const deposit: Deposit = {
        id,
        status: "awaiting_payment",
        coin: coin.coin,
        asset: coin.asset,
        network: coin.network,
        amount_cents: amount,
        crypto_amount: (amount / 100 / coin.usd).toFixed(coin.decimals),
        address: `SANDBOX-NOT-A-REAL-ADDRESS-${alnum(16).toUpperCase()}`,
        payment_uri: null,
        confirmations: 0,
        required_confirmations: coin.confirmations,
        received_cents: 0,
        credited_cents: 0,
        bonus_cents: 0,
        top_up: null,
        url: "https://voidmob.com/mcp",
        expires_at: iso(DEPOSIT_WINDOW_MS),
        created_at: iso(),
        credited_at: null,
      };
      db.add(db.deposits, id, { deposit, reads: 0 });
      return ok({ deposit }, 201);
    }
    if (seg[1] === "deposits" && seg[2] && !seg[3] && method === "GET") {
      const entry = db.deposits.get(seg[2]);
      if (!entry) return fail(404, "NOT_FOUND", "Deposit not found.");
      // Each read of a deposit moves it on once: payment seen, then credited.
      const d = entry.deposit;
      entry.reads += 1;
      if (entry.reads === 1 && d.status === "awaiting_payment") {
        d.status = "confirming";
        d.confirmations = 1;
      } else if (entry.reads === 2 && d.status === "confirming") {
        d.status = "credited";
        d.confirmations = d.required_confirmations ?? d.confirmations;
        d.received_cents = d.amount_cents;
        d.credited_cents = d.amount_cents;
        d.credited_at = iso();
        db.balanceCents += d.amount_cents;
        db.depositedCents += d.amount_cents;
      }
      return ok({ deposit: d });
    }

    // ── geo (cascading) ──
    if (rawPath === "/v1/geo" && method === "GET") {
      const country = query.get("country");
      const region = query.get("region");
      const city = query.get("city");
      if (city) return ok({ isps: GEO.isps });
      if (region) return ok({ cities: GEO.cities });
      if (country) return ok({ regions: GEO.regions });
      return ok({ countries: GEO.countries });
    }

    return fail(404, "NOT_FOUND", `No sandbox route for ${method} ${rawPath}.`);
  }

  return {
    async request(method, path, opts = {}): Promise<HttpResponse> {
      const [rawPath, queryStr = ""] = path.split("?");
      return route(method.toUpperCase(), rawPath, new URLSearchParams(queryStr), opts);
    },
  };
}
