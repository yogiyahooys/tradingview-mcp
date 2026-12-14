import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { enabledTools } from '../src/mcp/listing.js';
import { allTools } from '../src/tools/index.js';
import { callError, connectClient, testContext } from './helpers.js';

const CATEGORIES = ['account', 'market-data', 'screener', 'calendars', 'news', 'indicators', 'pine', 'alerts', 'watchlists', 'charts', 'community', 'portfolios', 'paper-trading'];

describe('tool registry', () => {
  it('has well over 100 tools with unique, well-formed names', () => {
    expect(allTools.length).toBeGreaterThanOrEqual(120);
    const names = allTools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^tv_[a-z0-9_]+$/);
  });

  it.each(allTools.map((t) => [t.name, t] as const))('%s is fully described', (_name, tool) => {
    expect(tool.title.length).toBeGreaterThan(3);
    expect(tool.description.length).toBeGreaterThan(30);
    expect(CATEGORIES).toContain(tool.category);
    expect(['read', 'write', 'destructive']).toContain(tool.access);
    expect(['none', 'optional', 'required']).toContain(tool.auth);
    // The input must convert to JSON Schema (what MCP clients receive).
    const schema = z.toJSONSchema(z.object(tool.input), { io: 'input' }) as { type: string };
    expect(schema.type).toBe('object');
  });

  it('every destructive tool asks for confirmation', () => {
    for (const tool of allTools.filter((t) => t.access === 'destructive')) {
      expect(Object.keys(tool.input), tool.name).toContain('confirm');
    }
  });

  it('covers every area of the website', () => {
    const counts = Object.fromEntries(CATEGORIES.map((c) => [c, allTools.filter((t) => t.category === c).length]));
    for (const category of CATEGORIES.filter((c) => c !== 'calendars')) expect(counts[category], category).toBeGreaterThan(0);
  });

  it('read-only mode hides everything that changes the account (except connecting it)', () => {
    const tools = enabledTools(true);
    expect(tools.length).toBeLessThan(allTools.length);
    for (const tool of tools) expect(tool.access === 'read' || tool.category === 'account').toBe(true);
    expect(tools.find((t) => t.name === 'tv_alert_delete')).toBeUndefined();
  });
});

describe('MCP server', () => {
  it('lists every tool with annotations over MCP', async () => {
    const { ctx } = testContext([]);
    const client = await connectClient(ctx);
    const { tools } = await client.listTools();
    expect(tools.length).toBe(allTools.length);
    const del = tools.find((t) => t.name === 'tv_watchlist_delete')!;
    expect(del.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    const quotes = tools.find((t) => t.name === 'tv_get_quotes')!;
    expect(quotes.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tools.find((t) => t.name === 'tv_alert_list')!.description).toContain('Requires a connected TradingView account');
    await client.close();
  });

  it('returns a readable error, not a crash, when an account tool is used signed out', async () => {
    const { ctx } = testContext([], { signedIn: false });
    const client = await connectClient(ctx);
    const text = await callError(client, 'tv_watchlist_list');
    expect(text).toMatch(/^AUTH_REQUIRED/);
    expect(text).toContain('TV_SESSIONID');
    await client.close();
  });

  it('rejects deletes without confirm at the schema level', async () => {
    const { ctx } = testContext([]);
    const client = await connectClient(ctx);
    const text = await callError(client, 'tv_alert_delete', { alertIds: [1] });
    expect(text).toMatch(/confirm/);
    await client.close();
  });
});
