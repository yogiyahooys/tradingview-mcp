import { TvError } from './errors.js';
import type { Credentials, HttpClient } from './http.js';

export const SCANNER_URL = 'https://scanner.tradingview.com';

export interface ScanFilter {
  left: string;
  operation: string;
  right?: unknown;
}

export interface ScanQuery {
  market: string;
  columns: string[];
  filter?: ScanFilter[];
  /** Boolean expression tree: { operator: 'and'|'or', operands: [{ expression: ScanFilter } | { operation: {...} }] }. */
  filter2?: unknown;
  sort?: { sortBy: string; sortOrder: 'asc' | 'desc'; nullsFirst?: boolean };
  range?: [number, number];
  tickers?: string[];
  /** e.g. { query: { types: ['stock'] } } */
  symbolsQuery?: unknown;
  markets?: string[];
  indexFilters?: Array<{ name: string; values: string[] }>;
  ignoreUnknownFields?: boolean;
  preset?: string;
  lang?: string;
}

export interface ScanRow {
  symbol: string;
  [column: string]: unknown;
}

export interface ScanResult {
  totalCount: number;
  rows: ScanRow[];
}

export const MARKET_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Runs one scanner query and maps each row to `{ symbol, <column>: value }`. */
export async function scan(http: HttpClient, query: ScanQuery, credentials?: Credentials | null): Promise<ScanResult> {
  if (!MARKET_PATTERN.test(query.market)) {
    throw new TvError('INVALID_ARGUMENT', `Invalid market "${query.market}". Use tv_screener_markets for the list.`);
  }
  if (!query.columns.length) throw new TvError('INVALID_ARGUMENT', 'At least one column is required.');
  const columns = [...new Set(query.columns)];
  const body: Record<string, unknown> = {
    columns,
    options: { lang: query.lang ?? 'en' },
    range: query.range ?? [0, 50],
  };
  if (query.filter?.length) body.filter = query.filter;
  if (query.filter2) body.filter2 = query.filter2;
  if (query.sort) body.sort = query.sort;
  if (query.tickers?.length || query.symbolsQuery) {
    body.symbols = { ...(query.symbolsQuery as object | undefined), ...(query.tickers?.length ? { tickers: query.tickers } : {}) };
  }
  if (query.markets?.length) body.markets = query.markets;
  if (query.indexFilters?.length) body.index_filters = query.indexFilters;
  if (query.ignoreUnknownFields !== undefined) body.ignore_unknown_fields = query.ignoreUnknownFields;
  if (query.preset) body.preset = query.preset;

  const response = await http.request(`${SCANNER_URL}/${query.market}/scan`, {
    method: 'POST',
    json: body,
    credentials: credentials ?? undefined,
    query: { 'label-product': 'popup-screener' },
    allowErrorStatus: true,
  });
  const data = response.data as { totalCount?: number; data?: Array<{ s: string; d: unknown[] }>; error?: string } | undefined;
  if (response.status >= 400 || !data || data.error || !Array.isArray(data.data)) {
    const reason = data?.error ?? response.text.slice(0, 300);
    throw new TvError('HTTP_ERROR', `Screener query failed: ${reason}`, { status: response.status });
  }
  return {
    totalCount: data.totalCount ?? data.data.length,
    rows: data.data.map((row) => {
      const out: ScanRow = { symbol: row.s };
      columns.forEach((column, index) => {
        out[column] = row.d[index];
      });
      return out;
    }),
  };
}

interface MetaField {
  n: string;
  t: string;
  r: unknown;
}

const metaCache = new Map<string, { at: number; fields: MetaField[] }>();

/** The fields (columns) available in one screener market, cached for an hour. */
export async function marketFields(http: HttpClient, market: string): Promise<MetaField[]> {
  if (!MARKET_PATTERN.test(market)) throw new TvError('INVALID_ARGUMENT', `Invalid market "${market}"`);
  const cached = metaCache.get(market);
  if (cached && Date.now() - cached.at < 3_600_000) return cached.fields;
  const response = await http.request(`${SCANNER_URL}/${market}/metainfo`);
  const fields = (response.data as { fields?: MetaField[] } | undefined)?.fields;
  if (!Array.isArray(fields)) throw new TvError('HTTP_ERROR', `No field list for market "${market}"`);
  metaCache.set(market, { at: Date.now(), fields });
  return fields;
}

/** Scanner markets (country stock markets plus asset-class screeners). */
export const SCREENER_MARKETS = {
  assetClasses: {
    america: 'US stocks, ETFs and funds',
    crypto: 'Crypto pairs on exchanges (BINANCE:BTCUSDT…)',
    coin: 'Crypto coins ranked by market cap (CRYPTO:BTCUSD…)',
    forex: 'Currency pairs',
    futures: 'Futures contracts',
    bond: 'Government and corporate bonds',
    cfd: 'CFDs (indices, commodities…)',
    options: 'Options contracts (use index_filters underlying_symbol, or tv_get_options_chain)',
    economics2: 'Economic indicators (ECONOMICS:…)',
    global: 'Every market at once (works best with explicit tickers)',
  },
  countryStockMarkets: [
    'america', 'argentina', 'australia', 'austria', 'bahrain', 'bangladesh', 'belgium', 'brazil', 'canada', 'chile',
    'china', 'colombia', 'cyprus', 'czech', 'denmark', 'egypt', 'estonia', 'finland', 'france', 'germany', 'greece',
    'hongkong', 'hungary', 'iceland', 'india', 'indonesia', 'israel', 'italy', 'japan', 'kenya', 'korea', 'ksa',
    'kuwait', 'latvia', 'lithuania', 'luxembourg', 'malaysia', 'mexico', 'morocco', 'netherlands', 'newzealand',
    'nigeria', 'norway', 'pakistan', 'peru', 'philippines', 'poland', 'portugal', 'qatar', 'romania', 'rsa',
    'russia', 'serbia', 'singapore', 'slovakia', 'spain', 'srilanka', 'sweden', 'switzerland', 'taiwan',
    'thailand', 'tunisia', 'turkey', 'uae', 'uk', 'venezuela', 'vietnam',
  ],
};

/** Scanner filter operations, for tool descriptions. */
export const FILTER_OPERATIONS =
  'greater, egreater (>=), less, eless (<=), equal, nequal, in_range [a,b], not_in_range, empty, nempty, '
  + 'crosses, crosses_above, crosses_below (right = another column), match (text contains), nmatch, '
  + 'has / has_none_of (list fields like typespecs), above% / below% (right = [column, percent]), '
  + 'in_range% / not_in_range%, in_day_range / in_week_range / in_month_range (dates, right = [from_days, to_days])';
