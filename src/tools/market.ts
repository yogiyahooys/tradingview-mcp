import { getCandles, getQuotes, getSymbolInfo } from '@mathieuc/tradingview';
import { z } from 'zod';
import { isoFromUnix, round } from '../format.js';
import { TvError } from '../tv/errors.js';
import { TV_ORIGIN } from '../tv/http.js';
import { scan } from '../tv/scanner.js';
import { wsOptions } from '../tv/ws.js';
import { defineTool, schemas } from './types.js';

const SEARCH_TYPES = ['stock', 'funds', 'futures', 'forex', 'crypto', 'index', 'bond', 'economic', 'options'] as const;

const stripEm = (value: unknown) => String(value ?? '').replace(/<\/?em>/g, '');

export const searchSymbols = defineTool({
  name: 'tv_search_symbols',
  title: 'Search symbols',
  description:
    'Search TradingView symbols (stocks, ETFs, crypto, forex, futures, indices, bonds, economic data, options) '
    + 'by ticker, name, ISIN or CUSIP, like the symbol search box. Returns exchange-qualified ids ("NASDAQ:AAPL") to use with every other tool.',
  category: 'market-data',
  access: 'read',
  auth: 'none',
  input: {
    query: z.string().min(1).describe('Ticker, company name, ISIN/CUSIP, or "EXCHANGE:TICKER" prefix.'),
    type: z.enum(SEARCH_TYPES).optional().describe('Restrict to one asset type.'),
    exchange: z.string().optional().describe('Restrict to one exchange, e.g. "NASDAQ", "BINANCE".'),
    country: z.string().length(2).optional().describe('ISO country code to restrict stocks, e.g. "US", "GB".'),
    limit: schemas.limit(20, 50),
    offset: schemas.offset,
  },
  async run({ query, type, exchange, country, limit, offset }, { http }) {
    let text = query;
    let exchangeFilter = exchange;
    if (!exchangeFilter && query.includes(':')) {
      const [prefix, rest] = query.split(':');
      exchangeFilter = prefix;
      text = rest;
    }
    const response = await http.request('https://symbol-search.tradingview.com/symbol_search/v3/', {
      query: {
        text,
        exchange: exchangeFilter?.toUpperCase(),
        search_type: type ?? '',
        country,
        start: offset,
        hl: 0,
        lang: 'en',
        domain: 'production',
        sort_by_country: country ?? 'US',
      },
    });
    const data = response.data as { symbols?: Array<Record<string, any>>; symbols_remaining?: number };
    const symbols = (data?.symbols ?? []).slice(0, limit).map((s) => {
      const ticker = stripEm(s.symbol);
      const exch = String(s.prefix ?? s.source_id ?? s.exchange ?? '').split(' ')[0];
      return {
        id: `${exch.toUpperCase()}:${ticker}`,
        description: stripEm(s.description),
        type: s.type,
        typespecs: s.typespecs,
        exchange: s.exchange,
        currency: s.currency_code,
        country: s.country,
        isin: s.isin,
        cusip: s.cusip,
        isPrimaryListing: s.is_primary_listing,
        contracts: Array.isArray(s.contracts) ? s.contracts.map((c: any) => `${exch}:${stripEm(c.symbol)}`) : undefined,
      };
    });
    return { count: symbols.length, remaining: data?.symbols_remaining, symbols };
  },
});

export const getQuotesTool = defineTool({
  name: 'tv_get_quotes',
  title: 'Get real-time quotes',
  description:
    'Current quote for one or more symbols from TradingView\'s live feed: last price, change, change %, bid/ask, '
    + 'day open/high/low, volume, previous close, market status, plus fundamentals the feed includes (market cap, P/E, EPS, dividend yield, beta, sector, industry). '
    + 'Data is real-time or delayed depending on the exchange and the account\'s data subscriptions.',
  category: 'market-data',
  access: 'read',
  auth: 'optional',
  input: {
    symbols: schemas.symbols.max(50),
    fields: z
      .array(z.string())
      .optional()
      .describe('Only return these quote fields (e.g. ["lp","ch","chp","volume"]). Default: all fields.'),
    extendedHours: z.boolean().default(false).describe('Include pre/post-market prices.'),
  },
  async run({ symbols, fields, extendedHours }, { session, config }) {
    const options = await wsOptions(session, config.wsTimeoutMs, config.wsServer);
    const quotes = await getQuotes({
      symbols,
      fields: fields?.length ? (fields as never) : 'all',
      session: extendedHours ? 'extended' : 'regular',
      ...options,
    } as never);
    const out: Record<string, unknown> = {};
    for (const symbol of symbols) {
      const quote = (quotes as Record<string, Record<string, unknown>>)[symbol];
      if (!quote) {
        out[symbol] = { error: 'No quote (unknown symbol or no permission)' };
        continue;
      }
      out[symbol] = {
        ...quote,
        lp_time_iso: isoFromUnix(quote.lp_time),
      };
    }
    return out;
  },
});

