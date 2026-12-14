/**
 * MCP Streamable HTTP endpoint on the web-standard Request/Response API, shared
 * by the Cloudflare Worker (src/worker.ts) and the Node server
 * (src/node-server.ts).
 *
 * The server is stateless: every POST carries complete JSON-RPC messages and
 * gets a JSON reply, so any instance can answer any request. There is no SSE
 * stream (GET) and no session to delete (DELETE), as the spec allows.
 */
import type { Config } from '../config.js';
import type { ToolContext } from '../tools/types.js';
import { allTools } from '../tools/index.js';
import { handlePayload, parseError, PROTOCOL_VERSIONS, SERVER_NAME, SERVER_VERSION } from './protocol.js';

export const REPO_URL = 'https://github.com/adhabnr-ux/TRADINGVIEW-MCP';

const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-expose-headers': 'mcp-session-id',
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS, ...extra },
  });
}

function rpcFailure(status: number, code: number, message: string, extra: Record<string, string> = {}): Response {
  return json(status, { jsonrpc: '2.0', error: { code, message }, id: null }, extra);
}

/** Compares two strings in time independent of where they differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

/**
 * The secret a client presented: the path segment after /mcp (`/mcp/<secret>`),
 * `Authorization: Bearer <secret>`, or `?key=<secret>`.
 */
export function presentedSecret(request: Request, url: URL): string | undefined {
  const segments = url.pathname.split('/').filter(Boolean);
  const mcpIndex = segments.indexOf('mcp');
  if (mcpIndex >= 0 && segments[mcpIndex + 1]) {
    try {
      return decodeURIComponent(segments[mcpIndex + 1]);
    } catch {
      return segments[mcpIndex + 1];
    }
  }
  const auth = request.headers.get('authorization');
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return url.searchParams.get('key') ?? undefined;
}

export interface HandlerOptions {
  config: Config;
  /** Returns the tool context (kept warm between requests by the caller). */
  context: () => ToolContext;
  /** Where the platform runs, shown on the health page. */
  platform: string;
}

/** Handles one HTTP request: the health page, and the MCP endpoint at /mcp. */
export async function handleHttpRequest(request: Request, options: HandlerOptions): Promise<Response> {
  const { config } = options;
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

  if (path === '/' || path === '/health') {
    return json(200, {
      name: SERVER_NAME,
      version: SERVER_VERSION,
      status: 'ok',
      platform: options.platform,
      tools: allTools.length,
      mcpEndpoint: config.mcpSecret ? '/mcp/<MCP_SECRET>' : '/mcp',
      protected: Boolean(config.mcpSecret),
      account: config.sessionId ? 'configured' : config.username ? 'auto-login configured' : 'not configured (public data only)',
      readOnly: config.readOnly,
      docs: `${REPO_URL}#readme`,
    });
  }
  if (path === '/robots.txt') {
    return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain' } });
  }
  if (path !== '/mcp' && !path.startsWith('/mcp/')) {
    return json(404, { error: 'Not found. The MCP endpoint is /mcp' });
  }

  if (config.mcpSecret) {
    const secret = presentedSecret(request, url);
    if (!secret || !constantTimeEqual(secret, config.mcpSecret)) {
      return rpcFailure(401, -32001, 'Unauthorized: use the connector URL that includes your MCP_SECRET (/mcp/<secret>).');
    }
  }

  if (request.method !== 'POST') {
    // Stateless server: no standalone SSE stream (GET) and no session to end (DELETE).
    return rpcFailure(405, -32000, 'Method not allowed. Use POST.', { allow: 'POST, OPTIONS' });
  }

  const version = request.headers.get('mcp-protocol-version');
  if (version && !PROTOCOL_VERSIONS.includes(version)) {
    return rpcFailure(400, -32600, `Unsupported MCP-Protocol-Version: ${version}. Supported: ${PROTOCOL_VERSIONS.join(', ')}.`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(await request.text());
  } catch {
    return json(400, parseError());
  }

  try {
    const body = await handlePayload(payload, options.context());
    // Only notifications or responses: accepted, nothing to return.
    if (body === undefined) return new Response(null, { status: 202, headers: CORS_HEADERS });
    return json(200, body);
  } catch (error) {
    return rpcFailure(500, -32603, `Internal error: ${(error as Error)?.message ?? String(error)}`);
  }
}
