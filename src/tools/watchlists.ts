import { z } from 'zod';
import { tvJson } from '../tv/api.js';
import { TvError } from '../tv/errors.js';
import { scan } from '../tv/scanner.js';
import { ratingLabel } from './market.js';
import type { ToolContext } from './types.js';
import { defineTool, schemas } from './types.js';

const BASE = '/api/v1/symbols_list';
export const FLAG_COLORS = ['red', 'blue', 'green', 'orange', 'purple', 'cyan', 'pink'] as const;
type FlagColor = (typeof FLAG_COLORS)[number];

const SECTION = /^###(⁤)?(.+)$/;

/** Splits a watchlist's raw symbols array into sections (separators are "###Name" entries). */
export function describeSymbols(symbols: string[] = []) {
  const sections: Array<{ name: string | null; collapsed: boolean; symbols: string[] }> = [{ name: null, collapsed: false, symbols: [] }];
  for (const entry of symbols) {
    const match = SECTION.exec(entry);
    if (match) sections.push({ name: match[2], collapsed: Boolean(match[1]), symbols: [] });
    else sections[sections.length - 1].symbols.push(entry);
  }
  return sections.filter((s, i) => i > 0 || s.symbols.length > 0);
}

function summarizeList(list: any, withSymbols = true) {
  const symbols: string[] = list.symbols ?? [];
  const plain = symbols.filter((s) => !SECTION.test(s));
  const hasSections = plain.length !== symbols.length;
  return {
    id: list.id,
    type: list.type,
    name: list.name ?? (list.color ? `${list.color} flag` : null),
    color: list.color,
    description: list.description || undefined,
    active: list.active,
    shared: list.shared,
    symbolCount: plain.length,
    ...(withSymbols ? (hasSections ? { sections: describeSymbols(symbols) } : { symbols }) : {}),
    rawSymbols: withSymbols && hasSections ? symbols : undefined,
  };
}

/** Resolves a watchlist by numeric id or (case-insensitive) name. */
async function resolveList(ctx: ToolContext, watchlist: string | number): Promise<any> {
  const lists: any[] = (await tvJson(ctx, `${BASE}/custom/`)) ?? [];
  const asNumber = Number(watchlist);
  const found = lists.find((l) => (Number.isFinite(asNumber) && l.id === asNumber))
    ?? lists.find((l) => String(l.name).toLowerCase() === String(watchlist).toLowerCase());
  if (!found) {
    throw new TvError('NOT_FOUND', `No watchlist "${watchlist}". Your watchlists: ${lists.map((l) => `${l.name} (${l.id})`).join(', ') || 'none'}`);
  }
  return found;
}

const watchlistRef = z.union([z.number().int(), z.string().min(1)]).describe('Watchlist id (number) or exact name.');

function normalizeSymbols(symbols: string[]) {
  return symbols.map((s) => {
    const trimmed = s.trim();
    if (trimmed.startsWith('###')) return trimmed;
    if (!trimmed.includes(':')) throw new TvError('INVALID_ARGUMENT', `"${s}" must be exchange-qualified, e.g. "NASDAQ:AAPL" (use tv_search_symbols).`);
    return trimmed.toUpperCase();
  });
}

export const watchlistList = defineTool({
  name: 'tv_watchlist_list',
  title: 'List watchlists',
  description: 'All your watchlists (custom lists and colored flag lists) with their ids, names, symbol counts and which one is active.',
  category: 'watchlists',
  access: 'read',
  auth: 'required',
  input: { includeSymbols: z.boolean().default(false).describe('Also return every symbol of every list.') },
  async run({ includeSymbols }, ctx) {
    const lists: any[] = (await tvJson(ctx, `${BASE}/all/`)) ?? [];
    return lists.map((l) => summarizeList(l, includeSymbols));
  },
});

export const watchlistGet = defineTool({
  name: 'tv_watchlist_get',
  title: 'Get a watchlist',
  description: 'Symbols of one watchlist (grouped by section when it has sections). Omit the watchlist to get the active one. Add withQuotes for live prices.',
  category: 'watchlists',
  access: 'read',
  auth: 'required',
  input: {
    watchlist: watchlistRef.optional().describe('Watchlist id or name. Omit for the active watchlist.'),
    flag: z.enum(FLAG_COLORS).optional().describe('Get a colored flag list instead.'),
    sharedId: z.number().int().optional().describe('Id of a watchlist someone shared with you (from its link).'),
  },
  async run({ watchlist, flag, sharedId }, ctx) {
    if (sharedId !== undefined) return summarizeList(await tvJson(ctx, `${BASE}/shared/${sharedId}/`, { auth: 'optional' }));
    if (flag) return summarizeList(await tvJson(ctx, `${BASE}/colored/${flag}`));
    if (watchlist === undefined) return summarizeList(await tvJson(ctx, `${BASE}/active/`));
    const list = await resolveList(ctx, watchlist);
    return summarizeList(await tvJson(ctx, `${BASE}/custom/${list.id}/`));
  },
});