export const getCandlesTool = defineTool({
  name: 'tv_get_candles',
  title: 'Get OHLCV candles',
  description:
    'Historical and latest OHLCV bars for any symbol and timeframe (seconds to months), exactly as the chart shows them. '
    + 'Supports Heikin Ashi, Renko, Line Break, Kagi, Point & Figure and Range chart types, extended hours, dividend adjustment, '
    + 'currency conversion and back-adjusted continuous futures. Use count for the most recent bars or from/to for a date range.',
  category: 'market-data',
  access: 'read',
  auth: 'optional',
  input: {
    symbol: schemas.symbol,
    timeframe: schemas.timeframe,
    count: z.number().int().min(1).max(20000).default(100).describe('Number of most recent bars (ignored when "from" is set).'),
    from: z.string().optional().describe('Start date/time (ISO 8601, e.g. "2024-01-01") — loads every bar from this time.'),
    to: z.string().optional().describe('End date/time (ISO 8601). Default: now.'),
    chartType: z
      .enum(['HeikinAshi', 'Renko', 'LineBreak', 'Kagi', 'PointAndFigure', 'Range'])
      .optional()
      .describe('Non-standard chart type. Default: regular candles.'),
    chartInputs: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Inputs for chartType, e.g. Renko {"boxSize":3,"style":"ATR","atrLength":14}.'),
    extendedHours: z.boolean().default(false).describe('Include pre/post-market bars (intraday only).'),
    adjustment: z.enum(['splits', 'dividends', 'none']).default('splits').describe('Price adjustment.'),
    backAdjustment: z.boolean().optional().describe('Back-adjust continuous futures contracts.'),
    currency: z.string().optional().describe('Convert prices to this currency, e.g. "EUR".'),
    timezone: z.string().optional().describe('Chart timezone, e.g. "America/New_York" (affects daily+ bar alignment).'),
    format: z.enum(['rows', 'columns', 'csv']).default('rows').describe('Output layout. "csv" is the most compact for many bars.'),
  },
  async run(args, { session, config }) {
    const parseDate = (value: string | undefined, name: string) => {
      if (!value) return undefined;
      const ms = Date.parse(value);
      if (!Number.isFinite(ms)) throw new TvError('INVALID_ARGUMENT', `Invalid ${name} date "${value}"`);
      return Math.floor(ms / 1000);
    };
    const options = await wsOptions(session, config.wsTimeoutMs, config.wsServer);
    const candles = await getCandles({
      symbol: args.symbol,
      timeframe: args.timeframe as never,
      count: args.from ? undefined : args.count,
      from: parseDate(args.from, 'from'),
      to: parseDate(args.to, 'to'),
      maxCount: 20000,
      chartType: args.chartType,
      chartInputs: args.chartInputs as never,
      session: args.extendedHours ? 'extended' : 'regular',
      adjustment: args.adjustment,
      backAdjustment: args.backAdjustment,
      currency: args.currency,
      timezone: args.timezone as never,
      ...options,
    } as never);
    const bars = candles as Array<{ time: number; open: number; high: number; low: number; close: number; volume?: number }>;
    const first = bars[0];
    const last = bars.at(-1);
    const summary = first && last
      ? {
          bars: bars.length,
          from: isoFromUnix(first.time),
          to: isoFromUnix(last.time),
          open: first.open,
          high: Math.max(...bars.map((b) => b.high)),
          low: Math.min(...bars.map((b) => b.low)),
          close: last.close,
          changePercent: round(((last.close - first.open) / first.open) * 100, 4),
          totalVolume: bars.reduce((sum, b) => sum + (b.volume ?? 0), 0),
        }
      : { bars: 0 };
    if (args.format === 'csv') {
      const lines = ['time,open,high,low,close,volume', ...bars.map((b) => `${isoFromUnix(b.time)},${b.open},${b.high},${b.low},${b.close},${b.volume ?? ''}`)];
      return { symbol: args.symbol, timeframe: args.timeframe, summary, csv: lines.join('\n') };
    }
    if (args.format === 'columns') {
      return {
        symbol: args.symbol,
        timeframe: args.timeframe,
        summary,
        time: bars.map((b) => isoFromUnix(b.time)),
        open: bars.map((b) => b.open),
        high: bars.map((b) => b.high),
        low: bars.map((b) => b.low),
        close: bars.map((b) => b.close),
        volume: bars.map((b) => b.volume),
      };
    }
    return {
      symbol: args.symbol,
      timeframe: args.timeframe,
      summary,
      candles: bars.map((b) => ({ time: isoFromUnix(b.time), open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })),
    };
  },
});

