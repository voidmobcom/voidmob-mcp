import { HttpError, NetworkError, isWriteMethod } from "./http.js";
import { formatUsd } from "../utils/format.js";
import { levelLabel, type Connection, type PermissionLevel } from "../connection.js";

const SETUP_URL = "https://dashboard.voidmob.com/developers/api-keys";
const WALLET_URL = "https://dashboard.voidmob.com/wallet";

/** Per-server links and context an error message can point at. */
export interface ErrorLinks {
  /** Where the user adds funds (/v1/me deposit_url). */
  depositUrl: string;
  /** Served over HTTP: a refused credential is fixed in the app, not in VOIDMOB_API_KEY. */
  hosted?: boolean;
  /** The key's or app connection's settings; `kind` picks the wording. */
  connection?: Connection | null;
  /** The server's level: at Manage or above, create_deposit is there to add funds. */
  level?: PermissionLevel;
}

const DEFAULT_LINKS: ErrorLinks = { depositUrl: WALLET_URL };

const centsDetail = (err: HttpError, name: string): number | undefined => {
  const v = err.details?.[name];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
};

// The API's own (white-labeled) message. Without one, HttpError's message
// starts with the code.
const apiMessage = (err: HttpError): string | undefined =>
  err.message && !err.message.startsWith(err.code) ? err.message : undefined;

const stringDetail = (err: HttpError, name: string): string | undefined => {
  const v = err.details?.[name];
  return typeof v === "string" && v ? v : undefined;
};

// The API answers a limit refusal from its Idempotency-Key record on a
// same-key retry; every tool call sends a new key, so calling again is fresh.
const AFTER_RAISE = "Once the owner raises it, call this tool again: each call is a new request.";

/**
 * Copy for a purchase refused by the API key's or app connection's per-order
 * or daily limit: the API's message, the largest order still possible, and
 * where the owner raises the limit.
 */
function keyLimitText(err: HttpError, reqLine: string): string {
  const limit = centsDetail(err, "limit_cents");
  const remaining = centsDetail(err, "remaining_cents");
  const settings = stringDetail(err, "settings_url");
  const daily = err.code === "DAILY_SPEND_CAP_EXCEEDED";
  const head = apiMessage(err) ??
    `This order is over the ${daily ? "daily" : "per-order"} spending limit${limit !== undefined ? ` of ${formatUsd(limit)}` : ""}.`;
  const parts = [head, "Nothing was charged."];
  if (remaining !== undefined) {
    parts.push(
      remaining > 0
        ? `The largest order allowed right now is ${formatUsd(remaining)}.`
        : `No order is allowed right now${daily ? " until earlier purchases are more than 24 hours old" : ""}.`,
    );
  }
  parts.push(
    `Tell the user; only the account owner can raise the limit${settings ? `, at ${settings}` : ", in the dashboard"}. ${AFTER_RAISE}`,
  );
  return `${parts.join(" ")}${reqLine}`;
}

/** Copy for a purchase the balance cannot cover: a deposit at Manage or above, else the link alone. */
function insufficientBalanceText(links: ErrorLinks, reqLine: string): string {
  if (links.level === "manage" || links.level === "buy") {
    return (
      `Your VoidMob balance is too low for this purchase. Nothing was charged. ` +
      `Offer to add funds with create_deposit (ask which coin and how much), or the user can add funds at ${links.depositUrl}. Then retry.${reqLine}`
    );
  }
  return `Your VoidMob balance is too low for this purchase. Nothing was charged. Ask the user to add funds at ${links.depositUrl}, then retry${reqLine}`;
}

/** Copy for a deposit refused by the account's open or daily deposit limit. */
function depositLimitText(err: HttpError, reqLine: string): string {
  const limit = typeof err.details?.limit === "number" ? err.details.limit : undefined;
  const reuse = "Reuse an open one (get_deposit without a deposit_id lists the newest)";
  if (err.details?.reason === "open_deposits") {
    const head = limit !== undefined
      ? `This account already has ${limit} open deposits, the most allowed at once`
      : "This account already has as many open deposits as allowed";
    return `${head}, so no deposit was created. ${reuse} or wait until one is paid or expires${reqLine}`;
  }
  if (err.details?.reason === "daily_deposits") {
    const head = limit !== undefined
      ? `This account has created ${limit} deposits in the last 24 hours, the most allowed`
      : "This account has created as many deposits in the last 24 hours as allowed";
    return `${head}, so no deposit was created. ${reuse} or try again later${reqLine}`;
  }
  return `${apiMessage(err) ?? "This account has reached its deposit limit."} No deposit was created.${reqLine}`;
}