export const watchlistCreate = defineTool({
  name: 'tv_watchlist_create',
  title: 'Create a watchlist',
  description: 'Creates a new watchlist, optionally with symbols and sections (a "###Section name" entry starts a section).',
  category: 'watchlists',
  access: 'write',
  auth: 'required',
  input: {
    name: z.string().min(1).max(128),
    symbols: z.array(z.string()).default([]).describe('e.g. ["###Tech", "NASDAQ:AAPL", "NASDAQ:MSFT", "###Crypto", "BINANCE:BTCUSDT"].'),
    makeActive: z.boolean().default(false),
  },
  async run({ name, symbols, makeActive }, ctx) {
    const created = await tvJson(ctx, `${BASE}/custom/`, { method: 'POST', json: { name, symbols: normalizeSymbols(symbols) } });
    if (makeActive && created?.id) await tvJson(ctx, `${BASE}/active/${created.id}/`, { method: 'POST' });
    return summarizeList({ ...created, active: makeActive || created?.active });
  },
});

export const watchlistAddSymbols = defineTool({
  name: 'tv_watchlist_add_symbols',
  title: 'Add symbols to a watchlist',
  description: 'Appends symbols (and optional "###Section" separators) to the end of a watchlist. Symbols already in it are skipped.',
  category: 'watchlists',
  access: 'write',
  auth: 'required',
  input: { watchlist: watchlistRef, symbols: schemas.symbols },
  async run({ watchlist, symbols }, ctx) {
    const list = await resolveList(ctx, watchlist);
    const existing = new Set<string>(list.symbols ?? []);
    const toAdd = normalizeSymbols(symbols).filter((s) => s.startsWith('###') || !existing.has(s));
    if (toAdd.length) await tvJson(ctx, `${BASE}/custom/${list.id}/append/`, { method: 'POST', json: toAdd });
    const updated = await tvJson(ctx, `${BASE}/custom/${list.id}/`);
    return { added: toAdd, skipped: symbols.length - toAdd.length, watchlist: summarizeList(updated) };
  },
});

export const watchlistRemoveSymbols = defineTool({
  name: 'tv_watchlist_remove_symbols',
  title: 'Remove symbols from a watchlist',
  description: 'Removes symbols (or "###Section" separators) from a watchlist.',
  category: 'watchlists',
  access: 'write',
  auth: 'required',
  input: { watchlist: watchlistRef, symbols: schemas.symbols },
  async run({ watchlist, symbols }, ctx) {
    const list = await resolveList(ctx, watchlist);
    const current: string[] = list.symbols ?? [];
    const wanted = normalizeSymbols(symbols);
    // Match section names written with or without the collapsed marker.
    const toRemove = current.filter((s) => wanted.includes(s) || wanted.includes(s.replace('###⁤', '###')));
    const missing = wanted.filter((w) => !toRemove.some((s) => s === w || s.replace('###⁤', '###') === w));
    if (toRemove.length) await tvJson(ctx, `${BASE}/custom/${list.id}/remove/`, { method: 'POST', json: toRemove });
    const updated = await tvJson(ctx, `${BASE}/custom/${list.id}/`);
    return { removed: toRemove, notInList: missing, watchlist: summarizeList(updated) };
  },
});

export const watchlistReplace = defineTool({
  name: 'tv_watchlist_set_symbols',
  title: 'Reorder / replace watchlist symbols',
  description: 'Replaces the full ordered contents of a watchlist: use it to reorder symbols, regroup sections or sort. Pass every symbol you want to keep.',
  category: 'watchlists',
  access: 'destructive',
  auth: 'required',
  input: {
    watchlist: watchlistRef,
    symbols: z.array(z.string()).describe('The complete new list, in order; "###Name" entries start sections.'),
    confirm: schemas.confirm,
  },
  async run({ watchlist, symbols }, ctx) {
    const list = await resolveList(ctx, watchlist);
    await tvJson(ctx, `${BASE}/custom/${list.id}/replace/`, { method: 'POST', query: { unsafe: true }, json: normalizeSymbols(symbols) });
    return summarizeList(await tvJson(ctx, `${BASE}/custom/${list.id}/`));
  },
});

