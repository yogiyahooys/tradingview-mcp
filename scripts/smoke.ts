/**
 * Live smoke test: calls tools against the real TradingView services through a
 * full MCP client ↔ server round-trip.
 *
 *   npm run smoke                     # in-process server, public tools
 *   npm run smoke -- --account        # also the account tools (needs TV_SESSIONID…)
 *   npm run smoke -- --url https://<worker>.<you>.workers.dev/mcp/<secret> [--account]
 *
 * Only read tools run; nothing in the account is changed.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../src/config.js';
import { createContext } from '../src/context.js';
import { handleHttpRequest } from '../src/mcp/http.js';

const argv = process.argv.slice(2);
const url = argv.includes('--url') ? argv[argv.indexOf('--url') + 1] : undefined;
const withAccount = argv.includes('--account');
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1].split(',') : undefined;

const PUBLIC: Array<[string, Record<string, unknown>]> = [
  ['tv_session_status', {}],
  ['tv_search_symbols', { query: 'apple', limit: 3 }],
  ['tv_get_quotes', { symbols: ['NASDAQ:AAPL', 'BINANCE:BTCUSDT'] }],
  ['tv_get_candles', { symbol: 'NASDAQ:AAPL', timeframe: 'D', count: 5 }],
  ['tv_get_symbol_info', { symbol: 'NASDAQ:AAPL' }],
  ['tv_get_technical_ratings', { symbol: 'NASDAQ:AAPL' }],
  ['tv_get_fundamentals', { symbols: ['NASDAQ:AAPL'], groups: ['valuation'] }],
  ['tv_compare_symbols', { symbols: ['NASDAQ:AAPL', 'NASDAQ:MSFT'] }],
  ['tv_get_options_chain', { underlying: 'NASDAQ:AAPL' }],
  ['tv_get_futures_contracts', { symbol: 'CME_MINI:ES1!' }],
  ['tv_screener_scan', { market: 'america', columns: ['name', 'close', 'market_cap_basic'], limit: 3 }],
  ['tv_screener_fields', { market: 'america', search: 'rsi', limit: 5 }],
  ['tv_screener_markets', {}],
  ['tv_market_movers', { kind: 'gainers', limit: 3 }],
  ['tv_sector_performance', {}],
  ['tv_earnings_calendar', { days: 3, limit: 3 }],
  ['tv_dividends_calendar', { days: 7, limit: 3 }],
  ['tv_ipo_calendar', { limit: 3 }],
  ['tv_economic_calendar', { days: 2, limit: 3 }],
  ['tv_macro_indicator', { indicator: 'INTR', limit: 5 }],
  ['tv_news_headlines', { symbols: ['NASDAQ:AAPL'], limit: 3 }],
  ['tv_news_filters', {}],
  ['tv_news_top_stories', { symbol: 'NASDAQ:AAPL', limit: 3 }],
  ['tv_search_indicators', { query: 'supertrend', limit: 3 }],
  ['tv_get_indicator_info', { indicator: 'rsi' }],
  ['tv_get_indicator_values', { symbol: 'NASDAQ:AAPL', indicator: 'volume', count: 10 }],
  ['tv_pine_compile', { source: '//@version=6\nindicator("t")\nplot(close)' }],
  ['tv_pine_list_builtins', { search: 'rsi', limit: 3 }],
  ['tv_get_published_script', { id: 'nqQ1DT5a' }],
  ['tv_idea_get', { id: 'uRY6MfgT', includeComments: true }],
  ['tv_ideas_list', { symbol: 'NASDAQ:AAPL', perPage: 3 }],
  ['tv_community_scripts', { sort: 'trending', perPage: 3 }],
  ['tv_minds_list', { symbol: 'NASDAQ:AAPL', limit: 3 }],
  ['tv_user_profile', { username: 'TradingView' }],
  ['tv_user_search', { query: 'tradingv', limit: 3 }],
  ['tv_user_posts', { username: 'TradingView', types: ['idea'] }],
  ['tv_study_template_list', { kind: 'standard' }],
];

const ACCOUNT: Array<[string, Record<string, unknown>]> = [
  ['tv_my_profile', {}],
  ['tv_notifications', {}],
  ['tv_alert_list', {}],
  ['tv_alert_log', { limit: 5 }],
  ['tv_watchlist_list', {}],
  ['tv_watchlist_get', {}],
  ['tv_watchlist_quotes', {}],
  ['tv_chart_list_layouts', {}],
  ['tv_pine_list_scripts', {}],
  ['tv_study_template_list', { kind: 'custom' }],
  ['tv_portfolio_list', {}],
  ['tv_paper_accounts', {}],
  ['tv_paper_account', {}],
  ['tv_screener_saved_screens', {}],
  ['tv_user_connections', { list: 'following', limit: 5 }],
  ['tv_ignore_list', {}],
  ['tv_chat_list', { limit: 3 }],
  ['tv_scripts_with_access', {}],
  ['tv_run_strategy_backtest', { symbol: 'NASDAQ:AAPL', strategy: 'STD;MACD%1Strategy', timeframe: 'D' }],
  ['tv_pine_versions', { id: 'STD;RSI' }],
  ['tv_get_indicator_values', { symbol: 'NASDAQ:AAPL', indicator: 'rsi', count: 10 }],
  ['tv_pine_run', { symbol: 'NASDAQ:AAPL', source: '//@version=6\nindicator("smoke")\nplot(ta.sma(close, 5), "sma5")', count: 3 }],
];

async function connect() {
  const client = new Client({ name: 'smoke', version: '1.0.0' });
  if (url) {
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  } else {
    // The same HTTP handler the Worker runs, called in-process.
    const config = { ...loadConfig(), mcpSecret: undefined };
    const context = createContext({ config });
    const fetch = (input: string | URL | Request, init?: RequestInit) =>
      handleHttpRequest(new Request(input, init), { config, context: () => context, platform: 'smoke' });
    await client.connect(new StreamableHTTPClientTransport(new URL('http://smoke.local/mcp'), { fetch }));
  }
  return client;
}

const client = await connect();
const { tools } = await client.listTools();
console.log(`${tools.length} tools listed${url ? ` by ${new URL(url).host}` : ''}`);
const names = new Set(tools.map((t) => t.name));

let failed = 0;
const cases = [...PUBLIC, ...(withAccount ? ACCOUNT : [])].filter(([name]) => !only || only.includes(name));
for (const [name, args] of cases) {
  if (!names.has(name)) {
    console.log(`SKIP ${name} (not exposed)`);
    continue;
  }
  const started = Date.now();
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? `[${c.type}]`).join(' ');
    const ms = Date.now() - started;
    if (result.isError) {
      failed++;
      console.log(`FAIL ${name} (${ms} ms): ${text.slice(0, 300)}`);
    } else {
      console.log(`ok   ${name} (${ms} ms): ${text.replace(/\s+/g, ' ').slice(0, 140)}`);
    }
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}: ${(error as Error).message}`);
  }
}
await client.close();
console.log(failed ? `\n${failed} of ${cases.length} failed` : `\nall ${cases.length} passed`);
process.exit(failed ? 1 : 0);
