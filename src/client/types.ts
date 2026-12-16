import { z } from "zod";

// ── Common envelopes ────────────────────────────────────────────────────────

export const SuccessEnvelope = <T extends z.ZodTypeAny>(inner: T) =>
  z.object({ success: z.literal(true), data: inner });

// ── /v1/me ──────────────────────────────────────────────────────────────────

// The API key or app connection that made the request: its permission level,
// spending limits (null = no limit), spend in the last 24h and auto-mode.
export const MeKey = z.object({
  id: z.string(),
  kind: z.enum(["key", "oauth"]),
  name: z.string(),
  permission: z.enum(["view", "manage", "buy"]),
  max_order_cents: z.number().int().nullable(),
  daily_limit_cents: z.number().int().nullable(),
  spent_24h_cents: z.number().int(),
  auto_mode: z.boolean(),
});
export type MeKey = z.infer<typeof MeKey>;

export const MePayload = z.object({
  id: z.string(),
  balance: z.object({
    amount_cents: z.number().int(),
    currency: z.literal("USD"),
    formatted: z.string(),
  }),
  rate_limits: z.record(
    z.string(),
    z.object({ limit: z.number(), window_seconds: z.number() }),
  ),
  // Optional so an API without them still parses: the server then falls back
  // to the local controls.
  key: MeKey.optional(),
  deposit_url: z.string().optional(),
  created_at: z.string(),
});
export type MePayload = z.infer<typeof MePayload>;

// ── /v1/services ────────────────────────────────────────────────────────────

export const SmsService = z.object({
  id: z.string(),
  name: z.string(),
  icon_url: z.string().nullable().optional(),
  quoted_price_cents: z.number().int(),
  base_price_cents: z.number().int().optional(),
  price_ceiling_cents: z.number().int().optional(),
  available: z.boolean().optional(),
  // Long-term rental tiers are flat fields. `0` means the tier is not offered.
  ltr_3d_price_cents: z.number().int().optional(),
  ltr_7d_price_cents: z.number().int().optional(),
  ltr_14d_price_cents: z.number().int().optional(),
  ltr_30d_price_cents: z.number().int().optional(),
});
export type SmsService = z.infer<typeof SmsService>;

export const ServicesResponse = z.object({
  country: z.string().optional(),
  services: z.array(SmsService),
  fetched_at: z.string().optional(),
});

// ── Verifications ────────────────────────────────────────────────────────────

export const Verification = z.object({
  id: z.string(),
  display_id: z.string().nullable().optional(),
  status: z.enum(["waiting_for_code", "code_received", "cancelled", "expired", "failed"]),
  phone_number: z.string(),
  service_id: z.string().nullable(),
  service_name: z.string(),
  // The number's country, lowercase ("us" or "uk"). Absent from dashboards older than 2026-12.
  country: z.string().optional(),
  charged_price_cents: z.number().int(),
  expires_at: z.string(),
  can_cancel: z.boolean(),
  created_at: z.string(),
  // The received SMS code (present only when status = code_received).
  code: z.string().optional(),
  code_received_at: z.string().optional(),
  reuse_counter: z.number().int(),
  allow_reuse: z.boolean(),
  allow_paid_reuse: z.boolean(),
  paid_reuse_price_cents: z.number().int(),
  charged_reuse_cents: z.number().int().optional(),
  refunded_cents: z.number().int().optional(),
  // The ren_ rental this number became through keep_number; null until it
  // exists (also while a keep is being set up).
  kept_rental_id: z.string().nullable().optional(),
});
export type Verification = z.infer<typeof Verification>;

// POST /v1/verifications/:id/keep answers 202 with this while the charged
// keep is still being confirmed.
export const KeepPending = z.object({ status: z.literal("pending") });

// Terminal-action responses (cancel) return a slim verification object, not
// the full resource: { id, status, refunded_cents }.
export const VerificationCancelResult = z.object({
  id: z.string(),
  status: z.string(),
  refunded_cents: z.number().int().optional(),
});
export type VerificationCancelResult = z.infer<typeof VerificationCancelResult>;

// GET /v1/verifications/:id/messages: every SMS on the number, newest first.
export const VerificationMessage = z.object({
  code: z.string().nullable(),
  text: z.string(),
  received_at: z.string(),
});
export type VerificationMessage = z.infer<typeof VerificationMessage>;

// ── Rentals (long-term + 28-day dedicated) ──────────────────────────────────

export const RentalMessage = z.object({
  id: z.string(),
  code: z.string().nullable().optional(),
  // Null while the SMS is withheld for a payment due on the number.
  text: z.string().nullable(),
  content_withheld: z.boolean().optional(),
  received_at: z.string(),
});

