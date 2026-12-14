import { z } from 'zod';
import { round } from '../format.js';
import { TvError } from '../tv/errors.js';
import { FILTER_OPERATIONS, marketFields, scan, SCREENER_MARKETS, type ScanFilter } from '../tv/scanner.js';
import { ratingLabel } from './market.js';
import { defineTool, schemas } from './types.js';

const filterSchema = z.object({
  left: z.string().describe('Field name, e.g. "market_cap_basic", "RSI", "sector", "close".'),
  operation: z.string().describe(`Operation: ${FILTER_OPERATIONS}.`),
  right: z.unknown().optional().describe('Value, list, range or another field name, depending on the operation.'),
});

const DEFAULT_COLUMNS: Record<string, string[]> = {
  stock: ['name', 'description', 'close', 'change', 'volume', 'relative_volume_10d_calc', 'market_cap_basic', 'price_earnings_ttm', 'earnings_per_share_diluted_ttm', 'dividends_yield_current', 'sector', 'Recommend.All'],
  crypto: ['name', 'description', 'close', 'change', 'volume', '24h_vol_change|5', 'Recommend.All', 'exchange'],
  coin: ['name', 'description', 'close', 'change', 'market_cap_calc', 'fully_diluted_value', '24h_vol_cmc', 'circulating_supply', 'Perf.W', 'Recommend.All'],
  forex: ['name', 'description', 'close', 'change', 'change_abs', 'bid', 'ask', 'high', 'low', 'Recommend.All'],
  futures: ['name', 'description', 'close', 'change', 'volume', 'open_interest', 'expiration', 'Recommend.All'],
  bond: ['name', 'description', 'close', 'change', 'yield_to_maturity', 'coupon', 'maturity_date', 'country'],
  cfd: ['name', 'description', 'close', 'change', 'high', 'low', 'Recommend.All'],
  economics2: ['name', 'description', 'close', 'country', 'unit', 'period'],
};

function defaultColumns(market: string): string[] {
  if (DEFAULT_COLUMNS[market]) return DEFAULT_COLUMNS[market];
  return DEFAULT_COLUMNS.stock;
}

function formatRows(rows: Array<Record<string, unknown>>) {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) out[key] = round(value, 4);
    if ('Recommend.All' in row) out.technicalRating = ratingLabel(row['Recommend.All']);
    return out;
  });
}

