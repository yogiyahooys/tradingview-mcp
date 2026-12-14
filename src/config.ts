/**
 * Runtime configuration, read from environment variables.
 *
 * Every variable is optional: without any of them the server still runs and
 * every public (signed-out) tool works. See README.md for the full table.
 */
export interface Config {
  /** Shared secret protecting the MCP endpoint (path segment, Bearer token or ?key=). */
  mcpSecret: string | undefined;
  /** TradingView `sessionid` cookie. */
  sessionId: string | undefined;
  /** TradingView `sessionid_sign` cookie. */
  sessionSign: string | undefined;
  /** Optional username/email for automatic sign-in when no session cookie is set. */
  username: string | undefined;
  /** Optional password for automatic sign-in. */
  password: string | undefined;
  /** Redis REST endpoint (Upstash) used by the Node server to persist a session set at runtime. */
  kvUrl: string | undefined;
  /** Redis REST token. */
  kvToken: string | undefined;
  /** Maximum characters returned by one tool call before the output is truncated. */
  maxOutputChars: number;
  /** Default timeout (ms) of one TradingView HTTP request. */
  httpTimeoutMs: number;
  /** Default timeout (ms) of one websocket data operation (candles, indicators...). */
  wsTimeoutMs: number;
  /** When true, tools that change account data are not registered. */
  readOnly: boolean;
  /** Websocket data server: "data" (default) or "prodata" for paid plans. */
  wsServer: string | undefined;
}

/** Where configuration is read from: process.env on Node, the Worker's `env` bindings on Cloudflare. */
export type ConfigSource = Record<string, unknown>;

function processEnv(): ConfigSource {
  return (globalThis as { process?: { env?: ConfigSource } }).process?.env ?? {};
}

const PLACEHOLDER = /^(none|-|skip|null|undefined|n\/a)$/i;

export function loadConfig(source: ConfigSource = processEnv()): Config {
  const env = (name: string): string | undefined => {
    const value = source[name];
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    // Deploy forms require a value for every secret: "none" (or "-") means "not set".
    return trimmed === '' || PLACEHOLDER.test(trimmed) ? undefined : trimmed;
  };
  const intEnv = (name: string, fallback: number): number => {
    const value = Number(env(name));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    mcpSecret: env('MCP_SECRET'),
    sessionId: env('TV_SESSIONID') ?? env('TRADINGVIEW_SESSIONID'),
    sessionSign: env('TV_SESSIONID_SIGN') ?? env('TRADINGVIEW_SESSIONID_SIGN'),
    username: env('TV_USERNAME'),
    password: env('TV_PASSWORD'),
    kvUrl: env('KV_REST_API_URL') ?? env('UPSTASH_REDIS_REST_URL'),
    kvToken: env('KV_REST_API_TOKEN') ?? env('UPSTASH_REDIS_REST_TOKEN'),
    maxOutputChars: intEnv('MCP_MAX_OUTPUT_CHARS', 120_000),
    httpTimeoutMs: intEnv('TV_HTTP_TIMEOUT_MS', 20_000),
    wsTimeoutMs: intEnv('TV_WS_TIMEOUT_MS', 45_000),
    readOnly: /^(1|true|yes)$/i.test(env('MCP_READ_ONLY') ?? ''),
    wsServer: env('TV_WS_SERVER'),
  };
}