export const getSymbolInfoTool = defineTool({
  name: 'tv_get_symbol_info',
  title: 'Get symbol details',
  description:
    'Full metadata of a symbol as the chart resolves it: name, description, exchange, type, currency, timezone, trading session hours, '
    + 'tick size (pricescale/minmov), sector/industry, ISIN, available timeframes, data delay and more.',
  category: 'market-data',
  access: 'read',
  auth: 'optional',
  input: { symbol: schemas.symbol },
  async run({ symbol }, { session, config }) {
    const options = await wsOptions(session, config.wsTimeoutMs, config.wsServer);
    return getSymbolInfo({ symbol, ...options } as never);
  },
});

const TA_TIMEFRAMES = ['1', '5', '15', '30', '60', '120', '240', '1D', '1W', '1M'] as const;
const OSCILLATORS = ['RSI', 'Stoch.K', 'Stoch.D', 'CCI20', 'ADX', 'ADX+DI', 'ADX-DI', 'AO', 'Mom', 'MACD.macd', 'MACD.signal', 'Stoch.RSI.K', 'W.R', 'BBPower', 'UO'];
const OSC_RECS = ['Rec.Stoch.RSI', 'Rec.WR', 'Rec.BBPower', 'Rec.UO'];
const MAS = ['EMA10', 'SMA10', 'EMA20', 'SMA20', 'EMA30', 'SMA30', 'EMA50', 'SMA50', 'EMA100', 'SMA100', 'EMA200', 'SMA200', 'Ichimoku.BLine', 'VWMA', 'HullMA9'];
const MA_RECS = ['Rec.Ichimoku', 'Rec.VWMA', 'Rec.HullMA9'];
const PIVOTS = ['Pivot.M.Classic.S3', 'Pivot.M.Classic.S2', 'Pivot.M.Classic.S1', 'Pivot.M.Classic.Middle', 'Pivot.M.Classic.R1', 'Pivot.M.Classic.R2', 'Pivot.M.Classic.R3'];

export function ratingLabel(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value >= 0.5) return 'STRONG_BUY';
  if (value >= 0.1) return 'BUY';
  if (value > -0.1) return 'NEUTRAL';
  if (value > -0.5) return 'SELL';
  return 'STRONG_SELL';
}

export const getTechnicalRatings = defineTool({
  name: 'tv_get_technical_ratings',
  title: 'Technical analysis ratings',
  description:
    'TradingView\'s Technicals gauge for a symbol: the summary, moving-averages and oscillators ratings '
    + '(STRONG_BUY…STRONG_SELL) on every timeframe, plus the underlying indicator values (RSI, Stochastic, CCI, ADX, AO, '
    + 'Momentum, MACD, Williams %R, Ultimate Oscillator, EMA/SMA 10-200, Ichimoku, VWMA, Hull MA) and classic pivot points.',
  category: 'market-data',
  access: 'read',
  auth: 'none',
  input: {
    symbol: schemas.symbol,
    timeframes: z
      .array(z.enum(TA_TIMEFRAMES))
      .default(['1D'])
      .describe('Timeframes to analyse: 1,5,15,30,60,120,240 minutes, 1D, 1W, 1M.'),
    details: z.boolean().default(true).describe('Include every indicator value, not only the ratings.'),
  },
  async run({ symbol, timeframes, details }, { http }) {
    const suffix = (tf: string) => (tf === '1D' ? '' : `|${tf}`);
    const base = ['Recommend.All', 'Recommend.MA', 'Recommend.Other'];
    const indicatorColumns = details ? [...OSCILLATORS, ...OSC_RECS, ...MAS, ...MA_RECS, ...PIVOTS, 'close'] : ['close'];
    const columns = timeframes.flatMap((tf) => [...base, ...indicatorColumns].map((c) => `${c}${suffix(tf)}`));
    const result = await scan(http, { market: 'global', columns, tickers: [symbol] });
    const row = result.rows[0];
    if (!row) throw new TvError('NOT_FOUND', `No technical data for ${symbol} (check the symbol with tv_search_symbols).`);
    const out: Record<string, unknown> = {};
    for (const tf of timeframes) {
      const get = (c: string) => row[`${c}${suffix(tf)}`];
      const entry: Record<string, unknown> = {
        summary: { rating: ratingLabel(get('Recommend.All')), value: round(get('Recommend.All'), 4) },
        movingAverages: { rating: ratingLabel(get('Recommend.MA')), value: round(get('Recommend.MA'), 4) },
        oscillators: { rating: ratingLabel(get('Recommend.Other')), value: round(get('Recommend.Other'), 4) },
        close: get('close'),
      };
      if (details) {
        entry.oscillatorValues = Object.fromEntries([...OSCILLATORS, ...OSC_RECS].map((c) => [c, round(get(c), 4)]));
        entry.movingAverageValues = Object.fromEntries([...MAS, ...MA_RECS].map((c) => [c, round(get(c), 4)]));
        entry.pivotsMonthlyClassic = Object.fromEntries(PIVOTS.map((c) => [c.replace('Pivot.M.Classic.', ''), round(get(c), 4)]));
      }
      out[tf] = entry;
    }
    return { symbol: row.symbol, ratingScale: '-1 (strong sell) … +1 (strong buy)', timeframes: out };
  },
});

