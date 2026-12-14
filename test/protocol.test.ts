import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderToolListModule } from '../scripts/gen-tool-list.js';
import { enabledTools, toolListing } from '../src/mcp/listing.js';
import { handleMessage, handlePayload, PROTOCOL_VERSIONS } from '../src/mcp/protocol.js';
import { allTools } from '../src/tools/index.js';
import { testContext } from './helpers.js';

const { ctx } = testContext([], { signedIn: false });
const readOnly = testContext([], { signedIn: false, config: { readOnly: true } }).ctx;

async function rpc(message: Record<string, unknown>, context = ctx) {
  const text = await handleMessage({ jsonrpc: '2.0', ...message } as never, context);
  return text === undefined ? undefined : JSON.parse(text);
}

describe('generated tool list', () => {
  it('is up to date with the tool definitions (run `npm run gen` if this fails)', () => {
    const onDisk = readFileSync(new URL('../src/generated/tool-list.ts', import.meta.url), 'utf8');
    expect(onDisk).toBe(renderToolListModule());
  });

  it('matches what tools/list returns', async () => {
    const all = await rpc({ id: 1, method: 'tools/list' });
    expect(all.result.tools).toEqual(JSON.parse(JSON.stringify(toolListing(false))));
    const ro = await rpc({ id: 2, method: 'tools/list' }, readOnly);
    expect(ro.result.tools.map((t: { name: string }) => t.name)).toEqual(enabledTools(true).map((t) => t.name));
  });

  it('gives every tool an object input schema without $schema noise', () => {
    for (const tool of toolListing(false)) {
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(tool.inputSchema.$schema).toBeUndefined();
    }
  });
});

describe('JSON-RPC protocol', () => {
  it('negotiates the protocol version', async () => {
    for (const version of PROTOCOL_VERSIONS) {
      const res = await rpc({ id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {} } });
      expect(res.result.protocolVersion).toBe(version);
    }
    const unknown = await rpc({ id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
    expect(unknown.result.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
    expect(unknown.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(unknown.result.serverInfo).toMatchObject({ name: 'tradingview-mcp', title: 'TradingView' });
  });

  it('keeps the request id, string or number', async () => {
    expect((await rpc({ id: 'abc', method: 'ping' })).id).toBe('abc');
    expect((await rpc({ id: 0, method: 'ping' }))).toEqual({ jsonrpc: '2.0', id: 0, result: {} });
  });

  it('does not answer notifications or responses', async () => {
    expect(await rpc({ method: 'notifications/initialized' })).toBeUndefined();
    expect(await rpc({ method: 'notifications/cancelled', params: { requestId: 1 } })).toBeUndefined();
    expect(await rpc({ id: 5, result: {} })).toBeUndefined();
  });

  it('answers empty lists for resources and prompts, and accepts logging/setLevel', async () => {
    expect((await rpc({ id: 1, method: 'resources/list' })).result).toEqual({ resources: [] });
    expect((await rpc({ id: 1, method: 'resources/templates/list' })).result).toEqual({ resourceTemplates: [] });
    expect((await rpc({ id: 1, method: 'prompts/list' })).result).toEqual({ prompts: [] });
    expect((await rpc({ id: 1, method: 'logging/setLevel', params: { level: 'info' } })).result).toEqual({});
  });

  it('returns standard errors', async () => {
    expect((await rpc({ id: 1, method: 'nope/nope' })).error.code).toBe(-32601);
    expect((await rpc({ id: 1, method: 'tools/call', params: { name: 'tv_nope' } })).error.code).toBe(-32602);
    expect(JSON.parse((await handleMessage([] as never, ctx))!).error.code).toBe(-32600);
    expect(JSON.parse((await handleMessage({ jsonrpc: '2.0', id: 3 } as never, ctx))!).error.code).toBe(-32600);
  });

  it('handles batches, skipping notifications', async () => {
    const text = await handlePayload([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
    ], ctx);
    expect(JSON.parse(text!).map((r: { id: number }) => r.id)).toEqual([1, 2]);
    expect(await handlePayload([{ jsonrpc: '2.0', method: 'notifications/initialized' }], ctx)).toBeUndefined();
    expect(JSON.parse((await handlePayload([], ctx))!).error.code).toBe(-32600);
  });

  it('reports invalid arguments as a tool error the model can read and fix', async () => {
    const res = await rpc({ id: 1, method: 'tools/call', params: { name: 'tv_get_quotes', arguments: { symbols: 'AAPL' } } });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/^INVALID_ARGUMENT: symbols: /);
  });

  it('applies schema defaults before running a tool', async () => {
    const scanner = testContext([['POST', 'scanner.tradingview.com/america/scan', { json: { totalCount: 0, data: [] } }]], { signedIn: false });
    const res = await rpc({ id: 1, method: 'tools/call', params: { name: 'tv_screener_scan', arguments: {} } }, scanner.ctx);
    expect(res.result.isError).toBeUndefined();
    const body = scanner.calls.find((c) => c.url.hostname === 'scanner.tradingview.com')!.json;
    expect(body.sort).toMatchObject({ sortBy: 'market_cap_basic', sortOrder: 'desc' });
    expect(body.range).toEqual([0, 50]);
  });

  it('read-only mode hides and refuses tools that change the account', async () => {
    const write = allTools.find((t) => t.access === 'write' && t.category !== 'account')!;
    const res = await rpc({ id: 1, method: 'tools/call', params: { name: write.name, arguments: {} } }, readOnly);
    expect(res.error.code).toBe(-32602);
    const status = await rpc({ id: 2, method: 'tools/call', params: { name: 'tv_session_status' } }, readOnly);
    expect(JSON.parse(status.result.content[0].text)).toMatchObject({ signedIn: false, readOnly: true });
  });
});
