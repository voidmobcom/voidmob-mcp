# eSIMs

Two products. **eSIM data plans**: prepaid mobile data for travel, installed on the user's phone by QR code or LPA string. **Premium eSIMs**: one long-term line with unlimited data and real phone numbers, paid per term ([Premium eSIMs](#premium-esims) below). Neither needs ID. Examples assume:

```bash
API=https://dashboard.voidmob.com/api/v1; H="Authorization: Bearer $VOIDMOB_API_KEY"
```

## Search

```bash
curl -sS -m 30 -H "$H" "$API/esim_products?countries=JP&sort=price_asc&limit=10"
curl -sS -m 30 -H "$H" "$API/esim_products?region=europe&min_data_gb=5&min_validity_days=14"
curl -sS -m 30 -H "$H" "$API/esim_products/prod_ABC123"     # one plan, fresh price
```

Filters: `countries` (comma-separated ISO codes, any case; plans covering at least one), `region` (`global`, `europe`, `asia`, `americas`, `africa`, `oceania`), `unlimited`, `min_data_gb`, `max_data_gb`, `min_validity_days`, `max_validity_days`, `supports_topup`, `has_5g`, `has_calls`, `search` (case-insensitive substring of the plan name, so a country or region name: `search=japan`, `search=europe`), `sort` (`price_asc` default, `price_desc`, `data_desc`, `validity_desc`), `limit` (1-100, default 50), `cursor`.

Each entry in `data.products` (or `data.product`):

| Field | Meaning |
|---|---|
| `id` | `prod_...`, pass as `product_id` |
| `title` | Plan name, from the countries it covers: `Japan`, `Australia, New Zealand`, `Europe · 36 countries` |
| `full_title` | The name with data and validity: `Japan · 15 GB · 30 days` |
| `countries`, `country_count`, `region` | Coverage |
| `data_limit_gb`, `data_unlimited` | Allowance |
| `validity_days` | Days valid, counted from activation |
| `features` | `has_5g`, `has_hotspot`, `has_calls`, `has_sms`, `supports_topup`, `phone_number_prefix`, `call_minutes`, `calls_unlimited` |
| `price_cents` | Your price |

Page with `data.next_cursor` until it is `null`. Before buying, confirm the destination is in `countries` and that the phone supports eSIM.

## Buy

Show the plan and `price_cents`, say it cannot be cancelled through the API once issued, get approval:

```bash
IDEM=$(uuidgen 2>/dev/null || openssl rand -hex 16); echo "Idempotency-Key: $IDEM"
curl -sS -m 90 -X POST "$API/esims" -H "$H" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $IDEM" -d '{"product_id":"prod_ABC123","max_price_cents":1500}'
```

`201` = ready (`status: "completed"`), `202` = still `processing`. Both return `data.esim`: `id` (`esim_...`), `status`, `iccid`, `activation_code`, `smdp_address`, `qr_code_url`, `data_limit_gb`, `validity_days`, `countries`, `charged_price_cents`, `expires_at`. Install fields are `null` while processing.

## Poll until completed

```bash
curl -sS -m 30 -H "$H" "$API/esims/esim_01HX9JKQP4M7YRVNBWCZ"
```

Back off 2, 4, 8 seconds, then every 15 seconds. Statuses: `processing`, `completed`, `expired`, `cancelled` (flagged for manual review, no automatic credit), `refunded` (wallet credited).

## Install details

- LPA string: `LPA:1$<smdp_address>$<activation_code>`. If `activation_code` already starts with `LPA:`, use it as-is.
- QR code (PNG, needs the auth header):

```bash
curl -sS -m 30 -H "$H" -o esim-qr.png "$API/esims/esim_01HX9JKQP4M7YRVNBWCZ/qr.png"
```

Give the user the QR image or the LPA string (or SM-DP+ address and activation code) to add in the phone's eSIM settings. These details install the eSIM, so share them only with the user.

## Usage