export const FUNDAMENTAL_GROUPS: Record<string, string[]> = {
  overview: ['name', 'description', 'type', 'subtype', 'exchange', 'country', 'sector', 'industry', 'currency', 'close', 'change', 'volume', 'market_cap_basic', 'number_of_employees', 'founded', 'web_site_url', 'beta_1_year', 'float_shares_outstanding', 'total_shares_outstanding'],
  valuation: ['market_cap_basic', 'enterprise_value_current', 'price_earnings_ttm', 'price_earnings_fwd', 'price_earnings_growth_ttm', 'price_sales_current', 'price_book_fq', 'price_to_cash_f_operating_activities_ttm', 'price_free_cash_flow_ttm', 'enterprise_value_ebitda_ttm', 'enterprise_value_to_revenue_ttm', 'earnings_yield'],
  income: ['total_revenue_ttm', 'total_revenue_fy', 'total_revenue_yoy_growth_ttm', 'gross_profit_ttm', 'oper_income_ttm', 'ebitda_ttm', 'net_income_ttm', 'net_income_yoy_growth_ttm', 'earnings_per_share_diluted_ttm', 'earnings_per_share_diluted_yoy_growth_ttm'],
  margins: ['gross_margin_ttm', 'operating_margin_ttm', 'pre_tax_margin_ttm', 'net_margin_ttm', 'free_cash_flow_margin_ttm', 'ebitda_margin_ttm'],
  returns: ['return_on_assets_fq', 'return_on_equity_fq', 'return_on_invested_capital_fq'],
  balanceSheet: ['total_assets_fq', 'total_current_assets_fq', 'cash_n_short_term_invest_fq', 'total_liabilities_fq', 'total_debt_fq', 'net_debt_fq', 'total_equity_fq', 'current_ratio_fq', 'quick_ratio_fq', 'debt_to_equity_fq', 'book_value_per_share_fq'],
  cashFlow: ['cash_f_operating_activities_ttm', 'cash_f_investing_activities_ttm', 'cash_f_financing_activities_ttm', 'free_cash_flow_ttm', 'capital_expenditures_ttm'],
  dividends: ['dividends_yield_current', 'dividends_per_share_fq', 'dividend_payout_ratio_ttm', 'ex_dividend_date_upcoming', 'dividend_payment_date_upcoming', 'dividend_amount_upcoming', 'continuous_dividend_growth', 'continuous_dividend_payout'],
  earnings: ['earnings_release_date', 'earnings_release_next_date', 'earnings_per_share_fq', 'earnings_per_share_forecast_fq', 'eps_surprise_fq', 'eps_surprise_percent_fq', 'earnings_per_share_forecast_next_fq', 'revenue_fq', 'revenue_forecast_fq', 'revenue_surprise_percent_fq', 'revenue_forecast_next_fq'],
  analysts: ['recommendation_mark', 'recommendation_buy', 'recommendation_over', 'recommendation_hold', 'recommendation_under', 'recommendation_sell', 'recommendation_total', 'price_target_average', 'price_target_median', 'price_target_high', 'price_target_low', 'price_target_1y_delta'],
  performance: ['Perf.W', 'Perf.1M', 'Perf.3M', 'Perf.6M', 'Perf.YTD', 'Perf.Y', 'Perf.3Y', 'Perf.5Y', 'Perf.10Y', 'Perf.All', 'Volatility.D', 'Volatility.W', 'Volatility.M', 'High.All', 'Low.All', 'price_52_week_high', 'price_52_week_low'],
  history: ['fiscal_period_fy_h', 'total_revenue_fy_h', 'gross_profit_fy_h', 'ebitda_fy_h', 'net_income_fy_h', 'earnings_per_share_diluted_fy_h', 'free_cash_flow_fy_h', 'total_assets_fy_h', 'total_debt_fy_h', 'fiscal_period_fq_h', 'total_revenue_fq_h', 'net_income_fq_h', 'earnings_per_share_diluted_fq_h'],
};