export const watchlistSort = defineTool({
  name: 'tv_watchlist_sort',
  title: 'Sort a watchlist',
  description: 'Sorts the symbols of a watchlist alphabetically (by ticker or by exchange:ticker), within each section.',
  category: 'watchlists',
  access: 'write',
  auth: 'required',
  input: {
    watchlist: watchlistRef,
    by: z.enum(['ticker', 'full']).default('ticker'),
    descending: z.boolean().default(false),
  },
  async run({ watchlist, by, descending }, ctx) {
    const list = await resolveList(ctx, watchlist);
    const key = (s: string) => (by === 'ticker' ? s.split(':').pop()! : s);
    const result: string[] = [];
    let chunk: string[] = [];
    const flush = () => {
      chunk.sort((a, b) => key(a).localeCompare(key(b)) * (descending ? -1 : 1));
      result.push(...chunk);
      chunk = [];
    };
    for (const s of list.symbols ?? []) {
      if (SECTION.test(s)) {
        flush();
        result.push(s);
      } else chunk.push(s);
    }
    flush();
    await tvJson(ctx, `${BASE}/custom/${list.id}/replace/`, { method: 'POST', query: { unsafe: true }, json: result });
    return summarizeList({ ...list, symbols: result });
  },
});

export const watchlistRename = defineTool({
  name: 'tv_watchlist_rename',
  title: 'Rename a watchlist / section',
  description: 'Renames a watchlist, or a section inside it (pass section).',
  category: 'watchlists',
  access: 'write',
  auth: 'required',
  input: {
    watchlist: watchlistRef,
    newName: z.string().min(1).max(128),
    section: z.string().optional().describe('Current section name to rename instead of the watchlist.'),
  },
  async run({ watchlist, newName, section }, ctx) {
    const list = await resolveList(ctx, watchlist);
    if (section) {
      const old = (list.symbols ?? []).find((s: string) => SECTION.exec(s)?.[2] === section);
      if (!old) throw new TvError('NOT_FOUND', `No section "${section}" in ${list.name}`);
      const collapsed = old.startsWith('###⁤');
      await tvJson(ctx, `${BASE}/custom/${list.id}/replace_symbol/`, {
        method: 'POST',
        json: { old, new: `###${collapsed ? '⁤' : ''}${newName}` },
      });
      return summarizeList(await tvJson(ctx, `${BASE}/custom/${list.id}/`));
    }
    return summarizeList(await tvJson(ctx, `${BASE}/custom/${list.id}/rename/`, { method: 'POST', json: { name: newName } }));
  },
});

export const watchlistUpdate = defineTool({
  name: 'tv_watchlist_update',
  title: 'Watchlist description / sharing',
  description: 'Sets a watchlist\'s description and/or turns link sharing on or off (returns the share link).',
  category: 'watchlists',
  access: 'write',
  auth: 'required',
  input: {
    watchlist: watchlistRef,
    description: z.string().max(1000).optional(),
    shared: z.boolean().optional().describe('true: anyone with the link can view it.'),
  },
  async run({ watchlist, description, shared }, ctx) {
    const list = await resolveList(ctx, watchlist);
    let updated = list;
    if (description !== undefined) updated = await tvJson(ctx, `${BASE}/custom/${list.id}/update_meta/`, { method: 'POST', json: { description } });
    if (shared !== undefined) updated = await tvJson(ctx, `${BASE}/custom/${list.id}/share/`, { method: 'POST', json: { shared } });
    return { ...summarizeList(updated, false), shareUrl: updated?.shared ? `https://www.tradingview.com/watchlists/${list.id}/` : undefined };
  },
});

export const watchlistSetActive = defineTool({
  name: 'tv_watchlist_set_active',
  title: 'Switch active watchlist',
  description: 'Makes a watchlist the active one (the one shown in the right-hand watchlist panel).',
  category: 'watchlists',
  access: 'write',
  auth: 'required',
  input: { watchlist: watchlistRef },
  async run({ watchlist }, ctx) {
    const list = await resolveList(ctx, watchlist);
    return summarizeList(await tvJson(ctx, `${BASE}/active/${list.id}/`, { method: 'POST' }), false);
  },
});

