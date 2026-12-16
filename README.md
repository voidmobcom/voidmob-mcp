<p align="center">
  <a href="https://voidmob.com/mcp"><img src="https://raw.githubusercontent.com/voidmobcom/voidmob-mcp/main/assets/banner.png" alt="VoidMob MCP: SMS codes, mobile proxies and eSIMs. One URL for your AI agent: mcp.voidmob.com/mcp" width="100%"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@voidmob/mcp"><img src="https://img.shields.io/npm/v/@voidmob/mcp?color=8B5CF6&label=npm" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8B5CF6" alt="MIT license"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/node/v/@voidmob/mcp?color=8B5CF6" alt="Node version"></a>
</p>

# VoidMob MCP

Real mobile infrastructure for AI agents: US and UK non-VoIP numbers for SMS verification codes, private dedicated numbers, 4G/5G mobile proxies, travel eSIMs and Premium eSIMs (a long-term line with real phone numbers). 30 tools, paid from a prepaid USD balance, with permission levels and optional spending limits that VoidMob enforces on every purchase.

**Contents:** [Quick start](#quick-start) · [What your agent can do](#what-your-agent-can-do) · [Connect with one URL](#connect-with-one-url) · [Run locally](#run-locally) · [How money works](#how-money-works) · [Owner controls](#owner-controls) · [Tools](#tools) · [Agent skill](#agent-skill) · [Configuration](#configuration)

## Quick start

| Way | What to do | You need |
|---|---|---|
| **Hosted** (recommended) | Add `https://mcp.voidmob.com/mcp` to your AI app and sign in | A VoidMob account (you can create it in the sign-in window) |
| **Sandbox** | Add `https://mcp.voidmob.com/sandbox/<your-own-random-id>` | Nothing: mock data, a $500 play balance, nothing charged |
| **Local** | `npx -y @voidmob/mcp@latest` | An API key in `VOIDMOB_API_KEY` |

Fund the balance with crypto at [dashboard.voidmob.com/wallet](https://dashboard.voidmob.com/wallet), or let the agent create a deposit (`create_deposit`) and pay it from your wallet.

## What your agent can do

| Service | What the agent does | Try asking |
|---|---|---|
| **SMS verifications** | Rents a real US or UK non-VoIP number and waits for the code. Refunded automatically if no SMS arrives | *Get me a UK number for a Telegram verification* |
| **Long-term rentals** | Keeps a US or UK number for one service for 3, 7, 14 or 30 days, for repeat codes. A verification's number can also be kept for 30 days once its code arrives | *Rent a Telegram number for 7 days* |
| **Dedicated numbers** | A private monthly number in several countries that receives SMS from any service | *Which countries have a dedicated number in stock?* |
| **Mobile proxies** | 4G/5G carrier IPs targeted by country, city or carrier; rotating or dedicated; HTTP or SOCKS5 | *Set up a mobile proxy in Germany* |
| **eSIMs** | Travel data plans worldwide, with the install QR and top-ups. Or a Premium eSIM: one long-term line for 1, 6 or 12 months with unlimited data through the Private Gateway and real phone numbers | *Find an eSIM covering Europe with 5 GB for two weeks* |
| **Deposits** | Opens a crypto deposit to your own balance and gives the exact amount and address | *Add $50 to my balance in USDC* |

The agent quotes every purchase and asks before buying, unless you turned on [buy without asking](#what-you-choose-when-you-connect) within a daily limit.

## Connect with one URL

```
https://mcp.voidmob.com/mcp
```

Add it as a remote MCP server (streamable HTTP), then sign in with your VoidMob account when asked. Nothing to install and no API key to paste.

| Client | How to add it |
|---|---|
| Claude Code | `claude mcp add --transport http voidmob https://mcp.voidmob.com/mcp`, then run `/mcp` and choose VoidMob to sign in |
| claude.ai and Claude Desktop | Settings > Connectors > Add custom connector, paste the URL, then Connect |
| ChatGPT | Turn on Developer mode (Settings > Apps & Connectors > Advanced), create a connector with the URL and OAuth sign-in |
| Cursor | In `~/.cursor/mcp.json` add `"voidmob": { "url": "https://mcp.voidmob.com/mcp" }` under `mcpServers`, then sign in from the MCP settings |
| VS Code | In `.vscode/mcp.json` add `"voidmob": { "type": "http", "url": "https://mcp.voidmob.com/mcp" }` under `servers`, then start it and sign in |
| Perplexity | Settings > Connectors > Add custom connector (remote), paste the URL, then sign in |

Menu names change between app versions: look for "custom connector" or "remote MCP server". Step-by-step guides: [voidmob.com/mcp](https://voidmob.com/mcp) and [voidmob.com/integrations](https://voidmob.com/integrations). A client without sign-in support can send an API key instead: `Authorization: Bearer vmk_live_...`.

### What you choose when you connect

| Level | The agent can |
|---|---|
| **View** | Look up prices, the balance and orders |
| **Manage** | Also create deposits, cancel, reuse a number for free, rotate IPs, manage proxy lists, reset proxy passwords, read a Premium eSIM's install code, turn auto-renew off |
| **Buy** | Also every purchase, renewal and top-up |

- **Apps VoidMob does not recognize start at View.** The agent only sees the tools its level allows.
- **Optional spending limits:** a maximum per order and a daily limit over a rolling 24 hours, net of refunds. Both are off by default. VoidMob enforces them on every purchase, so they hold whatever the app or agent does.
- **Buy without asking:** off by default and needs a daily limit. It only changes the server's instructions: the agent may buy without asking first, still quotes the price and reports every purchase. Your chat app's own approval prompts are a separate setting in that app.

Manage connected apps at [dashboard.voidmob.com/account/connected-apps](https://dashboard.voidmob.com/account/connected-apps): change the level or limits, or disconnect.

- Up to 10 apps per account, and every new connection sends a security email.
- An app is disconnected after 90 days unused or when your login email changes.
- Apps can never turn auto-renew on, create IP-whitelist proxy lists or create webhook endpoints. Do those in the dashboard or with an API key.

### Try it without an account

```
https://mcp.voidmob.com/sandbox/<any-random-id-of-16-or-more-letters-and-digits>
```

No sign-in, mock data, a $500 play balance, nothing charged. Make up your own id (16 or more letters, digits, `-` or `_`) and keep it private: that playground keeps its state. The bare `https://mcp.voidmob.com/sandbox` starts from fresh demo data on every call.

## Run locally

1. Generate an API key at [dashboard.voidmob.com/developers/api-keys](https://dashboard.voidmob.com/developers/api-keys) (keys are 32-char secrets prefixed `vmk_live_`).
2. Add the server to your client (below), with the key as `VOIDMOB_API_KEY`.
3. Optional: set a permission level and spending limits on the key in the dashboard, and per-process limits with the [owner controls](#owner-controls).

No key yet? `VOIDMOB_SANDBOX=1 npx -y @voidmob/mcp@latest` boots in-memory mocks with a $500 play balance; state resets on restart.

The `@latest` in the install commands makes npx check for a new release each time the server starts. Without it, npm before 9.6.5, or a global install, keeps running the first version it downloaded. To pin a version you have reviewed, write the version instead (e.g. `@voidmob/mcp@2.3.0`).

<details>
<summary><b>Claude Code</b></summary>

As a plugin (MCP server + skill in one install; the dialog stores your key as a secret and offers sandbox, read-only and spending limits):

```
/plugin marketplace add voidmobcom/voidmob-plugin
/plugin install voidmob@voidmob
```

Or the MCP server alone:

```bash
claude mcp add voidmob -s user -e VOIDMOB_API_KEY=vmk_live_... -- npx -y @voidmob/mcp@latest
```

`-s user` makes the server available in every project; the key goes after `-e` and before `--`. The same plugin also installs in Codex and Gemini CLI: see [voidmob-plugin](https://github.com/voidmobcom/voidmob-plugin).

</details>

<details>
<summary><b>Cursor</b></summary>

Add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "voidmob": {
      "command": "npx",
      "args": ["-y", "@voidmob/mcp@latest"],
      "env": { "VOIDMOB_API_KEY": "vmk_live_..." }
    }
  }
}
```

</details>

<details>
<summary><b>Claude Desktop</b></summary>

**One-click bundle.** Download `voidmob-mcp.mcpb` from the [latest GitHub release](https://github.com/voidmobcom/voidmob-mcp/releases/latest) and open it (or drag it into Claude Desktop, or use Settings > Extensions > Advanced > Install Extension). Claude Desktop asks for the settings: API key (stored securely), sandbox mode, read-only, max per order, session budget and buy without asking (see [Owner controls](#owner-controls)). Build it yourself with `npm run pack:mcpb`.

**Or by config file.** Open Settings > Developer > Edit Config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows) and add:

```json
{
  "mcpServers": {
    "voidmob": {
      "command": "npx",
      "args": ["-y", "@voidmob/mcp@latest"],
      "env": { "VOIDMOB_API_KEY": "vmk_live_..." }
    }
  }
}
```

</details>

<details>
<summary><b>VS Code</b></summary>

Add to `.vscode/mcp.json` (VS Code prompts for the key once and stores it securely):

```json
{
  "inputs": [
    { "type": "promptString", "id": "voidmob-api-key", "description": "VoidMob API key (vmk_live_...)", "password": true }
  ],
  "servers": {
    "voidmob": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@voidmob/mcp@latest"],
      "env": { "VOIDMOB_API_KEY": "${input:voidmob-api-key}" }
    }
  }
}
```

</details>

<details>
<summary><b>Windsurf (Devin Desktop)</b></summary>

Open the MCP config from the Cascade panel menu (Open MCP config file). Current Devin Desktop builds keep it at `~/.config/devin/mcp_config.json` (Windows: `%APPDATA%\devin\mcp_config.json`); Windsurf builds from before the rename use `~/.codeium/windsurf/mcp_config.json`. Add:

```json
{
  "mcpServers": {
    "voidmob": {
      "command": "npx",
      "args": ["-y", "@voidmob/mcp@latest"],
      "env": { "VOIDMOB_API_KEY": "vmk_live_..." }
    }
  }
}
```

</details>

<details>
<summary><b>Codex CLI</b></summary>

```bash
codex mcp add voidmob --env VOIDMOB_API_KEY=vmk_live_... -- npx -y @voidmob/mcp@latest
```

Or add to `~/.codex/config.toml` (shared by the Codex CLI, the IDE extension and the ChatGPT desktop app):

```toml
[mcp_servers.voidmob]
command = "npx"
args = ["-y", "@voidmob/mcp@latest"]
env = { VOIDMOB_API_KEY = "vmk_live_..." }
```

</details>

<details>
<summary><b>Gemini CLI</b></summary>

Add to `~/.gemini/settings.json`, and export `VOIDMOB_API_KEY` in your shell (Gemini CLI hides variables named like a key from MCP servers unless the server's `env` lists them):

```json
{
  "mcpServers": {
    "voidmob": {
      "command": "npx",
      "args": ["-y", "@voidmob/mcp@latest"],
      "env": { "VOIDMOB_API_KEY": "$VOIDMOB_API_KEY" }
    }
  }
}
```

</details>

<details>
<summary><b>OpenClaw</b></summary>

Put `VOIDMOB_API_KEY=vmk_live_...` in `~/.openclaw/.env`, then:

```bash
openclaw mcp set voidmob '{"command":"npx","args":["-y","@voidmob/mcp@latest"],"env":{"VOIDMOB_API_KEY":"${VOIDMOB_API_KEY}"}}'
openclaw mcp doctor voidmob --probe
```

Or use the [agent skill](#agent-skill). Guide: [voidmob.com/integrations/openclaw](https://voidmob.com/integrations/openclaw).

</details>

<details>
<summary><b>Hermes Agent</b></summary>

Put `VOIDMOB_API_KEY=vmk_live_...` in `~/.hermes/.env` and add to `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  voidmob:
    command: "npx"
    args: ["-y", "@voidmob/mcp@latest"]
    env:
      VOIDMOB_API_KEY: "${VOIDMOB_API_KEY}"
```

Or use the [agent skill](#agent-skill). Guide: [voidmob.com/integrations/hermes-agent](https://voidmob.com/integrations/hermes-agent).

</details>

<details>
<summary><b>Pi</b></summary>

```bash
pi mcp add voidmob --env VOIDMOB_API_KEY='${VOIDMOB_API_KEY}' -- npx -y @voidmob/mcp@latest
pi mcp list
```

The single quotes keep `${VOIDMOB_API_KEY}` as a reference that Pi reads from your shell. Guide: [voidmob.com/integrations/pi-coding-agent](https://voidmob.com/integrations/pi-coding-agent).

</details>

<details>
<summary><b>Grok Bot</b></summary>

1. In your Bot's **Secrets**, add a secret named `VOIDMOB_API_KEY` with your key as the value.
2. In chat, send: *Read https://voidmob.com/skill.md and follow it. My VoidMob API key is in the VOIDMOB_API_KEY secret.*

The skill runs the REST API with curl on the Bot's computer and reads the secret by name. A custom MCP server of the Command type running `npx -y @voidmob/mcp@latest` is another route to try; xAI's docs point servers that need secrets to remote HTTPS, so if the server cannot read the key, use the skill. Never paste the key itself into a chat. Guide: [voidmob.com/integrations/grok-bot](https://voidmob.com/integrations/grok-bot).

</details>

## How money works

- **Prepaid balance.** Everything is paid from your USD balance, topped up with crypto in the [dashboard](https://dashboard.voidmob.com/wallet). An agent or script can create a deposit and get the address (`create_deposit`). Payment comes from a crypto wallet: yours, or your own automation's. Keep on the balance only what an agent may spend, or set [spending limits](#what-you-choose-when-you-connect).
- **You approve the price.** Every buy, renewal, top-up, paid reuse and kept number, and turning a Premium eSIM's auto-renew on, carries `max_price_cents`, the price you approved. If the live price is higher, nothing is charged and the agent asks you again with the new price. Every result shows what was charged.
- **No double charges.** Every purchase carries an idempotency key, so a retry after a dropped connection is never charged twice.
- **Uncertain result?** The tool says the purchase may have gone through. Check `list_orders`, the matching get tool or `get_account` before buying again.

| Service | Refunds and cancellation |
|---|---|
| SMS verification | Open for up to 15 minutes; several codes can arrive. No SMS: refunded automatically. Cancel before any SMS for a full refund (frequent cancellations can pause SMS buying for a while) |
| Long-term rental | Full refund if cancelled within 60 minutes of purchase. A UK rental with auto-renew on pays its next term 5 days before it ends |
| Kept number | A flat $10.00 for 30 days, not refundable. Auto-renew starts off |
| Dedicated number | Billed monthly, no cancellation. Leave auto-renew off and it expires at the end of the month |
| eSIM | Can't be cancelled from the MCP once issued. Contact support if one was bought by mistake and never installed |
| Premium eSIM | A final sale: the term starts at purchase, not at install, and a purchase or renewal can't be cancelled. If one can't be set up, the full charge goes back to your balance |
| Proxy | Refunded automatically if it can't be provisioned |

## Owner controls

Optional limits for whoever runs the server locally. They work in live and sandbox mode, a refusal charges nothing, and they stack with the API key's own level and limits: the stricter one wins.

| Env var | Effect |
|---|---|
| `VOIDMOB_READ_ONLY=1` | View only: tools that spend or change anything are not loaded |
| `VOIDMOB_MAX_ORDER_CENTS=2500` | Refuses any purchase, renewal, top-up, paid reuse or kept number above $25 before it is sent, and auto-renew whose renewal would cost more |
| `VOIDMOB_BUDGET_CENTS=5000` | A $50 running limit for this server process. An unclear outcome counts at its full approved price; a purchase that could go over is refused, and auto-renew can't be turned on. A session safety net, not an account limit: it resets on restart and doesn't see purchases made elsewhere |
| `VOIDMOB_AUTONOMOUS=1` | Auto-mode: the agent may buy without asking, inside the limits, and reports every purchase. Needs `VOIDMOB_BUDGET_CENTS` or a daily limit on the key. It only changes the instructions; every limit still applies. A key with auto-mode on in the dashboard gets the same |
| `VOIDMOB_TOOLSETS=sms,esim` | Loads only these groups for less context: `sms`, `numbers` (dedicated numbers), `esim`, `proxy`. Account, deposit and order tools always load; `get_geo` comes with `proxy` |

`get_account` shows the level, the limits in force and what's left. A malformed value stops the server instead of being ignored.

## Tools

30 tools in six groups: 11 need View, 8 Manage and 11 Buy (see [permission levels](#what-you-choose-when-you-connect)). A server loads only the tools its level allows, and a call above it is refused with nothing charged. Every tool returns text plus `structuredContent` matching its `outputSchema`.

### Account and deposits (3)

| Tool | Level | Description |
|---|---|---|
| `get_account` | View | Balance, rate limits, account id, and the access level and spending limits in force with a deposit link |
| `create_deposit` | Manage | Add funds with crypto: the exact amount, network, address and deadline to pay, and the payment window where you can check the address. Spends nothing |
| `get_deposit` | View | A deposit's status, how much more to send if it is underpaid, and what was credited; without an id, the coins with their minimums and the 5 newest deposits |

### SMS (8)

| Tool | Level | Description |
|---|---|---|
| `search_sms_services` | View | List US or UK services (`country`) with prices; a UK service has its own id |
| `rent_number` | Buy | Rent a US or UK number (the service id decides): one-time verification (15 min, refunded if no SMS) or long-term rental; takes `max_price_cents` |
| `get_rental` | View | Read a verification, rental or dedicated number (`ded_`): status, the latest code and received messages; `wait_seconds` waits for a verification's code or a number's next SMS |
| `cancel_rental` | Manage | Cancel a verification (before any SMS) or long-term rental (within 60 min), with a full refund |
| `reuse_number` | Manage (paid reuse: Buy) | Free or paid reuse of an earlier verification's number (paid: `max_price_cents`) |
| `keep_number` | Buy | Keep a verification's number as a 30-day rental for a flat $10.00, within 24 hours of its code (not refundable, auto-renew off); takes `max_price_cents` |
| `re_rent_rental` | Buy | Re-rent an expired long-term rental's number for another period; takes `max_price_cents` |
| `toggle_auto_renew` | Manage (turning on: Buy) | Turn auto-renewal on or off for a rental, dedicated number, dedicated proxy (`prx_`) or Premium eSIM (`pes_`, turning on takes `max_price_cents`); on a UK rental in its last 5 days, turning on charges the next term at once (`max_price_cents` caps it) |

### Dedicated numbers (2)

| Tool | Level | Description |
|---|---|---|
| `search_dedicated_countries` | View | Countries, monthly prices, and stock |
| `purchase_dedicated_number` | Buy | Buy a private all-services monthly number; takes `max_price_cents` |

Read a number's received SMS with `get_rental` (`wait_seconds` waits for the next one) and set its auto-renew with `toggle_auto_renew`.

### eSIM (7)

| Tool | Level | Description |
|---|---|---|
| `search_esim_plans` | View | Find global data plans; `premium=true` lists the Premium eSIM plans with your prices |
| `purchase_esim` | Buy | Buy a plan; takes `max_price_cents` |
| `get_esim_status` | View | Status, install details (LPA string) and data usage across all packages; `include_qr` adds the activation QR as an inline image. A Premium eSIM (`pes_`) shows its term, renewal prices and auto-renew; `include_numbers` adds its numbers |
| `topup_esim` | Buy | Browse top-ups, or buy one with `max_price_cents` |
| `purchase_premium_esim` | Buy | Buy a Premium eSIM for 1, 6 or 12 months, a final sale; takes `max_price_cents` and asks the user first, even in auto-mode |
| `renew_premium_esim` | Buy | Renew a Premium eSIM for its term or a longer one; takes `max_price_cents` and asks the user first, even in auto-mode |
| `get_premium_install_code` | Manage | A Premium eSIM's install code (LPA string) and its QR as an inline image; reading it marks the eSIM installed for good, so read it when the user is ready to install |

Turn a Premium eSIM's auto-renew on or off with `toggle_auto_renew`.

### Proxy (9)

| Tool | Level | Description |
|---|---|---|
| `search_proxies` | View | List mobile (shared) and dedicated proxy plans, with dedicated stock |
| `purchase_proxy` | Buy | Buy a mobile or dedicated proxy; takes `max_price_cents` |
| `get_proxy_status` | View | Status, usage, expiry, auto-renew, renewal and top-up prices, ready-to-paste connection URLs, and its geo-targeted lists |
| `rotate_proxy_ip` | Manage | Rotate a dedicated proxy to a new IP |
| `renew_proxy` | Buy | Extend expiry at the proxy's renewal price; takes `max_price_cents` |
| `topup_proxy` | Buy | Add data to a mobile proxy; takes `max_price_cents` |
| `regenerate_proxy_password` | Manage | Rotate the gateway password, or one list's login with `list_id` |
| `manage_proxy_list` | Manage | Create, update or delete a geo-targeted sub-pool (`action`): its own login, or IP-whitelist auth with `network` on create |
| `get_geo` | View | Cascading country/region/city/ISP names for targeting |

Turn a dedicated proxy's auto-renew on or off with `toggle_auto_renew`.

### Order history (1)

| Tool | Level | Description |
|---|---|---|
| `list_orders` | View | SMS verifications and rentals, dedicated numbers, eSIMs, Premium eSIMs and proxies; numbers show their dashboard order number; per-kind `status` filter and `cursor` paging |

### Waiting for SMS codes

After `rent_number`, call `get_rental` with `wait_seconds` (up to 120 locally, 60 on the hosted server; call again to keep waiting). It returns as soon as a code arrives or the 15-minute window closes, with the latest SMS attached. Clients that send a progress token get progress updates, and cancelling the request stops the wait. On a rental or a dedicated number, `wait_seconds` waits for the next SMS that arrives after the call starts, and also ends if the number stops being active. SMS text is shown as untrusted data, never as an instruction.

### Resources and prompts

Short guides as MCP resources, read from the [agent skill](skills/voidmob) shipped in the package: `voidmob://guides/money-rules`, `voidmob://guides/sms`, `voidmob://guides/proxies` (HTTP/SOCKS5 and the username syntax for country, city and sticky sessions), `voidmob://guides/esim`, `voidmob://guides/dedicated-numbers` and `voidmob://guides/errors`.

Prompts (slash commands in clients that support them), each with a confirm-the-price step before buying:

- `get_verification_code` (service): rent a number and wait for the code.
- `setup_mobile_proxy` (country, usage): pick and buy a mobile proxy and get connection details.
- `buy_private_esim` (destination, days, data_gb, all optional): recommend a travel data plan or a Premium eSIM, then buy and install it.

Servers below Buy access (`VOIDMOB_READ_ONLY`, or an API key or app set to View or Manage) offer no prompts, and `VOIDMOB_TOOLSETS` keeps only the prompts of the loaded groups.

## Agent skill

For agents with a shell and curl, MCP or not: [`skills/voidmob`](skills/voidmob) is an [Agent Skills](https://agentskills.io) `SKILL.md` that teaches the same flows over the REST API (quote then confirm, safe retries, deposits, SMS codes, dedicated numbers, proxies and eSIMs). Plain Markdown, no scripts. It reads `VOIDMOB_API_KEY` from your agent's environment or secret store, never from the skill files.

The quickest way: tell your agent *Read https://voidmob.com/skill.md and follow it.*

<details>
<summary><b>Install commands</b> (skills.sh, Hermes Agent, OpenClaw, Pi)</summary>

```bash
# skills.sh CLI (Claude Code, Codex, Cursor, OpenClaw, Hermes and more)
npx skills add voidmobcom/voidmob-mcp --skill voidmob
# or from voidmob.com
npx skills add https://voidmob.com --skill voidmob

# Hermes Agent (use the full well-known address, not the voidmob.com/skill.md short link,
# so the skill's reference files resolve)
hermes skills install well-known:https://voidmob.com/.well-known/skills/voidmob
# or
hermes skills install voidmobcom/voidmob-mcp/skills/voidmob

# OpenClaw
npx skills add voidmobcom/voidmob-mcp --skill voidmob -a openclaw -g

# Pi (skill only, from the npm package)
pi install npm:@voidmob/mcp
```

On Hermes, also list the key under `terminal.env_passthrough` in `~/.hermes/config.yaml` so the skill's curl calls receive it.

</details>

## Configuration

| Env var | Purpose | Required |
|---|---|---|
| `VOIDMOB_API_KEY` | Your API key (`vmk_live_...`) | Live mode |
| `VOIDMOB_SANDBOX` | `1` = mock data and a $500 play balance, no key needed | No |
| `VOIDMOB_DEBUG` | `1` = log requests to stderr | No |
| `VOIDMOB_BASE_URL` | Override the API host (advanced; `https://` only, plain `http://` for localhost) | No |

Access and spending limits (`VOIDMOB_READ_ONLY`, `VOIDMOB_MAX_ORDER_CENTS`, `VOIDMOB_BUDGET_CENTS`, `VOIDMOB_AUTONOMOUS`, `VOIDMOB_TOOLSETS`) are under [Owner controls](#owner-controls).

Every app using one API key shares the account's rate limit. On `RATE_LIMITED`, back off and retry.

---

<p align="center">
  <a href="https://voidmob.com">Website</a> · <a href="https://voidmob.com/docs">Docs</a> · <a href="https://voidmob.com/mcp">MCP</a> · <a href="https://dashboard.voidmob.com/api-reference">API reference</a> · MIT License
</p>
