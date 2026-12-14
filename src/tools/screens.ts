import { z } from 'zod';
import { round } from '../format.js';
import { tvJson } from '../tv/api.js';
import { TvError } from '../tv/errors.js';
import { pineFacade } from '../tv/pine.js';
import { defineTool, schemas } from './types.js';

const SCREENS_URL = 'https://screener-storage.tradingview.com/screener-storage/api/v2/screens';
const SCREENER_VERSION = 66;
const SCREENER_KEYS = ['stock', 'crypto', 'forex', 'cfd', 'bond', 'etf'] as const;

const screenerKey = z.enum(SCREENER_KEYS).default('stock').describe('Which screener: stock, etf, crypto, forex, bond or cfd.');

function summarizeScreen(s: any) {
  return {
    id: s.id,
    title: s.title,
    screener: s.screener_key,
    markets: s.market_settings?.markets,
    filters: s.filters,
    sort: s.sort_column ? { column: s.sort_column, direction: s.sort_direction } : undefined,
    columnSet: s.active_column_set,
    watchlists: s.watchlists?.length ? s.watchlists : undefined,
    shared: s.is_shared,
    updated: s.date_updated,
    isOwner: s.is_owner,
  };
}

export const screensList = defineTool({
  name: 'tv_screener_saved_screens',
  title: 'Saved screens',
  description:
    'Your saved screener screens (the screen menu of the Stock/ETF/Crypto/Forex/Bond screeners) with their filters, markets and sort. '
    + 'Run a screen\'s conditions with tv_screener_scan.',
  category: 'screener',
  access: 'read',
  auth: 'required',
  input: { screener: screenerKey, id: z.string().optional().describe('Get one screen by id (full definition).') },
  async run({ screener, id }, ctx) {
    if (id) return summarizeScreen(await tvJson(ctx, `${SCREENS_URL}/${encodeURIComponent(id)}/`, { query: { screener_key: screener, version: SCREENER_VERSION } }));
    const [list, favorites] = await Promise.all([
      tvJson(ctx, `${SCREENS_URL}/`, { query: { screener_key: screener, version: SCREENER_VERSION, sort_by: 'updated', sort_order: 'desc' } }),
      tvJson(ctx, `${SCREENS_URL}/favorites/`, { query: { screener_key: screener } }).catch(() => null),
    ]);
    const items: any[] = Array.isArray(list) ? list : list?.results ?? [];
    const fav = new Set<string>(favorites?.screen_ids ?? []);
    return items.map((s) => ({ ...summarizeScreen(s), favorite: fav.has(String(s.id)) || undefined }));
  },
});