/** Copy for a credential the API no longer accepts. */
function unauthenticatedText(links: ErrorLinks, reqLine: string): string {
  if (!links.hosted) return `Your VOIDMOB_API_KEY is invalid or revoked. Generate a new key at ${SETUP_URL}${reqLine}`;
  if (links.connection?.kind === "oauth") {
    return (
      `VoidMob no longer accepts this app's connection: it was disconnected or its sign-in expired. Nothing was charged or changed. ` +
      `Ask the user to reconnect VoidMob in this app and sign in again${reqLine}`
    );
  }
  return (
    `VoidMob no longer accepts the API key this app connects with: it is invalid or revoked. Nothing was charged or changed. ` +
    `Ask the user to generate a new key at ${SETUP_URL} and update it in this app's VoidMob connection${reqLine}`
  );
}

/** Copy for a call above the key's or connection's permission level. */
function permissionDeniedText(err: HttpError, reqLine: string): string {
  // Something app connections can never do, whatever their level: the API
  // says what to use instead (the dashboard or an API key).
  if (err.details?.reason === "connection_not_allowed") {
    return `${apiMessage(err) ?? "App connections can't do this. Do it in the VoidMob dashboard or with an API key."} Nothing was charged or changed.${reqLine}`;
  }
  const have = levelLabel(err.details?.permission);
  const need = levelLabel(err.details?.required_permission);
  const settings = stringDetail(err, "settings_url");
  const head = have && need
    ? `This needs ${need} access, and the API key or app connection this server uses has ${have} access.`
    : apiMessage(err) ?? "The permission level of the API key or app connection this server uses does not allow this action.";
  return (
    `${head} Nothing was charged or changed. ` +
    `Tell the user; only the account owner can change the permission level${settings ? `, at ${settings}` : ", in the dashboard"}.${reqLine}`
  );
}

// A write that got no verdict may still have been applied (and charged).
const VERIFY_FIRST =
  "Do not repeat it yet: first check list_orders, the matching get tool or get_account (balance), " +
  "and only buy again once you have confirmed nothing was bought.";
const UNCERTAIN_WRITE =
  `No confirmation came back, so this request may or may not have gone through - a purchase may already be charged. ${VERIFY_FIRST}`;

const CHECK_BEFORE_REBUY =
  "check list_orders, the matching get tool or get_account (balance) before buying again";

/**
 * Copy for a purchase refused because the price rose above the caller's cap:
 * the new price in dollars and cents, and a re-confirm instruction.
 */
export function priceChangedText(currentCents: number, maxCents?: number): string {
  const was = maxCents !== undefined ? ` (your max_price_cents was ${maxCents}, ${formatUsd(maxCents)})` : "";
  return (
    `The price is now ${formatUsd(currentCents)}${was}, so nothing was charged. ` +
    `Show the user the new price; only if they approve, call this tool again with max_price_cents=${currentCents}`
  );
}

function retryAfterSeconds(err: HttpError): number | undefined {
  for (const v of [err.details?.retry_after_seconds, err.details?.paused_for_seconds, err.meta.retryAfterSeconds]) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.ceil(v);
  }
  return undefined;
}

