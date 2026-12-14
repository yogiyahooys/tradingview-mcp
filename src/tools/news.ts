import { z } from 'zod';
import { isoFromUnix } from '../format.js';
import { astToText } from '../tv/api.js';
import { TvError } from '../tv/errors.js';
import { TV_ORIGIN } from '../tv/http.js';
import type { ToolContext } from './types.js';
import { defineTool, schemas } from './types.js';

const MEDIATOR = 'https://news-mediator.tradingview.com/public';

const MARKETS = ['stock', 'etf', 'crypto', 'forex', 'index', 'futures', 'bond', 'corp_bond', 'economic'] as const;
const PRIORITIES = ['flash', 'important', 'top_stories', 'key_facts'] as const;

async function prostatus(ctx: ToolContext) {
  const user = await ctx.session.user().catch(() => null);
  return user?.isPro ? 'pro' : 'non_pro';
}

/** Builds TradingView's repeated `filter=id:v1,v2` params (values sorted, filters sorted by id). */
export function newsFilters(filters: Record<string, string[] | undefined>): string[] {
  return Object.entries(filters)
    .filter(([, values]) => values && values.length)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, values]) => `${id}:${[...values!].sort().join(',')}`);
}

function summarizeItem(item: any) {
  return {
    id: item.id,
    title: item.title,
    published: isoFromUnix(item.published),
    provider: item.provider?.name ?? item.source,
    urgency: item.urgency,
    symbols: (item.relatedSymbols ?? []).map((s: any) => s.symbol),
    headlineOnly: Boolean(item.paywall || item.permission === 'headline') || undefined,
    url: item.storyPath ? `${TV_ORIGIN}${item.storyPath}` : item.link,
    sourceUrl: item.link,
  };
}

export const newsHeadlines = defineTool({
  name: 'tv_news_headlines',
  title: 'News headlines',
  description:
    'News flow headlines, like the News page / a symbol\'s News tab: filter by symbols, market, country, provider, sector, corporate activity '
    + '(earnings, dividends, IPO…), economic category and priority (flash, important, top stories). Use tv_news_story to read one.',
  category: 'news',
  access: 'read',
  auth: 'none',
  input: {
    symbols: z.array(z.string()).optional().describe('Only news about these symbols, e.g. ["NASDAQ:AAPL"].'),
    market: z.array(z.enum(MARKETS)).optional(),
    country: z.array(z.string()).optional().describe('Market country codes, e.g. ["US", "GB"].'),
    provider: z.array(z.string()).optional().describe('Provider ids, e.g. ["reuters", "dow-jones", "tradingview", "market-watch"]. See tv_news_filters.'),
    priority: z.array(z.enum(PRIORITIES)).optional(),
    corporateActivity: z.array(z.string()).optional().describe('e.g. ["earnings", "dividends", "ipo", "earnings_calls"].'),
    economicCategory: z.array(z.string()).optional().describe('e.g. ["gdp", "labor", "prices"].'),
    sector: z.array(z.string()).optional(),
    language: z.string().default('en'),
    search: z.string().optional().describe('Keep only headlines containing this text.'),
    limit: schemas.limit(30, 200),
  },
  async run(args, ctx) {
    const filters = newsFilters({
      lang: [args.language],
      symbol: args.symbols,
      market: args.market,
      market_country: args.country?.map((c) => c.toUpperCase()),
      provider: args.provider,
      priority: args.priority,
      corp_activity: args.corporateActivity,
      economic_category: args.economicCategory,
      sector: args.sector,
    });
    const { data } = await ctx.http.request(`${MEDIATOR}/news-flow/v2/news`, {
      query: { filter: filters, client: 'web', streaming: 'false', user_prostatus: await prostatus(ctx) },
    });
    const needle = args.search?.toLowerCase();
    const items = (data?.items ?? [])
      .filter((i: any) => !needle || String(i.title).toLowerCase().includes(needle))
      .slice(0, args.limit)
      .map(summarizeItem);
    return { count: items.length, items };
  },
});

export const newsStory = defineTool({
  name: 'tv_news_story',
  title: 'Read a news story',
  description: 'Full text of a news story by id (from tv_news_headlines) or its tradingview.com/news/… URL.',
  category: 'news',
  access: 'read',
  auth: 'none',
  input: { id: z.string().min(3), language: z.string().default('en') },
  async run({ id, language }, ctx) {
    const storyId = /\/news\/([^/]+?)(?:-[^/:]*)?\/?$/.exec(id)?.[1] ?? id;
    const { data, status } = await ctx.http.request(`${MEDIATOR}/news/v1/story`, {
      query: { id: storyId, lang: language, user_prostatus: await prostatus(ctx) },
      allowErrorStatus: true,
    });
    if (status >= 400 || !data) throw new TvError('NOT_FOUND', `News story "${storyId}" not found`);
    const text = astToText(data.ast_description) || data.short_description || '';
    return {
      id: data.id,
      title: data.title,
      published: isoFromUnix(data.published),
      provider: data.provider?.name,
      symbols: (data.related_symbols ?? []).map((s: any) => s.symbol),
      summary: data.summary ? astToText(data.summary) : undefined,
      text: text || (data.paywall ? 'Only the headline is available (paywalled for this account).' : ''),
      readTimeSeconds: data.read_time,
      tags: (data.tags ?? []).map((t: any) => t.title),
      url: data.story_path ? `${TV_ORIGIN}${data.story_path}` : data.link,
      sourceUrl: data.canonical_link ?? data.link,
    };
  },
});

export const newsFiltersTool = defineTool({
  name: 'tv_news_filters',
  title: 'News filter values',
  description: 'The values tv_news_headlines accepts for each filter (providers, markets, countries, sectors, corporate activities, economic categories, priorities, languages).',
  category: 'news',
  access: 'read',
  auth: 'none',
  input: { language: z.string().default('en') },
  async run({ language }, ctx) {
    const { data } = await ctx.http.request(`${MEDIATOR}/news-flow/v1/meta`, { query: { lang: language, user_prostatus: 'non_pro' } });
    const filters = data?.filters ?? data;
    if (!Array.isArray(filters)) return data;
    return filters.map((f: any) => ({
      id: f.id,
      name: f.title ?? f.description,
      multiple: Boolean(f.allow_multiselect),
      type: f.type,
      default: f.constraints?.default,
      values: (f.constraints?.values ?? []).map((v: any) => ({ id: v.id, name: v.title })),
    }));
  },
});

export const newsTopStories = defineTool({
  name: 'tv_news_top_stories',
  title: 'Key facts & top stories for a symbol',
  description: 'The top stories / key-facts feed TradingView shows on a symbol\'s overview page.',
  category: 'news',
  access: 'read',
  auth: 'none',
  input: { symbol: schemas.symbol, language: z.string().default('en'), limit: schemas.limit(20, 100) },
  async run({ symbol, language, limit }, ctx) {
    const { data } = await ctx.http.request(`${MEDIATOR}/view/v1/symbol`, {
      query: { filter: newsFilters({ lang: [language], symbol: [symbol] }), client: 'overview', user_prostatus: await prostatus(ctx) },
    });
    return {
      symbol,
      sections: data?.sections,
      items: (data?.items ?? []).slice(0, limit).map(summarizeItem),
    };
  },
});

export const newsTools = [newsHeadlines, newsStory, newsTopStories, newsFiltersTool];