export const screensManage = defineTool({
  name: 'tv_screener_screen_manage',
  title: 'Save / rename / copy / share / delete a screen',
  description:
    'Manages saved screener screens: create a screen from a full definition (same shape tv_screener_saved_screens returns with an id), '
    + 'update its filters, rename, copy, share by link, favorite, or delete (confirm: true).',
  category: 'screener',
  access: 'destructive',
  auth: 'required',
  input: {
    action: z.enum(['create', 'update', 'rename', 'copy', 'share', 'unshare', 'favorite', 'unfavorite', 'delete']),
    screener: screenerKey,
    id: z.string().optional().describe('Screen id (every action except create).'),
    title: z.string().max(128).optional(),
    filters: z.array(z.record(z.string(), z.unknown())).optional().describe('Screen filters (create/update), in TradingView\'s saved-screen format.'),
    markets: z.array(z.string()).optional().describe('e.g. ["america"].'),
    sortColumn: z.string().optional(),
    sortDirection: z.enum(['asc', 'desc']).optional(),
    confirm: z.boolean().default(false),
  },
  async run(args, ctx) {
    const base = { screener_key: args.screener, version: SCREENER_VERSION };
    if (args.action === 'create') {
      if (!args.title) throw new TvError('INVALID_ARGUMENT', 'title is required');
      const body = {
        title: args.title,
        screener_key: args.screener,
        version: SCREENER_VERSION,
        market_settings: { is_primary_listing: false, markets: args.markets ?? ['america'] },
        filters: args.filters ?? [],
        sort_column: args.sortColumn ?? 'market_cap_basic',
        sort_direction: args.sortDirection ?? 'desc',
        active_column_set: 'overview',
        watchlists: [],
        is_shared: false,
      };
      return summarizeScreen(await tvJson(ctx, `${SCREENS_URL}/`, { method: 'POST', json: body }));
    }
    if (!args.id) throw new TvError('INVALID_ARGUMENT', 'id is required');
    const id = encodeURIComponent(args.id);
    switch (args.action) {
      case 'update':
      case 'rename': {
        const current = await tvJson(ctx, `${SCREENS_URL}/${id}/`, { query: base });
        const next = { ...current };
        if (args.title) next.title = args.title;
        if (args.filters) next.filters = args.filters;
        if (args.markets) next.market_settings = { ...(current.market_settings ?? {}), markets: args.markets };
        if (args.sortColumn) next.sort_column = args.sortColumn;
        if (args.sortDirection) next.sort_direction = args.sortDirection;
        return summarizeScreen(await tvJson(ctx, `${SCREENS_URL}/${id}/`, { method: 'PUT', json: next }));
      }
      case 'copy':
        return summarizeScreen(await tvJson(ctx, `${SCREENS_URL}/copy/${id}/`, { method: 'POST', query: { version: SCREENER_VERSION }, json: { title: args.title ?? 'Copy' } }));
      case 'share':
      case 'unshare':
        await tvJson(ctx, `${SCREENS_URL}/share/${id}/`, { method: 'PUT', json: { is_shared: args.action === 'share' } });
        return { id: args.id, shared: args.action === 'share' };
      case 'favorite':
      case 'unfavorite':
        await tvJson(ctx, `${SCREENS_URL}/favorites/${id}/`, { method: args.action === 'favorite' ? 'POST' : 'DELETE', query: { screener_key: args.screener }, json: args.action === 'favorite' ? {} : undefined });
        return { id: args.id, favorite: args.action === 'favorite' };
      case 'delete':
        if (!args.confirm) throw new TvError('INVALID_ARGUMENT', 'Set confirm: true to delete the screen (ask the user first).');
        await tvJson(ctx, `${SCREENS_URL}/${id}/`, { method: 'DELETE' });
        return { deleted: args.id };
    }
  },
});

// ---------------------------------------------------------- pine screener

const PINE_SCREENER = 'https://pine-screener.tradingview.com/pine_scanner_http';

const PINE_OPERATIONS = ['greater', 'less', 'egreater', 'eless', 'equal', 'nequal', 'in_range', 'not_in_range', 'crosses', 'crosses_above', 'crosses_below', 'above%', 'below%', 'in_range%'] as const;