export const getFundamentals = defineTool({
  name: 'tv_get_fundamentals',
  title: 'Company fundamentals & financials',
  description:
    'Fundamental data shown on TradingView symbol pages, grouped: overview (sector, employees, website), valuation (P/E, P/S, P/B, EV/EBITDA), '
    + 'income, margins, returns (ROE/ROA/ROIC), balance sheet, cash flow, dividends, earnings (EPS/revenue actual vs estimate, next date), '
    + 'analyst ratings and price targets, performance, and up to 20 years of annual/quarterly history. Works for many symbols at once.',
  category: 'market-data',
  access: 'read',
  auth: 'none',
  input: {
    symbols: schemas.symbols.max(25),
    groups: z
      .array(z.enum(Object.keys(FUNDAMENTAL_GROUPS) as [string, ...string[]]))
      .default(['overview', 'valuation', 'income', 'margins', 'balanceSheet', 'dividends', 'earnings', 'analysts'])
      .describe('Field groups to include.'),
    extraColumns: z.array(z.string()).optional().describe('Any other scanner fields (see tv_screener_fields).'),
  },
  async run({ symbols, groups, extraColumns }, { http }) {
    const columns = [...new Set([...groups.flatMap((g) => FUNDAMENTAL_GROUPS[g] ?? []), ...(extraColumns ?? [])])];
    const result = await scan(http, { market: 'global', columns, tickers: symbols, ignoreUnknownFields: true });
    const bySymbol = new Map(result.rows.map((row) => [row.symbol, row]));
    const out: Record<string, unknown> = {};
    for (const symbol of symbols) {
      const row = bySymbol.get(symbol) ?? result.rows.find((r) => r.symbol.endsWith(`:${symbol.split(':').pop()}`));
      if (!row) {
        out[symbol] = { error: 'No fundamental data (unknown symbol, or not a company)' };
        continue;
      }
      const grouped: Record<string, Record<string, unknown>> = {};
      for (const group of groups) {
        grouped[group] = Object.fromEntries((FUNDAMENTAL_GROUPS[group] ?? []).map((c) => [c, round(row[c], 6)]));
      }
      if (extraColumns?.length) grouped.extra = Object.fromEntries(extraColumns.map((c) => [c, row[c]]));
      out[symbol] = grouped;
    }
    return out;
  },
});

export const compareSymbols = defineTool({
  name: 'tv_compare_symbols',
  title: 'Compare symbols',
  description:
    'Side-by-side comparison of several symbols (any asset class): price, change, performance over 1W…All-time, volatility, '
    + 'volume, market cap, valuation and technical rating — like adding comparison symbols to a chart.',
  category: 'market-data',
  access: 'read',
  auth: 'none',
  input: {
    symbols: schemas.symbols.max(50),
    columns: z
      .array(z.string())
      .optional()
      .describe('Override the compared fields (scanner field names, see tv_screener_fields).'),
  },
  async run({ symbols, columns }, { http }) {
    const cols = columns?.length
      ? columns
      : ['description', 'type', 'currency', 'close', 'change', 'Perf.W', 'Perf.1M', 'Perf.3M', 'Perf.6M', 'Perf.YTD', 'Perf.Y', 'Perf.5Y', 'Perf.All', 'Volatility.D', 'Volatility.M', 'volume', 'average_volume_30d_calc', 'market_cap_basic', 'price_earnings_ttm', 'dividends_yield_current', 'beta_1_year', 'RSI', 'Recommend.All'];
    const result = await scan(http, { market: 'global', columns: cols, tickers: symbols, ignoreUnknownFields: true });
    return {
      columns: cols,
      rows: result.rows.map((row) => ({
        ...Object.fromEntries(Object.entries(row).map(([k, v]) => [k, round(v, 4)])),
        technicalRating: ratingLabel(row['Recommend.All']),
      })),
      missing: symbols.filter((s) => !result.rows.some((r) => r.symbol === s)),
    };
  },
});

