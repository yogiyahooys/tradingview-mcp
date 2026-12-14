import { z } from 'zod';
import { layoutUid, tvApi, tvJson } from '../tv/api.js';
import { TvError } from '../tv/errors.js';
import { TV_ORIGIN } from '../tv/http.js';
import type { ToolContext } from './types.js';
import { defineTool, schemas } from './types.js';

const STORAGE = 'https://charts-storage.tradingview.com/charts-storage';
const layoutInput = z.string().min(1).describe('Layout id (8 characters, from tradingview.com/chart/<id>/), the layout URL, or its exact name.');

function summarizeEntry(entry: any) {
  return {
    id: entry.image_url ?? entry.url,
    numericId: entry.id,
    name: entry.name,
    symbol: entry.short_symbol ?? entry.symbol,
    interval: entry.interval,
    modified: entry.modified_iso ?? entry.modified,
    favorite: entry.favorite,
    overPlanLimit: Boolean(entry.over_limit),
    url: `${TV_ORIGIN}/chart/${entry.url ?? entry.image_url}/`,
  };
}

async function listLayouts(ctx: ToolContext): Promise<any[]> {
  const data = await tvJson(ctx, '/my-charts/');
  return Array.isArray(data) ? data : data?.results ?? [];
}

/** Resolves a layout by id, URL or name to its uid. */
export async function resolveLayout(ctx: ToolContext, value: string): Promise<string> {
  try {
    return layoutUid(value);
  } catch {
    const layouts = await listLayouts(ctx);
    const match = layouts.find((l) => String(l.name).toLowerCase() === value.toLowerCase());
    if (!match) throw new TvError('NOT_FOUND', `No chart layout named "${value}". Layouts: ${layouts.map((l) => `${l.name} (${l.image_url ?? l.url})`).join(', ') || 'none'}`);
    return match.image_url ?? match.url;
  }
}

async function loadLayout(ctx: ToolContext, uid: string) {
  const data = await tvJson(ctx, `/chart/${uid}/json/`, { auth: 'optional' });
  if (!data || typeof data !== 'object') throw new TvError('NOT_FOUND', `Layout ${uid} not found or not accessible`);
  let content: any = null;
  try {
    content = typeof data.content === 'string' ? JSON.parse(data.content) : data.content;
  } catch {
    content = null;
  }
  return { data, content };
}