function parseNdjson(text: string): any[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

export const pineScreener = defineTool({
  name: 'tv_pine_screener',
  title: 'Pine Screener',
  description:
    'Runs the Pine Screener: computes an indicator (one of your saved/favorite scripts, or a community/built-in one) on every symbol of an index '
    + 'or one of your watchlists, and filters on its plot values (e.g. RSI below 30, an alertcondition that fired). Needs a plan that includes Pine Screener.',
  category: 'screener',
  access: 'read',
  auth: 'required',
  input: {
    indicator: z.string().describe('Script id, e.g. "USER;abc…", "PUB;…" or "STD;RSI".'),
    inputs: z.record(z.string(), z.unknown()).optional().describe('Input overrides by id ("in_0") or name.'),
    timeframe: z.enum(['1', '5', '15', '30', '60', '120', '240', '1D', '1W', '1M']).default('1D'),
    universe: z.string().default('SYML:SP;SPX').describe('Index list id, e.g. "SYML:SP;SPX" (S&P 500), "SYML:NASDAQ;NDX", "SYML:DJ;DJI"; or "watchlist:<id>".'),
    filters: z.array(z.object({
      plot: z.string().describe('Plot id ("plot_0") or title.'),
      operation: z.enum(PINE_OPERATIONS),
      value: z.union([z.number(), z.array(z.number()).length(2), z.string()]).describe('Number, [low, high] for ranges, or another plot to compare with.'),
    })).default([]),
    sortBy: z.string().optional().describe('Plot to sort by (default: ticker).'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
    limit: schemas.limit(100, 1000),
  },
  async run(args, ctx) {
    const credentials = await ctx.session.requireCredentials();
    const version = await pineFacade(ctx.http, `versions/${encodeURIComponent(args.indicator)}/last`, { credentials }).catch(() => null);
    const v = (version?.data as any)?.version ?? 'last';
    const { data } = await pineFacade(ctx.http, `translate/${encodeURIComponent(args.indicator)}/${v}`, { credentials });
    if (!data?.success) throw new TvError('NOT_FOUND', `Indicator ${args.indicator} not found or not accessible: ${data?.reason ?? ''}`);
    const meta = data.result.metaInfo;
    const scriptId: string = meta.scriptIdPart || args.indicator;
    const inputs: Record<string, unknown> = {};
    for (const input of meta.inputs ?? []) {
      if (input.id === 'text' || input.id === 'pineId' || input.id === 'pineVersion') continue;
      inputs[input.id] = { f: Boolean(input.isFake), v: input.defval, t: input.type };
    }
    for (const [key, value] of Object.entries(args.inputs ?? {})) {
      const input = (meta.inputs ?? []).find((i: any) => i.id === key || i.name === key);
      if (!input) throw new TvError('INVALID_ARGUMENT', `Unknown input "${key}". Inputs: ${(meta.inputs ?? []).filter((i: any) => !i.isHidden).map((i: any) => `${i.id} (${i.name})`).join(', ')}`);
      inputs[input.id] = { f: Boolean(input.isFake), v: value, t: input.type };
    }
    inputs.text = meta.defaults?.inputs?.text;
    const plots: Array<{ id: string; title: string }> = (meta.plots ?? []).map((p: any) => ({ id: p.id, title: meta.styles?.[p.id]?.title ?? p.id }));
    const plotId = (name: string) => {
      const plot = plots.find((p) => p.id === name || p.title.toLowerCase() === name.toLowerCase());
      if (!plot) throw new TvError('INVALID_ARGUMENT', `Unknown plot "${name}". Plots: ${plots.map((p) => `${p.id} (${p.title})`).join(', ')}`);
      return `${scriptId}@${plot.id}`;
    };
    const columns = plots.map((p) => `${scriptId}@${p.id}`);
    const body: Record<string, unknown> = {
      columns: ['ticker-view', 'pricescale', 'minmov'],
      sort: { sortBy: args.sortBy ? plotId(args.sortBy) : 'ticker-view-sort', sortOrder: args.sortBy ? args.sortOrder : 'asc' },
      scripts: [{ id: scriptId, resolution: args.timeframe, inputs }],
      script_columns: columns,
      options: { lang: 'en' },
      request_id: String(Math.random()),
    };
    if (args.universe.startsWith('watchlist:')) body.watchlist = Number(args.universe.slice(10)) || args.universe.slice(10);
    else body.symbols = { symbolset: [args.universe] };
    if (args.filters.length) {
      body.script_filter = {
        operator: 'and',
        operands: args.filters.map((f) => ({
          expression: {
            left: plotId(f.plot),
            operation: f.operation,
            right: typeof f.value === 'string' ? plotId(f.value) : f.value,
          },
        })),
      };
    }
    const response = await ctx.http.request(`${PINE_SCREENER}/scan`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'text/plain;charset=UTF-8', accept: 'application/json' },
      credentials,
      allowErrorStatus: true,
      timeoutMs: 120_000,
    });
    const lines = parseNdjson(response.text);
    const error = lines.find((l) => l.s === 'error' || l.error || l.reason);
    if (response.status >= 400 || error) {
      const reason = error?.error?.reason ?? error?.reason ?? `HTTP ${response.status}`;
      const hint = reason === 'scan_limit_exceed' ? ' (your plan\'s Pine Screener limit is used up)' : reason === 'permission_denied' ? ' (your plan does not include Pine Screener, or the universe is not allowed)' : '';
      throw new TvError('HTTP_ERROR', `Pine Screener: ${reason}${hint}`, { details: error ?? response.text.slice(0, 300) });
    }
    const final = [...lines].reverse().find((l) => l.snapshot);
    const fields: string[] = final?.snapshot?.fields ?? [];
    const titleOf = new Map(plots.map((p) => [`${scriptId}@${p.id}`, p.title]));
    const rows = (final?.snapshot?.symbols ?? []).slice(0, args.limit).map((s: any) => {
      const row: Record<string, unknown> = { symbol: s.s };
      fields.forEach((f, i) => {
        if (f === 'ticker-view') row.description = s.d[i]?.description;
        else if (titleOf.has(f)) row[titleOf.get(f)!] = typeof s.d[i] === 'number' ? round(s.d[i], 6) : s.d[i];
      });
      if (s.errors) row.errors = s.errors;
      return row;
    });
    const limits = [...lines].reverse().find((l) => l.limits)?.limits;
    return { indicator: meta.description, scriptId, timeframe: args.timeframe, universe: args.universe, matched: final?.snapshot?.totalCount ?? rows.length, rows, limits };
  },
});