// Set while a renewal that landed unpaid is owed; the number stays active.
export const PaymentDue = z.object({ amount_cents: z.number().int(), since: z.string() });

export const Rental = z.object({
  id: z.string(),
  display_id: z.string().nullable().optional(),
  status: z.enum(["active", "expired", "cancelled"]),
  phone_number: z.string(),
  service_id: z.string().nullable(),
  service_name: z.string(),
  country: z.string(),
  duration: z.string(),
  rental_type: z.literal("rental"),
  charged_price_cents: z.number().int(),
  auto_renew: z.boolean(),
  // True when turning auto-renew on right now charges the next term at once
  // (a UK rental within 5 days of its end).
  auto_renew_charges_now: z.boolean().optional(),
  next_renewal_price_cents: z.number().int(),
  // What the next term was charged ahead of its renewal, while that charge stands.
  next_term_charged_cents: z.number().int().nullable().optional(),
  payment_due: PaymentDue.nullable().optional(),
  re_rent_available: z.boolean(),
  re_rent_price_cents: z.number().int().nullable(),
  re_rent_blocked_at: z.string().nullable(),
  created_at: z.string(),
  paid_until: z.string(),
  expires_at: z.string(),
  can_cancel: z.boolean(),
  cancel_window_expires_at: z.string().nullable().optional(),
  messages: z.array(RentalMessage).optional(),
  refunded_cents: z.number().int().optional(),
});
export type Rental = z.infer<typeof Rental>;

// ── Dedicated numbers (/v1/dedicated/*) ─────────────────────────────────────

export const DedicatedCountry = z.object({
  country: z.string(),
  name: z.string(),
  quoted_price_cents: z.number().int(),
  base_price_cents: z.number().int(),
  in_stock: z.boolean(),
});
export type DedicatedCountry = z.infer<typeof DedicatedCountry>;

export const DedicatedNumber = z.object({
  id: z.string(),
  display_id: z.string().nullable().optional(),
  status: z.enum(["active", "expired"]),
  phone_number: z.string(),
  country: z.string(),
  country_name: z.string(),
  billing_period: z.string(),
  nickname: z.string().nullable().optional(),
  quoted_price_cents: z.number().int(),
  charged_price_cents: z.number().int(),
  next_renewal_price_cents: z.number().int(),
  payment_due: PaymentDue.nullable().optional(),
  auto_renew: z.boolean(),
  created_at: z.string(),
  paid_until: z.string(),
  expires_at: z.string(),
  // Empty on list/purchase/auto-renew responses; populated on the detail GET.
  messages: z.array(RentalMessage).optional(),
});
export type DedicatedNumber = z.infer<typeof DedicatedNumber>;

// ── eSIM products + orders ──────────────────────────────────────────────────

export const EsimProductFeatures = z.object({
  has_5g: z.boolean(),
  has_hotspot: z.boolean(),
  has_calls: z.boolean(),
  has_sms: z.boolean(),
  supports_topup: z.boolean(),
});

export const EsimProduct = z.object({
  id: z.string(),
  // The plan's name, from the countries it covers: "Japan", "Australia, New
  // Zealand", "Europe · 36 countries". full_title adds the size: "Japan · 15 GB · 30 days".
  title: z.string(),
  full_title: z.string().optional(),
  countries: z.array(z.string()),
  region: z.string().nullable(),
  country_count: z.number().int(),
  routing_location: z.string().nullable(),
  data_limit_gb: z.number().nullable(),
  data_unlimited: z.boolean(),
  validity_days: z.number().int(),
  features: EsimProductFeatures,
  price_cents: z.number().int(),
  currency: z.literal("USD"),
});
export type EsimProduct = z.infer<typeof EsimProduct>;

export const Esim = z.object({
  id: z.string(),
  status: z.enum(["processing", "completed", "cancelled", "refunded", "expired"]),
  product_id: z.string().nullable(),
  is_topup: z.boolean(),
  parent_order_id: z.string().nullable(),
  iccid: z.string().nullable(),
  activation_code: z.string().nullable(),
  qr_code_url: z.string().nullable(),
  smdp_address: z.string().nullable(),
  data_limit_gb: z.number().nullable(),
  data_unlimited: z.boolean(),
  validity_days: z.number().int(),
  countries: z.array(z.string()),
  routing_location: z.string().nullable(),
  charged_price_cents: z.number().int(),
  currency: z.literal("USD"),
  created_at: z.string(),
  completed_at: z.string().nullable(),
  expires_at: z.string().nullable(),
});
export type Esim = z.infer<typeof Esim>;