function parseState(value: unknown): any {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Extracts what is on each chart of a layout: symbol, interval, chart type, indicators, legacy drawings. */
export function describeLayoutContent(content: any) {
  if (!content || typeof content !== 'object') return { charts: [] };
  const charts = (content.charts ?? []).map((chart: any, index: number) => {
    const panes = (chart.panes ?? []).map((pane: any, paneIndex: number) => {
      const sources = pane.sources ?? [];
      const out = { pane: paneIndex, indicators: [] as any[], drawings: [] as any[] };
      for (const source of sources) {
        const state = parseState(source.state) ?? {};
        if (source.type === 'MainSeries') continue;
        if (String(source.type).startsWith('LineTool')) {
          out.drawings.push({ id: source.id, type: source.type, points: source.points, text: state.text });
        } else if (source.type === 'Study' || source.type === 'study_ScriptWithDataOffset' || source.metaInfo) {
          const meta = source.metaInfo ?? {};
          out.indicators.push({
            id: source.id,
            name: meta.description ?? meta.shortDescription ?? source.type,
            scriptId: meta.scriptIdPart || meta.id,
            inputs: state.inputs,
            visible: state.visible,
          });
        }
      }
      return out;
    });
    const main = (chart.panes ?? []).flatMap((p: any) => p.sources ?? []).find((s: any) => s.type === 'MainSeries');
    const mainState = parseState(main?.state) ?? {};
    return {
      chart: index,
      chartId: chart.chartId ?? String(index + 1),
      symbol: mainState.symbol,
      interval: mainState.interval,
      style: mainState.style,
      panes: panes.filter((p: any) => p.indicators.length || p.drawings.length),
    };
  });
  return { layout: content.layout, symbolLock: content.symbolLock, intervalLock: content.intervalLock, charts };
}

export const chartListLayouts = defineTool({
  name: 'tv_chart_list_layouts',
  title: 'List chart layouts',
  description: 'Your saved chart layouts (the "Load layout" list): id, name, symbol, interval, last modified, favorite.',
  category: 'charts',
  access: 'read',
  auth: 'required',
  input: { search: z.string().optional().describe('Only layouts whose name or symbol contains this.'), favoritesOnly: z.boolean().default(false) },
  async run({ search, favoritesOnly }, ctx) {
    const layouts = (await listLayouts(ctx)).map(summarizeEntry);
    const needle = search?.toLowerCase();
    return layouts
      .filter((l) => !favoritesOnly || l.favorite)
      .filter((l) => !needle || `${l.name} ${l.symbol}`.toLowerCase().includes(needle));
  },
});

export const chartGetLayout = defineTool({
  name: 'tv_chart_get_layout',
  title: 'Open a chart layout',
  description:
    'What a saved layout contains: each chart\'s symbol, interval and style, its indicators (with inputs) and its drawings stored in the layout. '
    + 'Set includeRaw to get the full layout JSON (needed to edit it with tv_chart_save_layout).',
  category: 'charts',
  access: 'read',
  auth: 'optional',
  input: { layout: layoutInput, includeRaw: z.boolean().default(false) },
  async run({ layout, includeRaw }, ctx) {
    const uid = await resolveLayout(ctx, layout);
    const { data, content } = await loadLayout(ctx, uid);
    return {
      id: data.uid ?? uid,
      name: data.name,
      description: data.description,
      owner: data.username,
      isPrivate: data.is_private,
      lastModified: data.last_modified,
      url: `${TV_ORIGIN}/chart/${uid}/`,
      ...describeLayoutContent(content),
      raw: includeRaw ? content : undefined,
    };
  },
});

async function symbolMeta(ctx: ToolContext, symbol: string) {
  const [exchange, ticker] = symbol.includes(':') ? symbol.split(':') : ['', symbol];
  try {
    const { data } = await ctx.http.request('https://symbol-search.tradingview.com/symbol_search/v3/', {
      query: { text: ticker, exchange, hl: 0, lang: 'en', domain: 'production', search_type: '' },
    });
    const hit = (data?.symbols ?? []).find((s: any) => String(s.symbol).replace(/<\/?em>/g, '') === ticker) ?? data?.symbols?.[0];
    if (hit) {
      return {
        short_name: ticker,
        symbol_type: hit.type ?? 'stock',
        exchange: hit.exchange ?? exchange,
        listed_exchange: hit.source_id ?? hit.prefix ?? exchange,
      };
    }
  } catch {
    // fall through to a best-effort guess
  }
  return { short_name: ticker, symbol_type: 'stock', exchange, listed_exchange: exchange };
}

function setMainSeries(content: any, symbol?: string, interval?: string, chartIndex?: number) {
  (content?.charts ?? []).forEach((chart: any, index: number) => {
    if (chartIndex !== undefined && index !== chartIndex) return;
    for (const pane of chart.panes ?? []) {
      for (const source of pane.sources ?? []) {
        if (source.type !== 'MainSeries') continue;
        const wasString = typeof source.state === 'string';
        const state = parseState(source.state) ?? {};
        if (symbol) {
          state.symbol = symbol;
          state.shortName = symbol.split(':').pop();
        }
        if (interval) state.interval = interval;
        source.state = wasString ? JSON.stringify(state) : state;
      }
    }
  });
}

export const chartSaveLayout = defineTool({
  name: 'tv_chart_save_layout',
  title: 'Create / rename / edit a chart layout',
  description:
    'Saves a chart layout like "Save layout" / "Rename" / "Make a copy": '
    + 'without layout it creates a new layout (name, symbol, interval); with layout it renames it, changes its description, '
    + 'switches its main symbol and/or interval, or replaces its full content (content from tv_chart_get_layout includeRaw).',
  category: 'charts',
  access: 'write',
  auth: 'required',
  input: {
    layout: layoutInput.optional().describe('Existing layout to change. Omit to create a new layout.'),
    name: z.string().min(1).max(200).optional().describe('Layout name (required when creating).'),
    description: z.string().max(2000).optional(),
    symbol: z.string().optional().describe('Main symbol, e.g. "NASDAQ:AAPL".'),
    interval: z.string().optional().describe('Interval, e.g. "1D", "60", "15".'),
    chartIndex: z.number().int().min(0).optional().describe('In multi-chart layouts, only change this chart (0-based). Default: all charts.'),
    content: z.record(z.string(), z.unknown()).optional().describe('Full layout JSON to store (advanced).'),
  },
  async run(args, ctx) {
    let uid: string | undefined;
    let name = args.name;
    let description = args.description ?? '';
    let content: any = args.content ?? null;
    let studyMeta: string | undefined;
    let symbol = args.symbol;
    let interval = args.interval;
    if (args.layout) {
      uid = await resolveLayout(ctx, args.layout);
      const loaded = await loadLayout(ctx, uid);
      name ??= loaded.data.name;
      description = args.description ?? loaded.data.description ?? '';
      content ??= loaded.content;
      studyMeta = typeof loaded.data.content_study_meta === 'string' ? loaded.data.content_study_meta : undefined;
      if (args.symbol || args.interval) setMainSeries(content, args.symbol, args.interval, args.chartIndex);
      const summary = describeLayoutContent(content).charts[args.chartIndex ?? 0];
      symbol ??= summary?.symbol;
      interval ??= summary?.interval;
    } else if (!name) {
      throw new TvError('INVALID_ARGUMENT', 'name is required to create a layout');
    }
    if (content && typeof content === 'object' && name) content.name = name;
    symbol ??= 'NASDAQ:AAPL';
    interval ??= '1D';
    const meta = await symbolMeta(ctx, symbol);
    const response = await tvApi(ctx, '/api/v1/charts/save/', {
      method: 'POST',
      multipart: {
        image_url: uid,
        name,
        description,
        resolution: interval,
        symbol,
        ...meta,
        legs: JSON.stringify([{ symbol, pro_symbol: symbol }]),
        is_realtime: '1',
        content: content ? JSON.stringify(content) : 'null',
        study_meta_info_map: studyMeta,
      },
    });
    const saved = response.data ?? {};
    const newUid = saved.image_url ?? uid ?? /\/chart\/([A-Za-z0-9]+)/.exec(response.headers.get('location') ?? '')?.[1];
    return {
      saved: true,
      created: !uid,
      id: newUid,
      name,
      symbol,
      interval,
      lastModified: saved.last_modified,
      url: newUid ? `${TV_ORIGIN}/chart/${newUid}/` : undefined,
    };
  },
});

export const chartCloneLayout = defineTool({
  name: 'tv_chart_clone_layout',
  title: 'Copy a chart layout',
  description: 'Makes a copy of one of your layouts ("Make a copy"), or copies someone else\'s shared/published layout into your account ("Make it mine").',
  category: 'charts',
  access: 'write',
  auth: 'required',
  input: { layout: layoutInput, name: z.string().optional().describe('Name of the copy (own layouts).'), fromOtherUser: z.boolean().default(false).describe('true for a layout shared by someone else.') },
  async run({ layout, name, fromOtherUser }, ctx) {
    const uid = await resolveLayout(ctx, layout);
    const response = fromOtherUser
      ? await tvApi(ctx, `/charts/${uid}/make_it_mine/`, { method: 'POST', body: '{}', redirect: 'manual' })
      : await tvApi(ctx, `/charts/${uid}/clone/`, { method: 'POST', json: { name: name ?? `${uid} copy` }, redirect: 'manual' });
    const location = response.headers.get('location') ?? response.data?.url ?? '';
    const newUid = /\/chart\/([A-Za-z0-9]+)/.exec(location)?.[1];
    if (response.data?.code) throw new TvError('HTTP_ERROR', `Copy failed: ${response.data.code}`, { details: response.data });
    return { copiedFrom: uid, id: newUid, url: newUid ? `${TV_ORIGIN}/chart/${newUid}/` : location || undefined };
  },
});

export const chartShareLayout = defineTool({
  name: 'tv_chart_share_layout',
  title: 'Share a chart layout',
  description: 'Turns link sharing of a layout on (anyone with the link can view a read-only copy) or off.',
  category: 'charts',
  access: 'write',
  auth: 'required',
  input: { layout: layoutInput, shared: z.boolean() },
  async run({ layout, shared }, ctx) {
    const uid = await resolveLayout(ctx, layout);
    await tvJson(ctx, `/api/v1/charts/${uid}/sharing/`, { method: 'POST', json: { is_private: !shared } });
    return { id: uid, shared, shareUrl: shared ? `${TV_ORIGIN}/chart/${uid}/` : undefined };
  },
});

export const chartFavoriteLayout = defineTool({
  name: 'tv_chart_favorite_layout',
  title: 'Favorite a chart layout',
  description: 'Stars or un-stars a layout in your layouts list.',
  category: 'charts',
  access: 'write',
  auth: 'required',
  input: { layout: layoutInput, favorite: z.boolean().default(true) },
  async run({ layout, favorite }, ctx) {
    const uid = await resolveLayout(ctx, layout);
    await tvJson(ctx, `/my-charts/${uid}/change-favorite-state/`, { method: 'POST', json: { favorite } });
    return { id: uid, favorite };
  },
});

export const chartDeleteLayout = defineTool({
  name: 'tv_chart_delete_layout',
  title: 'Delete chart layouts',
  description: 'Permanently deletes one or more saved chart layouts. Confirm with the user first.',
  category: 'charts',
  access: 'destructive',
  auth: 'required',
  input: { layouts: z.array(layoutInput).min(1), confirm: schemas.confirm },
  async run({ layouts }, ctx) {
    const uids = await Promise.all(layouts.map((l) => resolveLayout(ctx, l)));
    await tvJson(ctx, '/api/v1/charts/delete/', { method: 'POST', json: { uid: uids } });
    return { deleted: uids };
  },
});

async function chartToken(ctx: ToolContext, uid: string) {
  const user = await ctx.session.user();
  const data = await tvJson(ctx, '/chart-token/', { auth: 'optional', query: { image_url: uid, user_id: user?.id ?? -1 } });
  if (!data?.token) throw new TvError('NOT_FOUND', `No access to the drawings of layout ${uid}`);
  return data.token as string;
}

function summarizeDrawing(id: string, drawing: any) {
  if (!drawing) return { id, deleted: true };
  const state = parseState(drawing.state) ?? {};
  return {
    id,
    type: drawing.type ?? state.type,
    symbol: drawing.symbol ?? state.symbol,
    points: drawing.points ?? state.points,
    text: state.text ?? state.state?.text,
    color: state.linecolor ?? state.state?.linecolor ?? state.color,
    interval: state.interval,
    visible: state.visible ?? state.state?.visible,
  };
}

const chartIdInput = z.string().default('_shared').describe('"_shared" (drawings shared by all charts of the layout, the default) or a chart id like "1".');

export const chartGetDrawings = defineTool({
  name: 'tv_chart_get_drawings',
  title: 'Get drawings',
  description:
    'Drawings on a layout (trend lines, horizontal lines, rectangles, Fibonacci, text, …) for a symbol: type, points (time/price), text, color. '
    + 'Set includeRaw for the full objects (needed to edit or copy them with tv_chart_save_drawings).',
  category: 'charts',
  access: 'read',
  auth: 'optional',
  input: {
    layout: layoutInput,
    symbol: z.string().optional().describe('Symbol whose drawings to read (default: every symbol).'),
    chartId: chartIdInput,
    includeRaw: z.boolean().default(false),
  },
  async run({ layout, symbol, chartId, includeRaw }, ctx) {
    const uid = await resolveLayout(ctx, layout);
    const jwt = await chartToken(ctx, uid);
    const response = await ctx.http.request(`${STORAGE}/get/layout/${uid}/sources`, {
      query: { chart_id: chartId, layout_id: uid, jwt, symbol: symbol ?? '' },
      allowErrorStatus: true,
    });
    if (response.status >= 400 || !response.data?.payload) {
      throw new TvError(response.status === 403 ? 'AUTH_ERROR' : 'NOT_FOUND', `Could not read drawings: ${response.data?.errorMsg ?? response.text.slice(0, 200)}`);
    }
    const sources = response.data.payload.sources ?? {};
    return {
      layout: uid,
      symbol: response.data.payload.symbol ?? symbol,
      count: Object.keys(sources).length,
      drawings: Object.entries(sources).map(([id, d]) => summarizeDrawing(id, d)),
      groups: response.data.payload.drawing_groups,
      raw: includeRaw ? sources : undefined,
    };
  },
});

async function putDrawings(ctx: ToolContext, uid: string, chartId: string, sources: Record<string, unknown>, groups: Record<string, unknown> = {}) {
  const jwt = await chartToken(ctx, uid);
  const credentials = await ctx.session.requireCredentials();
  const response = await ctx.http.request(`${STORAGE}/layout/${uid}/sources`, {
    method: 'PUT',
    query: { chart_id: chartId, layout_id: uid, jwt },
    json: { sources, drawing_groups: groups, clientId: `mcp-${Date.now().toString(36)}` },
    headers: { 'x-build-time': new Date().toISOString().slice(0, 19) },
    credentials,
    allowErrorStatus: true,
  });
  if (response.status === 429) throw new TvError('HTTP_ERROR', 'TradingView is rate limiting drawing saves; try again in a minute.');
  if (response.status >= 400) throw new TvError(response.status === 403 ? 'AUTH_ERROR' : 'HTTP_ERROR', `Saving drawings failed: ${response.data?.errorMsg ?? response.text.slice(0, 200)}`);
  return response.data;
}

export const chartSaveDrawings = defineTool({
  name: 'tv_chart_save_drawings',
  title: 'Add / edit drawings',
  description:
    'Writes drawings to a layout: pass objects keyed by drawing id, in the format tv_chart_get_drawings returns with includeRaw. '
    + 'To edit a drawing, change its points/state and save it under the same id; to add one, copy an existing drawing of the same type under a new id.',
  category: 'charts',
  access: 'write',
  auth: 'required',
  input: {
    layout: layoutInput,
    chartId: chartIdInput,
    drawings: z.record(z.string(), z.record(z.string(), z.unknown())).describe('{ "<drawingId>": { type, state, points, symbol, ownerSource, … } }'),
  },
  async run({ layout, chartId, drawings }, ctx) {
    const uid = await resolveLayout(ctx, layout);
    const result = await putDrawings(ctx, uid, chartId, drawings);
    return { layout: uid, saved: Object.keys(drawings), serverUpdateTime: result?.payload?.serverUpdateTime };
  },
});

export const chartDeleteDrawings = defineTool({
  name: 'tv_chart_delete_drawings',
  title: 'Delete drawings',
  description: 'Removes drawings from a layout: specific drawing ids, or every drawing on a symbol. Confirm with the user first.',
  category: 'charts',
  access: 'destructive',
  auth: 'required',
  input: {
    layout: layoutInput,
    chartId: chartIdInput,
    drawingIds: z.array(z.string()).optional().describe('Ids from tv_chart_get_drawings.'),
    symbol: z.string().optional().describe('Delete all drawings on this symbol (when drawingIds is omitted).'),
    confirm: schemas.confirm,
  },
  async run({ layout, chartId, drawingIds, symbol }, ctx) {
    const uid = await resolveLayout(ctx, layout);
    if (drawingIds?.length) {
      await putDrawings(ctx, uid, chartId, Object.fromEntries(drawingIds.map((id) => [id, null])));
      return { layout: uid, deleted: drawingIds };
    }
    if (!symbol) throw new TvError('INVALID_ARGUMENT', 'Pass drawingIds, or symbol to delete every drawing on it.');
    const jwt = await chartToken(ctx, uid);
    const response = await ctx.http.request(`${STORAGE}/layout/${uid}/sources`, {
      method: 'DELETE',
      query: { chart_id: chartId, layout_id: uid, symbol, jwt },
      credentials: await ctx.session.requireCredentials(),
      allowErrorStatus: true,
    });
    if (response.status >= 400) throw new TvError('HTTP_ERROR', `Deleting drawings failed: ${response.data?.errorMsg ?? response.status}`);
    return { layout: uid, deletedAllOn: symbol };
  },
});

// ---------------------------------------------------------------- templates

export const studyTemplateList = defineTool({
  name: 'tv_study_template_list',
  title: 'List indicator templates',
  description: 'Indicator templates (the "Indicator templates" menu): your own, TradingView\'s standard ones and fundamentals, with the indicators each applies.',
  category: 'charts',
  access: 'read',
  auth: 'optional',
  input: { kind: z.enum(['all', 'custom', 'standard', 'fundamentals']).default('all') },
  async run({ kind }, ctx) {
    const data = await tvJson(ctx, '/api/v1/study-templates', { auth: 'optional' });
    const map = (items: any[] = [], group: string) => items.map((t) => ({
      id: t.id,
      group,
      name: t.name,
      interval: t.meta_info?.interval ?? undefined,
      indicators: (t.meta_info?.indicators ?? []).map((i: any) => i.description ?? i.id),
      favorite: Boolean(t.favorite_date),
    }));
    const groups = kind === 'all' ? ['custom', 'standard', 'fundamentals'] : [kind];
    return groups.flatMap((g) => map(data?.[g], g));
  },
});

export const studyTemplateGet = defineTool({
  name: 'tv_study_template_get',
  title: 'Get an indicator template',
  description: 'Full content of an indicator template (indicators with their inputs and styles).',
  category: 'charts',
  access: 'read',
  auth: 'optional',
  input: { id: z.union([z.number(), z.string()]), standard: z.boolean().default(false).describe('true for a TradingView standard template.') },
  async run({ id, standard }, ctx) {
    const data = await tvJson(ctx, `/api/v1/study-templates/${standard ? 'standard/' : ''}${encodeURIComponent(String(id))}`, { auth: 'optional' });
    return { ...data, content: parseState(data?.content) };
  },
});

export const studyTemplateSave = defineTool({
  name: 'tv_study_template_save',
  title: 'Save an indicator template',
  description: 'Creates an indicator template, or overwrites one (pass id). content is the template JSON, e.g. from tv_study_template_get.',
  category: 'charts',
  access: 'write',
  auth: 'required',
  input: {
    id: z.number().int().optional().describe('Template id to overwrite.'),
    name: z.string().min(1).max(64),
    content: z.record(z.string(), z.unknown()).describe('Template content ({panes:[…]} as returned by tv_study_template_get).'),
    indicators: z.array(z.object({ id: z.string(), description: z.string() })).default([]).describe('Indicators shown in the menu.'),
    interval: z.string().nullable().default(null).describe('Interval saved with the template, or null.'),
  },
  async run({ id, name, content, indicators, interval }, ctx) {
    const body = { name, content: JSON.stringify(content), meta_info: { indicators, interval } };
    const data = id === undefined
      ? await tvJson(ctx, '/api/v1/study-templates', { method: 'POST', json: body })
      : await tvJson(ctx, `/api/v1/study-templates/${id}`, { method: 'PUT', json: body });
    return { saved: true, id: data?.id ?? id, name };
  },
});

export const studyTemplateManage = defineTool({
  name: 'tv_study_template_manage',
  title: 'Rename / favorite / delete an indicator template',
  description: 'Renames, favorites, un-favorites or deletes one of your indicator templates (favorite also works on standard ones).',
  category: 'charts',
  access: 'destructive',
  auth: 'required',
  input: {
    id: z.union([z.number(), z.string()]),
    action: z.enum(['rename', 'favorite', 'unfavorite', 'delete']),
    name: z.string().optional().describe('New name (rename).'),
    standard: z.boolean().default(false),
    confirm: z.boolean().default(false).describe('Must be true to delete.'),
  },
  async run({ id, action, name, standard, confirm }, ctx) {
    const base = `/api/v1/study-templates/${standard ? 'standard/' : ''}${encodeURIComponent(String(id))}`;
    if (action === 'rename') {
      if (!name) throw new TvError('INVALID_ARGUMENT', 'name is required to rename');
      await tvJson(ctx, `${base}/rename/`, { method: 'POST', json: { name } });
    } else if (action === 'delete') {
      if (!confirm) throw new TvError('INVALID_ARGUMENT', 'Set confirm: true to delete the template (ask the user first).');
      await tvJson(ctx, base, { method: 'DELETE' });
    } else {
      await tvJson(ctx, `${base}/favorite`, { method: action === 'favorite' ? 'POST' : 'DELETE' });
    }
    return { id, action, done: true };
  },
});

const toolInput = z.string().regex(/^LineTool[A-Za-z0-9]+$/).describe('Drawing tool, e.g. "LineToolTrendLine", "LineToolHorzLine", "LineToolRectangle", "LineToolFibRetracement", "LineToolText".');

export const drawingTemplates = defineTool({
  name: 'tv_drawing_template',
  title: 'Drawing templates',
  description: 'Lists, reads, saves or deletes drawing style templates (the "Template" menu of a drawing\'s settings) for one drawing tool.',
  category: 'charts',
  access: 'destructive',
  auth: 'required',
  input: {
    tool: toolInput,
    action: z.enum(['list', 'get', 'save', 'delete']).default('list'),
    name: z.string().optional().describe('Template name (get/save/delete).'),
    content: z.record(z.string(), z.unknown()).optional().describe('Drawing properties to save (save).'),
    confirm: z.boolean().default(false).describe('Must be true to delete.'),
  },
  async run({ tool, action, name, content, confirm }, ctx) {
    if (action === 'list') return { tool, templates: await tvJson(ctx, `/drawing-templates/${tool}/`) };
    if (!name) throw new TvError('INVALID_ARGUMENT', 'name is required');
    if (action === 'get') {
      const data = await tvJson(ctx, `/drawing-template/${tool}/`, { query: { templateName: name } });
      return { tool, name, content: parseState(data?.content) };
    }
    if (action === 'save') {
      if (!content) throw new TvError('INVALID_ARGUMENT', 'content is required to save');
      await tvJson(ctx, '/save-drawing-template/', { method: 'POST', multipart: { name, tool, content: JSON.stringify(content) } });
      return { tool, name, saved: true };
    }
    if (!confirm) throw new TvError('INVALID_ARGUMENT', 'Set confirm: true to delete the template (ask the user first).');
    await tvJson(ctx, '/remove-drawing-template/', { method: 'POST', multipart: { name, tool } });
    return { tool, name, deleted: true };
  },
});

export const chartTools = [
  chartListLayouts,
  chartGetLayout,
  chartSaveLayout,
  chartCloneLayout,
  chartShareLayout,
  chartFavoriteLayout,
  chartDeleteLayout,
  chartGetDrawings,
  chartSaveDrawings,
  chartDeleteDrawings,
  studyTemplateList,
  studyTemplateGet,
  studyTemplateSave,
  studyTemplateManage,
  drawingTemplates,
];