export const watchlistDelete = defineTool({
  name: 'tv_watchlist_delete',
  title: 'Delete a watchlist',
  description: 'Permanently deletes a watchlist. Confirm with the user first.',
  category: 'watchlists',
  access: 'destructive',
  auth: 'required',
  input: { watchlist: watchlistRef, confirm: schemas.confirm },
  async run({ watchlist }, ctx) {
    const list = await resolveList(ctx, watchlist);
    await tvJson(ctx, `${BASE}/custom/${list.id}/`, { method: 'DELETE' });
    return { deleted: { id: list.id, name: list.name } };
  },
});

export const watchlistFlag = defineTool({
  name: 'tv_watchlist_flag',
  title: 'Flag / unflag symbols',
  description:
    'Color-flags symbols (red, blue, green, orange, purple, cyan, pink), like the flag next to a symbol in the watchlist. '
    + 'A symbol has one flag at a time. Use action "unflag" to remove flags, or "clear_all" to remove every flag in the account.',
  category: 'watchlists',
  access: 'write',
  auth: 'required',
  input: {
    action: z.enum(['flag', 'unflag', 'clear_all']).default('flag'),
    symbols: z.array(z.string()).default([]),
    color: z.enum(FLAG_COLORS).optional().describe('Flag color (flag), or limit unflagging to one color.'),
  },
  async run({ action, symbols, color }, ctx) {
    if (action === 'clear_all') {
      await tvJson(ctx, `${BASE}/colored/`, { method: 'DELETE' });
      return { clearedAllFlags: true };
    }
    if (!symbols.length) throw new TvError('INVALID_ARGUMENT', 'symbols is required');
    const list = normalizeSymbols(symbols);
    if (action === 'unflag') {
      if (color) await tvJson(ctx, `${BASE}/colored/${color}/remove/`, { method: 'POST', json: list });
      else await tvJson(ctx, `${BASE}/colored/bulk_remove/`, { method: 'POST', json: list });
      return { unflagged: list, color: color ?? 'all' };
    }
    if (!color) throw new TvError('INVALID_ARGUMENT', 'color is required to flag symbols');
    await tvJson(ctx, `${BASE}/colored/bulk_remove/`, { method: 'POST', json: list });
    await tvJson(ctx, `${BASE}/colored/${color as FlagColor}/append/`, { method: 'POST', json: list });
    return { flagged: list, color };
  },
});

export const watchlistQuotes = defineTool({
  name: 'tv_watchlist_quotes',
  title: 'Watchlist with live prices',
  description: 'A watchlist with price, change, change %, volume and rating for every symbol, like the watchlist panel columns.',
  category: 'watchlists',
  access: 'read',
  auth: 'required',
  input: {
    watchlist: watchlistRef.optional().describe('Watchlist id or name. Omit for the active one.'),
    flag: z.enum(FLAG_COLORS).optional(),
  },
  async run({ watchlist, flag }, ctx) {
    const list = flag
      ? await tvJson(ctx, `${BASE}/colored/${flag}`)
      : watchlist === undefined ? await tvJson(ctx, `${BASE}/active/`) : await resolveList(ctx, watchlist);
    const symbols: string[] = (list.symbols ?? []).filter((s: string) => !SECTION.test(s));
    if (!symbols.length) return { ...summarizeList(list, false), rows: [] };
    const result = await scan(ctx.http, {
      market: 'global',
      columns: ['description', 'close', 'change', 'change_abs', 'volume', 'Recommend.All', 'currency', 'market_cap_basic', 'premarket_change', 'postmarket_change'],
      tickers: symbols,
      range: [0, symbols.length],
    }, await ctx.session.credentials() ?? undefined);
    const byTicker = new Map(result.rows.map((r: any) => [r.symbol, r]));
    return {
      ...summarizeList(list, false),
      rows: symbols.map((s) => {
        const r: any = byTicker.get(s);
        if (!r) return { symbol: s, note: 'no scanner data (economic, spread or delisted symbol)' };
        return {
          symbol: s,
          description: r.description,
          price: r.close,
          change: r.change_abs,
          changePercent: r.change,
          volume: r.volume,
          currency: r.currency,
          marketCap: r.market_cap_basic,
          premarketChangePercent: r.premarket_change,
          postmarketChangePercent: r.postmarket_change,
          rating: ratingLabel(r['Recommend.All']),
        };
      }),
    };
  },
});

export const watchlistTools = [
  watchlistList,
  watchlistGet,
  watchlistQuotes,
  watchlistCreate,
  watchlistAddSymbols,
  watchlistRemoveSymbols,
  watchlistReplace,
  watchlistSort,
  watchlistRename,
  watchlistUpdate,
  watchlistSetActive,
  watchlistFlag,
  watchlistDelete,
];