// On an unlimited plan the size fields are null; used_mb still counts.
export const EsimUsagePackage = z.object({
  name: z.string(),
  total_mb: z.number().nullable(),
  total_gb: z.number().nullable(),
  used_mb: z.number(),
  used_gb: z.number(),
  remaining_mb: z.number().nullable(),
  remaining_gb: z.number().nullable(),
  percent_used: z.number().nullable(),
  activation_date: z.string().nullable(),
  expiration_date: z.string().nullable(),
});

export const EsimUsage = z.object({
  esim_id: z.string(),
  esim_status: z.string(),
  packages: z.array(EsimUsagePackage),
});
export type EsimUsage = z.infer<typeof EsimUsage>;

// ── Premium eSIMs (/v1/premium_esim_plans, /v1/premium_esims) ───────────────

export const PremiumPlanType = z.enum(["data", "calls_data"]);
export type PremiumPlanType = z.infer<typeof PremiumPlanType>;
export const PremiumTermMonths = z.literal([1, 6, 12]);
export type PremiumTermMonths = z.infer<typeof PremiumTermMonths>;

// One of the six plans at the account's own price; available=false while it cannot be bought.
export const PremiumEsimPlan = z.object({
  plan_type: PremiumPlanType,
  months: PremiumTermMonths,
  price_cents: z.number().int(),
  currency: z.literal("USD"),
  numbers_included: z.number().int(),
  available: z.boolean(),
});
export type PremiumEsimPlan = z.infer<typeof PremiumEsimPlan>;

// Where the first number can be picked at purchase.
export const PremiumNumberCountry = z.object({ code: z.string(), name: z.string() });
export type PremiumNumberCountry = z.infer<typeof PremiumNumberCountry>;

export const PremiumEsim = z.object({
  id: z.string().regex(/^pes_/),
  display_id: z.string(),
  plan_type: PremiumPlanType,
  term_months: PremiumTermMonths,
  status: z.enum(["setting_up", "active", "ended", "closed"]),
  // Null while setting_up.
  term_ends_at: z.string().nullable(),
  // A renewal is charged and still being confirmed.
  renewal_pending: z.boolean(),
  install_code_shown: z.boolean(),
  created_at: z.string(),
  currency: z.literal("USD"),
  // What renewing costs, per term this eSIM can be renewed for (its own or longer).
  renewal_options: z.array(z.object({ months: PremiumTermMonths, price_cents: z.number().int() })),
  auto_renew: z.object({
    enabled: z.boolean(),
    cap_cents: z.number().int().nullable(),
    renews_at: z.string().nullable(),
    off_reason: z.string().nullable(),
    above_cap: z.boolean(),
  }),
});
export type PremiumEsim = z.infer<typeof PremiumEsim>;

// The install code: lpa is the whole activation string; the other two are split from it and can be null.
export const PremiumInstall = z.object({
  lpa: z.string(),
  smdp_address: z.string().nullable(),
  activation_code: z.string().nullable(),
});
export type PremiumInstall = z.infer<typeof PremiumInstall>;

export const PremiumNumbers = z.object({
  numbers: z.array(z.object({
    number: z.string(),
    country: z.string(),
    capability: z.enum(["calls_sms", "sms"]),
    caller_id: z.boolean(),
  })),
  // Null while no term is active.
  allowance: z.object({ in_use: z.number().int(), allowed: z.number().int(), additions_left: z.number().int() }).nullable(),
  // Null on a Data eSIM.
  one_time_call: z.object({ on: z.boolean(), locked: z.boolean() }).nullable(),
});
export type PremiumNumbers = z.infer<typeof PremiumNumbers>;

// ── Proxies ──────────────────────────────────────────────────────────────────

export const ProxyGateway = z.object({
  host: z.string(),
  port: z.number().int(),
  protocol: z.enum(["http", "socks5"]),
  username: z.string(),
  password: z.string(),
  // Mobile/GB gateway only: per-request geo/session parameters for the username.
  username_geo_hint: z.string().optional(),
  // Dedicated only: SOCKS5 port on the same host and credentials.
  socks_port: z.number().int().nullable().optional(),
});

export const ProxyCredentials = z.object({
  host: z.string(),
  port: z.number().int(),
  protocol: z.string(),
  username: z.string(),
  password: z.string(),
});

