/**
 * Cloudflare Workers entry point: the MCP server, always on, on Cloudflare's
 * free plan. Configuration comes from the Worker's variables and secrets
 * (wrangler.toml, `wrangler secret put`), the runtime session from the
 * SESSIONS KV namespace. See README.md > "Deploy to Cloudflare".
 */
import { loadConfig, type Config } from './config.js';
import { createContext } from './context.js';
import { handleHttpRequest } from './mcp/http.js';
import { CloudflareKvStore, MemoryStore, type KvNamespaceLike } from './store.js';
import { setWebSocketTransport } from './tv/ws.js';
import { fetchUpgradeTransport } from './tv/ws-fetch.js';
import type { ToolContext } from './tools/types.js';

export interface Env {
  SESSIONS?: KvNamespaceLike;
  [name: string]: unknown;
}

// Workers cannot use the `ws` package: open TradingView's websocket through a fetch upgrade.
setWebSocketTransport(fetchUpgradeTransport());

/**
 * One context per isolate and configuration: the HTTP client, the CSRF token and
 * the signed-in account cache stay warm between requests.
 */
let cached: { env: Env; config: Config; context: ToolContext } | undefined;

function setup(env: Env) {
  if (!cached || cached.env !== env) {
    const config = loadConfig(env);
    const store = env.SESSIONS ? new CloudflareKvStore(env.SESSIONS) : new MemoryStore();
    cached = { env, config, context: createContext({ config, store }) };
  }
  return cached;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { config, context } = setup(env);
    return handleHttpRequest(request, { config, context: () => context, platform: 'cloudflare-workers' });
  },
};