```bash
curl -sS -m 30 -H "$H" "$API/esims/esim_01HX9JKQP4M7YRVNBWCZ/usage"
```

`data.usage.esim_status` is the carrier-side state (`available` = installed, not used yet; `in_use`). `data.usage.packages[]`: `name` (like `full_title`: `Japan · 15 GB · 30 days`), `total_gb`, `used_gb`, `remaining_gb`, `percent_used`, `activation_date`, `expiration_date`. `503 USAGE_UNAVAILABLE` is transient; retry later.

## Top-ups

```bash
curl -sS -m 30 -H "$H" "$API/esims/esim_01HX9JKQP4M7YRVNBWCZ/topups"
```

`data.supports_topup` and `data.topups` (same shape as products, each named from the countries it covers). To buy one (charges the balance, ask first):

```bash
IDEM=$(uuidgen 2>/dev/null || openssl rand -hex 16); echo "Idempotency-Key: $IDEM"
curl -sS -m 90 -X POST "$API/esims/esim_01HX9JKQP4M7YRVNBWCZ/topups" -H "$H" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $IDEM" -d '{"product_id":"prod_TOPUP001","max_price_cents":800}'
```

A top-up adds data to the same installed eSIM; nothing to reinstall. `409 TOPUP_INCOMPATIBLE` = not a valid top-up for this eSIM; `409 PARENT_ORDER_NOT_ACTIVE` = the eSIM was cancelled or refunded, or every package on it has ended.

## List orders

```bash
curl -sS -m 30 -H "$H" "$API/esims?status=completed&status=processing&limit=20"
```

`data.esims`, `data.next_cursor`. Sorted by id ascending, so to find a recent order (for example after a lost purchase response) filter with `created_after=<ISO time shortly before the purchase>`. Other filters: `status` (repeatable), `is_topup`, `created_before`.

## Premium eSIMs

A Premium eSIM is one long-term line on one eSIM, paid per term of 1, 6 or 12 months: unlimited data that leaves through the Private Gateway (websites and apps see the gateway's IP and region, not the local network's; it is not a VPN and adds no encryption) and real phone numbers. Two plans: **Data** (`data`, its numbers receive SMS) and **Calls & Data** (`calls_data`, its numbers also make and receive calls). Ids are `pes_...`; Premium eSIMs never appear in `/esims` or `list_orders` kind `esim`.

MCP tools: `search_esim_plans` with `premium=true`, `purchase_premium_esim`, `get_esim_status` (`include_numbers`), `get_premium_install_code`, `renew_premium_esim`, `toggle_auto_renew`, `list_orders` with `kind='premium_esim'`.

### Plans

MCP: `search_esim_plans` with `premium=true`. curl:

```bash
curl -sS -m 30 -H "$H" "$API/premium_esim_plans"
```

`data.plans[]`: `plan_type`, `months`, `price_cents` (your price for one term), `numbers_included` (numbers the eSIM can hold at one time: 1, 3 or 5) and `available`. `data.number_countries[]` (`code`, `name`): where the first number can be.

### Buy

Show the plan, its price and the first number's country, and say that the term starts at purchase, not at install, and that it is a final sale: it cannot be cancelled. Get an explicit yes, even in auto-mode. MCP: `purchase_premium_esim` with `plan_type`, `months`, `number_country` and `max_price_cents` (required). curl:

```bash
IDEM=$(uuidgen 2>/dev/null || openssl rand -hex 16); echo "Idempotency-Key: $IDEM"
curl -sS -m 90 -X POST "$API/premium_esims" -H "$H" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $IDEM" -d '{"plan_type":"data","months":1,"number_country":"GB","max_price_cents":14900}'
```

`201` = `active`. `202` = `setting_up`: charged and being confirmed. That is not an error; poll it. `"auto_renew": true` turns auto-renew on with the purchase, capped at the price charged (ask first; an app connection can never do it). A price above `max_price_cents` is `409 PRICE_OVER_CAP` with nothing charged.

