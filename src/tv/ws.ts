import { createWsTransport } from '@mathieuc/tradingview';
import type { SessionManager } from './session.js';

type TransportFactory = ReturnType<typeof createWsTransport>;

type ClientOptions = {
  authToken?: string;
  server?: string;
  transport?: TransportFactory;
  connectTimeoutMs?: number;
};

/** undefined: library default (`ws` package). null: not resolved yet. */
let transport: TransportFactory | undefined | null = null;

/**
 * Sets the websocket transport used for every data call. The Cloudflare
 * Worker uses a fetch-upgrade transport (see ws-fetch.ts); Node uses the
 * library's `ws` default, tunnelled through HTTPS_PROXY when one is set.
 */
export function setWebSocketTransport(factory: TransportFactory | undefined) {
  transport = factory;
}

async function resolveTransport(): Promise<TransportFactory | undefined> {
  if (transport !== null) return transport;
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const proxy = env.HTTPS_PROXY ?? env.https_proxy;
  if (!proxy) {
    transport = undefined;
    return transport;
  }
  // Local development and corporate networks: tunnel the websocket through the proxy.
  const { HttpsProxyAgent } = await import('https-proxy-agent');
  transport = createWsTransport({ agent: new HttpsProxyAgent(proxy) });
  return transport;
}

/**
 * Connection options for @mathieuc/tradingview data calls: the account cookies
 * (for Pine scripts and private indicators) and a cached websocket auth token,
 * so a signed-in call does not reload the account page every time.
 */
export async function wsOptions(session: SessionManager, timeoutMs: number, server?: string) {
  const credentials = await session.credentials();
  const clientOptions: ClientOptions = { connectTimeoutMs: Math.min(timeoutMs, 20_000) };
  const factory = await resolveTransport();
  if (factory) clientOptions.transport = factory;
  if (credentials) {
    const user = await session.user().catch(() => null);
    if (user?.authToken) clientOptions.authToken = user.authToken;
    // Paid plans can stream from "prodata" (TV_WS_SERVER=prodata).
    if (server) clientOptions.server = server;
  }
  return {
    credentials: credentials ? { session: credentials.sessionid, signature: credentials.sessionidSign } : undefined,
    clientOptions,
    timeoutMs,
  };
}