export function mapApiError(err: unknown, links: ErrorLinks = DEFAULT_LINKS): string {
  if (err instanceof NetworkError) {
    return isWriteMethod(err.method)
      ? UNCERTAIN_WRITE
      : "Could not reach dashboard.voidmob.com. Check your connection and retry.";
  }
  if (!(err instanceof HttpError)) {
    return `Unexpected error: ${(err as Error)?.message ?? String(err)}`;
  }

  const reqLine = err.requestId ? ` (request_id: ${err.requestId})` : "";
  const wait = retryAfterSeconds(err);
  const write = isWriteMethod(err.meta.method);

  // The first attempt got no answer, so whatever the retry says, it may have
  // gone through. (An in-flight replay already says so, with its wait.)
  if (err.meta.afterUncertain && err.code !== "IDEMPOTENCY_REPLAY_IN_FLIGHT") {
    return (
      `The first attempt got no answer and the retry came back ${err.code}, so this request may or may not have gone through - ` +
      `a purchase may already be charged. ${VERIFY_FIRST}${reqLine}`
    );
  }

  switch (err.code) {
    case "UNAUTHENTICATED":
      return unauthenticatedText(links, reqLine);
    case "IP_NOT_ALLOWED":
      if (links.hosted) {
        return (
          `This API key only accepts requests from allowlisted IP addresses, so it does not work through the hosted VoidMob MCP server. ` +
          `Nothing was charged or changed. Ask the user to connect with a key that has no IP allowlist, or by signing in, ` +
          `or to run the server locally (npx @voidmob/mcp) on an allowlisted machine${reqLine}`
        );
      }
      return `This API key only accepts requests from allowlisted IP addresses, and this machine's IP is not on the list. Contact VoidMob support to change the allowlist${reqLine}`;
    case "RATE_LIMITED":
      if (typeof err.details?.paused_for_seconds === "number") {
        return `Requests from this account are paused for ${wait}s after repeated rate-limit hits. Wait ${wait}s before sending any request${reqLine}`;
      }
      return `Rate limit reached. ${wait ? `Wait ${wait}s before retrying` : "Wait a few seconds before retrying"}${reqLine}`;
    case "INSUFFICIENT_BALANCE":
      return insufficientBalanceText(links, reqLine);
    case "DEPOSIT_LIMIT_REACHED":
      return depositLimitText(err, reqLine);
    case "VALIDATION_ERROR": {
      // A deposit under its coin's minimum says how much the minimum is.
      const min = centsDetail(err, "min_amount_cents");
      if (min !== undefined) {
        return (
          `The amount is below this coin's minimum deposit of ${formatUsd(min)} (amount_cents ${min}), so no deposit was created. ` +
          `Ask the user for at least that much or another coin (get_deposit without a deposit_id lists the coins and their minimums)${reqLine}`
        );
      }
      return `${err.message ?? err.code}${reqLine}`;
    }
    case "PERMISSION_DENIED":
      return permissionDeniedText(err, reqLine);
    case "ORDER_LIMIT_EXCEEDED":
    case "DAILY_SPEND_CAP_EXCEEDED":
      return keyLimitText(err, reqLine);
    case "PRICE_OVER_CAP": {
      const max = err.details?.max_price_cents;
      const avail = err.details?.available_price_cents;
      if (typeof avail === "number") {
        return `${priceChangedText(avail, typeof max === "number" ? max : undefined)}${reqLine}`;
      }
      return `The current price is above your max_price_cents, so nothing was charged. Re-check the price with the matching search tool, show it to the user, and only if they approve call this tool again with that price as max_price_cents${reqLine}`;
    }
    case "PRICE_MISMATCH":
      return `The current price is above your max_price_cents, so nothing was charged. Re-check the price (search_proxies for a new proxy, get_proxy_status for a renewal or top-up), show it to the user, and only if they approve call this tool again with that price as max_price_cents${reqLine}`;
    case "PROXY_EXPIRED":
      return (
        `This proxy has expired or can no longer be renewed, so nothing was charged or changed, and retrying will not help. ` +
        `If the user still needs one, find a plan with search_proxies and, once they approve its price, buy a new proxy with purchase_proxy${reqLine}`
      );
    case "PROXY_PAUSED":
      return (
        `This proxy is paused until its pool is extended, so nothing was charged or changed; get_proxy_status still reads it. ` +
        `Tell the user: once they extend the pool (in the VoidMob dashboard or with the API), the proxy resumes with the same lists and logins, and this request can be sent again${reqLine}`
      );
    case "PROXY_GEO_CONFLICT":
      return (
        `These location filters can't be combined, so nothing was created or changed. A carrier (isp) needs a region and a city with it ` +
        `(get_geo with country, region and city lists that city's carriers), and region, city, isp and zip need a single country, not countries. ` +
        `Fix the filters and call again${reqLine}`
      );
    case "SERVICE_OUT_OF_STOCK":
    case "OUT_OF_STOCK_AT_PRICE":
      if (err.details?.reason === "throttled") {
        return `Numbers for this service are in stock but purchases are arriving faster than they can be placed. Nothing was charged. Wait ${wait ?? 5}s before retrying - retrying sooner only extends the wait${reqLine}`;
      }
      return `No stock available right now. Nothing was charged. Try again in a minute or two, or pick a different service or plan${reqLine}`;
    case "KEEP_NOT_AVAILABLE":
      // The API's message says whether nothing was charged or the charge was refunded.
      return (
        `${apiMessage(err) ?? "This number cannot be kept for 30 days. Nothing was charged."} ` +
        `Calling again will not change that. If the user still wants a number for longer, offer a long-term rental ` +
        `(search_sms_services, then rent_number kind='rental') at its own price${reqLine}`
      );
    case "KEEP_IN_PROGRESS":
      return (
        `This number is already kept, or its keep is being set up, so nothing new was charged. Do not call keep_number again: ` +
        `read the verification with get_rental, whose kept_rental_id is the 30-day rental once it exists, or find it with list_orders kind='rental'${reqLine}`
      );
    case "RENEWAL_IN_PROGRESS":
      // Premium eSIMs: an earlier renewal is charged and still being confirmed.
      return (
        `A renewal of this eSIM is still being confirmed, so nothing was charged. Check get_esim_status: once renewal_pending is false, ` +
        `the term end shows whether that renewal landed. Renew again only if the user still wants another term${reqLine}`
      );
    case "CANCEL_WINDOW_NOT_OPEN":
      return `Cancellation is not available yet. ${wait ? `Try again in ${wait}s` : "Try again shortly"}${reqLine}`;
    case "CANCEL_NOT_ALLOWED":
      return `This can no longer be cancelled. A verification can only be cancelled before any SMS arrives (one that gets no SMS is refunded automatically when its window closes), and a long-term rental only within 60 minutes of purchase${reqLine}`;
    case "IDEMPOTENCY_REPLAY_IN_FLIGHT":
      return `The original request is still being processed and may still complete, including its charge. Do not repeat it: wait ${wait ?? 5}s, then ${CHECK_BEFORE_REBUY}${reqLine}`;
    case "PROVIDER_TIMEOUT":
    case "PROVISIONING_FAILED":
      return `The order could not be completed, and its charge was refunded to your balance. You can retry${reqLine}`;
    case "SERVICE_UNAVAILABLE":
      // A Premium eSIM's price changed while the order was placed: refused,
      // nothing charged.
      if (err.details?.reason === "price_changed") {
        return (
          `The price changed while this was being placed, so nothing was charged or changed. Check the current price again ` +
          `(search_esim_plans with premium=true for a purchase, get_esim_status for a renewal or auto-renew), show it to the user, ` +
          `and only with their go-ahead call this tool again with it as max_price_cents${reqLine}`
        );
      }
      // VoidMob paused buying through app connections: refused before
      // anything ran. Matched by its reason only; any other 503 keeps the
      // API's own message.
      if (err.details?.reason === "connected_app_purchases_paused") {
        const minutes = wait ? Math.max(1, Math.round(wait / 60)) : undefined;
        return (
          `Purchases through connected apps are paused right now, so nothing was charged. ` +
          `Try again later${minutes ? ` (in about ${minutes} minute${minutes === 1 ? "" : "s"})` : ""}${reqLine}`
        );
      }
      return `${err.message ?? err.code}${reqLine}`;
    case "PROVIDER_ERROR":
      return `Temporary service error. Please retry shortly${reqLine}`;
    case "INTERNAL_ERROR":
      return write
        ? `Unexpected error. Before retrying, ${CHECK_BEFORE_REBUY}; if this persists, contact support${reqLine}`
        : `Unexpected error. Please retry; if this persists, contact support${reqLine}`;
    case "UNKNOWN_ERROR":
      // No API envelope: a gateway answered, not the API, so a write's outcome is unknown.
      if (write) return `${UNCERTAIN_WRITE}${reqLine}`;
      return `${err.message ?? err.code}${reqLine}`;
    default:
      // Pass the API's white-labeled message through unchanged
      return `${err.message ?? err.code}${reqLine}`;
  }
}