### Poll while setting up

MCP: `get_esim_status` with the `pes_` id. curl: `GET /premium_esims/{id}`. Leave a few seconds between reads until `status` is `active`. Do not buy again while it is `setting_up`. If it cannot be set up, it leaves the list (`404 ESIM_NOT_FOUND`) and the full charge goes back to the balance.

Statuses: `setting_up`, `active`, `ended` (the term is over; it can still be renewed), `closed` (it can no longer be renewed or managed; the user contacts support).

### Install code

Read it only when the user is ready to install: reading it marks the eSIM installed for good (`install_code_shown`). It needs Manage access and an `active` eSIM. MCP: `get_premium_install_code` returns the LPA string, the address and activation code, and the QR image (a server below Manage does not list it, and refuses it before any call). curl:

```bash
PES=pes_6f1c2a4e-8b3d-4e7a-9c15-2d4b8e0f7a31
curl -sS -m 30 -X POST -H "$H" "$API/premium_esims/$PES/install_code"                         # data.install.lpa
curl -sS -m 30 -X POST -H "$H" -o install-code.png "$API/premium_esims/$PES/install_code?format=png"   # QR image
```

Install with `lpa`, the text behind the QR. Treat it like a password: anyone who has it can install the eSIM, so give it only to the user and keep it out of logs.

### Numbers

MCP: `get_esim_status` with `include_numbers=true`. curl: `GET /premium_esims/{id}/numbers`. `numbers[]` has `number`, `country`, `capability` (`calls_sms` or `sms`) and `caller_id`; `allowance` has `in_use`, `allowed` and `additions_left`; `one_time_call` has `on` and `locked` (Calls & Data only). Adding or changing numbers, Caller ID and One-Time Call are done in the dashboard. Install code and numbers reads share a limit of 6 a minute per account (over MCP the install code counts twice: text and image).

### Renew

`renewal_options` on the eSIM lists each term it can be renewed for (its current length or longer) with your price (`Renew for` in `get_esim_status`). An `ended` eSIM can be renewed too. Quote it and get an explicit yes, even in auto-mode; a renewal cannot be cancelled. MCP: `renew_premium_esim` with `months` and `max_price_cents` (required). curl:

```bash
IDEM=$(uuidgen 2>/dev/null || openssl rand -hex 16); echo "Idempotency-Key: $IDEM"
curl -sS -m 90 -X POST "$API/premium_esims/$PES/renew" -H "$H" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $IDEM" -d '{"months":1,"max_price_cents":14900}'
```

`200` = `term_ends_at` moved. `202` = `renewal_pending: true`: charged and being confirmed, not an error; poll until `renewal_pending` is `false`. `409 RENEWAL_IN_PROGRESS` = an earlier renewal is still being confirmed and nothing was charged: check the eSIM before renewing again.

### Auto-renew

With auto-renew on, the eSIM renews the same term 24 hours before it ends, charging at most `auto_renew.cap_cents`; if the price rises above the cap, auto-renew turns itself off (`off_reason: price`) instead of charging more. Turning it on means future charges: ask first, and pass the current term's renewal price as `max_price_cents`. On needs Buy access, and an app connection can never turn it on (the owner does that in the dashboard); off needs Manage. MCP: `toggle_auto_renew` with the `pes_` id (`max_price_cents` is required to turn it on). curl: `POST /premium_esims/{id}/auto_renew` with `{"enabled":true,"max_price_cents":14900}` or `{"enabled":false}`.

### List

MCP: `list_orders` with `kind='premium_esim'` (statuses `setting_up`, `active`, `ended`, `closed`; a status filter applies per page, so keep paging past an empty one). curl: `GET /premium_esims?limit=20`, newest first, with `next_cursor`.

### Sandbox

The MCP sandbox sells the six plans with a $500 play balance, enough for a 1-month term. A 6- or 12-month term needs a sandbox deposit first (`create_deposit`).