// --------------------------------------------------------- macro indicators

const MACRO_URL = 'https://economic-indicators.tradingview.com/';

export const macroIndicator = defineTool({
  name: 'tv_macro_indicator',
  title: 'Macro indicator across countries',
  description:
    'Economic indicator values for every country (the Macro maps / economics pages): e.g. GDP, IRYY (inflation YoY), INTR (interest rate), '
    + 'UR (unemployment rate), GDG (government debt to GDP), GDPYY, GDPPC, CPI, BOT, CA, POP, M2, etc. Latest values ranked, or a history for some countries. '
    + 'For a single country\'s full series use tv_get_candles on "ECONOMICS:<CC><CODE>" (e.g. "ECONOMICS:USIRYY").',
  category: 'market-data',
  access: 'read',
  auth: 'none',
  input: {
    indicator: z.string().regex(/^[A-Z0-9]+$/).describe('Indicator code, e.g. "GDP", "IRYY", "INTR", "UR", "GDG".'),
    countries: z.array(z.string().length(2)).optional().describe('ISO country codes to return (default: all, ranked).'),
    history: z.boolean().default(false).describe('Return the time series for the chosen countries instead of the latest values.'),
    limit: schemas.limit(50, 250),
  },
  async run({ indicator, countries, history, limit }, ctx) {
    const response = await ctx.http.request(`${MACRO_URL}${encodeURIComponent(indicator)}_h.json`, { allowErrorStatus: true, headers: { origin: '', referer: '' } });
    if (response.status >= 400 || !response.data?.values) {
      throw new TvError('NOT_FOUND', `No cross-country data for indicator "${indicator}". Try GDP, IRYY, INTR, UR, GDG, GDPYY, CPI, POP.`);
    }
    const data = response.data;
    const codes: string[] = data.countries;
    const wanted = countries?.map((c) => c.toUpperCase());
    const indexes = codes.map((c, i) => [c, i] as const).filter(([c]) => (wanted ? wanted.includes(c) : c !== 'EU' && c !== 'WW'));
    const rows: Array<{ t: number; value: Array<number | null> }> = [...data.values].sort((a: any, b: any) => a.t - b.t);
    const dateOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
    const base = { indicator: data.indicator, frequency: data.timeRange?.frequency };
    if (history) {
      if (!wanted?.length) throw new TvError('INVALID_ARGUMENT', 'Pass countries for history (e.g. ["US", "DE"])');
      return {
        ...base,
        series: Object.fromEntries(indexes.map(([c, i]) => [c, rows.filter((r) => r.value[i] !== null).map((r) => ({ date: dateOf(r.t), value: r.value[i] })).slice(-limit)])),
      };
    }
    const latest = indexes.map(([country, i]) => {
      for (let r = rows.length - 1; r >= 0; r--) {
        const value = rows[r].value[i];
        if (value !== null && value !== undefined) return { country, value, date: dateOf(rows[r].t) };
      }
      return { country, value: null as number | null, date: undefined as string | undefined };
    }).filter((x) => x.value !== null).sort((a, b) => (b.value as number) - (a.value as number));
    return { ...base, count: latest.length, values: latest.slice(0, limit) };
  },
});

export const screenTools = [screensList, screensManage, pineScreener, macroIndicator];

