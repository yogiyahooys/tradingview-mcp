import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { constantTimeEqual, handleHttpRequest, presentedSecret } from '../src/mcp/http.js';
import { sendWebResponse, toWebRequest } from '../src/node-http.js';
import { allTools } from '../src/tools/index.js';
import { testContext } from './helpers.js';

const SECRET = 'test-secret-123';
const { ctx } = testContext([], { signedIn: false, config: { mcpSecret: SECRET } });
const options = { config: ctx.config, context: () => ctx, platform: 'test' };

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
};

function request(path: string, init: RequestInit = {}) {
  return handleHttpRequest(new Request(`https://mcp.example${path}`, init), options);
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('HTTP endpoint', () => {
  it('serves a health page without the secret, and never leaks it', async () => {
    const res = await request('/');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: 'ok', tools: allTools.length, mcpEndpoint: '/mcp/<MCP_SECRET>', protected: true, platform: 'test' });
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect((await request('/health')).status).toBe(200);
  });

  it('serves robots.txt that keeps crawlers out', async () => {
    const res = await request('/robots.txt');
    expect(await res.text()).toContain('Disallow: /');
  });

  it('refuses MCP calls without the secret or with a wrong one', async () => {
    for (const res of [await post('/mcp', initialize), await post('/mcp/wrong', initialize), await post('/mcp', initialize, { authorization: 'Bearer nope' })]) {
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe(-32001);
    }
  });

  it.each([
    ['path segment', `/mcp/${SECRET}`, {}],
    ['path segment with trailing slash', `/mcp/${SECRET}/`, {}],
    ['bearer token', '/mcp', { authorization: `Bearer ${SECRET}` }],
    ['query key', `/mcp?key=${SECRET}`, {}],
  ])('accepts the secret as a %s', async (_label, path, headers) => {
    const res = await post(path, initialize, headers as Record<string, string>);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = await res.json();
    expect(body.result.serverInfo.name).toBe('tradingview-mcp');
    expect(body.result.protocolVersion).toBe('2025-06-18');
    expect(body.result.instructions).toContain('tv_session_status');
  });

  it('answers GET and DELETE on the MCP path with 405 (stateless server), and CORS preflight with 204', async () => {
    expect((await request(`/mcp/${SECRET}`)).status).toBe(405);
    expect((await request(`/mcp/${SECRET}`, { method: 'DELETE' })).status).toBe(405);
    const preflight = await request(`/mcp/${SECRET}`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('mcp-protocol-version');
  });

  it('returns a JSON-RPC parse error on bad JSON', async () => {
    const res = await post(`/mcp/${SECRET}`, '{bad');
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe(-32700);
  });

  it('answers 202 with no body to notifications', async () => {
    const res = await post(`/mcp/${SECRET}`, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
  });

  it('rejects an unsupported MCP-Protocol-Version header', async () => {
    const res = await post(`/mcp/${SECRET}`, { jsonrpc: '2.0', id: 2, method: 'ping' }, { 'mcp-protocol-version': '1999-01-01' });
    expect(res.status).toBe(400);
  });

  it('unknown paths are 404', async () => {
    expect((await request('/nope')).status).toBe(404);
    expect((await request('/mcpx')).status).toBe(404);
  });

  it('is open when no MCP_SECRET is set', async () => {
    const open = testContext([], { signedIn: false });
    const res = await handleHttpRequest(
      new Request('https://mcp.example/mcp', { method: 'POST', body: JSON.stringify(initialize) }),
      { config: open.config, context: () => open.ctx, platform: 'test' },
    );
    expect(res.status).toBe(200);
  });
});

describe('Node server adapter', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer(async (req, res) => sendWebResponse(res, await handleHttpRequest(await toWebRequest(req), options)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  it('works end-to-end with the official MCP client over a real socket', async () => {
    const client = new Client({ name: 'e2e', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${SECRET}`)));
    expect(client.getServerVersion()?.name).toBe('tradingview-mcp');
    const { tools } = await client.listTools();
    expect(tools.length).toBe(allTools.length);
    const markets = await client.callTool({ name: 'tv_screener_markets', arguments: {} });
    expect(markets.isError).toBeFalsy();
    await client.ping();
    await client.close();
  });
});

describe('secrets', () => {
  const req = (headers: Record<string, string> = {}) => new Request('http://x/', { headers });
  it('reads the secret from the path, a bearer token or ?key=', () => {
    expect(presentedSecret(req(), new URL('http://x/mcp/abc'))).toBe('abc');
    expect(presentedSecret(req(), new URL('http://x/mcp/a%2Fb'))).toBe('a/b');
    expect(presentedSecret(req({ authorization: 'Bearer t0k' }), new URL('http://x/mcp'))).toBe('t0k');
    expect(presentedSecret(req(), new URL('http://x/mcp?key=k1'))).toBe('k1');
    expect(presentedSecret(req(), new URL('http://x/mcp'))).toBeUndefined();
  });

  it('compares secrets exactly', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('', 'a')).toBe(false);
    expect(constantTimeEqual('é', 'é')).toBe(true);
  });
});