export const ProxyList = z.object({
  id: z.string(),
  proxy_id: z.string(),
  name: z.string(),
  country: z.string().nullable().optional(),
  countries: z.array(z.string()).nullable().optional(),
  region: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  isp: z.string().nullable().optional(),
  zip: z.string().nullable().optional(),
  rotation_period_seconds: z.number().int(),
  rotation_mode: z.string(),
  format: z.string(),
  // Null for IP-whitelist lists (they authenticate by source IP).
  credentials: ProxyCredentials.nullable(),
  entries: z.array(z.string()),
  // IP-whitelist lists: comma-separated IPv4 addresses / subnets; null otherwise.
  network: z.string().nullable().optional(),
  activation_note: z.string(),
  created_at: z.string(),
});
export type ProxyList = z.infer<typeof ProxyList>;

export const ProxyType = z.enum(["shared", "dedicated_standard", "dedicated_premium"]);

export const Proxy = z.object({
  id: z.string(),
  status: z.enum(["provisioning", "active", "expired", "refunded", "exhausted"]),
  type: ProxyType.optional(),
  country: z.string().nullable().optional(),
  carrier: z.string().nullable().optional(),
  plan_id: z.string().nullable().optional(),
  data_gb_total: z.number().int(),
  data_bytes_used: z.number().int(),
  charged_price_cents: z.number().int(),
  expires_at: z.string(),
  auto_renew: z.boolean().optional(),
  // What a renew (or auto-renew) charges now; null when it cannot be renewed.
  next_renewal_price_cents: z.number().int().nullable().optional(),
  // Shared: the exact top-up charge and days added per listed size; null when
  // it cannot take a paid top-up. Absent from dashboards older than 2026-10.
  topup_prices: z
    .array(z.object({ additional_gb: z.number().int(), price_cents: z.number().int(), days_added: z.number() }))
    .nullable()
    .optional(),
  gateway: ProxyGateway.nullable(),
  lists: z.array(ProxyList).default([]),
  rotation_url: z.string().nullable().optional(),
  created_at: z.string().optional(),
});
export type Proxy = z.infer<typeof Proxy>;

export const ProxyPlan = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["shared", "dedicated_standard"]),
  country: z.string().nullable(),
  country_name: z.string().nullable().optional(),
  // Dedicated plans only
  carrier: z.string().nullable().optional(),
  region: z.string().nullable().optional(),
  // Null for dedicated plans (unmetered)
  data_gb: z.number().int().nullable(),
  duration_days: z.number().int(),
  period: z.enum(["daily", "weekly", "monthly"]).optional(),
  quoted_price_cents: z.number().int(),
  available: z.boolean().optional(),
});
export type ProxyPlan = z.infer<typeof ProxyPlan>;

// ── Geo ─────────────────────────────────────────────────────────────────────

export const GeoCountry = z.object({
  code: z.string(),
  name: z.string(),
  available_nodes: z.number().int(),
});

// Cities and ISPs are GeoNode shape: { name, available_nodes }. No `code`
// field (countries are the only geo level that carry a code).
const GeoNode = z.object({ name: z.string(), available_nodes: z.number().int() });
// Regions also carry sd_id: the number a shared proxy's gateway username
// targets the whole region by (_c_<country>_sd_<sd_id>). Null when none is
// known; absent from dashboards older than 2026-12.
export const GeoRegion = GeoNode.extend({ sd_id: z.number().int().nullable().optional() });
export const GeoCity = GeoNode;
export const GeoIsp = GeoNode;

// ── Deposits (/v1/deposits, /v1/deposit_coins) ──────────────────────────────

export const DepositStatus = z.enum(["awaiting_payment", "confirming", "underpaid", "credited", "expired"]);
export type DepositStatus = z.infer<typeof DepositStatus>;

export const Deposit = z.object({
  id: z.string(),
  status: DepositStatus,
  coin: z.string(),
  asset: z.string(),
  network: z.string(),
  amount_cents: z.number().int(),
  // The exact amount to send, in the coin's own units.
  crypto_amount: z.string(),
  address: z.string(),
  // A wallet link for the coins that have one; null otherwise.
  payment_uri: z.string().nullable(),
  confirmations: z.number().int(),
  required_confirmations: z.number().int().nullable(),
  received_cents: z.number().int(),
  credited_cents: z.number().int(),
  bonus_cents: z.number().int(),
  // An underpaid deposit that still takes money: send this much more until then.
  top_up: z.object({ crypto_amount: z.string(), until: z.string() }).nullable(),
  // The payment window in the dashboard (QR code, countdown, the address to check).
  url: z.string(),
  expires_at: z.string(),
  created_at: z.string(),
  credited_at: z.string().nullable(),
});
export type Deposit = z.infer<typeof Deposit>;

export const DepositCoin = z.object({
  coin: z.string(),
  asset: z.string(),
  network: z.string(),
  min_amount_cents: z.number().int(),
  max_amount_cents: z.number().int(),
});
export type DepositCoin = z.infer<typeof DepositCoin>;