export const screenerScan = defineTool({
  name: 'tv_screener_scan',
  title: 'Run a screener',
  description:
    'TradingView Stock / ETF / Crypto / Forex / Futures / Bond / CFD screener with any filters, columns and sorting — the full power of the screener page. '
    + 'Markets: a country (america, uk, india, germany… see tv_screener_markets) or an asset class (crypto, coin, forex, futures, bond, cfd, options, economics2). '
    + 'Columns and filters use scanner field names (≈3,800 per market: price, performance, technicals on any timeframe like "RSI|60", fundamentals, '
    + 'dividends, earnings, analyst ratings — find them with tv_screener_fields). '
    + 'Example filters: [{"left":"market_cap_basic","operation":"greater","right":1e10},{"left":"RSI","operation":"less","right":30},'
    + '{"left":"sector","operation":"equal","right":"Technology"},{"left":"type","operation":"equal","right":"stock"}]. '
    + 'Timeframe suffixes: "RSI|15", "change|60", "Recommend.All|1W".',
  category: 'screener',
  access: 'read',
  auth: 'optional',
  input: {
    market: z.string().default('america').describe('Screener market (country or asset class).'),
    columns: z.array(z.string()).optional().describe('Fields to return. Default: a sensible set for the market.'),
    filters: z.array(filterSchema).optional().describe('All filters must match (AND).'),
    filter2: z
      .unknown()
      .optional()
      .describe('Advanced boolean filter tree: {"operator":"or","operands":[{"expression":{"left":"…","operation":"…","right":…}}, {"operation":{"operator":"and","operands":[…]}}]}.'),
    sortBy: z.string().default('market_cap_basic').describe('Field to sort by (e.g. "change", "volume", "market_cap_basic").'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
    symbols: z.array(z.string()).optional().describe('Restrict to these tickers (e.g. a watchlist).'),
    types: z
      .array(z.string())
      .optional()
      .describe('Restrict symbol types, e.g. ["stock"], ["fund"] (ETFs/funds), ["dr"] (depositary receipts).'),
    preset: z.string().optional().describe('Built-in preset name used by the site, e.g. "index_sp500" style presets (optional).'),
    limit: schemas.limit(50, 1000),
    offset: schemas.offset,
  },
  async run(args, { http, session }) {
    const market = args.market.toLowerCase();
    const columns = args.columns?.length ? args.columns : defaultColumns(market === 'america' || SCREENER_MARKETS.countryStockMarkets.includes(market) ? 'stock' : market);
    const result = await scan(
      http,
      {
        market,
        columns: ['name', ...columns.filter((c) => c !== 'name')],
        filter: args.filters as ScanFilter[] | undefined,
        filter2: args.filter2,
        sort: { sortBy: args.sortBy, sortOrder: args.sortOrder },
        range: [args.offset, args.offset + args.limit],
        tickers: args.symbols,
        symbolsQuery: args.types?.length ? { query: { types: args.types } } : undefined,
        preset: args.preset,
      },
      await session.credentials(),
    );
    return { market, totalCount: result.totalCount, offset: args.offset, returned: result.rows.length, rows: formatRows(result.rows) };
  },
});

export const screenerFields = defineTool({
  name: 'tv_screener_fields',
  title: 'List screener fields',
  description:
    'Lists the fields (columns/filters) available in a screener market, with their type (number, percent, price, text, bool, time…) '
    + 'and allowed values for text fields. Search by substring, e.g. "dividend", "RSI", "revenue", "Perf.", "earnings".',
  category: 'screener',
  access: 'read',
  auth: 'none',
  input: {
    market: z.string().default('america'),
    search: z.string().optional().describe('Case-insensitive substring to look for in field names.'),
    type: z.string().optional().describe('Only fields of this type, e.g. "percent", "price", "text", "time", "bool".'),
    limit: schemas.limit(200, 4000),
  },
  async run({ market, search, type, limit }, { http }) {
    const fields = await marketFields(http, market.toLowerCase());
    const needle = search?.toLowerCase();
    const matched = fields.filter(
      (f) => (!needle || f.n.toLowerCase().includes(needle)) && (!type || f.t === type),
    );
    return {
      market,
      total: fields.length,
      matched: matched.length,
      fields: matched.slice(0, limit).map((f) => ({ name: f.n, type: f.t, values: Array.isArray(f.r) ? f.r.slice(0, 50) : undefined })),
      timeframeSuffixes: 'Technical fields accept "|1", "|5", "|15", "|30", "|60", "|120", "|240", "|1W", "|1M" (e.g. "RSI|60").',
    };
  },
});

export const screenerMarkets = defineTool({
  name: 'tv_screener_markets',
  title: 'List screener markets',
  description: 'Lists the screener markets: asset-class screeners (crypto, coin, forex, futures, bond, cfd, options, economics2) and every country stock market.',
  category: 'screener',
  access: 'read',
  auth: 'none',
  input: {},
  async run() {
    return SCREENER_MARKETS;
  },
});

const MOVERS: Record<string, { sortBy: string; sortOrder: 'asc' | 'desc'; filter?: ScanFilter[]; columns?: string[] }> = {
  gainers: { sortBy: 'change', sortOrder: 'desc' },
  losers: { sortBy: 'change', sortOrder: 'asc' },
  most_active: { sortBy: 'volume', sortOrder: 'desc' },
  most_traded_value: { sortBy: 'Value.Traded', sortOrder: 'desc' },
  unusual_volume: { sortBy: 'relative_volume_10d_calc', sortOrder: 'desc' },
  most_volatile: { sortBy: 'Volatility.D', sortOrder: 'desc' },
  gap_up: { sortBy: 'gap', sortOrder: 'desc' },
  gap_down: { sortBy: 'gap', sortOrder: 'asc' },
  new_52w_high: { sortBy: 'market_cap_basic', sortOrder: 'desc', filter: [{ left: 'close', operation: 'egreater', right: 'price_52_week_high' }] },
  new_52w_low: { sortBy: 'market_cap_basic', sortOrder: 'desc', filter: [{ left: 'close', operation: 'eless', right: 'price_52_week_low' }] },
  all_time_high: { sortBy: 'market_cap_basic', sortOrder: 'desc', filter: [{ left: 'close', operation: 'egreater', right: 'High.All' }] },
  premarket_gainers: { sortBy: 'premarket_change', sortOrder: 'desc', columns: ['premarket_close', 'premarket_change', 'premarket_volume'] },
  premarket_losers: { sortBy: 'premarket_change', sortOrder: 'asc', columns: ['premarket_close', 'premarket_change', 'premarket_volume'] },
  afterhours_gainers: { sortBy: 'postmarket_change', sortOrder: 'desc', columns: ['postmarket_close', 'postmarket_change', 'postmarket_volume'] },
  afterhours_losers: { sortBy: 'postmarket_change', sortOrder: 'asc', columns: ['postmarket_close', 'postmarket_change', 'postmarket_volume'] },
  largest: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
  overbought: { sortBy: 'RSI', sortOrder: 'desc', filter: [{ left: 'RSI', operation: 'greater', right: 70 }] },
  oversold: { sortBy: 'RSI', sortOrder: 'asc', filter: [{ left: 'RSI', operation: 'less', right: 30 }] },
  high_dividend: { sortBy: 'dividends_yield_current', sortOrder: 'desc' },
};

export const marketMovers = defineTool({
  name: 'tv_market_movers',
  title: 'Market movers',
  description:
    'Ranked lists like TradingView\'s "Markets" pages: top gainers, losers, most active, unusual volume, most volatile, gap up/down, '
    + '52-week / all-time highs and lows, pre-market and after-hours movers, largest companies, overbought/oversold (RSI), high dividend — '
    + 'for stocks of any country, ETFs, or crypto.',
  category: 'screener',
  access: 'read',
  auth: 'none',
  input: {
    kind: z.enum(Object.keys(MOVERS) as [string, ...string[]]),
    market: z.string().default('america').describe('Country market (america, uk, india…), or "crypto" / "coin".'),
    assetType: z.enum(['stock', 'fund', 'any']).default('stock').describe('stock = common stocks, fund = ETFs/funds (stock markets only).'),
    minMarketCap: z.number().optional().describe('Minimum market cap (stocks), e.g. 1e9.'),
    minPrice: z.number().optional(),
    minVolume: z.number().optional(),
    limit: schemas.limit(25, 200),
  },
  async run({ kind, market, assetType, minMarketCap, minPrice, minVolume, limit }, { http }) {
    const spec = MOVERS[kind];
    const isCrypto = market === 'crypto' || market === 'coin';
    const filter: ScanFilter[] = [...(spec.filter ?? [])];
    if (!isCrypto && assetType !== 'any') filter.push({ left: 'type', operation: 'equal', right: assetType });
    if (!isCrypto && assetType === 'stock') filter.push({ left: 'is_primary', operation: 'equal', right: true });
    if (minMarketCap !== undefined) filter.push({ left: isCrypto ? 'market_cap_calc' : 'market_cap_basic', operation: 'egreater', right: minMarketCap });
    if (minPrice !== undefined) filter.push({ left: 'close', operation: 'egreater', right: minPrice });
    if (minVolume !== undefined) filter.push({ left: 'volume', operation: 'egreater', right: minVolume });
    const base = isCrypto
      ? ['name', 'description', 'close', 'change', 'volume', 'market_cap_calc', 'Recommend.All']
      : ['name', 'description', 'close', 'change', 'gap', 'volume', 'relative_volume_10d_calc', 'market_cap_basic', 'sector', 'Recommend.All'];
    const result = await scan(http, {
      market,
      columns: [...new Set([...base, ...(spec.columns ?? []), spec.sortBy])],
      filter,
      sort: { sortBy: spec.sortBy, sortOrder: spec.sortOrder },
      range: [0, limit],
      ignoreUnknownFields: true,
    });
    return { kind, market, totalMatching: result.totalCount, rows: formatRows(result.rows) };
  },
});

export const sectorPerformance = defineTool({
  name: 'tv_sector_performance',
  title: 'Sector & industry performance (heatmap)',
  description:
    'Stock heatmap data: market-cap-weighted performance of every sector or industry of a market over a period '
    + '(today, week, month, 3M, 6M, YTD, year), with the biggest constituents of each group.',
  category: 'screener',
  access: 'read',
  auth: 'none',
  input: {
    market: z.string().default('america'),
    groupBy: z.enum(['sector', 'industry']).default('sector'),
    period: z.enum(['change', 'Perf.W', 'Perf.1M', 'Perf.3M', 'Perf.6M', 'Perf.YTD', 'Perf.Y']).default('change').describe('"change" = today.'),
    universe: z.number().int().min(100).max(5000).default(1500).describe('Number of largest stocks to aggregate.'),
    topConstituents: z.number().int().min(0).max(20).default(5),
  },
  async run({ market, groupBy, period, universe, topConstituents }, { http }) {
    const result = await scan(http, {
      market,
      columns: ['name', 'description', groupBy, 'market_cap_basic', period],
      filter: [
        { left: 'type', operation: 'equal', right: 'stock' },
        { left: 'is_primary', operation: 'equal', right: true },
        { left: 'market_cap_basic', operation: 'nempty' },
      ],
      sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
      range: [0, universe],
    });
    const groups = new Map<string, { cap: number; weighted: number; count: number; members: Array<Record<string, unknown>> }>();
    for (const row of result.rows) {
      const name = String(row[groupBy] ?? 'Unknown');
      const cap = Number(row.market_cap_basic) || 0;
      const perf = Number(row[period]);
      const group = groups.get(name) ?? { cap: 0, weighted: 0, count: 0, members: [] };
      if (Number.isFinite(perf) && cap > 0) {
        group.cap += cap;
        group.weighted += cap * perf;
      }
      group.count += 1;
      if (group.members.length < topConstituents) {
        group.members.push({ symbol: row.symbol, name: row.description, marketCap: cap, performance: round(perf, 3) });
      }
      groups.set(name, group);
    }
    const rows = [...groups.entries()]
      .map(([name, g]) => ({
        [groupBy]: name,
        performancePercent: g.cap ? round(g.weighted / g.cap, 3) : null,
        marketCap: g.cap,
        stocks: g.count,
        topConstituents: g.members,
      }))
      .sort((a, b) => Number(b.performancePercent ?? -Infinity) - Number(a.performancePercent ?? -Infinity));
    return { market, groupBy, period, stocksAggregated: result.rows.length, groups: rows };
  },
});

function dayRange(from?: string, to?: string, defaultDays = 7): [number, number] {
  const start = from ? Date.parse(from) : Date.now() - 86_400_000;
  const end = to ? Date.parse(to) : start + defaultDays * 86_400_000;
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new TvError('INVALID_ARGUMENT', 'Invalid from/to date');
  return [Math.floor(start / 1000), Math.floor(end / 1000)];
}

const iso = (value: unknown) => (typeof value === 'number' && value > 0 ? new Date(value * 1000).toISOString() : value);

export const earningsCalendar = defineTool({
  name: 'tv_earnings_calendar',
  title: 'Earnings calendar',
  description:
    'Upcoming and recent earnings reports (the Earnings calendar): date, time of day (before open / after close), '
    + 'EPS estimate vs reported, surprise %, revenue estimate vs reported, market cap. Filter by date range, market and size, or by symbols.',
  category: 'calendars',
  access: 'read',
  auth: 'none',
  input: {
    from: z.string().optional().describe('Start date (ISO). Default: yesterday.'),
    to: z.string().optional().describe('End date (ISO). Default: from + 7 days.'),
    markets: z.array(z.string()).default(['america']).describe('Stock markets to include.'),
    symbols: z.array(z.string()).optional().describe('Only these tickers (ignores the date range when set and no dates given).'),
    minMarketCap: z.number().optional().describe('e.g. 1e10 for large caps only.'),
    limit: schemas.limit(100, 1000),
  },
  async run({ from, to, markets, symbols, minMarketCap, limit }, { http }) {
    const filter: ScanFilter[] = [];
    if (!symbols?.length || from || to) {
      const [start, end] = dayRange(from, to);
      filter.push({ left: 'earnings_release_date,earnings_release_next_date', operation: 'in_range', right: [start, end] });
    }
    if (minMarketCap !== undefined) filter.push({ left: 'market_cap_basic', operation: 'egreater', right: minMarketCap });
    const result = await scan(http, {
      market: markets.length === 1 ? markets[0] : 'global',
      markets: markets.length > 1 ? markets : undefined,
      columns: ['name', 'description', 'logoid', 'market_cap_basic', 'earnings_release_date', 'earnings_release_time', 'earnings_release_next_date', 'earnings_release_next_time', 'earnings_per_share_forecast_fq', 'earnings_per_share_fq', 'eps_surprise_fq', 'eps_surprise_percent_fq', 'earnings_per_share_forecast_next_fq', 'revenue_forecast_fq', 'revenue_fq', 'revenue_surprise_percent_fq', 'revenue_forecast_next_fq', 'sector'],
      filter,
      tickers: symbols,
      sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
      range: [0, limit],
      ignoreUnknownFields: true,
    });
    const timeLabel = (t: unknown) => (t === 1 ? 'before_open' : t === 2 ? 'after_close' : t === 0 ? 'unspecified' : t);
    return {
      totalCount: result.totalCount,
      rows: result.rows.map((r) => ({
        symbol: r.symbol,
        name: r.description,
        marketCap: r.market_cap_basic,
        sector: r.sector,
        lastReport: { date: iso(r.earnings_release_date), time: timeLabel(r.earnings_release_time), epsEstimate: round(r.earnings_per_share_forecast_fq), epsReported: round(r.earnings_per_share_fq), epsSurprisePercent: round(r.eps_surprise_percent_fq, 3), revenueEstimate: r.revenue_forecast_fq, revenueReported: r.revenue_fq, revenueSurprisePercent: round(r.revenue_surprise_percent_fq, 3) },
        nextReport: { date: iso(r.earnings_release_next_date), time: timeLabel(r.earnings_release_next_time), epsEstimate: round(r.earnings_per_share_forecast_next_fq), revenueEstimate: r.revenue_forecast_next_fq },
      })),
    };
  },
});

export const dividendsCalendar = defineTool({
  name: 'tv_dividends_calendar',
  title: 'Dividends calendar',
  description: 'Upcoming dividends (the Dividends calendar): ex-dividend date, payment date, amount, yield, frequency. Filter by date range, market, size or symbols.',
  category: 'calendars',
  access: 'read',
  auth: 'none',
  input: {
    from: z.string().optional().describe('Start of the ex-dividend date range (ISO). Default: yesterday.'),
    to: z.string().optional().describe('End of the range (ISO). Default: from + 7 days.'),
    market: z.string().default('america'),
    symbols: z.array(z.string()).optional(),
    minMarketCap: z.number().optional(),
    minYield: z.number().optional().describe('Minimum dividend yield in percent.'),
    limit: schemas.limit(100, 1000),
  },
  async run({ from, to, market, symbols, minMarketCap, minYield, limit }, { http }) {
    const filter: ScanFilter[] = [];
    if (!symbols?.length || from || to) {
      const [start, end] = dayRange(from, to);
      filter.push({ left: 'ex_dividend_date_upcoming', operation: 'in_range', right: [start, end] });
    }
    if (minMarketCap !== undefined) filter.push({ left: 'market_cap_basic', operation: 'egreater', right: minMarketCap });
    if (minYield !== undefined) filter.push({ left: 'dividends_yield_current', operation: 'egreater', right: minYield });
    const result = await scan(http, {
      market,
      columns: ['name', 'description', 'close', 'market_cap_basic', 'ex_dividend_date_upcoming', 'dividend_payment_date_upcoming', 'dividend_amount_upcoming', 'dividend_yield_upcoming', 'dividends_yield_current', 'dividend_frequency_upcoming', 'dividend_ex_date_recent', 'dividend_amount_recent'],
      filter,
      tickers: symbols,
      sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
      range: [0, limit],
      ignoreUnknownFields: true,
    });
    return {
      totalCount: result.totalCount,
      rows: result.rows.map((r) => ({
        symbol: r.symbol,
        name: r.description,
        price: r.close,
        marketCap: r.market_cap_basic,
        exDate: iso(r.ex_dividend_date_upcoming),
        paymentDate: iso(r.dividend_payment_date_upcoming),
        amount: r.dividend_amount_upcoming,
        yieldPercent: round(r.dividend_yield_upcoming ?? r.dividends_yield_current, 3),
        frequency: r.dividend_frequency_upcoming,
        previous: { exDate: iso(r.dividend_ex_date_recent), amount: r.dividend_amount_recent },
      })),
    };
  },
});

export const ipoCalendar = defineTool({
  name: 'tv_ipo_calendar',
  title: 'IPO calendar',
  description: 'Upcoming and recent IPOs (the IPO calendar): offer date, price range, offer price, shares offered, deal size, market cap, performance since IPO.',
  category: 'calendars',
  access: 'read',
  auth: 'none',
  input: {
    from: z.string().optional().describe('Start of the offer date range (ISO). Default: 30 days ago.'),
    to: z.string().optional().describe('End of the range (ISO). Default: 60 days ahead.'),
    market: z.string().default('america'),
    limit: schemas.limit(100, 500),
  },
  async run({ from, to, market, limit }, { http }) {
    const start = from ? Date.parse(from) : Date.now() - 30 * 86_400_000;
    const end = to ? Date.parse(to) : Date.now() + 60 * 86_400_000;
    const result = await scan(http, {
      market,
      columns: ['name', 'description', 'exchange', 'ipo_offer_date', 'ipo_offer_time', 'ipo_announcement_date', 'ipo_price_range_min', 'ipo_price_range_max', 'ipo_offer_price', 'ipo_offered_shares', 'ipo_deal_amount', 'ipo_market_cap', 'ipo_offer_price_performance', 'close', 'currency', 'ipo_blank_check_flag'],
      filter: [
        { left: 'has_ipo_data', operation: 'equal', right: true },
        { left: 'ipo_offer_date', operation: 'in_range', right: [Math.floor(start / 1000), Math.floor(end / 1000)] },
      ],
      sort: { sortBy: 'ipo_offer_date', sortOrder: 'desc' },
      range: [0, limit],
      ignoreUnknownFields: true,
    });
    return {
      totalCount: result.totalCount,
      rows: result.rows.map((r) => ({ ...r, ipo_offer_date: iso(r.ipo_offer_date), ipo_announcement_date: iso(r.ipo_announcement_date) })),
    };
  },
});

export const economicCalendar = defineTool({
  name: 'tv_economic_calendar',
  title: 'Economic calendar',
  description:
    'Macro events (the Economic calendar): GDP, CPI, jobs, central bank rates, PMIs… with actual, forecast and previous values, '
    + 'importance, country and period. Filter by date range, countries and minimum importance.',
  category: 'calendars',
  access: 'read',
  auth: 'none',
  input: {
    from: z.string().optional().describe('Start (ISO). Default: now.'),
    to: z.string().optional().describe('End (ISO). Default: from + 7 days.'),
    countries: z
      .array(z.string().length(2))
      .default(['US'])
      .describe('ISO country codes, e.g. ["US","EU","GB","JP","CN","DE"].'),
    minImportance: z.number().int().min(-1).max(1).default(-1).describe('-1 = all, 0 = medium and high, 1 = high only.'),
    limit: schemas.limit(200, 1000),
  },
  async run({ from, to, countries, minImportance, limit }, { http }) {
    const start = from ? new Date(from) : new Date();
    const end = to ? new Date(to) : new Date(start.getTime() + 7 * 86_400_000);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new TvError('INVALID_ARGUMENT', 'Invalid from/to date');
    const response = await http.request('https://economic-calendar.tradingview.com/events', {
      query: { from: start.toISOString(), to: end.toISOString(), countries: countries.join(','), minImportance },
    });
    const events = ((response.data as { result?: Array<Record<string, unknown>> })?.result ?? [])
      .filter((e) => Number(e.importance ?? 0) >= minImportance)
      .slice(0, limit)
      .map((e) => ({
        date: e.date,
        country: e.country,
        title: e.title,
        indicator: e.indicator,
        period: e.period,
        importance: e.importance,
        actual: e.actual,
        forecast: e.forecast,
        previous: e.previous,
        unit: e.unit,
        scale: e.scale,
        ticker: e.ticker,
        source: e.source,
        comment: typeof e.comment === 'string' ? e.comment.slice(0, 280) : undefined,
      }));
    return { from: start.toISOString(), to: end.toISOString(), count: events.length, events };
  },
});

export const screenerTools = [
  screenerScan,
  screenerFields,
  screenerMarkets,
  marketMovers,
  sectorPerformance,
  earningsCalendar,
  dividendsCalendar,
  ipoCalendar,
  economicCalendar,
];
