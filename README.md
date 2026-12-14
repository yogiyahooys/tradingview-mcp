# TradingView MCP server

An [MCP](https://modelcontextprotocol.io) server that gives Claude (or any MCP client) **129 tools** covering what you can do on tradingview.com:

- quotes, candles and symbol info
- screeners on every market
- indicators, strategy backtests and Pine Script
- alerts, watchlists, chart layouts and drawings
- ideas, Minds and chats
- portfolios and paper trading

It runs 24/7 on **Cloudflare Workers' free plan**. Nothing runs on your computer, it needs no card, and it is never billed.

```
Claude ──HTTPS──▶ Cloudflare Worker (this repo) ──▶ TradingView (HTTP APIs + data websocket)
                        │
                        └─ your TradingView session cookies, stored as Worker secrets
```

- [What you can do](#what-you-can-do)
- [Deploy to Cloudflare (free, 24/7)](#deploy-to-cloudflare-free-247)
- [Connect your TradingView account](#connect-your-tradingview-account)
- [Add it to Claude](#add-it-to-claude)
- [Configuration](#configuration)
- [Other ways to run it](#other-ways-to-run-it)
- [Safety](#safety)
- [Development](#development)
- [Why Cloudflare Workers](#why-cloudflare-workers)

## What you can do

The full list, with every argument, is in **[docs/TOOLS.md](docs/TOOLS.md)**.

| Area | Tools | Examples |
|---|---|---|
| Account | 8 | connection status, sign in with cookies, profile, notifications, reputation |
| Market data | 10 | quotes, OHLCV candles (any timeframe), symbol info, fundamentals, technical ratings, options chains, futures contracts, symbol search, comparisons, macro-economic series |
| Screeners | 8 | stock / crypto / forex / futures / bond screeners with any of ~3,800 fields, market movers, sector performance, saved screens, Pine Screener |
| Calendars | 4 | earnings, dividends, IPOs, economic events |
| News | 4 | headlines by symbol or market, full stories, top stories, news filters |
| Indicators | 4 | values of any built-in or community indicator, strategy backtests with the full report, indicator search |
| Pine Script | 13 | compile, run any Pine source on any symbol, convert to v6, list/read/save/rename/delete your scripts, versions, access lists, built-ins, published-script source |
| Alerts | 13 | list, create (price, indicator, advanced conditions), modify, stop, restart, clone, delete, alert log, offline fires |
| Watchlists | 13 | list, quotes, create, add/remove/replace symbols, sections, sort, rename, flags (colors), active list, delete |
| Charts | 15 | layouts (list, read, save, clone, share, favorite, delete), drawings (read, save, delete), study and drawing templates |
| Community | 22 | ideas (read, list, comment, like, delete), Minds, community scripts, script access management, profiles, follows, ignore list, chats |
| Portfolios | 6 | portfolios, holdings and performance, transactions (trades, cash, dividends, splits) |
| Paper trading | 9 | accounts, positions, P&L, market/limit/stop orders with brackets, modify/cancel, close/reverse positions, history |

Public market data works without an account. Everything personal (alerts, watchlists, layouts, portfolios, paper trading…) uses **your** TradingView account through its session cookies.

## Deploy to Cloudflare (free, 24/7)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/adhabnr-ux/TRADINGVIEW-MCP)

**One click, from any browser, phone included.** No API token, no terminal, nothing installed.

1. Get your two TradingView cookies first (see [Connect your TradingView account](#connect-your-tradingview-account)). It takes a minute.
2. Click the button above.
3. Sign in to Cloudflare, or create a free account (email only, no card).
4. Sign in to GitHub when asked. Cloudflare copies this repo into your account, so it can redeploy when you push changes.
5. Fill in the three secrets on the page:
   - `MCP_SECRET`: any long random password you make up. It becomes part of your connector URL.
   - `TV_SESSIONID` and `TV_SESSIONID_SIGN`: your two TradingView cookies. No cookies yet (on a phone, say)? Type `none` in both. Public market data works at once, and you can connect the account later.
6. Click **Create and deploy**. Cloudflare builds the Worker and creates its free KV namespace. About a minute later it shows your URL: `https://tradingview-mcp.<your-subdomain>.workers.dev`.
7. Check it: open `https://tradingview-mcp.<your-subdomain>.workers.dev/health`. It should show `"status":"ok"` and `"account":"configured"`.

You can change a secret later in the Cloudflare dashboard: Workers & Pages → tradingview-mcp → Settings → Variables and Secrets. The change applies at once, with no redeploy.

### Alternative: deploy from a terminal

With Node.js 20+:

```bash
git clone https://github.com/adhabnr-ux/TRADINGVIEW-MCP.git
cd TRADINGVIEW-MCP
npm install
npx wrangler login                   # opens the browser once; no API token needed
npm run deploy                       # prints https://tradingview-mcp.<you>.workers.dev
npx wrangler secret put MCP_SECRET   # each command prompts for the value
npx wrangler secret put TV_SESSIONID
npx wrangler secret put TV_SESSIONID_SIGN
```

### Alternative: deploy with GitHub Actions

The workflow in [.github/workflows/deploy.yml](.github/workflows/deploy.yml) deploys on every push to `main`, and can also be run by hand from the Actions tab. It needs a Cloudflare API token:

1. In Cloudflare, create an API token: My Profile → API Tokens → Create Token → template **"Edit Cloudflare Workers"**.
2. In the GitHub repo, open Settings → Secrets and variables → Actions, and add:
   - `CLOUDFLARE_API_TOKEN`: the token.
   - `MCP_SECRET`, `TV_SESSIONID`, `TV_SESSIONID_SIGN`: optional. When present, they are pushed to the Worker as secrets on every deploy.
3. Push to `main`, or run the "Deploy to Cloudflare" workflow.

## Connect your TradingView account

TradingView has no public API keys. The server acts as your browser session, using two cookies:

1. Sign in on [tradingview.com](https://www.tradingview.com) in Chrome, Edge or Firefox.
2. Open DevTools (F12) → **Application** (Firefox: **Storage**) → **Cookies** → `https://www.tradingview.com`.
3. Copy the values of **`sessionid`** and **`sessionid_sign`**.
4. Store them as the `TV_SESSIONID` and `TV_SESSIONID_SIGN` secrets (above).

The session lasts for months. If account tools start answering `AUTH_ERROR`, sign in again and update the two secrets.

> Signing out of TradingView in the browser ends that session. To keep the server's session independent, use a private window: sign in, copy the cookies, then close the window **without** signing out.

Alternatives:

- **`tv_set_session`**: give the two cookies to the tool in chat. They are stored in the Worker's KV.
- **`tv_login`**: sign in with username and password. It fails if TradingView asks for a CAPTCHA or 2FA.
- **`TV_USERNAME` / `TV_PASSWORD` secrets**: automatic sign-in, with the same limits as `tv_login`.

Secrets set on the server are preferred: then cookies and passwords never pass through a chat.

## Add it to Claude

Your connector URL is:

```
https://tradingview-mcp.<you>.workers.dev/mcp/<MCP_SECRET>
```

- **Claude (web, desktop, mobile)**: Settings → Connectors → **Add custom connector**. Give it a name ("TradingView") and paste the URL. No OAuth fields are needed.
- **Claude Code**: `claude mcp add --transport http tradingview https://tradingview-mcp.<you>.workers.dev/mcp/<MCP_SECRET>`
- **Other clients**: any client that speaks Streamable HTTP. The secret can also go in `Authorization: Bearer <MCP_SECRET>` instead of the path.

Then ask, for example:

- "What's AAPL doing today, and what's the technical rating on the 4h?"
- "Screen US stocks over $10B market cap with RSI under 30."
- "Add NVDA and AMD to my Tech watchlist."
- "Create an alert when BTCUSDT crosses 100k."
- "Backtest the MACD strategy on SPY daily."
- "Buy 10 TSLA in my paper account with a 5% stop loss."

## Configuration

| Name | Kind | Default | What it does |
|---|---|---|---|
| `MCP_SECRET` | secret | none | Protects the endpoint: clients must present it (`/mcp/<secret>`, Bearer token or `?key=`). **Set it**: without it, anyone with the URL can use your account. |
| `TV_SESSIONID` | secret | none | TradingView `sessionid` cookie. |
| `TV_SESSIONID_SIGN` | secret | none | TradingView `sessionid_sign` cookie. |
| `TV_USERNAME` / `TV_PASSWORD` | secret | none | Optional automatic sign-in, used when no session cookie is set. |
| `MCP_READ_ONLY` | var | `false` | `true` hides and refuses every tool that changes the account. Account-connection tools stay available. |
| `TV_WS_SERVER` | var | `data` | `prodata` streams from TradingView's paid-plan data server. |
| `MCP_MAX_OUTPUT_CHARS` | var | `120000` | Truncates very large tool results. |
| `TV_HTTP_TIMEOUT_MS` / `TV_WS_TIMEOUT_MS` | var | `20000` / `45000` | Timeouts for TradingView requests. |
| `SESSIONS` | KV binding | created on deploy | Keeps a session set with `tv_set_session` / `tv_login`. |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | env | none | Node server only: persist runtime sessions in Upstash Redis. |

Vars go in `wrangler.toml` under `[vars]`. Secrets go through `npx wrangler secret put NAME`, or the GitHub secrets of the deploy workflow.

## Other ways to run it

**Locally, over stdio** (Claude Desktop / Claude Code on your machine):

```bash
npm install && npm run build
claude mcp add tradingview -e TV_SESSIONID=... -e TV_SESSIONID_SIGN=... -- node /path/to/TRADINGVIEW-MCP/dist/src/stdio.js
```

Claude Desktop's `claude_desktop_config.json` takes the same command:

```json
{ "mcpServers": { "tradingview": { "command": "node", "args": ["/path/to/TRADINGVIEW-MCP/dist/src/stdio.js"], "env": { "TV_SESSIONID": "…", "TV_SESSIONID_SIGN": "…" } } } }
```

**Any Node host or container** (a VPS, Fly.io, a home server): `npm run build && npm start`, or use the [Dockerfile](Dockerfile):

```bash
docker build -t tradingview-mcp .
docker run -p 3000:3000 -e MCP_SECRET=... -e TV_SESSIONID=... -e TV_SESSIONID_SIGN=... tradingview-mcp
```

The Node server runs the same handler as the Worker, at `http://<host>:3000/mcp/<MCP_SECRET>`.

## Safety

- The endpoint is closed without `MCP_SECRET`, compared in constant time. The health page never shows the secret or the cookies.
- Cookies live in Cloudflare secrets: encrypted, write-only, never in this repo.
- Tools are annotated for MCP clients:
  - read tools: `readOnlyHint`
  - tools that delete or overwrite: `destructiveHint`, and they refuse to run without `confirm: true`
  - so Claude asks before it deletes anything
- `MCP_READ_ONLY=true` turns the server into a read-only window on your account.
- Paper trading only. The server has no tools for live broker orders.

## Development

```bash
npm install
npm test               # 200+ unit, protocol and transport tests (mocked TradingView)
npm run typecheck
npm run smoke          # live calls to TradingView, in-process (add --account with TV_SESSIONID set)
npm run smoke -- --url https://tradingview-mcp.<you>.workers.dev/mcp/<secret> --account   # against a deployment
npm run dev            # Node server on http://localhost:3000/mcp
npm run dev:worker     # the Worker in the local Workers runtime (wrangler dev)
npm run check          # gen + typecheck + tests + Worker bundle (what CI runs)
npm run docs           # regenerate docs/TOOLS.md
```

Layout:

- `src/tools/*`: the tools. One file per area, each tool declared with `defineTool`: zod input, access level, account requirement.
- `src/mcp/protocol.ts`: a small, dependency-free MCP (JSON-RPC 2.0) core. `tools/list` is pre-serialized at build time (`npm run gen` → `src/generated/tool-list.ts`), so a request costs well under a millisecond of CPU beyond TradingView's own work. That keeps each request within the Workers free plan's CPU budget.
- `src/mcp/http.ts`: the Streamable HTTP endpoint (stateless, JSON responses) on web-standard Request/Response. It is shared by `src/worker.ts` (Cloudflare) and `src/node-server.ts` (Node).
- `src/tv/*`: the TradingView HTTP client, session and account handling, and the scanner. `ws-fetch.ts` opens TradingView's data websocket through a fetch upgrade on Workers, which can send the `Origin` header TradingView requires.
- Market data over the websocket comes from [`@mathieuc/tradingview`](https://www.npmjs.com/package/@mathieuc/tradingview).

Adding a tool:

1. Add a `defineTool({...})` to the right file in `src/tools/` and export it in that file's list.
2. Run `npm run gen && npm run docs`.
3. Add a test in `test/`.

The registry test checks every tool's name, description, schema, and that it requires `confirm` if destructive.

## Why Cloudflare Workers

The host had to be free and always on, with no machine of yours running. Options considered in December 2026:

| Host | Free tier | Always on | Verdict |
|---|---|---|---|
| **Cloudflare Workers** | 100,000 requests/day, KV included, no card | yes, no cold-start sleep | **chosen**: going past the limits returns errors, never a bill |
| Vercel Hobby | generous | yes | works, but Hobby is for non-commercial use, and functions pause at the monthly limits |
| Render free | 750 h/month | no, sleeps after 15 min idle (about 1 min to wake) | too slow for a connector |
| Koyeb free | 1 small instance | no, sleeps after 1 h idle; card required | no |
| Hugging Face Spaces | free CPU Spaces | free Docker Spaces now need a PRO plan | no |
| GitHub Actions | free minutes | no inbound HTTP | cannot host a server |

The Node server and Dockerfile remain for anyone who prefers to self-host.

## License

[MIT](LICENSE). Not affiliated with TradingView. Use it with your own account and within TradingView's terms.