export const getOptionsChain = defineTool({
  name: 'tv_get_options_chain',
  title: 'Options chain',
  description:
    'Options chain of an underlying (US equities/ETFs/indices via OPRA and other supported markets): strikes, expirations, calls/puts, '
    + 'bid/ask, last, volume, implied volatility and Greeks (delta, gamma, theta, vega, rho), theoretical price. '
    + 'Without expiration it lists the available expirations first.',
  category: 'market-data',
  access: 'read',
  auth: 'none',
  input: {
    underlying: schemas.symbol,
    expiration: z
      .string()
      .optional()
      .describe('Expiration date "YYYY-MM-DD" or "YYYYMMDD". Omit to list the available expirations.'),
    type: z.enum(['call', 'put', 'both']).default('both'),
    minStrike: z.number().optional(),
    maxStrike: z.number().optional(),
    limit: schemas.limit(200, 1000),
  },
  async run({ underlying, expiration, type, minStrike, maxStrike, limit }, { http }) {
    const indexFilters = [{ name: 'underlying_symbol', values: [underlying] }];
    if (!expiration) {
      const all = await scan(http, {
        market: 'options',
        columns: ['expiration'],
        filter: [{ left: 'type', operation: 'equal', right: 'option' }],
        indexFilters,
        range: [0, 10000],
      });
      const counts = new Map<number, number>();
      for (const row of all.rows) {
        const exp = Number(row.expiration);
        counts.set(exp, (counts.get(exp) ?? 0) + 1);
      }
      const expirations = [...counts.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([exp, contracts]) => ({
          expiration: `${String(exp).slice(0, 4)}-${String(exp).slice(4, 6)}-${String(exp).slice(6, 8)}`,
          contracts,
        }));
      return { underlying, totalContracts: all.totalCount, expirations };
    }
    const exp = Number(expiration.replace(/-/g, ''));
    if (!Number.isInteger(exp)) throw new TvError('INVALID_ARGUMENT', `Invalid expiration "${expiration}"`);
    const filter = [
      { left: 'type', operation: 'equal', right: 'option' },
      { left: 'expiration', operation: 'equal', right: exp },
    ];
    if (type !== 'both') filter.push({ left: 'option-type', operation: 'equal', right: type });
    if (minStrike !== undefined) filter.push({ left: 'strike', operation: 'egreater', right: minStrike as never });
    if (maxStrike !== undefined) filter.push({ left: 'strike', operation: 'eless', right: maxStrike as never });
    const result = await scan(http, {
      market: 'options',
      columns: ['name', 'option-type', 'strike', 'expiration', 'bid', 'ask', 'close', 'change', 'volume', 'iv', 'delta', 'gamma', 'theta', 'vega', 'rho', 'theoPrice', 'days_to_maturity'],
      filter,
      indexFilters,
      sort: { sortBy: 'strike', sortOrder: 'asc' },
      range: [0, limit],
      ignoreUnknownFields: true,
    });
    return {
      underlying,
      expiration,
      totalContracts: result.totalCount,
      contracts: result.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, round(v, 6)]))),
    };
  },
});

export const getFuturesContracts = defineTool({
  name: 'tv_get_futures_contracts',
  title: 'Futures contracts',
  description: 'All listed contract months of a futures root (e.g. "CME_MINI:ES1!" or "NYMEX:CL1!"), with expiration details, as in the chart\'s contract switcher.',
  category: 'market-data',
  access: 'read',
  auth: 'none',
  input: { symbol: schemas.symbol },
  async run({ symbol }, { http }) {
    const response = await http.request(`${TV_ORIGIN}/api/v1/futures-contracts/`, { query: { symbol } });
    return response.data;
  },
});

export const marketTools = [
  searchSymbols,
  getQuotesTool,
  getCandlesTool,
  getSymbolInfoTool,
  getTechnicalRatings,
  getFundamentals,
  compareSymbols,
  getOptionsChain,
  getFuturesContracts,
];
