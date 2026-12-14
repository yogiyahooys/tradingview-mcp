import { loadConfig, type Config } from './config.js';
import { HttpClient, type FetchLike } from './tv/http.js';
import { SessionManager } from './tv/session.js';
import { createStore, type KeyValueStore } from './store.js';
import type { ToolContext } from './tools/types.js';

export interface ContextDeps {
  config?: Config;
  fetch?: FetchLike;
  store?: KeyValueStore;
}

/** Builds what every tool receives: configuration, the TradingView HTTP client and the account session. */
export function createContext(deps: ContextDeps = {}): ToolContext {
  const config = deps.config ?? loadConfig();
  const http = new HttpClient(deps.fetch, config.httpTimeoutMs);
  const store = deps.store ?? createStore(config.kvUrl, config.kvToken);
  const session = new SessionManager(config, store, http);
  return { config, http, session };
}
