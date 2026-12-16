import { z } from "zod";

// Input schemas for the opaque ids the API issues. The prefix routes the call;
// the charset (the API's own id alphabet) rules out "." / ".." path segments,
// which URL encoding alone cannot neutralize.
const BODY = "[A-Za-z0-9_-]{1,64}";

const idSchema = (pattern: string, expected: string) =>
  z.string().regex(new RegExp(`^(?:${pattern})$`), `Expected ${expected}`);

export const VerificationOrRentalId = idSchema(`(?:ver|ren)_${BODY}`, "a ver_... or ren_... id");
export const VerificationRentalOrDedicatedId = idSchema(`(?:ver|ren|ded)_${BODY}`, "a ver_..., ren_... or ded_... id");
export const VerificationId = idSchema(`ver_${BODY}`, "a ver_... id");
export const RentalId = idSchema(`ren_${BODY}`, "a ren_... id");
export const ServiceId = idSchema(`svc_${BODY}`, "a svc_... id from search_sms_services");
export const EsimId = idSchema(`esim_${BODY}`, "an esim_... id");
// A Premium eSIM: the API's own pattern (no underscore after the prefix).
const PREMIUM_ESIM = "pes_[A-Za-z0-9-]{1,64}";
export const PremiumEsimId = idSchema(PREMIUM_ESIM, "a pes_... id");
// get_esim_status reads either kind of eSIM.
export const AnyEsimId = idSchema(`esim_${BODY}|${PREMIUM_ESIM}`, "an esim_... or pes_... id");
export const EsimProductId = idSchema(`prod_${BODY}`, "a prod_... id");
export const ProxyPlanId = idSchema(`plan_${BODY}`, "a plan_... id from search_proxies");
// prx_<id>, or a legacy dashboard reference like PRX08781M (still accepted by the API).
const PROXY = `prx_${BODY}|PRX[A-Za-z0-9]{1,32}`;
export const ProxyId = idSchema(PROXY, "a prx_... id");
// Anything with auto-renew: a long-term rental, a dedicated number, a proxy or a Premium eSIM.
export const AutoRenewId = idSchema(`(?:ren|ded)_${BODY}|${PROXY}|${PREMIUM_ESIM}`, "a ren_..., ded_..., prx_... or pes_... id");
export const ProxyListId = idSchema(`list_${BODY}`, "a list_... id from get_proxy_status");
export const DepositId = idSchema(`dep_${BODY}`, "a dep_... id from create_deposit or get_deposit");
