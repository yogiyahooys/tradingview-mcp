import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Config } from '../src/config.js';
import { createContext } from '../src/context.js';
import { handleHttpRequest } from '../src/mcp/http.js';
import { MemoryStore } from '../src/store.js';
import type { ToolContext } from '../src/tools/types.js';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    mcpSecret: undefined,
    sessionId: undefined,
    sessionSign: undefined,
    username: undefined,
    password: undefined,
    kvUrl: undefined,
    kvToken: undefined,
    maxOutputChars: 120_000,
    httpTimeoutMs: 5_000,
    wsTimeoutMs: 5_000,
    readOnly: false,
    wsServer: undefined,
    ...overrides,
  };
}

export interface RecordedCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | FormData | undefined;
  /** Parsed JSON body, when it is JSON. */
  json: any;
}

type Reply = { status?: number; json?: unknown; text?: string; headers?: Record<string, string> };
type Route = [method: string, pattern: string | RegExp, reply: Reply | ((call: RecordedCall) => Reply)];

/** The page TradingView serves to a signed-in user: carries the account JSON. */
export const SIGNED_IN_PAGE = '<script>window.user = {"id":42,"username":"alice","auth_token":"tok123","pro_plan":"pro_premium","is_pro":true,"email":"a@example.com","private_channel":"pc"};</script>';

/**
 * A fake fetch: routes are matched in order on method + URL (substring or RegExp
 * on the full URL). Unmatched requests fail loudly. Every call is recorded.
 */
export function mockFetch(routes: Route[]) {
  const calls: RecordedCall[] = [];
  const fetch = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body as string | FormData | undefined;
    let json: any;
    if (typeof body === 'string' && body) {
      try {
        json = JSON.parse(body);
      } catch {
        json = undefined;
      }
    }
    const call: RecordedCall = { method: init.method ?? 'GET', url, headers, body, json };
    calls.push(call);
    const route = routes.find(([method, pattern]) => (method === '*' || method === call.method)
      && (typeof pattern === 'string' ? input.includes(pattern) : pattern.test(input)));
    if (!route) throw new Error(`Unexpected request ${call.method} ${input}`);
    const reply = typeof route[2] === 'function' ? route[2](call) : route[2];
    const text = reply.text ?? (reply.json === undefined ? '' : JSON.stringify(reply.json));
    return new Response(text, { status: reply.status ?? 200, headers: reply.headers });
  };
  return { fetch, calls };
}

/** A context whose HTTP goes to the given routes; signed in as "alice" unless signedIn is false. */
export function testContext(routes: Route[], options: { signedIn?: boolean; config?: Partial<Config> } = {}) {
  const signedIn = options.signedIn ?? true;
  const allRoutes: Route[] = [
    ['GET', 'www.tradingview.com/accounts/signin/', { text: '', headers: { 'set-cookie': 'csrftoken=csrf1; Path=/' } }],
    ['GET', /www\.tradingview\.com\/chart\/$/, { text: SIGNED_IN_PAGE }],
    ...routes,
  ];
  const mock = mockFetch(allRoutes);
  const config = testConfig({ ...(signedIn ? { sessionId: 'sid', sessionSign: 'sig' } : {}), ...options.config });
  const ctx: ToolContext = createContext({ config, fetch: mock.fetch, store: new MemoryStore() });
  return { ctx, calls: mock.calls, config };
}

/** A fetch that answers from the MCP HTTP handler in-process (no socket). */
export function inProcessFetch(ctx: ToolContext) {
  return (input: string | URL | Request, init?: RequestInit) =>
    handleHttpRequest(new Request(input, init), { config: ctx.config, context: () => ctx, platform: 'test' });
}

/**
 * The official MCP SDK client, connected to this server's HTTP handler
 * in-process: every test goes through the real wire format.
 */
export async function connectClient(ctx: ToolContext) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), { fetch: inProcessFetch(ctx) }));
  return client;
}

/** Calls a tool and returns its parsed JSON (or text) result; throws on tool errors. */
export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? '';
  if (result.isError) throw new Error(text);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Calls a tool and returns the error text (fails if the call succeeded). */
export async function callError(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? '';
  if (!result.isError) throw new Error(`Expected ${name} to fail, got: ${text.slice(0, 200)}`);
  return text;
}

export function formEntries(body: unknown): Record<string, string> {
  if (body instanceof FormData) return Object.fromEntries([...body.entries()].map(([k, v]) => [k, String(v)]));
  return {};
}
